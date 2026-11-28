//! Account security: password, two-factor authentication and sessions.

use crate::{
    auth::{
        password::{self, Verdict},
        session::AdminSession,
        totp,
    },
    db,
    error::{ApiError, ApiJson, ApiResult, FieldError, ProblemSchema},
    state::AppState,
};
use axum::{
    Extension, Json,
    extract::{Path, State},
    http::StatusCode,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};
use uuid::Uuid;

/// Name shown in the authenticator app (same as v1, so re-enrolling looks familiar).
const TOTP_ISSUER: &str = "Auxance Studio";
const MIN_PASSWORD_CHARS: usize = 12;

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PasswordChange {
    pub current_password: String,
    pub new_password: String,
}

/// What to enter in the authenticator app.
#[derive(Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct TotpSetup {
    /// Base32 secret, for manual entry.
    pub secret: String,
    /// `otpauth://` URI to render as a QR code.
    pub otpauth_uri: String,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct TotpCode {
    /// Six-digit code from the authenticator app.
    pub code: String,
}

#[derive(Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SessionEntry {
    pub id: Uuid,
    /// Whether this is the session making the request.
    pub current: bool,
    pub user_agent: Option<String>,
    pub created_at: DateTime<Utc>,
    pub last_seen_at: DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
}

fn field(path: &str, code: &'static str, message: &str) -> ApiError {
    ApiError::Validation(vec![FieldError::new(path, code, message)])
}

fn unix_now() -> u64 {
    Utc::now().timestamp().max(0) as u64
}

async fn the_user(state: &AppState, session: &AdminSession) -> ApiResult<db::auth::UserRow> {
    db::auth::find_user_by_id(&state.pool, session.user_id).await?.ok_or(ApiError::Unauthorized)
}

/// Change the password. Every other session is signed out.
#[utoipa::path(
    put,
    path = "/api/admin/security/password",
    operation_id = "changePassword",
    tag = "admin",
    request_body = PasswordChange,
    responses((status = 204, description = "Password changed"), (status = 422, body = ProblemSchema))
)]
pub async fn change_password(
    State(state): State<AppState>,
    Extension(session): Extension<AdminSession>,
    ApiJson(input): ApiJson<PasswordChange>,
) -> ApiResult<StatusCode> {
    if input.new_password.chars().count() < MIN_PASSWORD_CHARS {
        return Err(field("newPassword", "too_short", "At least 12 characters"));
    }
    if input.new_password.chars().count() > 1000 {
        return Err(field("newPassword", "too_long", "At most 1000 characters"));
    }
    let user = the_user(&state, &session).await?;

    // Hashing is deliberately slow: keep it off the async worker threads.
    let (stored, current, new) = (user.password_hash, input.current_password, input.new_password);
    let new_hash = tokio::task::spawn_blocking(move || match password::verify(&current, &stored) {
        Verdict::Valid { .. } => password::hash(&new).map(Some),
        Verdict::Invalid => Ok(None),
    })
    .await
    .map_err(|error| ApiError::Internal(error.into()))??
    .ok_or_else(|| field("currentPassword", "incorrect", "The current password is not correct"))?;

    db::auth::set_password_hash(&state.pool, user.id, &new_hash).await?;
    db::auth::delete_other_sessions(&state.pool, user.id, session.session_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Start (or restart) two-factor enrolment: a fresh secret is stored but not
/// enforced until it is confirmed with a code.
#[utoipa::path(
    post,
    path = "/api/admin/security/totp/setup",
    operation_id = "beginTotpSetup",
    tag = "admin",
    responses(
        (status = 200, body = TotpSetup),
        (status = 409, description = "`totp_already_enabled`", body = ProblemSchema),
    )
)]
pub async fn begin_totp_setup(
    State(state): State<AppState>,
    Extension(session): Extension<AdminSession>,
) -> ApiResult<Json<TotpSetup>> {
    let secret = totp::generate_secret();
    if !db::auth::begin_totp_enrolment(&state.pool, session.user_id, &secret).await? {
        return Err(ApiError::Conflict("totp_already_enabled"));
    }
    let otpauth_uri = totp::provisioning_uri(&secret, &session.email, TOTP_ISSUER);
    Ok(Json(TotpSetup { secret, otpauth_uri }))
}

