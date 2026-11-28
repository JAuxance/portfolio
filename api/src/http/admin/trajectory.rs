use crate::{
    db::{self, ReorderOutcome},
    domain::{Reorder, TrajectoryStation, TrajectoryStationInput},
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

/// Normalises and validates a trajectory station. Same rules as v1's admin form: every field is required.
fn prepare(mut input: TrajectoryStationInput) -> ApiResult<TrajectoryStationInput> {
    input.year = input.year.trim().to_owned();

    let mut v = Validator::new();
    v.required("year", &input.year, 40);
    v.localized("institution", &input.institution, SHORT);
    v.localized("objective", &input.objective, LONG);
    v.finish()?;
    Ok(input)
}

/// The whole trajectory, in order.
#[utoipa::path(
    get,
    path = "/api/admin/trajectory",
    operation_id = "listTrajectoryStations",
    tag = "admin",
    responses((status = 200, body = Vec<TrajectoryStation>))
)]
pub async fn list(State(state): State<AppState>) -> ApiResult<Json<Vec<TrajectoryStation>>> {
    Ok(Json(db::trajectory::list(&state.pool).await?))
}

/// Create a trajectory station; it is added at the end of the list.
#[utoipa::path(
    post,
    path = "/api/admin/trajectory",
    operation_id = "createTrajectoryStation",
    tag = "admin",
    request_body = TrajectoryStationInput,
    responses((status = 201, body = TrajectoryStation), (status = 422, body = ProblemSchema))
)]
pub async fn create(
    State(state): State<AppState>,
    ApiJson(input): ApiJson<TrajectoryStationInput>,
) -> ApiResult<(StatusCode, Json<TrajectoryStation>)> {
    let input = prepare(input)?;
    let id = db::trajectory::create(&state.pool, &input).await?;
    let created = db::trajectory::find_by_id(&state.pool, id).await?.ok_or(ApiError::NotFound)?;
    Ok((StatusCode::CREATED, Json(created)))
}

#[utoipa::path(
    get,
    path = "/api/admin/trajectory/{id}",
    operation_id = "getTrajectoryStation",
    tag = "admin",
    params(("id" = Uuid, Path, description = "Station id")),
    responses((status = 200, body = TrajectoryStation), (status = 404, body = ProblemSchema))
)]
pub async fn get(State(state): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<Json<TrajectoryStation>> {
    db::trajectory::find_by_id(&state.pool, id).await?.map(Json).ok_or(ApiError::NotFound)
}

/// Replace a trajectory station.
#[utoipa::path(
    put,
    path = "/api/admin/trajectory/{id}",
    operation_id = "updateTrajectoryStation",
    tag = "admin",
    params(("id" = Uuid, Path, description = "Station id")),
    request_body = TrajectoryStationInput,
    responses((status = 200, body = TrajectoryStation), (status = 404, body = ProblemSchema), (status = 422, body = ProblemSchema))
)]
pub async fn update(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    ApiJson(input): ApiJson<TrajectoryStationInput>,
) -> ApiResult<Json<TrajectoryStation>> {
    let input = prepare(input)?;
    if !db::trajectory::update(&state.pool, id, &input).await? {
        return Err(ApiError::NotFound);
    }
    db::trajectory::find_by_id(&state.pool, id).await?.map(Json).ok_or(ApiError::NotFound)
}

#[utoipa::path(
    delete,
    path = "/api/admin/trajectory/{id}",
    operation_id = "deleteTrajectoryStation",
    tag = "admin",
    params(("id" = Uuid, Path, description = "Station id")),
    responses((status = 204, description = "Deleted"), (status = 404, body = ProblemSchema))
)]
pub async fn delete(State(state): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<StatusCode> {
    if db::trajectory::delete(&state.pool, id).await? { Ok(StatusCode::NO_CONTENT) } else { Err(ApiError::NotFound) }
}

/// Set the display order. The body must list every id exactly once.
#[utoipa::path(
    put,
    path = "/api/admin/trajectory/order",
    operation_id = "reorderTrajectoryStations",
    tag = "admin",
    request_body = Reorder,
    responses(
        (status = 204, description = "Reordered"),
        (status = 409, description = "`order_mismatch`: the list changed since it was loaded", body = ProblemSchema),
    )
)]
pub async fn reorder(State(state): State<AppState>, ApiJson(input): ApiJson<Reorder>) -> ApiResult<StatusCode> {
    match db::trajectory::reorder(&state.pool, &input.ids).await? {
        ReorderOutcome::Done => Ok(StatusCode::NO_CONTENT),
        ReorderOutcome::Mismatch => Err(ApiError::Conflict("order_mismatch")),
    }
}

pub fn router() -> OpenApiRouter<AppState> {
    OpenApiRouter::new().routes(routes!(list, create)).routes(routes!(reorder)).routes(routes!(get, update, delete))
}
