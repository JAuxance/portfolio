//! The admin API. Every route registered here sits behind
//! [`require_admin`](crate::auth::session::require_admin): a live session, and
//! for writes an allowed origin and the session's CSRF token.

pub mod profile;
pub mod projects;

use crate::{
    auth::session::{AdminSession, require_admin},
    error::ProblemSchema,
    http::auth::SessionInfo,
    state::AppState,
};
use axum::{Extension, Json, middleware};
use utoipa_axum::{router::OpenApiRouter, routes};

/// The current session: who is signed in, and the CSRF token to send on writes.
#[utoipa::path(
    get,
    path = "/api/admin/session",
    tag = "admin",
    responses((status = 200, body = SessionInfo), (status = 401, body = ProblemSchema))
)]
pub async fn session(Extension(session): Extension<AdminSession>) -> Json<SessionInfo> {
    Json(SessionInfo::from(&session))
}

pub fn router(state: AppState) -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(session))
        .merge(profile::router())
        .merge(projects::router())
        // One guard for the whole admin surface: a route cannot forget it.
        // `route_layer`, not `layer`: it must not wrap the fallback, or every
        // unknown path of the whole API would answer 401 instead of 404.
        .route_layer(middleware::from_fn_with_state(state, require_admin))
}
