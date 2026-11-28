//! TOTP (RFC 6238): 6 digits, 30-second period, HMAC-SHA1 — the defaults every
//! authenticator app expects. Compatible with the secrets created by v1
//! (`src/lib/totp.ts`), so existing enrolments keep working.

use hmac::{Hmac, KeyInit, Mac};
use sha1::Sha1;
use subtle::ConstantTimeEq;

pub const PERIOD_SECONDS: u64 = 30;
pub const DIGITS: u32 = 6;
const BASE32: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

fn base32_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(5) * 8);
    let (mut bits, mut value) = (0u32, 0u32);
    for &byte in bytes {
        value = (value << 8) | u32::from(byte);
        bits += 8;
        while bits >= 5 {
            out.push(BASE32[((value >> (bits - 5)) & 31) as usize] as char);
            bits -= 5;
        }
    }
    if bits > 0 {
        out.push(BASE32[((value << (5 - bits)) & 31) as usize] as char);
    }
    out
}

/// Lenient decoder: ignores case, spaces, padding and any other foreign character.
fn base32_decode(input: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(input.len() * 5 / 8);
    let (mut bits, mut value) = (0u32, 0u32);
    for ch in input.chars() {
        let upper = ch.to_ascii_uppercase();
        let Some(index) = BASE32.iter().position(|&c| c as char == upper) else {
            continue;
        };
        value = (value << 5) | index as u32;
        bits += 5;
        if bits >= 8 {
            out.push(((value >> (bits - 8)) & 255) as u8);
            bits -= 8;
        }
    }
    out
}

/// A fresh 160-bit secret, base32-encoded.
pub fn generate_secret() -> String {
    let mut bytes = [0u8; 20];
    rand::fill(&mut bytes);
    base32_encode(&bytes)
}

/// The time step a Unix timestamp falls in.
pub fn step_at(unix_seconds: u64) -> i64 {
    (unix_seconds / PERIOD_SECONDS) as i64
}

/// The code for one time step.
pub fn code_at(secret: &str, step: i64) -> String {
    let mut mac = Hmac::<Sha1>::new_from_slice(&base32_decode(secret)).expect("HMAC accepts keys of any length");
    mac.update(&(step as u64).to_be_bytes());
    let digest = mac.finalize().into_bytes();
    let offset = (digest[digest.len() - 1] & 0x0f) as usize;
    let binary =
        u32::from_be_bytes([digest[offset], digest[offset + 1], digest[offset + 2], digest[offset + 3]]) & 0x7fff_ffff;
    format!("{:0width$}", binary % 10u32.pow(DIGITS), width = DIGITS as usize)
}

/// Checks `code` against the current step and its two neighbours (±30 s of
/// clock drift) and returns the step that matched.
///
/// Steps at or before `last_step` are refused, so a code that was already used
/// — or one intercepted in transit — cannot be replayed. The caller must then
/// record the returned step with a conditional update (`WHERE totp_last_step IS
/// NULL OR totp_last_step < $step`), which is what stops two concurrent logins
/// from spending the same code.
pub fn verify(secret: &str, code: &str, last_step: Option<i64>, now_unix_seconds: u64) -> Option<i64> {
    let token: String = code.chars().filter(|c| !c.is_whitespace()).collect();
    if token.len() != DIGITS as usize || !token.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let now = step_at(now_unix_seconds);
    [now - 1, now, now + 1].into_iter().find(|&step| {
        if step < 0 || last_step.is_some_and(|last| step <= last) {
            return false;
        }
        bool::from(code_at(secret, step).as_bytes().ct_eq(token.as_bytes()))
    })
}

/// `otpauth://` URI to show as a QR code when enrolling an authenticator app.
pub fn provisioning_uri(secret: &str, account: &str, issuer: &str) -> String {
    let encode = |value: &str| -> String {
        value
            .bytes()
            .map(|b| match b {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
                _ => format!("%{b:02X}"),
            })
            .collect()
    };
    format!(
        "otpauth://totp/{label}?secret={secret}&issuer={issuer}&algorithm=SHA1&digits={DIGITS}&period={PERIOD_SECONDS}",
        label = encode(&format!("{issuer}:{account}")),
        issuer = encode(issuer),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// RFC 6238, appendix B: the ASCII secret "12345678901234567890".
    const RFC_SECRET: &str = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

    #[test]
    fn base32_round_trips_and_matches_the_rfc_secret() {
        assert_eq!(base32_encode(b"12345678901234567890"), RFC_SECRET);
        assert_eq!(base32_decode(RFC_SECRET), b"12345678901234567890");
        assert_eq!(base32_decode("gezd gnbv-gy3t qojq"), b"1234567890");
    }

    #[test]
    fn matches_the_rfc_6238_sha1_vectors() {
        // (unix time, last six digits of the 8-digit reference code)
        let vectors = [
            (59, "287082"),
            (1_111_111_109, "081804"),
            (1_111_111_111, "050471"),
            (1_234_567_890, "005924"),
            (2_000_000_000, "279037"),
            (20_000_000_000, "353130"),
        ];
        for (time, expected) in vectors {
            assert_eq!(code_at(RFC_SECRET, step_at(time)), expected, "at t={time}");
        }
    }

    #[test]
    fn accepts_one_step_of_drift_either_way_and_nothing_more() {
        let now = 1_700_000_000;
        let step = step_at(now);
        for offset in [-1, 0, 1] {
            let code = code_at(RFC_SECRET, step + offset);
            assert_eq!(verify(RFC_SECRET, &code, None, now), Some(step + offset));
        }
        for offset in [-2, 2] {
            let code = code_at(RFC_SECRET, step + offset);
            assert_eq!(verify(RFC_SECRET, &code, None, now), None);
        }
    }

    #[test]
    fn refuses_a_code_that_was_already_spent() {
        let now = 1_700_000_000;
        let step = step_at(now);
        let code = code_at(RFC_SECRET, step);
        assert_eq!(verify(RFC_SECRET, &code, Some(step - 1), now), Some(step));
        assert_eq!(verify(RFC_SECRET, &code, Some(step), now), None);
        assert_eq!(verify(RFC_SECRET, &code, Some(step + 5), now), None);
    }

    #[test]
    fn tolerates_spaces_and_rejects_malformed_codes() {
        let now = 1_700_000_000;
        let code = code_at(RFC_SECRET, step_at(now));
        let spaced = format!("{} {}", &code[..3], &code[3..]);
        assert!(verify(RFC_SECRET, &spaced, None, now).is_some());
        for bad in ["", "12345", "1234567", "12a456", "١٢٣٤٥٦"] {
            assert_eq!(verify(RFC_SECRET, bad, None, now), None, "{bad:?}");
        }
    }

    #[test]
    fn generated_secrets_are_160_bits_of_base32() {
        let secret = generate_secret();
        assert_eq!(secret.len(), 32);
        assert_eq!(base32_decode(&secret).len(), 20);
        assert_ne!(secret, generate_secret());
    }

    #[test]
    fn provisioning_uri_is_well_formed() {
        let uri = provisioning_uri("ABC", "me@example.com", "Auxance Studio");
        assert_eq!(
            uri,
            "otpauth://totp/Auxance%20Studio%3Ame%40example.com?secret=ABC&issuer=Auxance%20Studio&algorithm=SHA1&digits=6&period=30"
        );
    }
}
