//! The admin API. Every route registered here sits behind
//! [`require_admin`](crate::auth::session::require_admin): a live session, and
//! for writes an allowed origin and the session's CSRF token.

pub mod book;
pub mod media;
pub mod now;
pub mod profile;
pub mod projects;
pub mod references;
pub mod research;
pub mod security;
pub mod trajectory;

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
    operation_id = "getSession",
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
        .merge(now::router())
        .merge(research::router())
        .merge(references::router())
        .merge(trajectory::router())
        .merge(book::router())
        .merge(security::router())
        .merge(media::router(state.settings.max_upload_bytes))
        // One guard for the whole admin surface: a route cannot forget it.
        // `route_layer`, not `layer`: it must not wrap the fallback, or every
        // unknown path of the whole API would answer 401 instead of 404.
        .route_layer(middleware::from_fn_with_state(state, require_admin))
}