/// Turn two-factor on, once the phone proves it holds the secret.
#[utoipa::path(
    post,
    path = "/api/admin/security/totp/confirm",
    operation_id = "confirmTotpSetup",
    tag = "admin",
    request_body = TotpCode,
    responses(
        (status = 204, description = "Two-factor is now required to sign in"),
        (status = 409, description = "`totp_not_pending`: no enrolment in progress", body = ProblemSchema),
        (status = 422, description = "The code is not valid", body = ProblemSchema),
    )
)]
pub async fn confirm_totp_setup(
    State(state): State<AppState>,
    Extension(session): Extension<AdminSession>,
    ApiJson(input): ApiJson<TotpCode>,
) -> ApiResult<StatusCode> {
    let user = the_user(&state, &session).await?;
    let secret = match (&user.totp_secret, user.totp_enabled) {
        (Some(secret), false) => secret,
        _ => return Err(ApiError::Conflict("totp_not_pending")),
    };
    let step = totp::verify(secret, &input.code, None, unix_now())
        .ok_or_else(|| field("code", "invalid", "This code is not valid"))?;
    if !db::auth::enable_totp(&state.pool, user.id, step).await? {
        return Err(ApiError::Conflict("totp_not_pending"));
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Turn two-factor off. Needs a current code, so a stolen session alone cannot do it.
#[utoipa::path(
    post,
    path = "/api/admin/security/totp/disable",
    operation_id = "disableTotp",
    tag = "admin",
    request_body = TotpCode,
    responses(
        (status = 204, description = "Two-factor is off and the secret forgotten"),
        (status = 409, description = "`totp_not_enabled`", body = ProblemSchema),
        (status = 422, description = "The code is not valid", body = ProblemSchema),
    )
)]
pub async fn disable_totp(
    State(state): State<AppState>,
    Extension(session): Extension<AdminSession>,
    ApiJson(input): ApiJson<TotpCode>,
) -> ApiResult<StatusCode> {
    let user = the_user(&state, &session).await?;
    let secret = match (&user.totp_secret, user.totp_enabled) {
        (Some(secret), true) => secret,
        _ => return Err(ApiError::Conflict("totp_not_enabled")),
    };
    let invalid = || field("code", "invalid", "This code is not valid");
    let step = totp::verify(secret, &input.code, user.totp_last_step, unix_now()).ok_or_else(invalid)?;
    // The code is spent like any other, so it cannot be replayed to sign in afterwards.
    if !db::auth::spend_totp_step(&state.pool, user.id, step).await? {
        return Err(invalid());
    }
    db::auth::disable_totp(&state.pool, user.id).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Sessions currently signed in, most recently used first.
#[utoipa::path(
    get,
    path = "/api/admin/security/sessions",
    operation_id = "listSessions",
    tag = "admin",
    responses((status = 200, body = Vec<SessionEntry>))
)]
pub async fn list_sessions(
    State(state): State<AppState>,
    Extension(session): Extension<AdminSession>,
) -> ApiResult<Json<Vec<SessionEntry>>> {
    let rows = db::auth::list_sessions(&state.pool, session.user_id).await?;
    Ok(Json(
        rows.into_iter()
            .map(|row| SessionEntry {
                id: row.id,
                current: row.id == session.session_id,
                user_agent: row.user_agent,
                created_at: row.created_at,
                last_seen_at: row.last_seen_at,
                expires_at: row.expires_at,
            })
            .collect(),
    ))
}

/// Sign out one other session. To end the current one, sign out.
#[utoipa::path(
    delete,
    path = "/api/admin/security/sessions/{id}",
    operation_id = "revokeSession",
    tag = "admin",
    params(("id" = Uuid, Path, description = "Session id")),
    responses(
        (status = 204, description = "Signed out"),
        (status = 404, body = ProblemSchema),
        (status = 409, description = "`current_session`: use sign-out instead", body = ProblemSchema),
    )
)]
pub async fn revoke_session(
    State(state): State<AppState>,
    Extension(session): Extension<AdminSession>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    if id == session.session_id {
        return Err(ApiError::Conflict("current_session"));
    }
    if db::auth::delete_session_of(&state.pool, session.user_id, id).await? {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::NotFound)
    }
}

pub fn router() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(change_password))
        .routes(routes!(begin_totp_setup))
        .routes(routes!(confirm_totp_setup))
        .routes(routes!(disable_totp))
        .routes(routes!(list_sessions))
        .routes(routes!(revoke_session))
}
