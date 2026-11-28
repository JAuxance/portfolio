//! Database access. All SQL lives under this module, and every query is
//! checked against the real schema at compile time (`sqlx::query!`).
//!
//! Tables are always schema-qualified (`app.project`): the API never relies on
//! `search_path`, and never touches `public`, where v1's tables live.

pub mod auth;
pub mod book;
pub mod media;
pub mod now;
pub mod profile;
pub mod projects;
pub mod research;
pub mod trajectory;

use sqlx::{PgPool, migrate::Migrator, postgres::PgPoolOptions};
use std::time::Duration;

/// Migrations embedded at compile time; `api migrate` applies them.
pub static MIGRATOR: Migrator = sqlx::migrate!("./migrations");

pub async fn connect(database_url: &str) -> anyhow::Result<PgPool> {
    let pool =
        PgPoolOptions::new().max_connections(10).acquire_timeout(Duration::from_secs(5)).connect(database_url).await?;
    Ok(pool)
}

/// A pool that only connects on first use. For commands that never query.
pub fn connect_lazy(database_url: &str) -> anyhow::Result<PgPool> {
    Ok(PgPoolOptions::new().connect_lazy(database_url)?)
}

/// Name of the constraint a database error violated, if that is what it is.
pub fn violated_constraint(error: &sqlx::Error) -> Option<&str> {
    error.as_database_error().and_then(|e| e.constraint())
}

/// Which rows a read may return.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Visibility {
    /// Only published rows: what visitors see.
    Published,
    /// Everything: what the admin sees.
    All,
}

impl Visibility {
    pub(crate) fn include_unpublished(self) -> bool {
        self == Visibility::All
    }
}

/// Outcome of replacing the order of a collection.
#[derive(Debug, PartialEq, Eq)]
pub enum ReorderOutcome {
    Done,
    /// The submitted ids are not exactly the ids of the collection.
    Mismatch,
}

/// Whether `ids` is exactly the set `existing`, each id once.
pub(crate) fn same_ids(ids: &[uuid::Uuid], existing: &[uuid::Uuid]) -> bool {
    use std::collections::HashSet;
    let submitted: HashSet<_> = ids.iter().collect();
    submitted.len() == ids.len() && ids.len() == existing.len() && existing.iter().all(|id| submitted.contains(id))
}
