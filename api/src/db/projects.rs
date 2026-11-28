//! Projects ("work").

use super::{ReorderOutcome, same_ids};
use crate::domain::{
    ArchitectureLayer, Decision, Lesson, Localized, OptLocalized, Project, ProjectInput, ProjectStatus,
};
use chrono::{DateTime, Utc};
use sqlx::{PgPool, types::Json};
use uuid::Uuid;

struct ProjectRow {
    id: Uuid,
    slug: String,
    name_en: String,
    name_fr: String,
    tagline_en: String,
    tagline_fr: String,
    status: String,
    stack: Vec<String>,
    live_url: Option<String>,
    repo_url: Option<String>,
    featured: bool,
    position: i32,
    published: bool,
    context: Json<Vec<Localized>>,
    architecture: Json<Vec<ArchitectureLayer>>,
    decisions: Json<Vec<Decision>>,
    lessons: Json<Vec<Lesson>>,
    hero_media: Option<String>,
    timeline_en: Option<String>,
    timeline_fr: Option<String>,
    role_en: Option<String>,
    role_fr: Option<String>,
    team_en: Option<String>,
    team_fr: Option<String>,
    context_label_en: Option<String>,
    context_label_fr: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl From<ProjectRow> for Project {
    fn from(row: ProjectRow) -> Self {
        Project {
            id: row.id,
            slug: row.slug,
            name: Localized::new(row.name_en, row.name_fr),
            tagline: Localized::new(row.tagline_en, row.tagline_fr),
            // The column has a CHECK constraint, so the fallback is never reached.
            status: ProjectStatus::parse(&row.status).unwrap_or(ProjectStatus::Building),
            stack: row.stack,
            live_url: row.live_url,
            repo_url: row.repo_url,
            featured: row.featured,
            position: row.position,
            published: row.published,
            context: row.context.0,
            architecture: row.architecture.0,
            decisions: row.decisions.0,
            lessons: row.lessons.0,
            hero_media: row.hero_media,
            timeline: OptLocalized::new(row.timeline_en, row.timeline_fr),
            role: OptLocalized::new(row.role_en, row.role_fr),
            team: OptLocalized::new(row.team_en, row.team_fr),
            context_label: OptLocalized::new(row.context_label_en, row.context_label_fr),
            created_at: row.created_at,
            updated_at: row.updated_at,
        }
    }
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
    fn include_unpublished(self) -> bool {
        self == Visibility::All
    }
}

/// Projects in display order.
pub async fn list(pool: &PgPool, visibility: Visibility) -> sqlx::Result<Vec<Project>> {
    let rows = sqlx::query_as!(
        ProjectRow,
        r#"SELECT id, slug, name_en, name_fr, tagline_en, tagline_fr, status, stack, live_url, repo_url,
                  featured, position, published,
                  context AS "context: Json<Vec<Localized>>",
                  architecture AS "architecture: Json<Vec<ArchitectureLayer>>",
                  decisions AS "decisions: Json<Vec<Decision>>",
                  lessons AS "lessons: Json<Vec<Lesson>>",
                  hero_media, timeline_en, timeline_fr, role_en, role_fr, team_en, team_fr,
                  context_label_en, context_label_fr, created_at, updated_at
           FROM app.project
           WHERE published OR $1
           ORDER BY position, created_at"#,
        visibility.include_unpublished()
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(Project::from).collect())
}

pub async fn find_by_id(pool: &PgPool, id: Uuid) -> sqlx::Result<Option<Project>> {
    let row = sqlx::query_as!(
        ProjectRow,
        r#"SELECT id, slug, name_en, name_fr, tagline_en, tagline_fr, status, stack, live_url, repo_url,
                  featured, position, published,
                  context AS "context: Json<Vec<Localized>>",
                  architecture AS "architecture: Json<Vec<ArchitectureLayer>>",
                  decisions AS "decisions: Json<Vec<Decision>>",
                  lessons AS "lessons: Json<Vec<Lesson>>",
                  hero_media, timeline_en, timeline_fr, role_en, role_fr, team_en, team_fr,
                  context_label_en, context_label_fr, created_at, updated_at
           FROM app.project WHERE id = $1"#,
        id
    )
    .fetch_optional(pool)
    .await?;
    Ok(row.map(Project::from))
}

pub async fn find_by_slug(pool: &PgPool, slug: &str, visibility: Visibility) -> sqlx::Result<Option<Project>> {
    let row = sqlx::query_as!(
        ProjectRow,
        r#"SELECT id, slug, name_en, name_fr, tagline_en, tagline_fr, status, stack, live_url, repo_url,
                  featured, position, published,
                  context AS "context: Json<Vec<Localized>>",
                  architecture AS "architecture: Json<Vec<ArchitectureLayer>>",
                  decisions AS "decisions: Json<Vec<Decision>>",
                  lessons AS "lessons: Json<Vec<Lesson>>",
                  hero_media, timeline_en, timeline_fr, role_en, role_fr, team_en, team_fr,
                  context_label_en, context_label_fr, created_at, updated_at
           FROM app.project WHERE slug = $1 AND (published OR $2)"#,
        slug,
        visibility.include_unpublished()
    )
    .fetch_optional(pool)
    .await?;
    Ok(row.map(Project::from))
}

/// Inserts a project at the end of the list and returns its id.
pub async fn create(pool: &PgPool, input: &ProjectInput) -> sqlx::Result<Uuid> {
    let mut tx = pool.begin().await?;
    if input.featured {
        sqlx::query!("UPDATE app.project SET featured = false WHERE featured").execute(&mut *tx).await?;
    }
    let id = sqlx::query_scalar!(
        "INSERT INTO app.project
            (slug, name_en, name_fr, tagline_en, tagline_fr, status, stack, live_url, repo_url, featured,
             position, published, context, architecture, decisions, lessons, hero_media,
             timeline_en, timeline_fr, role_en, role_fr, team_en, team_fr, context_label_en, context_label_fr)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
                 (SELECT COALESCE(MAX(position), -1) + 1 FROM app.project),
                 $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)
         RETURNING id",
        input.slug,
        input.name.en,
        input.name.fr,
        input.tagline.en,
        input.tagline.fr,
        input.status.as_str(),
        &input.stack,
        input.live_url,
        input.repo_url,
        input.featured,
        input.published,
        Json(&input.context) as _,
        Json(&input.architecture) as _,
        Json(&input.decisions) as _,
        Json(&input.lessons) as _,
        input.hero_media,
        input.timeline.en,
        input.timeline.fr,
        input.role.en,
        input.role.fr,
        input.team.en,
        input.team.fr,
        input.context_label.en,
        input.context_label.fr,
    )
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(id)
}

