use crate::{auth::limiter::RateLimiter, config::Config};
use sqlx::PgPool;
use std::{sync::Arc, time::Duration};

/// The part of the configuration request handlers need.
#[derive(Debug, Clone)]
pub struct Settings {
    pub allowed_origins: Vec<String>,
    pub insecure_cookies: bool,
    pub session_ttl: chrono::Duration,
    pub trust_forwarded_for: bool,
}

impl From<&Config> for Settings {
    fn from(config: &Config) -> Self {
        Self {
            allowed_origins: config
                .allowed_origins
                .iter()
                .map(|origin| origin.trim_end_matches('/').to_owned())
                .collect(),
            insecure_cookies: config.insecure_cookies,
            session_ttl: chrono::Duration::hours(config.session_hours.max(1)),
            trust_forwarded_for: config.trust_forwarded_for,
        }
    }
}

impl Settings {
    /// Settings used by the test suite and by commands that never serve requests.
    pub fn local() -> Self {
        Self {
            allowed_origins: vec!["http://localhost:3000".to_owned()],
            insecure_cookies: true,
            session_ttl: chrono::Duration::hours(1),
            trust_forwarded_for: true,
        }
    }
}

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub settings: Arc<Settings>,
    /// Login attempts per client address.
    pub login_limiter: Arc<RateLimiter>,
}

impl AppState {
    pub fn new(pool: PgPool, settings: Settings) -> Self {
        Self {
            pool,
            settings: Arc::new(settings),
            login_limiter: Arc::new(RateLimiter::new(8, Duration::from_secs(600))),
        }
    }
}
