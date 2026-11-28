use crate::{
    db::{self, ReorderOutcome, projects::Visibility},
    domain::{Project, ProjectInput, Reorder},
    error::{ApiError, ApiJson, ApiResult, FieldError, ProblemSchema},
    state::AppState,
    validate::{LONG, SHORT, Validator, normalise_url, optional_text},
};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use utoipa_axum::{router::OpenApiRouter, routes};
use uuid::Uuid;

/// Normalises and validates a project before it is written.
fn prepare(mut input: ProjectInput) -> ApiResult<ProjectInput> {
    input.slug = input.slug.trim().to_owned();
    input.stack = input.stack.into_iter().map(|item| item.trim().to_owned()).filter(|item| !item.is_empty()).collect();
    input.live_url = normalise_url(input.live_url);
    input.repo_url = normalise_url(input.repo_url);
    input.hero_media = optional_text(input.hero_media);
    input.timeline = input.timeline.normalised();
    input.role = input.role.normalised();
    input.team = input.team.normalised();
    input.context_label = input.context_label.normalised();

    let mut v = Validator::new();
    v.slug("slug", &input.slug);
    v.localized("name", &input.name, SHORT);
    v.localized("tagline", &input.tagline, 1000);
    v.url("liveUrl", &input.live_url);
    v.url("repoUrl", &input.repo_url);
    if input.stack.len() > 30 {
        v.add("stack", "too_many", "At most 30 entries");
    }
    for (i, item) in input.stack.iter().enumerate() {
        v.max_len(&format!("stack.{i}"), item, 60);
    }
    for (i, paragraph) in input.context.iter().enumerate() {
        v.localized(&format!("context.{i}"), paragraph, LONG);
    }
    for (i, layer) in input.architecture.iter().enumerate() {
        v.required(&format!("architecture.{i}.layer"), &layer.layer, SHORT);
        v.required(&format!("architecture.{i}.primary"), &layer.primary, SHORT);
        v.localized(&format!("architecture.{i}.notes"), &layer.notes, LONG);
    }
    for (i, decision) in input.decisions.iter().enumerate() {
        v.required(&format!("decisions.{i}.n"), &decision.n, 10);
        v.localized(&format!("decisions.{i}.title"), &decision.title, SHORT);
        v.localized(&format!("decisions.{i}.body"), &decision.body, LONG);
    }
    for (i, lesson) in input.lessons.iter().enumerate() {
        v.required(&format!("lessons.{i}.label"), &lesson.label, 40);
        v.localized(&format!("lessons.{i}.text"), &lesson.text, LONG);
    }
    if let Some(media) = &input.hero_media {
        v.max_len("heroMedia", media, 500);
    }
    v.opt_localized("timeline", &input.timeline, SHORT);
    v.opt_localized("role", &input.role, SHORT);
    v.opt_localized("team", &input.team, SHORT);
    v.opt_localized("contextLabel", &input.context_label, SHORT);
    v.finish()?;
    Ok(input)
}

/// A slug already taken is the author's mistake, not a server error.
fn explain(error: sqlx::Error) -> ApiError {
    if db::violated_constraint(&error) == Some("project_slug_key") {
        ApiError::Validation(vec![FieldError::new("slug", "taken", "Another project already uses this slug")])
    } else {
        error.into()
    }
}

/// Every project, published or not, in display order.
#[utoipa::path(
    get,
    path = "/api/admin/projects",
    operation_id = "listProjects",
    tag = "admin",
    responses((status = 200, body = Vec<Project>))
)]
pub async fn list(State(state): State<AppState>) -> ApiResult<Json<Vec<Project>>> {
    Ok(Json(db::projects::list(&state.pool, Visibility::All).await?))
}

/// Create a project; it is added at the end of the list.
#[utoipa::path(
    post,
    path = "/api/admin/projects",
    operation_id = "createProject",
    tag = "admin",
    request_body = ProjectInput,
    responses((status = 201, body = Project), (status = 422, body = ProblemSchema))
)]
pub async fn create(
    State(state): State<AppState>,
    ApiJson(input): ApiJson<ProjectInput>,
) -> ApiResult<(StatusCode, Json<Project>)> {
    let input = prepare(input)?;
    let id = db::projects::create(&state.pool, &input).await.map_err(explain)?;
    let project = db::projects::find_by_id(&state.pool, id).await?.ok_or(ApiError::NotFound)?;
    Ok((StatusCode::CREATED, Json(project)))
}

#[utoipa::path(
    get,
    path = "/api/admin/projects/{id}",
    operation_id = "getProject",
    tag = "admin",
    params(("id" = Uuid, Path, description = "Project id")),
    responses((status = 200, body = Project), (status = 404, body = ProblemSchema))
)]
pub async fn get(State(state): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<Json<Project>> {
    db::projects::find_by_id(&state.pool, id).await?.map(Json).ok_or(ApiError::NotFound)
}

/// Replace a project. Featuring it un-features the previous one.
#[utoipa::path(
    put,
    path = "/api/admin/projects/{id}",
    operation_id = "updateProject",
    tag = "admin",
    params(("id" = Uuid, Path, description = "Project id")),
    request_body = ProjectInput,
    responses((status = 200, body = Project), (status = 404, body = ProblemSchema), (status = 422, body = ProblemSchema))
)]
pub async fn update(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    ApiJson(input): ApiJson<ProjectInput>,
) -> ApiResult<Json<Project>> {
    let input = prepare(input)?;
    if !db::projects::update(&state.pool, id, &input).await.map_err(explain)? {
        return Err(ApiError::NotFound);
    }
    db::projects::find_by_id(&state.pool, id).await?.map(Json).ok_or(ApiError::NotFound)
}

#[utoipa::path(
    delete,
    path = "/api/admin/projects/{id}",
    operation_id = "deleteProject",
    tag = "admin",
    params(("id" = Uuid, Path, description = "Project id")),
    responses((status = 204, description = "Deleted"), (status = 404, body = ProblemSchema))
)]
pub async fn delete(State(state): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<StatusCode> {
    if db::projects::delete(&state.pool, id).await? { Ok(StatusCode::NO_CONTENT) } else { Err(ApiError::NotFound) }
}

/// Set the display order. The body must list every project id exactly once.
#[utoipa::path(
    put,
    path = "/api/admin/projects/order",
    operation_id = "reorderProjects",
    tag = "admin",
    request_body = Reorder,
    responses(
        (status = 204, description = "Reordered"),
        (status = 409, description = "`order_mismatch`: the list changed since it was loaded", body = ProblemSchema),
    )
)]
pub async fn reorder(State(state): State<AppState>, ApiJson(input): ApiJson<Reorder>) -> ApiResult<StatusCode> {
    match db::projects::reorder(&state.pool, &input.ids).await? {
        ReorderOutcome::Done => Ok(StatusCode::NO_CONTENT),
        ReorderOutcome::Mismatch => Err(ApiError::Conflict("order_mismatch")),
    }
}

pub fn router() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(list, create))
        // Registered before `/{id}` reads better, though a static segment wins over a parameter either way.
        .routes(routes!(reorder))
        .routes(routes!(get, update, delete))
}