/// Replaces a project's content. Returns `false` when it does not exist.
pub async fn update(pool: &PgPool, id: Uuid, input: &ProjectInput) -> sqlx::Result<bool> {
    let mut tx = pool.begin().await?;
    if input.featured {
        // Only one project may be featured: the new one takes the spot.
        sqlx::query!("UPDATE app.project SET featured = false WHERE featured AND id <> $1", id)
            .execute(&mut *tx)
            .await?;
    }
    let result = sqlx::query!(
        "UPDATE app.project SET
            slug = $2, name_en = $3, name_fr = $4, tagline_en = $5, tagline_fr = $6, status = $7, stack = $8,
            live_url = $9, repo_url = $10, featured = $11, published = $12, context = $13, architecture = $14,
            decisions = $15, lessons = $16, hero_media = $17, timeline_en = $18, timeline_fr = $19,
            role_en = $20, role_fr = $21, team_en = $22, team_fr = $23, context_label_en = $24,
            context_label_fr = $25, updated_at = now()
         WHERE id = $1",
        id,
        input.slug,
        input.name.en,
        input.name.fr,
        input.tagline.en,
        input.tagline.fr,
        input.status.as_str(),
        &input.stack,
        input.live_url,
        input.repo_url,
        input.featured,
        input.published,
        Json(&input.context) as _,
        Json(&input.architecture) as _,
        Json(&input.decisions) as _,
        Json(&input.lessons) as _,
        input.hero_media,
        input.timeline.en,
        input.timeline.fr,
        input.role.en,
        input.role.fr,
        input.team.en,
        input.team.fr,
        input.context_label.en,
        input.context_label.fr,
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(result.rows_affected() == 1)
}

/// Returns `false` when the project does not exist.
pub async fn delete(pool: &PgPool, id: Uuid) -> sqlx::Result<bool> {
    Ok(sqlx::query!("DELETE FROM app.project WHERE id = $1", id).execute(pool).await?.rows_affected() == 1)
}

/// Sets the display order to that of `ids`, which must name every project exactly once.
pub async fn reorder(pool: &PgPool, ids: &[Uuid]) -> sqlx::Result<ReorderOutcome> {
    let mut tx = pool.begin().await?;
    let existing = sqlx::query_scalar!("SELECT id FROM app.project FOR UPDATE").fetch_all(&mut *tx).await?;
    if !same_ids(ids, &existing) {
        return Ok(ReorderOutcome::Mismatch);
    }
    sqlx::query!(
        "UPDATE app.project p SET position = o.ordinal::int - 1
         FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, ordinal)
         WHERE p.id = o.id",
        ids
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(ReorderOutcome::Done)
}
