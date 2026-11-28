//! The book and its chapters. The site has one book; the schema does not
//! forbid more, and reads always take the oldest.

use super::{ReorderOutcome, Visibility, same_ids};
use crate::domain::{
    Book, BookInput, BookStatus, Chapter, ChapterStatus, ChapterSummary, Locale, Revision, RevisionSummary,
};
use chrono::{DateTime, Utc};
use sqlx::PgPool;
use uuid::Uuid;

/// Editor revisions kept per chapter. Older ones are pruned on save; the
/// untouched v1 original (`legacy_import`) is never pruned.
const KEPT_REVISIONS: i32 = 50;

// ───────────────────────────── book ─────────────────────────────

struct BookRow {
    id: Uuid,
    slug: String,
    title: String,
    subtitle: Option<String>,
    description: Option<String>,
    language: String,
    status: String,
    target_words: i32,
    published: bool,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl From<BookRow> for Book {
    fn from(row: BookRow) -> Self {
        Book {
            id: row.id,
            slug: row.slug,
            title: row.title,
            subtitle: row.subtitle,
            description: row.description,
            // Both columns have CHECK constraints, so the fallbacks are never reached.
            language: Locale::parse(&row.language).unwrap_or(Locale::Fr),
            status: BookStatus::parse(&row.status).unwrap_or(BookStatus::Writing),
            target_words: row.target_words,
            published: row.published,
            created_at: row.created_at,
            updated_at: row.updated_at,
        }
    }
}

/// The book, or `None` when it is unpublished and only published content was asked for.
pub async fn get(pool: &PgPool, visibility: Visibility) -> sqlx::Result<Option<Book>> {
    let row = sqlx::query_as!(
        BookRow,
        "SELECT id, slug, title, subtitle, description, language, status, target_words, published,
                created_at, updated_at
         FROM app.book WHERE published OR $1 ORDER BY created_at LIMIT 1",
        visibility.include_unpublished()
    )
    .fetch_optional(pool)
    .await?;
    Ok(row.map(Book::from))
}

/// Creates the book, or replaces the existing one's details.
pub async fn save(pool: &PgPool, input: &BookInput) -> sqlx::Result<Book> {
    let mut tx = pool.begin().await?;
    let existing = sqlx::query_scalar!("SELECT id FROM app.book ORDER BY created_at LIMIT 1 FOR UPDATE")
        .fetch_optional(&mut *tx)
        .await?;
    let id = match existing {
        Some(id) => {
            sqlx::query!(
                "UPDATE app.book SET slug = $2, title = $3, subtitle = $4, description = $5, language = $6,
                        status = $7, target_words = $8, published = $9, updated_at = now()
                 WHERE id = $1",
                id,
                input.slug,
                input.title,
                input.subtitle,
                input.description,
                input.language.as_str(),
                input.status.as_str(),
                input.target_words,
                input.published,
            )
            .execute(&mut *tx)
            .await?;
            id
        }
        None => {
            sqlx::query_scalar!(
                "INSERT INTO app.book (slug, title, subtitle, description, language, status, target_words, published)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id",
                input.slug,
                input.title,
                input.subtitle,
                input.description,
                input.language.as_str(),
                input.status.as_str(),
                input.target_words,
                input.published,
            )
            .fetch_one(&mut *tx)
            .await?
        }
    };
    let row = sqlx::query_as!(
        BookRow,
        "SELECT id, slug, title, subtitle, description, language, status, target_words, published,
                created_at, updated_at
         FROM app.book WHERE id = $1",
        id
    )
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(row.into())
}

/// Progress figures shown next to the book.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BookStats {
    pub published_chapters: i64,
    /// Words written across every chapter, drafts included: progress toward the target.
    pub total_words: i64,
}

pub async fn stats(pool: &PgPool, book_id: Uuid) -> sqlx::Result<BookStats> {
    let row = sqlx::query!(
        r#"SELECT count(*) FILTER (WHERE status = 'published') AS "published_chapters!",
                  COALESCE(sum(word_count), 0)::bigint AS "total_words!"
           FROM app.chapter WHERE book_id = $1"#,
        book_id
    )
    .fetch_one(pool)
    .await?;
    Ok(BookStats { published_chapters: row.published_chapters, total_words: row.total_words })
}

// ───────────────────────────── chapters ─────────────────────────────

