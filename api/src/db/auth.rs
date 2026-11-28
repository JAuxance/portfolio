//! Admin users and their sessions.

use chrono::{DateTime, Utc};
use sqlx::PgPool;
use uuid::Uuid;

pub struct UserRow {
    pub id: Uuid,
    pub email: String,
    pub password_hash: String,
    pub totp_secret: Option<String>,
    pub totp_enabled: bool,
    pub totp_last_step: Option<i64>,
}

/// A live session together with the user it belongs to.
#[derive(Debug, Clone)]
pub struct SessionRow {
    pub session_id: Uuid,
    pub user_id: Uuid,
    pub email: String,
    pub csrf_token: String,
    pub totp_enabled: bool,
    pub expires_at: DateTime<Utc>,
}

pub async fn find_user_by_email(pool: &PgPool, email: &str) -> sqlx::Result<Option<UserRow>> {
    sqlx::query_as!(
        UserRow,
        "SELECT id, email, password_hash, totp_secret, totp_enabled, totp_last_step
         FROM app.admin_user WHERE email = $1",
        email
    )
    .fetch_optional(pool)
    .await
}

/// Creates the admin account. Fails on a duplicate e-mail.
pub async fn create_user(pool: &PgPool, email: &str, password_hash: &str) -> sqlx::Result<Uuid> {
    sqlx::query_scalar!(
        "INSERT INTO app.admin_user (email, password_hash) VALUES ($1, $2) RETURNING id",
        email,
        password_hash
    )
    .fetch_one(pool)
    .await
}

pub async fn set_password_hash(pool: &PgPool, user_id: Uuid, password_hash: &str) -> sqlx::Result<()> {
    sqlx::query!(
        "UPDATE app.admin_user SET password_hash = $2, updated_at = now() WHERE id = $1",
        user_id,
        password_hash
    )
    .execute(pool)
    .await?;
    Ok(())
}

/// Marks a TOTP time step as used. Returns `false` when that step — or a later
/// one — was already spent, which is how a replayed or raced code is refused:
/// the comparison and the write are one atomic statement.
pub async fn spend_totp_step(pool: &PgPool, user_id: Uuid, step: i64) -> sqlx::Result<bool> {
    let result = sqlx::query!(
        "UPDATE app.admin_user SET totp_last_step = $2, updated_at = now()
         WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2)",
        user_id,
        step
    )
    .execute(pool)
    .await?;
    Ok(result.rows_affected() == 1)
}

pub async fn create_session(
    pool: &PgPool,
    user_id: Uuid,
    token_digest: &[u8; 32],
    csrf_token: &str,
    user_agent: Option<&str>,
    expires_at: DateTime<Utc>,
) -> sqlx::Result<Uuid> {
    sqlx::query_scalar!(
        "INSERT INTO app.session (user_id, token_digest, csrf_token, user_agent, expires_at)
         VALUES ($1, $2, $3, $4, $5) RETURNING id",
        user_id,
        token_digest.as_slice(),
        csrf_token,
        user_agent,
        expires_at
    )
    .fetch_one(pool)
    .await
}

/// The unexpired session matching a token digest, if any.
pub async fn find_live_session(pool: &PgPool, token_digest: &[u8; 32]) -> sqlx::Result<Option<SessionRow>> {
    sqlx::query_as!(
        SessionRow,
        "SELECT s.id AS session_id, u.id AS user_id, u.email, s.csrf_token, u.totp_enabled, s.expires_at
         FROM app.session s JOIN app.admin_user u ON u.id = s.user_id
         WHERE s.token_digest = $1 AND s.expires_at > now()",
        token_digest.as_slice()
    )
    .fetch_optional(pool)
    .await
}

