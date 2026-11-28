//! Serving uploaded media.
//!
//! `/media/<name>` is the canonical URL; `/uploads/<name>` is v1's, kept so
//! links stored in content (and in search engines) keep working.

use crate::{media::store, state::AppState};
use axum::{
    Router,
    body::Body,
    extract::{Path, Request, State},
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use tower::ServiceExt;
use tower_http::services::ServeFile;

/// Streams a stored file, honouring `Range` (video seeking) and conditional requests.
async fn serve(State(state): State<AppState>, Path(name): Path<String>, request: Request) -> Response {
    // Only names the store hands out are ever joined to the directory: no traversal, no temporary files.
    if !store::is_served_name(&name) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let path = state.settings.uploads_dir.join(&name);
    let mut response = match ServeFile::new(path).oneshot(request).await {
        Ok(response) => response.map(Body::new),
        Err(never) => match never {},
    };
    if response.status().is_success() || response.status() == StatusCode::NOT_MODIFIED {
        let headers = response.headers_mut();
        // Names are random and never reused: the content behind a URL cannot change.
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=31536000, immutable"));
        headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    }
    response
}

pub fn router() -> Router<AppState> {
    Router::new().route("/media/{name}", get(serve)).route("/uploads/{name}", get(serve))
}
