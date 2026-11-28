//! Read-only endpoints behind the public site. Only published content leaves here.

use crate::{
    db::{self, Visibility},
    domain::{
        Book, Chapter, ChapterSummary, Localized, NowItem, Profile, Project, Reference, ResearchTopic,
        TrajectoryStation,
    },
    error::{ApiError, ApiResult, ProblemSchema},
    state::AppState,
};
use axum::{
    Json,
    extract::{Path, State},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};

/// Enough of a neighbouring project to link to it.
#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct ProjectLink {
    pub slug: String,
    pub name: Localized,
}

/// A project page: the project and its neighbours in display order.
#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct ProjectPage {
    pub project: Project,
    pub previous: Option<ProjectLink>,
    pub next: Option<ProjectLink>,
}

/// The book with a table of contents and its progress figures.
#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct BookOverview {
    pub book: Book,
    pub chapters: Vec<ChapterSummary>,
    pub published_chapters: i64,
    /// Words written across every chapter, drafts included.
    pub total_words: i64,
}

/// The book's progress, for the home page.
#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct BookSummary {
    pub book: Book,
    pub published_chapters: i64,
    pub total_words: i64,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct ChapterLink {
    pub slug: String,
    pub title: String,
}

/// A chapter to read, with its neighbours among the published chapters.
#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct ChapterPage {
    pub book: Book,
    pub chapter: Chapter,
    pub previous: Option<ChapterLink>,
    pub next: Option<ChapterLink>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct Research {
    pub topics: Vec<ResearchTopic>,
    pub references: Vec<Reference>,
}

/// Everything the home page shows, in one response.
#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct Site {
    /// `null` until the profile has been filled in.
    pub profile: Option<Profile>,
    pub projects: Vec<Project>,
    pub now: Vec<NowItem>,
    pub research: Research,
    pub trajectory: Vec<TrajectoryStation>,
    /// `null` unless the book is published.
    pub book: Option<BookSummary>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SitemapEntry {
    pub slug: String,
    pub updated_at: DateTime<Utc>,
}

/// Every public page that depends on content.
#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct Sitemap {
    pub projects: Vec<SitemapEntry>,
    pub book: Option<SitemapEntry>,
    pub chapters: Vec<SitemapEntry>,
}

/// Everything the home page shows: profile, projects, "now", research,
/// trajectory and the book's progress.
#[utoipa::path(get, path = "/api/public/site", tag = "public", responses((status = 200, body = Site)))]
pub async fn site(State(state): State<AppState>) -> ApiResult<Json<Site>> {
    let pool = &state.pool;
    let (profile, projects, now, topics, references, trajectory, book) = tokio::try_join!(
        db::profile::get(pool),
        db::projects::list(pool, Visibility::Published),
        db::now::list(pool, Visibility::Published),
        db::research::list_topics(pool, Visibility::Published),
        db::research::list_references(pool, Visibility::Published),
        db::trajectory::list(pool),
        db::book::get(pool, Visibility::Published),
    )?;
    let book = match book {
        Some(book) => {
            let stats = db::book::stats(pool, book.id).await?;
            Some(BookSummary { book, published_chapters: stats.published_chapters, total_words: stats.total_words })
        }
        None => None,
    };
    Ok(Json(Site { profile, projects, now, research: Research { topics, references }, trajectory, book }))
}

/// The site owner's profile.
#[utoipa::path(
    get,
    path = "/api/public/profile",
    tag = "public",
    responses((status = 200, body = Profile), (status = 404, description = "No profile yet", body = ProblemSchema))
)]
pub async fn profile(State(state): State<AppState>) -> ApiResult<Json<Profile>> {
    db::profile::get(&state.pool).await?.map(Json).ok_or(ApiError::NotFound)
}

/// Published projects, in display order.
#[utoipa::path(get, path = "/api/public/projects", tag = "public", responses((status = 200, body = Vec<Project>)))]
pub async fn projects(State(state): State<AppState>) -> ApiResult<Json<Vec<Project>>> {
    Ok(Json(db::projects::list(&state.pool, Visibility::Published).await?))
}

