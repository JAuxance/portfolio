use anyhow::Context;
use clap::{Parser, Subcommand};
use portfolio_api::{
    auth::password,
    config::{Config, DatabaseArgs},
    db, http, legacy_import, media,
    state::{AppState, Settings},
};
use std::{io::Read, net::SocketAddr, time::Duration};

#[derive(Parser)]
#[command(name = "api", version, about = "Portfolio API")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Run the HTTP server.
    Serve(Config),
    /// Apply pending database migrations.
    Migrate(DatabaseArgs),
    /// Print the OpenAPI description of the API as JSON.
    Openapi,
    /// Manage the admin account.
    Admin {
        #[command(subcommand)]
        command: AdminCommand,
    },
    /// Manage uploaded media.
    Media {
        #[command(subcommand)]
        command: MediaCommand,
    },
    /// Bring v1's content over.
    Legacy {
        #[command(subcommand)]
        command: LegacyCommand,
    },
}

#[derive(Subcommand)]
enum MediaCommand {
    /// Register files already present in the uploads directory (v1's uploads).
    Ingest {
        #[arg(long, env = "API_UPLOADS_DIR", default_value = "uploads")]
        uploads_dir: std::path::PathBuf,
        #[command(flatten)]
        database: DatabaseArgs,
    },
}

#[derive(Subcommand)]
enum LegacyCommand {
    /// Replace v2's content with v1's (the Prisma tables in `public`).
    Import {
        /// Connection string of a role that can read v1's tables.
        #[arg(long, env = "LEGACY_DATABASE_URL", hide_env_values = true)]
        legacy_database_url: String,
        /// Do everything, report, and write nothing.
        #[arg(long)]
        dry_run: bool,
        #[command(flatten)]
        database: DatabaseArgs,
    },
    /// Forbid any further import. Run it once v2 is live.
    Lock(DatabaseArgs),
}

#[derive(Subcommand)]
enum AdminCommand {
    /// Create the admin account. The password is read from standard input.
    Create {
        #[arg(long)]
        email: String,
        #[command(flatten)]
        database: DatabaseArgs,
    },
    /// Replace the admin's password. The password is read from standard input.
    SetPassword {
        #[arg(long)]
        email: String,
        #[command(flatten)]
        database: DatabaseArgs,
    },
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    // Development convenience; production passes real environment variables.
    let _ = dotenvy::dotenv();
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();

    match Cli::parse().command {
        Command::Serve(config) => serve(config).await,
        Command::Migrate(database) => {
            let pool = db::connect(&database.database_url).await?;
            db::MIGRATOR.run(&pool).await?;
            println!("migrations are up to date");
            Ok(())
        }
        Command::Openapi => {
            // The routes are only inspected, never called: no database needed.
            let state = AppState::new(db::connect_lazy("postgres://unused@localhost/unused")?, Settings::local());
            let (_, api) = http::build(state);
            println!("{}", serde_json::to_string_pretty(&api)?);
            Ok(())
        }
        Command::Admin { command } => admin(command).await,
        Command::Media { command } => match command {
            MediaCommand::Ingest { uploads_dir, database } => {
                let pool = db::connect(&database.database_url).await?;
                let added = media::library::ingest(&pool, &uploads_dir).await?;
                println!("{added} file(s) added to the media library");
                Ok(())
            }
        },
        Command::Legacy { command } => match command {
            LegacyCommand::Import { legacy_database_url, dry_run, database } => {
                let legacy = db::connect(&legacy_database_url).await.context("connecting to the v1 database")?;
                let pool = db::connect(&database.database_url).await?;
                print!("{}", legacy_import::run(&legacy, &pool, dry_run).await?);
                Ok(())
            }
            LegacyCommand::Lock(database) => {
                let pool = db::connect(&database.database_url).await?;
                legacy_import::lock(&pool).await?;
                println!("the legacy import is now locked");
                Ok(())
            }
        },
    }
}

async fn serve(config: Config) -> anyhow::Result<()> {
    let pool = db::connect(&config.database.database_url).await.context("connecting to the database")?;
    let state = AppState::new(pool.clone(), Settings::from(&config));

    // Expired sessions are already refused; this only keeps the table small.
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(3600));
        loop {
            interval.tick().await;
            if let Err(error) = db::auth::delete_expired_sessions(&pool).await {
                tracing::warn!(?error, "could not prune expired sessions");
            }
        }
    });

    let listener = tokio::net::TcpListener::bind(config.bind).await?;
    tracing::info!(address = %config.bind, "listening");
    axum::serve(listener, http::router(state).into_make_service_with_connect_info::<SocketAddr>())
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

/// Reads a password from standard input (so it never appears in the process
/// list or the shell history) and hashes it.
fn read_password_hash() -> anyhow::Result<String> {
    let mut input = String::new();
    std::io::stdin().read_to_string(&mut input)?;
    let chosen = input.trim_end_matches(['\r', '\n']);
    anyhow::ensure!(chosen.chars().count() >= 12, "the password must be at least 12 characters long");
    password::hash(chosen)
}

async fn admin(command: AdminCommand) -> anyhow::Result<()> {
    match command {
        AdminCommand::Create { email, database } => {
            let email = email.trim().to_lowercase();
            let hash = read_password_hash()?;
            let pool = db::connect(&database.database_url).await?;
            db::auth::create_user(&pool, &email, &hash).await.context("creating the admin account")?;
            println!("admin {email} created");
        }
        AdminCommand::SetPassword { email, database } => {
            let email = email.trim().to_lowercase();
            let hash = read_password_hash()?;
            let pool = db::connect(&database.database_url).await?;
            let user = db::auth::find_user_by_email(&pool, &email).await?.context("no admin with this e-mail")?;
            db::auth::set_password_hash(&pool, user.id, &hash).await?;
            println!("password updated for {email}");
        }
    }
    Ok(())
}

/// Resolves on Ctrl-C or SIGTERM so in-flight requests can finish before exit.
async fn shutdown_signal() {
    let interrupt = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut signal) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            signal.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        () = interrupt => {},
        () = terminate => {},
    }
    tracing::info!("shutting down");
}
