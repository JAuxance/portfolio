use crate::{
    db::{self, ReorderOutcome, Visibility},
    domain::{Reorder, ResearchTopic, ResearchTopicInput},
    error::{ApiError, ApiJson, ApiResult, ProblemSchema},
    state::AppState,
    validate::{LONG, SHORT, Validator},
};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use utoipa_axum::{router::OpenApiRouter, routes};
use uuid::Uuid;

/// Normalises and validates a research topic. Same rules as v1's admin form: every field is required.
fn prepare(mut input: ResearchTopicInput) -> ApiResult<ResearchTopicInput> {
    input.number = input.number.trim().to_owned();

    let mut v = Validator::new();
    v.required("number", &input.number, 10);
    v.localized("title", &input.title, SHORT);
    v.localized("body", &input.body, LONG);
    v.finish()?;
    Ok(input)
}

/// Every research topic, published or not, in display order.
#[utoipa::path(
    get,
    path = "/api/admin/research-topics",
    operation_id = "listResearchTopics",
    tag = "admin",
    responses((status = 200, body = Vec<ResearchTopic>))
)]
pub async fn list(State(state): State<AppState>) -> ApiResult<Json<Vec<ResearchTopic>>> {
    Ok(Json(db::research::list_topics(&state.pool, Visibility::All).await?))
}

/// Create a research topic; it is added at the end of the list.
#[utoipa::path(
    post,
    path = "/api/admin/research-topics",
    operation_id = "createResearchTopic",
    tag = "admin",
    request_body = ResearchTopicInput,
    responses((status = 201, body = ResearchTopic), (status = 422, body = ProblemSchema))
)]
pub async fn create(
    State(state): State<AppState>,
    ApiJson(input): ApiJson<ResearchTopicInput>,
) -> ApiResult<(StatusCode, Json<ResearchTopic>)> {
    let input = prepare(input)?;
    let id = db::research::create_topic(&state.pool, &input).await?;
    let created = db::research::find_topic(&state.pool, id).await?.ok_or(ApiError::NotFound)?;
    Ok((StatusCode::CREATED, Json(created)))
}

#[utoipa::path(
    get,
    path = "/api/admin/research-topics/{id}",
    operation_id = "getResearchTopic",
    tag = "admin",
    params(("id" = Uuid, Path, description = "Topic id")),
    responses((status = 200, body = ResearchTopic), (status = 404, body = ProblemSchema))
)]
pub async fn get(State(state): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<Json<ResearchTopic>> {
    db::research::find_topic(&state.pool, id).await?.map(Json).ok_or(ApiError::NotFound)
}

/// Replace a research topic.
#[utoipa::path(
    put,
    path = "/api/admin/research-topics/{id}",
    operation_id = "updateResearchTopic",
    tag = "admin",
    params(("id" = Uuid, Path, description = "Topic id")),
    request_body = ResearchTopicInput,
    responses((status = 200, body = ResearchTopic), (status = 404, body = ProblemSchema), (status = 422, body = ProblemSchema))
)]
pub async fn update(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    ApiJson(input): ApiJson<ResearchTopicInput>,
) -> ApiResult<Json<ResearchTopic>> {
    let input = prepare(input)?;
    if !db::research::update_topic(&state.pool, id, &input).await? {
        return Err(ApiError::NotFound);
    }
    db::research::find_topic(&state.pool, id).await?.map(Json).ok_or(ApiError::NotFound)
}

#[utoipa::path(
    delete,
    path = "/api/admin/research-topics/{id}",
    operation_id = "deleteResearchTopic",
    tag = "admin",
    params(("id" = Uuid, Path, description = "Topic id")),
    responses((status = 204, description = "Deleted"), (status = 404, body = ProblemSchema))
)]
pub async fn delete(State(state): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<StatusCode> {
    if db::research::delete_topic(&state.pool, id).await? {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::NotFound)
    }
}

/// Set the display order. The body must list every id exactly once.
#[utoipa::path(
    put,
    path = "/api/admin/research-topics/order",
    operation_id = "reorderResearchTopics",
    tag = "admin",
    request_body = Reorder,
    responses(
        (status = 204, description = "Reordered"),
        (status = 409, description = "`order_mismatch`: the list changed since it was loaded", body = ProblemSchema),
    )
)]
pub async fn reorder(State(state): State<AppState>, ApiJson(input): ApiJson<Reorder>) -> ApiResult<StatusCode> {
    match db::research::reorder_topics(&state.pool, &input.ids).await? {
        ReorderOutcome::Done => Ok(StatusCode::NO_CONTENT),
        ReorderOutcome::Mismatch => Err(ApiError::Conflict("order_mismatch")),
    }
}

pub fn router() -> OpenApiRouter<AppState> {
    OpenApiRouter::new().routes(routes!(list, create)).routes(routes!(reorder)).routes(routes!(get, update, delete))
}
