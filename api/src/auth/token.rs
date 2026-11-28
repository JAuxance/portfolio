//! Opaque random tokens for sessions and CSRF protection.
//!
//! A session token is 256 random bits. The browser holds the token; the
//! database only ever stores its SHA-256, so a leaked table cannot be replayed.

use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

/// A freshly minted session token: `plain` goes into the cookie, `digest` into the database.
pub struct SessionToken {
    pub plain: String,
    pub digest: [u8; 32],
}

fn random_hex<const N: usize>() -> String {
    let mut bytes = [0u8; N];
    rand::fill(&mut bytes);
    hex::encode(bytes)
}

pub fn new_session_token() -> SessionToken {
    let plain = random_hex::<32>();
    let digest = digest_of(&plain);
    SessionToken { plain, digest }
}

/// SHA-256 of a token as presented by the client.
pub fn digest_of(plain: &str) -> [u8; 32] {
    Sha256::digest(plain.as_bytes()).into()
}

/// A token the admin UI must echo in a header on every state-changing request.
pub fn new_csrf_token() -> String {
    random_hex::<24>()
}

/// Compares two secrets without leaking where they differ.
pub fn constant_time_eq(a: &str, b: &str) -> bool {
    a.len() == b.len() && bool::from(a.as_bytes().ct_eq(b.as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_tokens_are_unique_and_match_their_digest() {
        let first = new_session_token();
        let second = new_session_token();
        assert_eq!(first.plain.len(), 64);
        assert_ne!(first.plain, second.plain);
        assert_eq!(digest_of(&first.plain), first.digest);
        assert_ne!(first.digest, second.digest);
    }

    #[test]
    fn digest_is_plain_sha256() {
        assert_eq!(hex::encode(digest_of("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    #[test]
    fn constant_time_comparison_behaves_like_equality() {
        let token = new_csrf_token();
        assert_eq!(token.len(), 48);
        assert!(constant_time_eq(&token, &token.clone()));
        assert!(!constant_time_eq(&token, &new_csrf_token()));
        assert!(!constant_time_eq(&token, &token[..47]));
    }
}