fn chapter_status(value: &str) -> ChapterStatus {
    // The column has a CHECK constraint, so the fallback is never reached.
    ChapterStatus::parse(value).unwrap_or(ChapterStatus::Draft)
}

/// Chapters of a book in reading order, without their bodies.
pub async fn list_chapters(pool: &PgPool, book_id: Uuid, visibility: Visibility) -> sqlx::Result<Vec<ChapterSummary>> {
    let rows = sqlx::query!(
        "SELECT id, slug, title, summary, status, position, word_count, published_at, version, updated_at
         FROM app.chapter
         WHERE book_id = $1 AND (status = 'published' OR $2)
         ORDER BY position, created_at",
        book_id,
        visibility.include_unpublished()
    )
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|row| ChapterSummary {
            id: row.id,
            slug: row.slug,
            title: row.title,
            summary: row.summary,
            status: chapter_status(&row.status),
            position: row.position,
            word_count: row.word_count,
            published_at: row.published_at,
            version: row.version,
            updated_at: row.updated_at,
        })
        .collect())
}

struct ChapterRow {
    id: Uuid,
    slug: String,
    title: String,
    summary: Option<String>,
    content_html: String,
    status: String,
    position: i32,
    word_count: i32,
    published_at: Option<DateTime<Utc>>,
    version: i32,
    updated_at: DateTime<Utc>,
}

impl From<ChapterRow> for Chapter {
    fn from(row: ChapterRow) -> Self {
        Chapter {
            id: row.id,
            slug: row.slug,
            title: row.title,
            summary: row.summary,
            content_html: row.content_html,
            status: chapter_status(&row.status),
            position: row.position,
            word_count: row.word_count,
            published_at: row.published_at,
            version: row.version,
            updated_at: row.updated_at,
        }
    }
}

pub async fn find_chapter(pool: &PgPool, id: Uuid) -> sqlx::Result<Option<Chapter>> {
    let row = sqlx::query_as!(
        ChapterRow,
        "SELECT id, slug, title, summary, content_html, status, position, word_count, published_at, version, updated_at
         FROM app.chapter WHERE id = $1",
        id
    )
    .fetch_optional(pool)
    .await?;
    Ok(row.map(Chapter::from))
}

/// A published chapter of a book, by slug.
pub async fn find_published_chapter(pool: &PgPool, book_id: Uuid, slug: &str) -> sqlx::Result<Option<Chapter>> {
    let row = sqlx::query_as!(
        ChapterRow,
        "SELECT id, slug, title, summary, content_html, status, position, word_count, published_at, version, updated_at
         FROM app.chapter WHERE book_id = $1 AND slug = $2 AND status = 'published'",
        book_id,
        slug
    )
    .fetch_optional(pool)
    .await?;
    Ok(row.map(Chapter::from))
}

/// Adds an empty draft at the end of the book: "Chapitre N", slug `chapitre-N`,
/// with N bumped until the slug is free.
pub async fn create_chapter(pool: &PgPool, book_id: Uuid) -> sqlx::Result<Uuid> {
    let mut tx = pool.begin().await?;
    // Serialise chapter creation per book so two requests cannot pick the same position or slug.
    sqlx::query!("SELECT id FROM app.book WHERE id = $1 FOR UPDATE", book_id).fetch_one(&mut *tx).await?;
    let position = sqlx::query_scalar!(
        r#"SELECT COALESCE(MAX(position), -1) + 1 AS "next!" FROM app.chapter WHERE book_id = $1"#,
        book_id
    )
    .fetch_one(&mut *tx)
    .await?;
    let taken =
        sqlx::query_scalar!("SELECT slug FROM app.chapter WHERE book_id = $1", book_id).fetch_all(&mut *tx).await?;
    let mut number = position + 1;
    while taken.contains(&format!("chapitre-{number}")) {
        number += 1;
    }
    let id = sqlx::query_scalar!(
        "INSERT INTO app.chapter (book_id, slug, title, position) VALUES ($1, $2, $3, $4) RETURNING id",
        book_id,
        format!("chapitre-{number}"),
        format!("Chapitre {number}"),
        position
    )
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(id)
}

/// A chapter save, already validated and sanitised.
pub struct ChapterChange<'a> {
    pub slug: &'a str,
    pub title: &'a str,
    pub summary: Option<&'a str>,
    pub content_html: &'a str,
    pub word_count: i32,
    pub status: ChapterStatus,
    /// Version the editor started from, when it sent one.
    pub base_version: Option<i32>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum ChapterSave {
    Saved,
    NotFound,
    /// The chapter changed since `base_version`; `current` is its version now.
    VersionConflict {
        current: i32,
    },
    SlugTaken,
}

