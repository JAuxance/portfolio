//! The media library: one row per file in the uploads directory.

use crate::{domain::Media, media::store::Stored};
use chrono::{DateTime, Utc};
use sqlx::PgPool;
use uuid::Uuid;

struct MediaRow {
    id: Uuid,
    file_name: String,
    kind: String,
    bytes: i64,
    width: Option<i32>,
    height: Option<i32>,
    original_name: Option<String>,
    created_at: DateTime<Utc>,
}

impl From<MediaRow> for Media {
    fn from(row: MediaRow) -> Self {
        Media {
            id: row.id,
            url: format!("/media/{}", row.file_name),
            file_name: row.file_name,
            kind: row.kind,
            bytes: row.bytes,
            width: row.width,
            height: row.height,
            original_name: row.original_name,
            created_at: row.created_at,
        }
    }
}

fn dimension(value: Option<u32>) -> Option<i32> {
    value.and_then(|pixels| i32::try_from(pixels).ok())
}

/// Registers a stored file. Returns `None` when that file is already registered.
pub async fn insert(pool: &PgPool, stored: &Stored, original_name: Option<&str>) -> sqlx::Result<Option<Media>> {
    let row = sqlx::query_as!(
        MediaRow,
        "INSERT INTO app.media (file_name, kind, bytes, width, height, original_name)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (file_name) DO NOTHING
         RETURNING id, file_name, kind, bytes, width, height, original_name, created_at",
        stored.file_name,
        stored.kind.as_str(),
        i64::try_from(stored.bytes).unwrap_or(i64::MAX),
        dimension(stored.width),
        dimension(stored.height),
        original_name,
    )
    .fetch_optional(pool)
    .await?;
    Ok(row.map(Media::from))
}

/// Every file, newest first.
pub async fn list(pool: &PgPool) -> sqlx::Result<Vec<Media>> {
    let rows = sqlx::query_as!(
        MediaRow,
        "SELECT id, file_name, kind, bytes, width, height, original_name, created_at
         FROM app.media ORDER BY created_at DESC, file_name"
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(Media::from).collect())
}

pub async fn find(pool: &PgPool, id: Uuid) -> sqlx::Result<Option<Media>> {
    let row = sqlx::query_as!(
        MediaRow,
        "SELECT id, file_name, kind, bytes, width, height, original_name, created_at FROM app.media WHERE id = $1",
        id
    )
    .fetch_optional(pool)
    .await?;
    Ok(row.map(Media::from))
}

pub async fn delete(pool: &PgPool, id: Uuid) -> sqlx::Result<bool> {
    Ok(sqlx::query!("DELETE FROM app.media WHERE id = $1", id).execute(pool).await?.rows_affected() == 1)
}

/// Slugs of the projects whose hero media is this file (under either of its URLs).
pub async fn projects_using(pool: &PgPool, file_name: &str) -> sqlx::Result<Vec<String>> {
    sqlx::query_scalar!(
        "SELECT slug FROM app.project WHERE hero_media IN ('/media/' || $1, '/uploads/' || $1) ORDER BY slug",
        file_name
    )
    .fetch_all(pool)
    .await
}
