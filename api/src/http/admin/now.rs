use crate::{
    db::{self, ReorderOutcome, Visibility},
    domain::{NowItem, NowItemInput, Reorder},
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

/// Normalises and validates a "now" item. Same rules as v1's admin form: every field is required.
fn prepare(mut input: NowItemInput) -> ApiResult<NowItemInput> {
    input.label = input.label.trim().to_owned();
    input.stack = input.stack.trim().to_owned();

    let mut v = Validator::new();
    v.required("label", &input.label, 40);
    v.localized("title", &input.title, SHORT);
    v.localized("body", &input.body, LONG);
    v.max_len("stack", &input.stack, SHORT);
    v.finish()?;
    Ok(input)
}

/// Every "now" item, published or not, in display order.
#[utoipa::path(
    get,
    path = "/api/admin/now-items",
    operation_id = "listNowItems",
    tag = "admin",
    responses((status = 200, body = Vec<NowItem>))
)]
pub async fn list(State(state): State<AppState>) -> ApiResult<Json<Vec<NowItem>>> {
    Ok(Json(db::now::list(&state.pool, Visibility::All).await?))
}

/// Create a "now" item; it is added at the end of the list.
#[utoipa::path(
    post,
    path = "/api/admin/now-items",
    operation_id = "createNowItem",
    tag = "admin",
    request_body = NowItemInput,
    responses((status = 201, body = NowItem), (status = 422, body = ProblemSchema))
)]
pub async fn create(
    State(state): State<AppState>,
    ApiJson(input): ApiJson<NowItemInput>,
) -> ApiResult<(StatusCode, Json<NowItem>)> {
    let input = prepare(input)?;
    let id = db::now::create(&state.pool, &input).await?;
    let created = db::now::find_by_id(&state.pool, id).await?.ok_or(ApiError::NotFound)?;
    Ok((StatusCode::CREATED, Json(created)))
}

#[utoipa::path(
    get,
    path = "/api/admin/now-items/{id}",
    operation_id = "getNowItem",
    tag = "admin",
    params(("id" = Uuid, Path, description = "Item id")),
    responses((status = 200, body = NowItem), (status = 404, body = ProblemSchema))
)]
pub async fn get(State(state): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<Json<NowItem>> {
    db::now::find_by_id(&state.pool, id).await?.map(Json).ok_or(ApiError::NotFound)
}

/// Replace a "now" item.
#[utoipa::path(
    put,
    path = "/api/admin/now-items/{id}",
    operation_id = "updateNowItem",
    tag = "admin",
    params(("id" = Uuid, Path, description = "Item id")),
    request_body = NowItemInput,
    responses((status = 200, body = NowItem), (status = 404, body = ProblemSchema), (status = 422, body = ProblemSchema))
)]
pub async fn update(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    ApiJson(input): ApiJson<NowItemInput>,
) -> ApiResult<Json<NowItem>> {
    let input = prepare(input)?;
    if !db::now::update(&state.pool, id, &input).await? {
        return Err(ApiError::NotFound);
    }
    db::now::find_by_id(&state.pool, id).await?.map(Json).ok_or(ApiError::NotFound)
}

#[utoipa::path(
    delete,
    path = "/api/admin/now-items/{id}",
    operation_id = "deleteNowItem",
    tag = "admin",
    params(("id" = Uuid, Path, description = "Item id")),
    responses((status = 204, description = "Deleted"), (status = 404, body = ProblemSchema))
)]
pub async fn delete(State(state): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<StatusCode> {
    if db::now::delete(&state.pool, id).await? { Ok(StatusCode::NO_CONTENT) } else { Err(ApiError::NotFound) }
}

/// Set the display order. The body must list every id exactly once.
#[utoipa::path(
    put,
    path = "/api/admin/now-items/order",
    operation_id = "reorderNowItems",
    tag = "admin",
    request_body = Reorder,
    responses(
        (status = 204, description = "Reordered"),
        (status = 409, description = "`order_mismatch`: the list changed since it was loaded", body = ProblemSchema),
    )
)]
pub async fn reorder(State(state): State<AppState>, ApiJson(input): ApiJson<Reorder>) -> ApiResult<StatusCode> {
    match db::now::reorder(&state.pool, &input.ids).await? {
        ReorderOutcome::Done => Ok(StatusCode::NO_CONTENT),
        ReorderOutcome::Mismatch => Err(ApiError::Conflict("order_mismatch")),
    }
}

pub fn router() -> OpenApiRouter<AppState> {
    OpenApiRouter::new().routes(routes!(list, create)).routes(routes!(reorder)).routes(routes!(get, update, delete))
}
