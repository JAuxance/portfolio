//! HTTP surface: routes, and the OpenAPI document generated from them.
//!
//! Handlers are registered through `utoipa-axum`, so a route cannot exist
//! without appearing in the OpenAPI description the front end's client is
//! generated from.

pub mod admin;
pub mod auth;
pub mod files;
pub mod public;

use crate::state::AppState;
use axum::{Json, Router};
use serde::Serialize;
use tower_http::trace::TraceLayer;
use utoipa::{OpenApi, ToSchema};
use utoipa_axum::{router::OpenApiRouter, routes};

#[derive(OpenApi)]
#[openapi(
    info(title = "Portfolio API", description = "Back end of auxance's portfolio."),
    tags(
        (name = "public", description = "Published content, for the site"),
        (name = "auth", description = "Signing in and out"),
        (name = "admin", description = "Content management; needs a session"),
        (name = "system", description = "Health"),
    )
)]
struct ApiDoc;

#[derive(Serialize, ToSchema)]
pub struct Health {
    status: &'static str,
    version: &'static str,
}

/// Liveness check.
#[utoipa::path(get, path = "/healthz", tag = "system", responses((status = 200, body = Health)))]
async fn healthz() -> Json<Health> {
    Json(Health { status: "ok", version: env!("CARGO_PKG_VERSION") })
}

/// Builds the application router and the OpenAPI document describing it.
pub fn build(state: AppState) -> (Router, utoipa::openapi::OpenApi) {
    let (router, api) = OpenApiRouter::with_openapi(ApiDoc::openapi())
        .routes(routes!(healthz))
        .merge(public::router())
        .merge(auth::router())
        .merge(admin::router(state.clone()))
        .split_for_parts();
    // File downloads are plain routes: they are not part of the JSON contract.
    (router.merge(files::router()).with_state(state).layer(TraceLayer::new_for_http()), api)
}

pub fn router(state: AppState) -> Router {
    build(state).0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{db, state::Settings};
    use axum::{body::Body, http::Request, http::StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    /// A state whose pool never connects: enough for routes that do not query.
    fn offline_state() -> AppState {
        AppState::new(db::connect_lazy("postgres://unused@localhost/unused").unwrap(), Settings::local())
    }

    #[tokio::test]
    async fn health_check_answers() {
        let request = Request::get("/healthz").body(Body::empty()).unwrap();
        let response = router(offline_state()).oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body: serde_json::Value =
            serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(body["status"], "ok");
    }

    #[tokio::test]
    async fn unknown_routes_are_404() {
        let request = Request::get("/nope").body(Body::empty()).unwrap();
        let response = router(offline_state()).oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }

    /// The guard is applied to the admin router as a whole. This walks the
    /// OpenAPI document so that any admin route added later is covered too.
    #[tokio::test]
    async fn every_admin_route_refuses_anonymous_requests() {
        let (router, api) = build(offline_state());
        let mut checked = 0;
        for (path, item) in &api.paths.paths {
            if !path.starts_with("/api/admin") {
                continue;
            }
            let methods = [
                ("GET", item.get.is_some()),
                ("POST", item.post.is_some()),
                ("PUT", item.put.is_some()),
                ("PATCH", item.patch.is_some()),
                ("DELETE", item.delete.is_some()),
            ];
            for (method, _) in methods.into_iter().filter(|(_, present)| *present) {
                let uri = path.replace("{id}", "00000000-0000-0000-0000-000000000000").replace("{slug}", "x");
                let request = Request::builder().method(method).uri(&uri).body(Body::empty()).unwrap();
                let response = router.clone().oneshot(request).await.unwrap();
                assert_eq!(response.status(), StatusCode::UNAUTHORIZED, "{method} {path}");
                checked += 1;
            }
        }
        assert!(checked >= 9, "expected the admin routes to be listed, found {checked}");
    }

    #[test]
    fn openapi_document_describes_the_routes() {
        let json = serde_json::to_value(ApiDoc::openapi()).unwrap();
        assert_eq!(json["info"]["title"], "Portfolio API");
    }
}
