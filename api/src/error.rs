//! One error type for every handler, rendered as `application/problem+json`
//! (RFC 9457) with a stable machine-readable `code`.

use axum::{
    Json,
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use serde::Serialize;

/// A single invalid field in a request body.
#[derive(Debug, Clone, Serialize, PartialEq, Eq, utoipa::ToSchema)]
pub struct FieldError {
    /// JSON pointer-ish path of the field, e.g. `tagline.fr`.
    pub path: String,
    pub code: &'static str,
    pub message: String,
}

impl FieldError {
    pub fn new(path: impl Into<String>, code: &'static str, message: impl Into<String>) -> Self {
        Self { path: path.into(), code, message: message.into() }
    }
}

/// Shape of every error response (documentation only; see [`ApiError`]).
#[derive(Serialize, utoipa::ToSchema)]
#[schema(as = Problem)]
pub struct ProblemSchema {
    /// Short human-readable summary.
    pub title: String,
    /// HTTP status code.
    pub status: u16,
    /// Stable machine-readable code, e.g. `validation_failed`, `totp_required`.
    pub code: String,
    pub detail: Option<String>,
    /// Present on validation failures: one entry per invalid field.
    #[serde(default)]
    pub errors: Vec<FieldError>,
}

#[derive(Debug, thiserror::Error)]
pub enum ApiError {
    #[error("not found")]
    NotFound,
    /// The request could not be understood (malformed JSON, wrong types…).
    #[error("bad request: {code}")]
    BadRequest { code: &'static str, detail: String },
    #[error("authentication required")]
    Unauthorized,
    /// Login failed for a reason the client must act on (`totp_required`, `totp_invalid`, …).
    #[error("authentication failed: {0}")]
    AuthFailed(&'static str),
    #[error("forbidden: {0}")]
    Forbidden(&'static str),
    #[error("conflict: {0}")]
    Conflict(&'static str),
    #[error("validation failed")]
    Validation(Vec<FieldError>),
    #[error("too many requests")]
    RateLimited,
    #[error("payload too large")]
    PayloadTooLarge,
    #[error("unsupported media type")]
    UnsupportedMedia,
    /// Understood, but cannot be processed; `detail` tells the author why.
    #[error("unprocessable: {code}")]
    Unprocessable { code: &'static str, detail: String },
    #[error(transparent)]
    Internal(#[from] anyhow::Error),
}

#[derive(Serialize)]
struct Problem<'a> {
    title: &'a str,
    status: u16,
    code: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<&'a str>,
    #[serde(skip_serializing_if = "<[FieldError]>::is_empty")]
    errors: &'a [FieldError],
}

impl ApiError {
    fn parts(&self) -> (StatusCode, &'static str, &'static str) {
        match self {
            ApiError::NotFound => (StatusCode::NOT_FOUND, "Not found", "not_found"),
            ApiError::BadRequest { code, .. } => (StatusCode::BAD_REQUEST, "Bad request", code),
            ApiError::Unauthorized => (StatusCode::UNAUTHORIZED, "Authentication required", "unauthorized"),
            ApiError::AuthFailed(code) => (StatusCode::UNAUTHORIZED, "Authentication failed", code),
            ApiError::Forbidden(code) => (StatusCode::FORBIDDEN, "Forbidden", code),
            ApiError::Conflict(code) => (StatusCode::CONFLICT, "Conflict", code),
            ApiError::Validation(_) => (StatusCode::UNPROCESSABLE_ENTITY, "Validation failed", "validation_failed"),
            ApiError::RateLimited => (StatusCode::TOO_MANY_REQUESTS, "Too many requests", "rate_limited"),
            ApiError::PayloadTooLarge => (StatusCode::PAYLOAD_TOO_LARGE, "Payload too large", "too_large"),
            ApiError::UnsupportedMedia => {
                (StatusCode::UNSUPPORTED_MEDIA_TYPE, "Unsupported media type", "unsupported_media")
            }
            ApiError::Unprocessable { code, .. } => (StatusCode::UNPROCESSABLE_ENTITY, "Unprocessable", code),
            ApiError::Internal(_) => (StatusCode::INTERNAL_SERVER_ERROR, "Internal error", "internal"),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (status, title, code) = self.parts();
        // The cause of a 500 goes to the logs, never to the client.
        if let ApiError::Internal(error) = &self {
            tracing::error!(error = ?error, "internal error");
        }
        let errors: &[FieldError] = match &self {
            ApiError::Validation(errors) => errors,
            _ => &[],
        };
        let detail = match &self {
            ApiError::BadRequest { detail, .. } | ApiError::Unprocessable { detail, .. } => Some(detail.as_str()),
            _ => None,
        };
        let body = Json(Problem { title, status: status.as_u16(), code, detail, errors });
        (status, [(header::CONTENT_TYPE, "application/problem+json")], body).into_response()
    }
}

impl From<sqlx::Error> for ApiError {
    fn from(error: sqlx::Error) -> Self {
        ApiError::Internal(error.into())
    }
}

pub type ApiResult<T> = Result<T, ApiError>;

/// `Json` extractor whose failures are reported as problem+json like every
/// other error, instead of axum's plain-text rejections.
pub struct ApiJson<T>(pub T);

impl<S, T> axum::extract::FromRequest<S> for ApiJson<T>
where
    S: Send + Sync,
    T: serde::de::DeserializeOwned,
{
    type Rejection = ApiError;

    async fn from_request(request: axum::extract::Request, state: &S) -> Result<Self, Self::Rejection> {
        match Json::<T>::from_request(request, state).await {
            Ok(Json(value)) => Ok(ApiJson(value)),
            Err(rejection) => Err(ApiError::BadRequest { code: "invalid_body", detail: rejection.body_text() }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::BodyExt;

    async fn render(error: ApiError) -> (StatusCode, String, serde_json::Value) {
        let response = error.into_response();
        let status = response.status();
        let content_type = response.headers()[header::CONTENT_TYPE].to_str().unwrap().to_owned();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        (status, content_type, serde_json::from_slice(&bytes).unwrap())
    }

    #[tokio::test]
    async fn renders_problem_json() {
        let (status, content_type, body) = render(ApiError::AuthFailed("totp_required")).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(content_type, "application/problem+json");
        assert_eq!(
            body,
            serde_json::json!({ "title": "Authentication failed", "status": 401, "code": "totp_required" })
        );
    }

    #[tokio::test]
    async fn validation_errors_list_each_field() {
        let error = ApiError::Validation(vec![FieldError::new("slug", "taken", "This slug is already used")]);
        let (status, _, body) = render(error).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(body["code"], "validation_failed");
        assert_eq!(
            body["errors"][0],
            serde_json::json!({ "path": "slug", "code": "taken", "message": "This slug is already used" })
        );
    }

    #[tokio::test]
    async fn internal_errors_do_not_leak_their_cause() {
        let (status, _, body) = render(ApiError::Internal(anyhow::anyhow!("password=hunter2 rejected by db"))).await;
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(body, serde_json::json!({ "title": "Internal error", "status": 500, "code": "internal" }));
    }
}
