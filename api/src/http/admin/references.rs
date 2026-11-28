use crate::{
    db::{self, ReorderOutcome, Visibility},
    domain::{Reference, ReferenceInput, Reorder},
    error::{ApiError, ApiJson, ApiResult, ProblemSchema},
    state::AppState,
    validate::Validator,
};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use utoipa_axum::{router::OpenApiRouter, routes};
use uuid::Uuid;

/// Normalises and validates a reference. Same rules as v1's admin form: every field is required.
fn prepare(mut input: ReferenceInput) -> ApiResult<ReferenceInput> {
    input.citation = input.citation.trim().to_owned();

    let mut v = Validator::new();
    v.required("citation", &input.citation, 2000);
    v.finish()?;
    Ok(input)
}

/// Every reference, published or not, in display order.
#[utoipa::path(
    get,
    path = "/api/admin/references",
    operation_id = "listReferences",
    tag = "admin",
    responses((status = 200, body = Vec<Reference>))
)]
pub async fn list(State(state): State<AppState>) -> ApiResult<Json<Vec<Reference>>> {
    Ok(Json(db::research::list_references(&state.pool, Visibility::All).await?))
}

/// Create a reference; it is added at the end of the list.
#[utoipa::path(
    post,
    path = "/api/admin/references",
    operation_id = "createReference",
    tag = "admin",
    request_body = ReferenceInput,
    responses((status = 201, body = Reference), (status = 422, body = ProblemSchema))
)]
pub async fn create(
    State(state): State<AppState>,
    ApiJson(input): ApiJson<ReferenceInput>,
) -> ApiResult<(StatusCode, Json<Reference>)> {
    let input = prepare(input)?;
    let id = db::research::create_reference(&state.pool, &input).await?;
    let created = db::research::find_reference(&state.pool, id).await?.ok_or(ApiError::NotFound)?;
    Ok((StatusCode::CREATED, Json(created)))
}

#[utoipa::path(
    get,
    path = "/api/admin/references/{id}",
    operation_id = "getReference",
    tag = "admin",
    params(("id" = Uuid, Path, description = "Reference id")),
    responses((status = 200, body = Reference), (status = 404, body = ProblemSchema))
)]
pub async fn get(State(state): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<Json<Reference>> {
    db::research::find_reference(&state.pool, id).await?.map(Json).ok_or(ApiError::NotFound)
}

/// Replace a reference.
#[utoipa::path(
    put,
    path = "/api/admin/references/{id}",
    operation_id = "updateReference",
    tag = "admin",
    params(("id" = Uuid, Path, description = "Reference id")),
    request_body = ReferenceInput,
    responses((status = 200, body = Reference), (status = 404, body = ProblemSchema), (status = 422, body = ProblemSchema))
)]
pub async fn update(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    ApiJson(input): ApiJson<ReferenceInput>,
) -> ApiResult<Json<Reference>> {
    let input = prepare(input)?;
    if !db::research::update_reference(&state.pool, id, &input).await? {
        return Err(ApiError::NotFound);
    }
    db::research::find_reference(&state.pool, id).await?.map(Json).ok_or(ApiError::NotFound)
}

#[utoipa::path(
    delete,
    path = "/api/admin/references/{id}",
    operation_id = "deleteReference",
    tag = "admin",
    params(("id" = Uuid, Path, description = "Reference id")),
    responses((status = 204, description = "Deleted"), (status = 404, body = ProblemSchema))
)]
pub async fn delete(State(state): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<StatusCode> {
    if db::research::delete_reference(&state.pool, id).await? {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::NotFound)
    }
}

/// Set the display order. The body must list every id exactly once.
#[utoipa::path(
    put,
    path = "/api/admin/references/order",
    operation_id = "reorderReferences",
    tag = "admin",
    request_body = Reorder,
    responses(
        (status = 204, description = "Reordered"),
        (status = 409, description = "`order_mismatch`: the list changed since it was loaded", body = ProblemSchema),
    )
)]
pub async fn reorder(State(state): State<AppState>, ApiJson(input): ApiJson<Reorder>) -> ApiResult<StatusCode> {
    match db::research::reorder_references(&state.pool, &input.ids).await? {
        ReorderOutcome::Done => Ok(StatusCode::NO_CONTENT),
        ReorderOutcome::Mismatch => Err(ApiError::Conflict("order_mismatch")),
    }
}

pub fn router() -> OpenApiRouter<AppState> {
    OpenApiRouter::new().routes(routes!(list, create)).routes(routes!(reorder)).routes(routes!(get, update, delete))
}
