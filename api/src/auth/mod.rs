//! Authentication building blocks: password hashing, TOTP and opaque tokens.
//! Everything here is pure (no database, no HTTP) so it can be tested in isolation.

pub mod password;
pub mod token;
pub mod totp;
