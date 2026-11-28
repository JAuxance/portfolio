use std::net::SocketAddr;

/// How to reach the database. Shared by every subcommand that needs one.
#[derive(Clone, clap::Args)]
pub struct DatabaseArgs {
    /// Postgres connection string of the role that owns the `app` schema.
    #[arg(long, env = "DATABASE_URL", hide_env_values = true)]
    pub database_url: String,
}

/// Configuration of the HTTP server, read from flags or the environment.
///
/// Deliberately not `Debug`: the database URL carries a password.
#[derive(Clone, clap::Args)]
pub struct Config {
    /// Address the HTTP server listens on.
    #[arg(long, env = "API_BIND", default_value = "127.0.0.1:8080")]
    pub bind: SocketAddr,

    #[command(flatten)]
    pub database: DatabaseArgs,

    /// Origins allowed to send state-changing requests: the site's own origin(s), comma separated.
    #[arg(long, env = "API_ALLOWED_ORIGINS", value_delimiter = ',', default_value = "http://localhost:3000")]
    pub allowed_origins: Vec<String>,

    /// Issue the session cookie without `Secure` and the `__Host-` prefix.
    /// Only for local development over plain HTTP.
    #[arg(long, env = "API_INSECURE_COOKIES")]
    pub insecure_cookies: bool,

    /// Lifetime of an admin session, in hours.
    #[arg(long, env = "API_SESSION_HOURS", default_value_t = 168)]
    pub session_hours: i64,

    /// Directory uploaded media is stored in (a persistent volume in production).
    #[arg(long, env = "API_UPLOADS_DIR", default_value = "uploads")]
    pub uploads_dir: std::path::PathBuf,

    /// Largest accepted upload, in megabytes.
    #[arg(long, env = "API_MAX_UPLOAD_MB", default_value_t = 50)]
    pub max_upload_mb: u64,

    /// Read client addresses from `X-Forwarded-For`. Enable only when the API
    /// is reachable solely through a trusted proxy (the web container).
    #[arg(long, env = "API_TRUST_FORWARDED_FOR")]
    pub trust_forwarded_for: bool,
}
