use crate::{
    db,
    domain::{Profile, ProfileInput},
    error::{ApiError, ApiJson, ApiResult, ProblemSchema},
    state::AppState,
    validate::{LONG, SHORT, Validator, normalise_url},
};
use axum::{Json, extract::State};
use utoipa_axum::{router::OpenApiRouter, routes};

/// Normalises and validates a profile. Same rules as v1's admin form.
fn prepare(mut input: ProfileInput) -> ApiResult<ProfileInput> {
    input.name = input.name.trim().to_owned();
    input.handle = input.handle.trim().to_owned();
    input.email_public = input.email_public.trim().to_owned();
    input.github = normalise_url(input.github);
    input.linkedin = normalise_url(input.linkedin);
    input.twitter = normalise_url(input.twitter);
    input.readcv = normalise_url(input.readcv);

    let mut v = Validator::new();
    v.required("name", &input.name, SHORT);
    v.required("handle", &input.handle, SHORT);
    v.email("emailPublic", &input.email_public);
    v.url("github", &input.github);
    v.url("linkedin", &input.linkedin);
    v.url("twitter", &input.twitter);
    v.url("readcv", &input.readcv);
    v.localized("abstract", &input.abstract_text, LONG);
    v.localized("contactBlurb", &input.contact_blurb, LONG);
    v.finish()?;
    Ok(input)
}

/// The profile as stored.
#[utoipa::path(
    get,
    path = "/api/admin/profile",
    operation_id = "getProfile",
    tag = "admin",
    responses((status = 200, body = Profile), (status = 404, description = "No profile yet", body = ProblemSchema))
)]
pub async fn get(State(state): State<AppState>) -> ApiResult<Json<Profile>> {
    db::profile::get(&state.pool).await?.map(Json).ok_or(ApiError::NotFound)
}

/// Create or replace the profile.
#[utoipa::path(
    put,
    path = "/api/admin/profile",
    operation_id = "saveProfile",
    tag = "admin",
    request_body = ProfileInput,
    responses((status = 200, body = Profile), (status = 422, body = ProblemSchema))
)]
pub async fn put(State(state): State<AppState>, ApiJson(input): ApiJson<ProfileInput>) -> ApiResult<Json<Profile>> {
    let input = prepare(input)?;
    Ok(Json(db::profile::save(&state.pool, &input).await?))
}

pub fn router() -> OpenApiRouter<AppState> {
    OpenApiRouter::new().routes(routes!(get, put))
}
