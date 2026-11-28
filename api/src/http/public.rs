//! Read-only endpoints behind the public site. Only published content leaves here.

use crate::{
    db::{self, projects::Visibility},
    domain::{Localized, Profile, Project},
    error::{ApiError, ApiResult, ProblemSchema},
    state::AppState,
};
use axum::{
    Json,
    extract::{Path, State},
};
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

pub fn router() -> OpenApiRouter<AppState> {
    OpenApiRouter::new().routes(routes!(profile)).routes(routes!(projects)).routes(routes!(project))
}
