//! The book studio: the book's details, its chapters and their saved versions.

use crate::{
    db::{
        self, ReorderOutcome, Visibility,
        book::{ChapterChange, ChapterSave},
    },
    domain::{Book, BookInput, Chapter, ChapterInput, Reorder, Revision, RevisionSummary},
    error::{ApiError, ApiJson, ApiResult, FieldError, ProblemSchema},
    html,
    http::public::BookOverview,
    state::AppState,
    text,
    validate::{Validator, optional_text},
};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use utoipa_axum::{router::OpenApiRouter, routes};
use uuid::Uuid;

/// Largest chapter body accepted, in characters (same limit as v1).
const MAX_CONTENT_CHARS: usize = 2_000_000;

fn prepare_book(mut input: BookInput) -> ApiResult<BookInput> {
    input.slug = text::slugify(&input.slug, "mon-livre");
    input.title = input.title.trim().to_owned();
    input.subtitle = optional_text(input.subtitle);
    input.description = optional_text(input.description);

    let mut v = Validator::new();
    v.max_len("slug", &input.slug, 120);
    v.required("title", &input.title, 180);
    if let Some(subtitle) = &input.subtitle {
        v.max_len("subtitle", subtitle, 240);
    }
    if let Some(description) = &input.description {
        v.max_len("description", description, 4000);
    }
    if !(0..=2_000_000).contains(&input.target_words) {
        v.add("targetWords", "out_of_range", "Between 0 and 2,000,000");
    }
    v.finish()?;
    Ok(input)
}

async fn the_book(state: &AppState) -> ApiResult<Book> {
    db::book::get(&state.pool, Visibility::All).await?.ok_or(ApiError::NotFound)
}

/// Applies a validated change and translates the outcome.
async fn save_chapter(state: &AppState, id: Uuid, change: &ChapterChange<'_>) -> ApiResult<Json<Chapter>> {
    match db::book::update_chapter(&state.pool, id, change).await? {
        ChapterSave::Saved => db::book::find_chapter(&state.pool, id).await?.map(Json).ok_or(ApiError::NotFound),
        ChapterSave::NotFound => Err(ApiError::NotFound),
        ChapterSave::VersionConflict { .. } => Err(ApiError::Conflict("version_conflict")),
        ChapterSave::SlugTaken => Err(ApiError::Validation(vec![FieldError::new(
            "slug",
            "taken",
            "Another chapter of this book already uses this slug",
        )])),
    }
}

/// The book with every chapter, drafts included.
#[utoipa::path(
    get,
    path = "/api/admin/book",
    operation_id = "getBook",
    tag = "admin",
    responses((status = 200, body = BookOverview), (status = 404, description = "No book yet", body = ProblemSchema))
)]
pub async fn get(State(state): State<AppState>) -> ApiResult<Json<BookOverview>> {
    let book = the_book(&state).await?;
    let chapters = db::book::list_chapters(&state.pool, book.id, Visibility::All).await?;
    let stats = db::book::stats(&state.pool, book.id).await?;
    Ok(Json(BookOverview {
        book,
        chapters,
        published_chapters: stats.published_chapters,
        total_words: stats.total_words,
    }))
}

/// Create the book, or replace its details.
#[utoipa::path(
    put,
    path = "/api/admin/book",
    operation_id = "saveBook",
    tag = "admin",
    request_body = BookInput,
    responses((status = 200, body = Book), (status = 422, body = ProblemSchema))
)]
pub async fn put(State(state): State<AppState>, ApiJson(input): ApiJson<BookInput>) -> ApiResult<Json<Book>> {
    let input = prepare_book(input)?;
    Ok(Json(db::book::save(&state.pool, &input).await?))
}

/// Add an empty draft chapter at the end of the book.
#[utoipa::path(
    post,
    path = "/api/admin/book/chapters",
    operation_id = "createChapter",
    tag = "admin",
    responses((status = 201, body = Chapter), (status = 404, description = "No book yet", body = ProblemSchema))
)]
pub async fn create_chapter(State(state): State<AppState>) -> ApiResult<(StatusCode, Json<Chapter>)> {
    let book = the_book(&state).await?;
    let id = db::book::create_chapter(&state.pool, book.id).await?;
    let chapter = db::book::find_chapter(&state.pool, id).await?.ok_or(ApiError::NotFound)?;
    Ok((StatusCode::CREATED, Json(chapter)))
}

/// Set the reading order. The body must list every chapter id exactly once.
#[utoipa::path(
    put,
    path = "/api/admin/book/chapters/order",
    operation_id = "reorderChapters",
    tag = "admin",
    request_body = Reorder,
    responses(
        (status = 204, description = "Reordered"),
        (status = 409, description = "`order_mismatch`: the list changed since it was loaded", body = ProblemSchema),
    )
)]
pub async fn reorder_chapters(
    State(state): State<AppState>,
    ApiJson(input): ApiJson<Reorder>,
) -> ApiResult<StatusCode> {
    let book = the_book(&state).await?;
    match db::book::reorder_chapters(&state.pool, book.id, &input.ids).await? {
        ReorderOutcome::Done => Ok(StatusCode::NO_CONTENT),
        ReorderOutcome::Mismatch => Err(ApiError::Conflict("order_mismatch")),
    }
}

