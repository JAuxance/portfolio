//! Signing in and out.

use crate::{
    auth::{
        password::{self, Verdict},
        session::{self, AdminSession, CSRF_HEADER, ClientIp},
        token, totp,
    },
    db,
    error::{ApiError, ApiJson, ApiResult, ProblemSchema},
    state::AppState,
};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LoginInput {
    pub email: String,
    pub password: String,
    /// Six-digit authenticator code; required once two-factor is enabled.
    #[serde(default)]
    pub code: Option<String>,
}

/// What the admin UI needs to know about the current session.
#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub email: String,
    /// Send this back in the `x-csrf-token` header on every write.
    pub csrf_token: String,
    pub totp_enabled: bool,
    pub expires_at: DateTime<Utc>,
}

impl From<&AdminSession> for SessionInfo {
    fn from(session: &AdminSession) -> Self {
        Self {
            email: session.email.clone(),
            csrf_token: session.csrf_token.clone(),
            totp_enabled: session.totp_enabled,
            expires_at: session.expires_at,
        }
    }
}

/// Verified against when the e-mail is unknown, so that case costs as much
/// time as a wrong password and cannot be told apart from it.
static DECOY_HASH: LazyLock<String> =
    LazyLock::new(|| password::hash("decoy-password-never-matches").expect("argon2 can hash a constant"));

fn unix_now() -> u64 {
    Utc::now().timestamp().max(0) as u64
}

/// Sign in with e-mail and password, plus the authenticator code when
/// two-factor is on. Sets the session cookie.
#[utoipa::path(
    post,
    path = "/api/auth/login",
    tag = "auth",
    request_body = LoginInput,
    responses(
        (status = 200, description = "Signed in; the session cookie is set", body = SessionInfo),
        (status = 401, description = "`invalid_credentials`, `totp_required` or `totp_invalid`", body = ProblemSchema),
        (status = 403, description = "`origin_not_allowed`", body = ProblemSchema),
        (status = 429, description = "Too many attempts from this address", body = ProblemSchema),
    )
)]
pub async fn login(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    ApiJson(input): ApiJson<LoginInput>,
) -> ApiResult<Response> {
    if !session::origin_allowed(&headers, &state.settings) {
        return Err(ApiError::Forbidden("origin_not_allowed"));
    }
    if !state.login_limiter.try_acquire(ip) {
        return Err(ApiError::RateLimited);
    }

    let email = input.email.trim().to_lowercase();
    let user = db::auth::find_user_by_email(&state.pool, &email).await?;

    // Hashing is deliberately slow: keep it off the async worker threads.
    let stored = user.as_ref().map_or_else(|| DECOY_HASH.clone(), |user| user.password_hash.clone());
    let attempt = input.password;
    let verdict = tokio::task::spawn_blocking(move || password::verify(&attempt, &stored))
        .await
        .map_err(|error| ApiError::Internal(error.into()))?;

    let (Some(user), Verdict::Valid { upgrade }) = (user, verdict) else {
        return Err(ApiError::AuthFailed("invalid_credentials"));
    };

    if user.totp_enabled {
        let secret =
            user.totp_secret.as_deref().ok_or_else(|| anyhow::anyhow!("two-factor enabled without a secret"))?;
        let code = input.code.as_deref().map(str::trim).filter(|code| !code.is_empty());
        let Some(code) = code else {
            return Err(ApiError::AuthFailed("totp_required"));
        };
        let step =
            totp::verify(secret, code, user.totp_last_step, unix_now()).ok_or(ApiError::AuthFailed("totp_invalid"))?;
        // Atomic: of two requests racing with the same code, only one gets through.
        if !db::auth::spend_totp_step(&state.pool, user.id, step).await? {
            return Err(ApiError::AuthFailed("totp_invalid"));
        }
    }

    if let Some(stronger_hash) = upgrade {
        db::auth::set_password_hash(&state.pool, user.id, &stronger_hash).await?;
    }

    let session_token = token::new_session_token();
    let csrf_token = token::new_csrf_token();
    let expires_at = Utc::now() + state.settings.session_ttl;
    let user_agent = headers.get(header::USER_AGENT).and_then(|value| value.to_str().ok()).map(|ua| {
        let end = ua.char_indices().nth(300).map_or(ua.len(), |(index, _)| index);
        &ua[..end]
    });
    db::auth::create_session(&state.pool, user.id, &session_token.digest, &csrf_token, user_agent, expires_at).await?;
    state.login_limiter.reset(ip);

    let info = SessionInfo { email: user.email, csrf_token, totp_enabled: user.totp_enabled, expires_at };
    let cookie = session::session_cookie(&state.settings, &session_token.plain);
    Ok(([(header::SET_COOKIE, cookie)], Json(info)).into_response())
}

/// Sign out: the session is deleted server-side and the cookie cleared.
/// Succeeds even when nobody is signed in.
#[utoipa::path(
    post,
    path = "/api/auth/logout",
    tag = "auth",
    responses(
        (status = 204, description = "Signed out"),
        (status = 403, description = "`origin_not_allowed` or `csrf_token_invalid`", body = ProblemSchema),
    )
)]
pub async fn logout(State(state): State<AppState>, headers: HeaderMap) -> ApiResult<Response> {
    if !session::origin_allowed(&headers, &state.settings) {
        return Err(ApiError::Forbidden("origin_not_allowed"));
    }
    if let Some(current) = session::current_session(&state, &headers).await? {
        let presented = headers.get(CSRF_HEADER).and_then(|value| value.to_str().ok()).unwrap_or("");
        if !token::constant_time_eq(presented, &current.csrf_token) {
            return Err(ApiError::Forbidden("csrf_token_invalid"));
        }
        db::auth::delete_session(&state.pool, current.session_id).await?;
    }
    Ok((StatusCode::NO_CONTENT, [(header::SET_COOKIE, session::expired_cookie(&state.settings))]).into_response())
}

pub fn router() -> OpenApiRouter<AppState> {
    OpenApiRouter::new().routes(routes!(login)).routes(routes!(logout))
}