/// Records activity, at most once a minute per session.
pub async fn touch_session(pool: &PgPool, session_id: Uuid) -> sqlx::Result<()> {
    sqlx::query!(
        "UPDATE app.session SET last_seen_at = now()
         WHERE id = $1 AND last_seen_at < now() - interval '1 minute'",
        session_id
    )
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn delete_session(pool: &PgPool, session_id: Uuid) -> sqlx::Result<()> {
    sqlx::query!("DELETE FROM app.session WHERE id = $1", session_id).execute(pool).await?;
    Ok(())
}

pub async fn delete_expired_sessions(pool: &PgPool) -> sqlx::Result<u64> {
    Ok(sqlx::query!("DELETE FROM app.session WHERE expires_at <= now()").execute(pool).await?.rows_affected())
}

pub async fn find_user_by_id(pool: &PgPool, user_id: Uuid) -> sqlx::Result<Option<UserRow>> {
    sqlx::query_as!(
        UserRow,
        "SELECT id, email, password_hash, totp_secret, totp_enabled, totp_last_step
         FROM app.admin_user WHERE id = $1",
        user_id
    )
    .fetch_optional(pool)
    .await
}

/// Stores a fresh, not yet enforced two-factor secret. Returns `false` when
/// two-factor is already on (it must be turned off first).
pub async fn begin_totp_enrolment(pool: &PgPool, user_id: Uuid, secret: &str) -> sqlx::Result<bool> {
    let result = sqlx::query!(
        "UPDATE app.admin_user SET totp_secret = $2, totp_last_step = NULL, updated_at = now()
         WHERE id = $1 AND NOT totp_enabled",
        user_id,
        secret
    )
    .execute(pool)
    .await?;
    Ok(result.rows_affected() == 1)
}

/// Turns two-factor on, recording the step of the code that proved possession.
pub async fn enable_totp(pool: &PgPool, user_id: Uuid, step: i64) -> sqlx::Result<bool> {
    let result = sqlx::query!(
        "UPDATE app.admin_user SET totp_enabled = true, totp_last_step = $2, updated_at = now()
         WHERE id = $1 AND NOT totp_enabled AND totp_secret IS NOT NULL",
        user_id,
        step
    )
    .execute(pool)
    .await?;
    Ok(result.rows_affected() == 1)
}

/// Turns two-factor off and forgets the secret.
pub async fn disable_totp(pool: &PgPool, user_id: Uuid) -> sqlx::Result<()> {
    sqlx::query!(
        "UPDATE app.admin_user SET totp_enabled = false, totp_secret = NULL, totp_last_step = NULL, updated_at = now()
         WHERE id = $1",
        user_id
    )
    .execute(pool)
    .await?;
    Ok(())
}

pub struct SessionListRow {
    pub id: Uuid,
    pub user_agent: Option<String>,
    pub created_at: DateTime<Utc>,
    pub last_seen_at: DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
}

/// A user's unexpired sessions, most recently used first.
pub async fn list_sessions(pool: &PgPool, user_id: Uuid) -> sqlx::Result<Vec<SessionListRow>> {
    sqlx::query_as!(
        SessionListRow,
        "SELECT id, user_agent, created_at, last_seen_at, expires_at
         FROM app.session WHERE user_id = $1 AND expires_at > now() ORDER BY last_seen_at DESC",
        user_id
    )
    .fetch_all(pool)
    .await
}

/// Ends one of a user's sessions. Returns `false` when it is not theirs or does not exist.
pub async fn delete_session_of(pool: &PgPool, user_id: Uuid, session_id: Uuid) -> sqlx::Result<bool> {
    let result = sqlx::query!("DELETE FROM app.session WHERE id = $2 AND user_id = $1", user_id, session_id)
        .execute(pool)
        .await?;
    Ok(result.rows_affected() == 1)
}

/// Ends every session of a user except `keep`. Returns how many were ended.
pub async fn delete_other_sessions(pool: &PgPool, user_id: Uuid, keep: Uuid) -> sqlx::Result<u64> {
    let result =
        sqlx::query!("DELETE FROM app.session WHERE user_id = $1 AND id <> $2", user_id, keep).execute(pool).await?;
    Ok(result.rows_affected())
}
