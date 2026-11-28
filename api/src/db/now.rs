//! "Now" items: what the owner is doing at the moment.

use super::{ReorderOutcome, Visibility, same_ids};
use crate::domain::{Localized, NowItem, NowItemInput};
use chrono::{DateTime, Utc};
use sqlx::PgPool;
use uuid::Uuid;

struct NowRow {
    id: Uuid,
    label: String,
    title_en: String,
    title_fr: String,
    body_en: String,
    body_fr: String,
    stack: String,
    position: i32,
    published: bool,
    updated_at: DateTime<Utc>,
}

impl From<NowRow> for NowItem {
    fn from(row: NowRow) -> Self {
        NowItem {
            id: row.id,
            label: row.label,
            title: Localized::new(row.title_en, row.title_fr),
            body: Localized::new(row.body_en, row.body_fr),
            stack: row.stack,
            position: row.position,
            published: row.published,
            updated_at: row.updated_at,
        }
    }
}

pub async fn list(pool: &PgPool, visibility: Visibility) -> sqlx::Result<Vec<NowItem>> {
    let rows = sqlx::query_as!(
        NowRow,
        "SELECT id, label, title_en, title_fr, body_en, body_fr, stack, position, published, updated_at
         FROM app.now_item WHERE published OR $1 ORDER BY position, updated_at",
        visibility.include_unpublished()
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(NowItem::from).collect())
}

pub async fn find_by_id(pool: &PgPool, id: Uuid) -> sqlx::Result<Option<NowItem>> {
    let row = sqlx::query_as!(
        NowRow,
        "SELECT id, label, title_en, title_fr, body_en, body_fr, stack, position, published, updated_at
         FROM app.now_item WHERE id = $1",
        id
    )
    .fetch_optional(pool)
    .await?;
    Ok(row.map(NowItem::from))
}

/// Appends an item and returns its id.
pub async fn create(pool: &PgPool, input: &NowItemInput) -> sqlx::Result<Uuid> {
    sqlx::query_scalar!(
        "INSERT INTO app.now_item (label, title_en, title_fr, body_en, body_fr, stack, published, position)
         VALUES ($1, $2, $3, $4, $5, $6, $7, (SELECT COALESCE(MAX(position), -1) + 1 FROM app.now_item))
         RETURNING id",
        input.label,
        input.title.en,
        input.title.fr,
        input.body.en,
        input.body.fr,
        input.stack,
        input.published,
    )
    .fetch_one(pool)
    .await
}

/// Returns `false` when the item does not exist.
pub async fn update(pool: &PgPool, id: Uuid, input: &NowItemInput) -> sqlx::Result<bool> {
    let result = sqlx::query!(
        "UPDATE app.now_item SET label = $2, title_en = $3, title_fr = $4, body_en = $5, body_fr = $6,
                stack = $7, published = $8, updated_at = now()
         WHERE id = $1",
        id,
        input.label,
        input.title.en,
        input.title.fr,
        input.body.en,
        input.body.fr,
        input.stack,
        input.published,
    )
    .execute(pool)
    .await?;
    Ok(result.rows_affected() == 1)
}

pub async fn delete(pool: &PgPool, id: Uuid) -> sqlx::Result<bool> {
    Ok(sqlx::query!("DELETE FROM app.now_item WHERE id = $1", id).execute(pool).await?.rows_affected() == 1)
}

pub async fn reorder(pool: &PgPool, ids: &[Uuid]) -> sqlx::Result<ReorderOutcome> {
    let mut tx = pool.begin().await?;
    let existing = sqlx::query_scalar!("SELECT id FROM app.now_item FOR UPDATE").fetch_all(&mut *tx).await?;
    if !same_ids(ids, &existing) {
        return Ok(ReorderOutcome::Mismatch);
    }
    sqlx::query!(
        "UPDATE app.now_item t SET position = o.ordinal::int - 1
         FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, ordinal) WHERE t.id = o.id",
        ids
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(ReorderOutcome::Done)
}