/// Saves a chapter. A change of title or body bumps `version` and records a
/// revision; publishing stamps `published_at` once, unpublishing clears it.
pub async fn update_chapter(pool: &PgPool, id: Uuid, change: &ChapterChange<'_>) -> sqlx::Result<ChapterSave> {
    let mut tx = pool.begin().await?;
    let Some(current) =
        sqlx::query!("SELECT version, title, content_html, published_at FROM app.chapter WHERE id = $1 FOR UPDATE", id)
            .fetch_optional(&mut *tx)
            .await?
    else {
        return Ok(ChapterSave::NotFound);
    };
    if change.base_version.is_some_and(|base| base != current.version) {
        return Ok(ChapterSave::VersionConflict { current: current.version });
    }

    let text_changed = current.title != change.title || current.content_html != change.content_html;
    let version = if text_changed { current.version + 1 } else { current.version };
    let published_at = match change.status {
        ChapterStatus::Published => Some(current.published_at.unwrap_or_else(Utc::now)),
        _ => None,
    };

    let updated = sqlx::query!(
        "UPDATE app.chapter SET slug = $2, title = $3, summary = $4, content_html = $5, word_count = $6,
                status = $7, published_at = $8, version = $9, updated_at = now()
         WHERE id = $1",
        id,
        change.slug,
        change.title,
        change.summary,
        change.content_html,
        change.word_count,
        change.status.as_str(),
        published_at,
        version,
    )
    .execute(&mut *tx)
    .await;
    if let Err(error) = updated {
        return if super::violated_constraint(&error) == Some("chapter_book_id_slug_key") {
            Ok(ChapterSave::SlugTaken)
        } else {
            Err(error)
        };
    }

    if text_changed {
        sqlx::query!(
            "INSERT INTO app.chapter_revision (chapter_id, version, title, content_html, word_count)
             VALUES ($1, $2, $3, $4, $5)",
            id,
            version,
            change.title,
            change.content_html,
            change.word_count,
        )
        .execute(&mut *tx)
        .await?;
        sqlx::query!(
            "DELETE FROM app.chapter_revision WHERE chapter_id = $1 AND source = 'editor' AND version <= $2",
            id,
            version - KEPT_REVISIONS,
        )
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(ChapterSave::Saved)
}

pub async fn delete_chapter(pool: &PgPool, id: Uuid) -> sqlx::Result<bool> {
    Ok(sqlx::query!("DELETE FROM app.chapter WHERE id = $1", id).execute(pool).await?.rows_affected() == 1)
}

/// Sets the reading order; `ids` must name every chapter of the book exactly once.
pub async fn reorder_chapters(pool: &PgPool, book_id: Uuid, ids: &[Uuid]) -> sqlx::Result<ReorderOutcome> {
    let mut tx = pool.begin().await?;
    let existing = sqlx::query_scalar!("SELECT id FROM app.chapter WHERE book_id = $1 FOR UPDATE", book_id)
        .fetch_all(&mut *tx)
        .await?;
    if !same_ids(ids, &existing) {
        return Ok(ReorderOutcome::Mismatch);
    }
    sqlx::query!(
        "UPDATE app.chapter c SET position = o.ordinal::int - 1
         FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, ordinal) WHERE c.id = o.id",
        ids
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(ReorderOutcome::Done)
}

// ───────────────────────────── revisions ─────────────────────────────

/// Saved versions of a chapter, newest first.
pub async fn list_revisions(pool: &PgPool, chapter_id: Uuid) -> sqlx::Result<Vec<RevisionSummary>> {
    sqlx::query_as!(
        RevisionSummary,
        "SELECT version, title, word_count, source, created_at
         FROM app.chapter_revision WHERE chapter_id = $1 ORDER BY version DESC",
        chapter_id
    )
    .fetch_all(pool)
    .await
}

pub async fn find_revision(pool: &PgPool, chapter_id: Uuid, version: i32) -> sqlx::Result<Option<Revision>> {
    sqlx::query_as!(
        Revision,
        "SELECT version, title, content_html, word_count, source, created_at
         FROM app.chapter_revision WHERE chapter_id = $1 AND version = $2",
        chapter_id,
        version
    )
    .fetch_optional(pool)
    .await
}