#[utoipa::path(
    get,
    path = "/api/admin/book/chapters/{id}",
    operation_id = "getChapter",
    tag = "admin",
    params(("id" = Uuid, Path, description = "Chapter id")),
    responses((status = 200, body = Chapter), (status = 404, body = ProblemSchema))
)]
pub async fn get_chapter(State(state): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<Json<Chapter>> {
    db::book::find_chapter(&state.pool, id).await?.map(Json).ok_or(ApiError::NotFound)
}

/// Save a chapter. The body is sanitised and its words counted; a change of
/// title or body is kept as a new revision.
#[utoipa::path(
    put,
    path = "/api/admin/book/chapters/{id}",
    operation_id = "updateChapter",
    tag = "admin",
    params(("id" = Uuid, Path, description = "Chapter id")),
    request_body = ChapterInput,
    responses(
        (status = 200, body = Chapter),
        (status = 404, body = ProblemSchema),
        (status = 409, description = "`version_conflict`: the chapter changed since it was loaded", body = ProblemSchema),
        (status = 422, body = ProblemSchema),
    )
)]
pub async fn update_chapter(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    ApiJson(input): ApiJson<ChapterInput>,
) -> ApiResult<Json<Chapter>> {
    let current = db::book::find_chapter(&state.pool, id).await?.ok_or(ApiError::NotFound)?;
    let slug = text::slugify(&input.slug, &format!("chapitre-{}", current.position + 1));
    let title = input.title.trim().to_owned();
    let summary = optional_text(input.summary);

    let mut v = Validator::new();
    v.max_len("slug", &slug, 140);
    v.required("title", &title, 220);
    if let Some(summary) = &summary {
        v.max_len("summary", summary, 1200);
    }
    v.max_len("contentHtml", &input.content_html, MAX_CONTENT_CHARS);
    v.finish()?;

    let content_html = html::sanitise_chapter(&input.content_html);
    let word_count = i32::try_from(text::count_words(&content_html)).unwrap_or(i32::MAX);
    let change = ChapterChange {
        slug: &slug,
        title: &title,
        summary: summary.as_deref(),
        content_html: &content_html,
        word_count,
        status: input.status,
        base_version: input.base_version,
    };
    save_chapter(&state, id, &change).await
}

#[utoipa::path(
    delete,
    path = "/api/admin/book/chapters/{id}",
    operation_id = "deleteChapter",
    tag = "admin",
    params(("id" = Uuid, Path, description = "Chapter id")),
    responses((status = 204, description = "Deleted, with its revisions"), (status = 404, body = ProblemSchema))
)]
pub async fn delete_chapter(State(state): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<StatusCode> {
    if db::book::delete_chapter(&state.pool, id).await? { Ok(StatusCode::NO_CONTENT) } else { Err(ApiError::NotFound) }
}

/// Saved versions of a chapter, newest first, without their bodies.
#[utoipa::path(
    get,
    path = "/api/admin/book/chapters/{id}/revisions",
    operation_id = "listChapterRevisions",
    tag = "admin",
    params(("id" = Uuid, Path, description = "Chapter id")),
    responses((status = 200, body = Vec<RevisionSummary>), (status = 404, body = ProblemSchema))
)]
pub async fn list_revisions(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Vec<RevisionSummary>>> {
    db::book::find_chapter(&state.pool, id).await?.ok_or(ApiError::NotFound)?;
    Ok(Json(db::book::list_revisions(&state.pool, id).await?))
}

#[utoipa::path(
    get,
    path = "/api/admin/book/chapters/{id}/revisions/{version}",
    operation_id = "getChapterRevision",
    tag = "admin",
    params(("id" = Uuid, Path, description = "Chapter id"), ("version" = i32, Path, description = "Revision number")),
    responses((status = 200, body = Revision), (status = 404, body = ProblemSchema))
)]
pub async fn get_revision(
    State(state): State<AppState>,
    Path((id, version)): Path<(Uuid, i32)>,
) -> ApiResult<Json<Revision>> {
    db::book::find_revision(&state.pool, id, version).await?.map(Json).ok_or(ApiError::NotFound)
}

/// Bring a saved version back. Nothing is overwritten: the restored text
/// becomes a new revision on top of the current one.
#[utoipa::path(
    post,
    path = "/api/admin/book/chapters/{id}/revisions/{version}/restore",
    operation_id = "restoreChapterRevision",
    tag = "admin",
    params(("id" = Uuid, Path, description = "Chapter id"), ("version" = i32, Path, description = "Revision number")),
    responses((status = 200, body = Chapter), (status = 404, body = ProblemSchema))
)]
pub async fn restore_revision(
    State(state): State<AppState>,
    Path((id, version)): Path<(Uuid, i32)>,
) -> ApiResult<Json<Chapter>> {
    let current = db::book::find_chapter(&state.pool, id).await?.ok_or(ApiError::NotFound)?;
    let revision = db::book::find_revision(&state.pool, id, version).await?.ok_or(ApiError::NotFound)?;
    // An imported v1 original is stored untouched; it is sanitised on the way back in.
    let content_html = html::sanitise_chapter(&revision.content_html);
    let word_count = i32::try_from(text::count_words(&content_html)).unwrap_or(i32::MAX);
    let change = ChapterChange {
        slug: &current.slug,
        title: &revision.title,
        summary: current.summary.as_deref(),
        content_html: &content_html,
        word_count,
        status: current.status,
        base_version: None,
    };
    save_chapter(&state, id, &change).await
}

pub fn router() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(get, put))
        .routes(routes!(create_chapter))
        .routes(routes!(reorder_chapters))
        .routes(routes!(get_chapter, update_chapter, delete_chapter))
        .routes(routes!(list_revisions))
        .routes(routes!(get_revision))
        .routes(routes!(restore_revision))
}