/// One published project with links to the previous and next ones.
#[utoipa::path(
    get,
    path = "/api/public/projects/{slug}",
    tag = "public",
    params(("slug" = String, Path, description = "Project slug")),
    responses((status = 200, body = ProjectPage), (status = 404, body = ProblemSchema))
)]
pub async fn project(State(state): State<AppState>, Path(slug): Path<String>) -> ApiResult<Json<ProjectPage>> {
    let published = db::projects::list(&state.pool, Visibility::Published).await?;
    let index = published.iter().position(|project| project.slug == slug).ok_or(ApiError::NotFound)?;
    let link = |project: &Project| ProjectLink { slug: project.slug.clone(), name: project.name.clone() };
    let previous = index.checked_sub(1).and_then(|i| published.get(i)).map(link);
    let next = published.get(index + 1).map(link);
    let project = published.into_iter().nth(index).expect("index was found in this list");
    Ok(Json(ProjectPage { project, previous, next }))
}

/// The published book with its published chapters.
#[utoipa::path(
    get,
    path = "/api/public/book",
    tag = "public",
    responses((status = 200, body = BookOverview), (status = 404, description = "No published book", body = ProblemSchema))
)]
pub async fn book(State(state): State<AppState>) -> ApiResult<Json<BookOverview>> {
    let book = db::book::get(&state.pool, Visibility::Published).await?.ok_or(ApiError::NotFound)?;
    let chapters = db::book::list_chapters(&state.pool, book.id, Visibility::Published).await?;
    let stats = db::book::stats(&state.pool, book.id).await?;
    Ok(Json(BookOverview {
        book,
        chapters,
        published_chapters: stats.published_chapters,
        total_words: stats.total_words,
    }))
}

/// One published chapter, with links to the previous and next ones.
#[utoipa::path(
    get,
    path = "/api/public/book/chapters/{slug}",
    tag = "public",
    params(("slug" = String, Path, description = "Chapter slug")),
    responses((status = 200, body = ChapterPage), (status = 404, body = ProblemSchema))
)]
pub async fn chapter(State(state): State<AppState>, Path(slug): Path<String>) -> ApiResult<Json<ChapterPage>> {
    let book = db::book::get(&state.pool, Visibility::Published).await?.ok_or(ApiError::NotFound)?;
    let chapter = db::book::find_published_chapter(&state.pool, book.id, &slug).await?.ok_or(ApiError::NotFound)?;
    let published = db::book::list_chapters(&state.pool, book.id, Visibility::Published).await?;
    let index = published.iter().position(|summary| summary.id == chapter.id);
    let link = |summary: &ChapterSummary| ChapterLink { slug: summary.slug.clone(), title: summary.title.clone() };
    let previous = index.and_then(|i| i.checked_sub(1)).and_then(|i| published.get(i)).map(link);
    let next = index.and_then(|i| published.get(i + 1)).map(link);
    Ok(Json(ChapterPage { book, chapter, previous, next }))
}

/// Slugs and modification dates of every content-driven public page.
#[utoipa::path(get, path = "/api/public/sitemap", tag = "public", responses((status = 200, body = Sitemap)))]
pub async fn sitemap(State(state): State<AppState>) -> ApiResult<Json<Sitemap>> {
    let projects = db::projects::list(&state.pool, Visibility::Published)
        .await?
        .into_iter()
        .map(|project| SitemapEntry { slug: project.slug, updated_at: project.updated_at })
        .collect();
    let book = db::book::get(&state.pool, Visibility::Published).await?;
    let chapters = match &book {
        Some(book) => db::book::list_chapters(&state.pool, book.id, Visibility::Published)
            .await?
            .into_iter()
            .map(|chapter| SitemapEntry { slug: chapter.slug, updated_at: chapter.updated_at })
            .collect(),
        None => Vec::new(),
    };
    let book = book.map(|book| SitemapEntry { slug: book.slug, updated_at: book.updated_at });
    Ok(Json(Sitemap { projects, book, chapters }))
}

pub fn router() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(site))
        .routes(routes!(profile))
        .routes(routes!(projects))
        .routes(routes!(project))
        .routes(routes!(book))
        .routes(routes!(chapter))
        .routes(routes!(sitemap))
}
