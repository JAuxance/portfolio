//! Admin sessions over HTTP: the cookie, the guard in front of every admin
//! route, and the CSRF checks on anything that changes state.

use crate::{
    auth::token,
    db,
    error::ApiError,
    state::{AppState, Settings},
};
use axum::{
    extract::{FromRequestParts, Request, State},
    http::{HeaderMap, HeaderValue, Method, header, request::Parts},
    middleware::Next,
    response::Response,
};
use chrono::{DateTime, Utc};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use uuid::Uuid;

/// Header the admin UI must send, with the token from `GET /api/admin/session`,
/// on every request that is not a plain read.
pub const CSRF_HEADER: &str = "x-csrf-token";

/// The authenticated admin, attached to the request by [`require_admin`].
#[derive(Debug, Clone)]
pub struct AdminSession {
    pub session_id: Uuid,
    pub user_id: Uuid,
    pub email: String,
    pub csrf_token: String,
    pub totp_enabled: bool,
    pub expires_at: DateTime<Utc>,
}

impl From<db::auth::SessionRow> for AdminSession {
    fn from(row: db::auth::SessionRow) -> Self {
        Self {
            session_id: row.session_id,
            user_id: row.user_id,
            email: row.email,
            csrf_token: row.csrf_token,
            totp_enabled: row.totp_enabled,
            expires_at: row.expires_at,
        }
    }
}

// ───────────────────────────── cookie ─────────────────────────────

/// `__Host-` binds the cookie to this exact host over HTTPS and forbids a
/// `Domain` attribute. Browsers only accept it with `Secure`, so plain-HTTP
/// development uses an unprefixed name.
pub fn cookie_name(settings: &Settings) -> &'static str {
    if settings.insecure_cookies { "session" } else { "__Host-session" }
}

fn cookie(settings: &Settings, value: &str, max_age_seconds: i64) -> HeaderValue {
    let secure = if settings.insecure_cookies { "" } else { "; Secure" };
    let text = format!(
        "{}={value}; Path=/; HttpOnly; SameSite=Strict; Max-Age={max_age_seconds}{secure}",
        cookie_name(settings)
    );
    HeaderValue::from_str(&text).expect("cookie values are ASCII")
}

pub fn session_cookie(settings: &Settings, token: &str) -> HeaderValue {
    cookie(settings, token, settings.session_ttl.num_seconds())
}

pub fn expired_cookie(settings: &Settings) -> HeaderValue {
    cookie(settings, "", 0)
}

/// Value of the cookie called `name` in a `Cookie` request header.
pub fn read_cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find_map(|(key, value)| (key == name).then_some(value))
}

// ───────────────────────────── checks ─────────────────────────────

fn changes_state(method: &Method) -> bool {
    !matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS)
}

/// A browser always sends `Origin` on cross-site state-changing requests.
/// When the header is there it must be one of ours; a non-browser client that
/// omits it still has to present the CSRF token.
pub fn origin_allowed(headers: &HeaderMap, settings: &Settings) -> bool {
    match headers.get(header::ORIGIN).map(|value| value.to_str()) {
        None => true,
        Some(Ok(origin)) => settings.allowed_origins.iter().any(|allowed| allowed.eq_ignore_ascii_case(origin)),
        Some(Err(_)) => false,
    }
}

/// Looks up the session a request carries, if it is still valid.
pub async fn current_session(state: &AppState, headers: &HeaderMap) -> Result<Option<AdminSession>, ApiError> {
    let Some(token) = read_cookie(headers, cookie_name(&state.settings)) else {
        return Ok(None);
    };
    // Tokens are 64 hex characters; anything else cannot be ours.
    if token.len() != 64 {
        return Ok(None);
    }
    let row = db::auth::find_live_session(&state.pool, &token::digest_of(token)).await.map_err(anyhow::Error::from)?;
    Ok(row.map(AdminSession::from))
}

/// Guard for every `/api/admin` route: a live session, and for anything that
/// changes state, an allowed origin plus the session's CSRF token.
pub async fn require_admin(
    State(state): State<AppState>,
    mut request: Request,
    next: Next,
) -> Result<Response, ApiError> {
    let session = current_session(&state, request.headers()).await?.ok_or(ApiError::Unauthorized)?;

    if changes_state(request.method()) {
        if !origin_allowed(request.headers(), &state.settings) {
            return Err(ApiError::Forbidden("origin_not_allowed"));
        }
        let presented = request.headers().get(CSRF_HEADER).and_then(|value| value.to_str().ok()).unwrap_or("");
        if !token::constant_time_eq(presented, &session.csrf_token) {
            return Err(ApiError::Forbidden("csrf_token_invalid"));
        }
    }

    // Bookkeeping only: a failure here must not fail the request.
    if let Err(error) = db::auth::touch_session(&state.pool, session.session_id).await {
        tracing::warn!(?error, "could not record session activity");
    }

    request.extensions_mut().insert(session);
    Ok(next.run(request).await)
}

// ───────────────────────────── client address ─────────────────────────────

/// Address of the client, for rate limiting.
pub struct ClientIp(pub IpAddr);

impl FromRequestParts<AppState> for ClientIp {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Self::Rejection> {
        let forwarded = state
            .settings
            .trust_forwarded_for
            .then(|| parts.headers.get("x-forwarded-for"))
            .flatten()
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.split(',').next())
            .and_then(|first| first.trim().parse::<IpAddr>().ok());
        let connected =
            parts.extensions.get::<axum::extract::ConnectInfo<SocketAddr>>().map(|connection| connection.0.ip());
        Ok(ClientIp(forwarded.or(connected).unwrap_or(IpAddr::V4(Ipv4Addr::UNSPECIFIED))))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(pairs: &[(&'static str, &'static str)]) -> HeaderMap {
        let mut map = HeaderMap::new();
        for (name, value) in pairs {
            map.append(*name, HeaderValue::from_static(value));
        }
        map
    }

    #[test]
    fn reads_the_named_cookie_among_others() {
        let map = headers(&[("cookie", "theme=dark; session=abc123; other=x"), ("cookie", "late=1")]);
        assert_eq!(read_cookie(&map, "session"), Some("abc123"));
        assert_eq!(read_cookie(&map, "late"), Some("1"));
        assert_eq!(read_cookie(&map, "sess"), None);
        assert_eq!(read_cookie(&HeaderMap::new(), "session"), None);
    }

    #[test]
    fn cookie_attributes_follow_the_security_setting() {
        let mut settings = Settings::local();
        let dev = session_cookie(&settings, "tok");
        assert_eq!(dev.to_str().unwrap(), "session=tok; Path=/; HttpOnly; SameSite=Strict; Max-Age=3600");

        settings.insecure_cookies = false;
        let prod = session_cookie(&settings, "tok");
        assert_eq!(
            prod.to_str().unwrap(),
            "__Host-session=tok; Path=/; HttpOnly; SameSite=Strict; Max-Age=3600; Secure"
        );
        assert!(expired_cookie(&settings).to_str().unwrap().contains("Max-Age=0"));
    }

    #[test]
    fn origin_must_be_ours_when_present() {
        let settings = Settings::local();
        assert!(origin_allowed(&HeaderMap::new(), &settings));
        assert!(origin_allowed(&headers(&[("origin", "http://localhost:3000")]), &settings));
        assert!(!origin_allowed(&headers(&[("origin", "https://evil.example")]), &settings));
        assert!(!origin_allowed(&headers(&[("origin", "null")]), &settings));
    }
}
