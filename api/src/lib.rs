//! Portfolio API — the Rust back end of the v2 site.
//!
//! This crate is a library plus a thin binary (`src/main.rs`) so every module
//! can be unit-tested without starting a server.

pub mod auth;
pub mod config;
pub mod db;
pub mod domain;
pub mod error;
pub mod html;
pub mod http;
pub mod legacy_import;
pub mod media;
pub mod state;
pub mod text;
pub mod validate;
