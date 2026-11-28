//! Research interests: topics, and the references that go with them.

use super::{ReorderOutcome, Visibility, same_ids};
use crate::domain::{Localized, Reference, ReferenceInput, ResearchTopic, ResearchTopicInput};
use chrono::{DateTime, Utc};
use sqlx::PgPool;
use uuid::Uuid;

// ───────────────────────────── topics ─────────────────────────────

struct TopicRow {
    id: Uuid,
    number: String,
    title_en: String,
    title_fr: String,
    body_en: String,
    body_fr: String,
    position: i32,
    published: bool,
    updated_at: DateTime<Utc>,
}

impl From<TopicRow> for ResearchTopic {
    fn from(row: TopicRow) -> Self {
        ResearchTopic {
            id: row.id,
            number: row.number,
            title: Localized::new(row.title_en, row.title_fr),
            body: Localized::new(row.body_en, row.body_fr),
            position: row.position,
            published: row.published,
            updated_at: row.updated_at,
        }
    }
}

pub async fn list_topics(pool: &PgPool, visibility: Visibility) -> sqlx::Result<Vec<ResearchTopic>> {
    let rows = sqlx::query_as!(
        TopicRow,
        "SELECT id, number, title_en, title_fr, body_en, body_fr, position, published, updated_at
         FROM app.research_topic WHERE published OR $1 ORDER BY position, updated_at",
        visibility.include_unpublished()
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(ResearchTopic::from).collect())
}

pub async fn find_topic(pool: &PgPool, id: Uuid) -> sqlx::Result<Option<ResearchTopic>> {
    let row = sqlx::query_as!(
        TopicRow,
        "SELECT id, number, title_en, title_fr, body_en, body_fr, position, published, updated_at
         FROM app.research_topic WHERE id = $1",
        id
    )
    .fetch_optional(pool)
    .await?;
    Ok(row.map(ResearchTopic::from))
}

pub async fn create_topic(pool: &PgPool, input: &ResearchTopicInput) -> sqlx::Result<Uuid> {
    sqlx::query_scalar!(
        "INSERT INTO app.research_topic (number, title_en, title_fr, body_en, body_fr, published, position)
         VALUES ($1, $2, $3, $4, $5, $6, (SELECT COALESCE(MAX(position), -1) + 1 FROM app.research_topic))
         RETURNING id",
        input.number,
        input.title.en,
        input.title.fr,
        input.body.en,
        input.body.fr,
        input.published,
    )
    .fetch_one(pool)
    .await
}

pub async fn update_topic(pool: &PgPool, id: Uuid, input: &ResearchTopicInput) -> sqlx::Result<bool> {
    let result = sqlx::query!(
        "UPDATE app.research_topic SET number = $2, title_en = $3, title_fr = $4, body_en = $5, body_fr = $6,
                published = $7, updated_at = now()
         WHERE id = $1",
        id,
        input.number,
        input.title.en,
        input.title.fr,
        input.body.en,
        input.body.fr,
        input.published,
    )
    .execute(pool)
    .await?;
    Ok(result.rows_affected() == 1)
}

pub async fn delete_topic(pool: &PgPool, id: Uuid) -> sqlx::Result<bool> {
    Ok(sqlx::query!("DELETE FROM app.research_topic WHERE id = $1", id).execute(pool).await?.rows_affected() == 1)
}

pub async fn reorder_topics(pool: &PgPool, ids: &[Uuid]) -> sqlx::Result<ReorderOutcome> {
    let mut tx = pool.begin().await?;
    let existing = sqlx::query_scalar!("SELECT id FROM app.research_topic FOR UPDATE").fetch_all(&mut *tx).await?;
    if !same_ids(ids, &existing) {
        return Ok(ReorderOutcome::Mismatch);
    }
    sqlx::query!(
        "UPDATE app.research_topic t SET position = o.ordinal::int - 1
         FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, ordinal) WHERE t.id = o.id",
        ids
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(ReorderOutcome::Done)
}

// ───────────────────────────── references ─────────────────────────────

pub async fn list_references(pool: &PgPool, visibility: Visibility) -> sqlx::Result<Vec<Reference>> {
    sqlx::query_as!(
        Reference,
        "SELECT id, citation, position, published, updated_at
         FROM app.reference WHERE published OR $1 ORDER BY position, updated_at",
        visibility.include_unpublished()
    )
    .fetch_all(pool)
    .await
}

pub async fn find_reference(pool: &PgPool, id: Uuid) -> sqlx::Result<Option<Reference>> {
    sqlx::query_as!(
        Reference,
        "SELECT id, citation, position, published, updated_at FROM app.reference WHERE id = $1",
        id
    )
    .fetch_optional(pool)
    .await
}

pub async fn create_reference(pool: &PgPool, input: &ReferenceInput) -> sqlx::Result<Uuid> {
    sqlx::query_scalar!(
        "INSERT INTO app.reference (citation, published, position)
         VALUES ($1, $2, (SELECT COALESCE(MAX(position), -1) + 1 FROM app.reference))
         RETURNING id",
        input.citation,
        input.published,
    )
    .fetch_one(pool)
    .await
}

pub async fn update_reference(pool: &PgPool, id: Uuid, input: &ReferenceInput) -> sqlx::Result<bool> {
    let result = sqlx::query!(
        "UPDATE app.reference SET citation = $2, published = $3, updated_at = now() WHERE id = $1",
        id,
        input.citation,
        input.published,
    )
    .execute(pool)
    .await?;
    Ok(result.rows_affected() == 1)
}

pub async fn delete_reference(pool: &PgPool, id: Uuid) -> sqlx::Result<bool> {
    Ok(sqlx::query!("DELETE FROM app.reference WHERE id = $1", id).execute(pool).await?.rows_affected() == 1)
}

pub async fn reorder_references(pool: &PgPool, ids: &[Uuid]) -> sqlx::Result<ReorderOutcome> {
    let mut tx = pool.begin().await?;
    let existing = sqlx::query_scalar!("SELECT id FROM app.reference FOR UPDATE").fetch_all(&mut *tx).await?;
    if !same_ids(ids, &existing) {
        return Ok(ReorderOutcome::Mismatch);
    }
    sqlx::query!(
        "UPDATE app.reference t SET position = o.ordinal::int - 1
         FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, ordinal) WHERE t.id = o.id",
        ids
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(ReorderOutcome::Done)
}
