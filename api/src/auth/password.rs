//! Password storage. New hashes are Argon2id; the bcrypt hash created by v1
//! is still accepted and is upgraded the first time it verifies.

use argon2::{
    Argon2,
    password_hash::{PasswordHasher, PasswordVerifier, phc::PasswordHash},
};

/// Outcome of checking a password against a stored hash.
#[derive(Debug, PartialEq, Eq)]
pub enum Verdict {
    Invalid,
    /// The password is correct. `upgrade` holds a fresh Argon2id hash when the
    /// stored one uses a legacy scheme and should be replaced.
    Valid {
        upgrade: Option<String>,
    },
}

/// Hashes a password with Argon2id and a random salt (PHC string format).
pub fn hash(password: &str) -> anyhow::Result<String> {
    Argon2::default()
        .hash_password(password.as_bytes())
        .map(|hash| hash.to_string())
        .map_err(|error| anyhow::anyhow!("argon2 hashing failed: {error}"))
}

fn is_bcrypt(stored: &str) -> bool {
    stored.starts_with("$2a$") || stored.starts_with("$2b$") || stored.starts_with("$2y$")
}

/// Verifies `password` against `stored`, whatever scheme produced it.
/// A malformed or unknown hash never verifies.
pub fn verify(password: &str, stored: &str) -> Verdict {
    if is_bcrypt(stored) {
        return match bcrypt::verify(password, stored) {
            Ok(true) => Verdict::Valid { upgrade: hash(password).ok() },
            _ => Verdict::Invalid,
        };
    }
    match PasswordHash::new(stored) {
        Ok(parsed) if Argon2::default().verify_password(password.as_bytes(), &parsed).is_ok() => {
            Verdict::Valid { upgrade: None }
        }
        _ => Verdict::Invalid,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn argon2_hashes_verify_and_are_salted() {
        let first = hash("correct horse").unwrap();
        let second = hash("correct horse").unwrap();
        assert!(first.starts_with("$argon2id$"));
        assert_ne!(first, second, "each hash gets its own salt");
        assert_eq!(verify("correct horse", &first), Verdict::Valid { upgrade: None });
        assert_eq!(verify("wrong horse", &first), Verdict::Invalid);
    }

    #[test]
    fn legacy_bcrypt_hash_verifies_and_asks_for_an_upgrade() {
        // Cost 4 keeps the test fast; v1 hashes use the same format.
        let legacy = bcrypt::hash("hunter2", 4).unwrap();
        let Verdict::Valid { upgrade: Some(upgraded) } = verify("hunter2", &legacy) else {
            panic!("a correct password against a bcrypt hash must verify and upgrade");
        };
        assert!(upgraded.starts_with("$argon2id$"));
        assert_eq!(verify("hunter2", &upgraded), Verdict::Valid { upgrade: None });
        assert_eq!(verify("hunter3", &legacy), Verdict::Invalid);
    }

    #[test]
    fn garbage_never_verifies() {
        for stored in ["", "plaintext", "$2b$not-a-hash", "$argon2id$broken"] {
            assert_eq!(verify("anything", stored), Verdict::Invalid, "{stored:?}");
        }
    }
}
