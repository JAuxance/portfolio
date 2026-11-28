//! End-to-end tests of the HTTP API against a real PostgreSQL.
//!
//! `#[sqlx::test]` gives each test its own freshly migrated database, so tests
//! are independent and can run in parallel. Requires `DATABASE_URL` to point
//! at a role allowed to create databases (see `infra/compose.dev.yml`).

use axum::{
    Router,
    body::Body,
    http::{HeaderMap, Method, Request, StatusCode, header},
};
use http_body_util::BodyExt;
use portfolio_api::{
    auth::totp,
    db, http,
    state::{AppState, Settings},
};
use serde_json::{Value, json};
use sqlx::PgPool;
use tower::ServiceExt;

const ORIGIN: &str = "http://localhost:3000";
const EMAIL: &str = "admin@example.com";
const PASSWORD: &str = "a long test password";
/// RFC 6238's reference secret ("12345678901234567890").
const TOTP_SECRET: &str = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

struct TestApp {
    router: Router,
    pool: PgPool,
}

/// Credentials of a signed-in admin.
#[derive(Clone)]
struct Login {
    cookie: String,
    csrf: String,
}

struct Reply {
    status: StatusCode,
    headers: HeaderMap,
    body: Value,
}

impl Reply {
    fn code(&self) -> &str {
        self.body["code"].as_str().unwrap_or("")
    }

    fn error_codes(&self) -> Vec<(String, String)> {
        self.body["errors"]
            .as_array()
            .map(|errors| {
                errors
                    .iter()
                    .map(|e| (e["path"].as_str().unwrap().to_owned(), e["code"].as_str().unwrap().to_owned()))
                    .collect()
            })
            .unwrap_or_default()
    }
}

impl TestApp {
    async fn new(pool: PgPool) -> Self {
        // A bcrypt hash at the lowest cost: fast, and it exercises the upgrade path v1 accounts take.
        let hash = bcrypt::hash(PASSWORD, 4).unwrap();
        db::auth::create_user(&pool, EMAIL, &hash).await.unwrap();
        Self { router: http::router(AppState::new(pool.clone(), Settings::local())), pool }
    }

    async fn send(&self, request: Request<Body>) -> Reply {
        let response = self.router.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let headers = response.headers().clone();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let body = if bytes.is_empty() { Value::Null } else { serde_json::from_slice(&bytes).unwrap_or(Value::Null) };
        Reply { status, headers, body }
    }

    fn request(method: Method, uri: &str, body: Option<&Value>, login: Option<&Login>) -> Request<Body> {
        let mut builder = Request::builder().method(method).uri(uri).header(header::ORIGIN, ORIGIN);
        if let Some(login) = login {
            builder = builder.header(header::COOKIE, &login.cookie).header("x-csrf-token", &login.csrf);
        }
        match body {
            Some(json) => {
                builder.header(header::CONTENT_TYPE, "application/json").body(Body::from(json.to_string())).unwrap()
            }
            None => builder.body(Body::empty()).unwrap(),
        }
    }

    async fn get(&self, uri: &str, login: Option<&Login>) -> Reply {
        self.send(Self::request(Method::GET, uri, None, login)).await
    }

    async fn call(&self, method: Method, uri: &str, body: Value, login: &Login) -> Reply {
        self.send(Self::request(method, uri, Some(&body), Some(login))).await
    }

    async fn try_login(&self, body: Value) -> Reply {
        self.send(Self::request(Method::POST, "/api/auth/login", Some(&body), None)).await
    }

    async fn login(&self) -> Login {
        let reply = self.try_login(json!({ "email": EMAIL, "password": PASSWORD })).await;
        assert_eq!(reply.status, StatusCode::OK, "{:?}", reply.body);
        let set_cookie = reply.headers[header::SET_COOKIE].to_str().unwrap();
        let cookie = set_cookie.split(';').next().unwrap().to_owned();
        Login { cookie, csrf: reply.body["csrfToken"].as_str().unwrap().to_owned() }
    }
}

fn profile_body() -> Value {
    json!({
        "name": "Auxance Jourdan",
        "handle": "Auxance",
        "emailPublic": "hello@example.com",
        "github": "github.com/JAuxance",
        "linkedin": null,
        "twitter": "  ",
        "readcv": null,
        "abstract": { "en": "Full-stack developer in training.", "fr": "Développeur full-stack en formation." },
        "contactBlurb": { "en": "Open to conversations.", "fr": "Ouvert aux échanges." },
        "defaultLocale": "en"
    })
}

fn project_body(slug: &str) -> Value {
    json!({
        "slug": slug,
        "name": { "en": format!("Project {slug}"), "fr": format!("Projet {slug}") },
        "tagline": { "en": "A tagline.", "fr": "Une accroche." },
        "status": "shipped",
        "stack": ["Rust", " Tauri ", ""],
        "liveUrl": "example.com/app",
        "repoUrl": null,
        "context": [{ "en": "First paragraph.", "fr": "Premier paragraphe." }],
        "architecture": [{ "layer": "Core", "primary": "Rust", "notes": { "en": "Fast.", "fr": "Rapide." } }],
        "decisions": [{ "n": "01", "title": { "en": "Local first", "fr": "Local d'abord" }, "body": { "en": "Why.", "fr": "Pourquoi." } }],
        "lessons": [{ "label": "TECHNICAL", "text": { "en": "Learned.", "fr": "Appris." } }],
        "heroMedia": "/projects/stela.webm",
        "timeline": { "en": "2026", "fr": "2026" },
        "role": { "en": " ", "fr": null }
    })
}

// ───────────────────────────── authentication ─────────────────────────────

#[sqlx::test]
async fn login_opens_a_session(pool: PgPool) {
    let app = TestApp::new(pool).await;

    let anonymous = app.get("/api/admin/session", None).await;
    assert_eq!(anonymous.status, StatusCode::UNAUTHORIZED);
    assert_eq!(anonymous.headers[header::CONTENT_TYPE], "application/problem+json");

    let reply = app.try_login(json!({ "email": "  ADMIN@example.com ", "password": PASSWORD })).await;
    assert_eq!(reply.status, StatusCode::OK);
    let cookie = reply.headers[header::SET_COOKIE].to_str().unwrap();
    assert!(cookie.starts_with("session="), "{cookie}");
    assert!(cookie.contains("HttpOnly") && cookie.contains("SameSite=Strict"), "{cookie}");
    assert_eq!(reply.body["email"], EMAIL);
    assert_eq!(reply.body["totpEnabled"], false);

    let login = Login {
        cookie: cookie.split(';').next().unwrap().to_owned(),
        csrf: reply.body["csrfToken"].as_str().unwrap().to_owned(),
    };
    let session = app.get("/api/admin/session", Some(&login)).await;
    assert_eq!(session.status, StatusCode::OK);
    assert_eq!(session.body["csrfToken"], login.csrf);

    // Only a digest of the token is stored.
    let token = login.cookie.trim_start_matches("session=");
    let stored: Vec<u8> =
        sqlx::query_scalar("SELECT token_digest FROM app.session").fetch_one(&app.pool).await.unwrap();
    assert_ne!(stored, token.as_bytes());
    assert_eq!(stored.len(), 32);
}

#[sqlx::test]
async fn wrong_password_and_unknown_account_look_the_same(pool: PgPool) {
    let app = TestApp::new(pool).await;
    let wrong = app.try_login(json!({ "email": EMAIL, "password": "not the password" })).await;
    let unknown = app.try_login(json!({ "email": "nobody@example.com", "password": PASSWORD })).await;
    for reply in [&wrong, &unknown] {
        assert_eq!(reply.status, StatusCode::UNAUTHORIZED);
        assert_eq!(reply.code(), "invalid_credentials");
        assert!(!reply.headers.contains_key(header::SET_COOKIE));
    }
    assert_eq!(wrong.body, unknown.body);
}

#[sqlx::test]
async fn first_login_upgrades_the_legacy_hash(pool: PgPool) {
    let app = TestApp::new(pool).await;
    let before: String =
        sqlx::query_scalar("SELECT password_hash FROM app.admin_user").fetch_one(&app.pool).await.unwrap();
    assert!(before.starts_with("$2"), "the fixture starts with a bcrypt hash");

    app.login().await;
    let after: String =
        sqlx::query_scalar("SELECT password_hash FROM app.admin_user").fetch_one(&app.pool).await.unwrap();
    assert!(after.starts_with("$argon2id$"), "{after}");

    // The upgraded hash still accepts the same password, and nothing else.
    app.login().await;
    assert_eq!(
        app.try_login(json!({ "email": EMAIL, "password": "something else" })).await.status,
        StatusCode::UNAUTHORIZED
    );
}

#[sqlx::test]
async fn two_factor_is_required_checked_and_single_use(pool: PgPool) {
    let app = TestApp::new(pool).await;
    sqlx::query("UPDATE app.admin_user SET totp_secret = $1, totp_enabled = true")
        .bind(TOTP_SECRET)
        .execute(&app.pool)
        .await
        .unwrap();
    let credentials = |code: Option<&str>| json!({ "email": EMAIL, "password": PASSWORD, "code": code });

    assert_eq!(app.try_login(credentials(None)).await.code(), "totp_required");
    assert_eq!(app.try_login(credentials(Some("  "))).await.code(), "totp_required");
    assert_eq!(app.try_login(credentials(Some("000000"))).await.code(), "totp_invalid");

    // A wrong password is reported as such even with a valid code: the code is never an oracle.
    let now = chrono::Utc::now().timestamp() as u64;
    let code = totp::code_at(TOTP_SECRET, totp::step_at(now));
    let wrong_password = app.try_login(json!({ "email": EMAIL, "password": "nope", "code": code })).await;
    assert_eq!(wrong_password.code(), "invalid_credentials");

    let accepted = app.try_login(credentials(Some(&code))).await;
    assert_eq!(accepted.status, StatusCode::OK, "{:?}", accepted.body);
    assert_eq!(accepted.body["totpEnabled"], true);

    // The same code cannot be replayed, even though it is still inside its time window.
    let replayed = app.try_login(credentials(Some(&code))).await;
    assert_eq!(replayed.status, StatusCode::UNAUTHORIZED);
    assert_eq!(replayed.code(), "totp_invalid");
}

#[sqlx::test]
async fn writes_need_the_csrf_token_and_an_allowed_origin(pool: PgPool) {
    let app = TestApp::new(pool).await;
    let login = app.login().await;
    let put = |origin: &'static str, csrf: Option<String>| {
        let mut builder = Request::builder()
            .method(Method::PUT)
            .uri("/api/admin/profile")
            .header(header::ORIGIN, origin)
            .header(header::COOKIE, &login.cookie)
            .header(header::CONTENT_TYPE, "application/json");
        if let Some(csrf) = csrf {
            builder = builder.header("x-csrf-token", csrf);
        }
        builder.body(Body::from(profile_body().to_string())).unwrap()
    };

    let missing = app.send(put(ORIGIN, None)).await;
    assert_eq!((missing.status, missing.code()), (StatusCode::FORBIDDEN, "csrf_token_invalid"));

    let wrong = app.send(put(ORIGIN, Some("0".repeat(48)))).await;
    assert_eq!((wrong.status, wrong.code()), (StatusCode::FORBIDDEN, "csrf_token_invalid"));

    let foreign = app.send(put("https://evil.example", Some(login.csrf.clone()))).await;
    assert_eq!((foreign.status, foreign.code()), (StatusCode::FORBIDDEN, "origin_not_allowed"));

    // Nothing was written by the refused requests.
    assert_eq!(app.get("/api/public/profile", None).await.status, StatusCode::NOT_FOUND);

    let accepted = app.send(put(ORIGIN, Some(login.csrf.clone()))).await;
    assert_eq!(accepted.status, StatusCode::OK, "{:?}", accepted.body);

    // Reads never need the token.
    let read = Request::get("/api/admin/profile").header(header::COOKIE, &login.cookie).body(Body::empty()).unwrap();
    assert_eq!(app.send(read).await.status, StatusCode::OK);
}

#[sqlx::test]
async fn logout_and_expiry_end_the_session(pool: PgPool) {
    let app = TestApp::new(pool).await;

    let first = app.login().await;
    let logout = app.send(TestApp::request(Method::POST, "/api/auth/logout", None, Some(&first))).await;
    assert_eq!(logout.status, StatusCode::NO_CONTENT);
    assert!(logout.headers[header::SET_COOKIE].to_str().unwrap().contains("Max-Age=0"));
    assert_eq!(app.get("/api/admin/session", Some(&first)).await.status, StatusCode::UNAUTHORIZED);

    let second = app.login().await;
    assert_eq!(app.get("/api/admin/session", Some(&second)).await.status, StatusCode::OK);
    sqlx::query("UPDATE app.session SET expires_at = now() - interval '1 second'").execute(&app.pool).await.unwrap();
    assert_eq!(app.get("/api/admin/session", Some(&second)).await.status, StatusCode::UNAUTHORIZED);
    assert_eq!(db::auth::delete_expired_sessions(&app.pool).await.unwrap(), 1);

    // Signing out twice, or without a session, is not an error.
    let again = app.send(TestApp::request(Method::POST, "/api/auth/logout", None, Some(&second))).await;
    assert_eq!(again.status, StatusCode::NO_CONTENT);
}

#[sqlx::test]
async fn repeated_failures_are_rate_limited_per_address(pool: PgPool) {
    let app = TestApp::new(pool).await;
    let attempt = |ip: &'static str| {
        Request::builder()
            .method(Method::POST)
            .uri("/api/auth/login")
            .header(header::ORIGIN, ORIGIN)
            .header("x-forwarded-for", ip)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({ "email": EMAIL, "password": "wrong" }).to_string()))
            .unwrap()
    };
    for _ in 0..8 {
        assert_eq!(app.send(attempt("203.0.113.7")).await.status, StatusCode::UNAUTHORIZED);
    }
    let blocked = app.send(attempt("203.0.113.7")).await;
    assert_eq!((blocked.status, blocked.code()), (StatusCode::TOO_MANY_REQUESTS, "rate_limited"));
    // Another client is not affected.
    assert_eq!(app.send(attempt("203.0.113.8")).await.status, StatusCode::UNAUTHORIZED);
}

#[sqlx::test]
async fn login_refuses_foreign_origins_and_malformed_bodies(pool: PgPool) {
    let app = TestApp::new(pool).await;
    let foreign = Request::builder()
        .method(Method::POST)
        .uri("/api/auth/login")
        .header(header::ORIGIN, "https://evil.example")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({ "email": EMAIL, "password": PASSWORD }).to_string()))
        .unwrap();
    let reply = app.send(foreign).await;
    assert_eq!((reply.status, reply.code()), (StatusCode::FORBIDDEN, "origin_not_allowed"));

    let malformed = app.try_login(json!({ "email": EMAIL })).await;
    assert_eq!((malformed.status, malformed.code()), (StatusCode::BAD_REQUEST, "invalid_body"));
    assert!(malformed.body["detail"].as_str().unwrap().contains("password"));

    let extra = app.try_login(json!({ "email": EMAIL, "password": PASSWORD, "admin": true })).await;
    assert_eq!(extra.status, StatusCode::BAD_REQUEST);
}

// ───────────────────────────── profile ─────────────────────────────

#[sqlx::test]
async fn profile_is_saved_normalised_and_published(pool: PgPool) {
    let app = TestApp::new(pool).await;
    let login = app.login().await;

    assert_eq!(app.get("/api/admin/profile", Some(&login)).await.status, StatusCode::NOT_FOUND);

    let saved = app.call(Method::PUT, "/api/admin/profile", profile_body(), &login).await;
    assert_eq!(saved.status, StatusCode::OK, "{:?}", saved.body);
    assert_eq!(saved.body["github"], "https://github.com/JAuxance", "a missing scheme is added");
    assert_eq!(saved.body["twitter"], Value::Null, "blank becomes absent");
    assert_eq!(saved.body["abstract"]["fr"], "Développeur full-stack en formation.");

    let public = app.get("/api/public/profile", None).await;
    assert_eq!(public.status, StatusCode::OK);
    assert_eq!(public.body["name"], "Auxance Jourdan");
    assert_eq!(public.body["defaultLocale"], "en");

    // Saving again replaces the single row.
    let mut changed = profile_body();
    changed["handle"] = json!("Aux");
    assert_eq!(app.call(Method::PUT, "/api/admin/profile", changed, &login).await.body["handle"], "Aux");
    let rows: i64 = sqlx::query_scalar("SELECT count(*) FROM app.profile").fetch_one(&app.pool).await.unwrap();
    assert_eq!(rows, 1);
}

#[sqlx::test]
async fn profile_validation_reports_every_field(pool: PgPool) {
    let app = TestApp::new(pool).await;
    let login = app.login().await;
    let mut body = profile_body();
    body["name"] = json!("   ");
    body["emailPublic"] = json!("not-an-email");
    body["github"] = json!("javascript://alert(1)");
    body["abstract"]["fr"] = json!("");

    let reply = app.call(Method::PUT, "/api/admin/profile", body, &login).await;
    assert_eq!((reply.status, reply.code()), (StatusCode::UNPROCESSABLE_ENTITY, "validation_failed"));
    let pairs = |pairs: &[(&str, &str)]| pairs.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect::<Vec<_>>();
    assert_eq!(
        reply.error_codes(),
        pairs(&[
            ("name", "required"),
            ("emailPublic", "invalid_email"),
            ("github", "invalid_url"),
            ("abstract.fr", "required"),
        ])
    );
    assert_eq!(app.get("/api/public/profile", None).await.status, StatusCode::NOT_FOUND);
}

// ───────────────────────────── projects ─────────────────────────────

#[sqlx::test]
async fn projects_are_created_listed_and_read(pool: PgPool) {
    let app = TestApp::new(pool).await;
    let login = app.login().await;

    let created = app.call(Method::POST, "/api/admin/projects", project_body("stela"), &login).await;
    assert_eq!(created.status, StatusCode::CREATED, "{:?}", created.body);
    let project = &created.body;
    assert_eq!(project["slug"], "stela");
    assert_eq!(project["position"], 0);
    assert_eq!(project["published"], true, "published by default");
    assert_eq!(project["stack"], json!(["Rust", "Tauri"]), "entries are trimmed, blanks dropped");
    assert_eq!(project["liveUrl"], "https://example.com/app");
    assert_eq!(project["role"], json!({ "en": null, "fr": null }));
    assert_eq!(project["decisions"][0]["title"]["fr"], "Local d'abord");
    assert_eq!(project["contextLabel"], json!({ "en": null, "fr": null }));

    let id = project["id"].as_str().unwrap();
    let fetched = app.get(&format!("/api/admin/projects/{id}"), Some(&login)).await;
    assert_eq!(fetched.body, created.body);

    let mut draft = project_body("draft");
    draft["published"] = json!(false);
    let second = app.call(Method::POST, "/api/admin/projects", draft, &login).await;
    assert_eq!(second.body["position"], 1);

    let admin_list = app.get("/api/admin/projects", Some(&login)).await;
    assert_eq!(admin_list.body.as_array().unwrap().len(), 2);

    // Visitors only ever see published projects.
    let public_list = app.get("/api/public/projects", None).await;
    let slugs: Vec<&str> = public_list.body.as_array().unwrap().iter().map(|p| p["slug"].as_str().unwrap()).collect();
    assert_eq!(slugs, ["stela"]);
    assert_eq!(app.get("/api/public/projects/draft", None).await.status, StatusCode::NOT_FOUND);
    assert_eq!(app.get("/api/public/projects/stela", None).await.status, StatusCode::OK);
}

#[sqlx::test]
async fn project_writes_are_validated(pool: PgPool) {
    let app = TestApp::new(pool).await;
    let login = app.login().await;
    app.call(Method::POST, "/api/admin/projects", project_body("stela"), &login).await;

    let duplicate = app.call(Method::POST, "/api/admin/projects", project_body("stela"), &login).await;
    assert_eq!(duplicate.status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(duplicate.error_codes(), [("slug".to_owned(), "taken".to_owned())]);

    let mut invalid = project_body("Bad Slug");
    invalid["name"]["fr"] = json!("");
    invalid["architecture"][0]["notes"]["en"] = json!(" ");
    invalid["liveUrl"] = json!("ftp://example.com");
    let reply = app.call(Method::POST, "/api/admin/projects", invalid, &login).await;
    let paths: Vec<String> = reply.error_codes().into_iter().map(|(path, _)| path).collect();
    assert_eq!(paths, ["slug", "name.fr", "liveUrl", "architecture.0.notes.en"]);

    let mut unknown_status = project_body("other");
    unknown_status["status"] = json!("abandoned");
    let reply = app.call(Method::POST, "/api/admin/projects", unknown_status, &login).await;
    assert_eq!((reply.status, reply.code()), (StatusCode::BAD_REQUEST, "invalid_body"));

    let missing = app
        .call(Method::PUT, "/api/admin/projects/00000000-0000-0000-0000-000000000000", project_body("x"), &login)
        .await;
    assert_eq!(missing.status, StatusCode::NOT_FOUND);

    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM app.project").fetch_one(&app.pool).await.unwrap();
    assert_eq!(count, 1, "no invalid write reached the table");
}

#[sqlx::test]
async fn only_one_project_is_featured(pool: PgPool) {
    let app = TestApp::new(pool).await;
    let login = app.login().await;

    let mut first = project_body("first");
    first["featured"] = json!(true);
    let first = app.call(Method::POST, "/api/admin/projects", first, &login).await;
    assert_eq!(first.body["featured"], true);

    let mut second = project_body("second");
    second["featured"] = json!(true);
    let second = app.call(Method::POST, "/api/admin/projects", second, &login).await;
    assert_eq!(second.status, StatusCode::CREATED, "{:?}", second.body);

    let featured = |list: &Value| -> Vec<String> {
        list.as_array()
            .unwrap()
            .iter()
            .filter(|p| p["featured"] == true)
            .map(|p| p["slug"].as_str().unwrap().to_owned())
            .collect()
    };
    assert_eq!(featured(&app.get("/api/admin/projects", Some(&login)).await.body), ["second"]);

    // Featuring the first one again through an update moves the flag back.
    let id = first.body["id"].as_str().unwrap();
    let mut update = project_body("first");
    update["featured"] = json!(true);
    let updated = app.call(Method::PUT, &format!("/api/admin/projects/{id}"), update, &login).await;
    assert_eq!(updated.status, StatusCode::OK, "{:?}", updated.body);
    assert_eq!(featured(&app.get("/api/admin/projects", Some(&login)).await.body), ["first"]);
}

#[sqlx::test]
async fn projects_are_reordered_updated_and_deleted(pool: PgPool) {
    let app = TestApp::new(pool).await;
    let login = app.login().await;
    let mut ids = Vec::new();
    for slug in ["a", "b", "c"] {
        let created = app.call(Method::POST, "/api/admin/projects", project_body(slug), &login).await;
        ids.push(created.body["id"].as_str().unwrap().to_owned());
    }
    let order = |list: &Value| -> Vec<String> {
        list.as_array().unwrap().iter().map(|p| p["slug"].as_str().unwrap().to_owned()).collect()
    };

    let reordered =
        app.call(Method::PUT, "/api/admin/projects/order", json!({ "ids": [ids[2], ids[0], ids[1]] }), &login).await;
    assert_eq!(reordered.status, StatusCode::NO_CONTENT, "{:?}", reordered.body);
    assert_eq!(order(&app.get("/api/public/projects", None).await.body), ["c", "a", "b"]);

    // Neighbours follow the display order.
    let page = app.get("/api/public/projects/a", None).await;
    assert_eq!(page.body["previous"]["slug"], "c");
    assert_eq!(page.body["next"]["slug"], "b");
    assert_eq!(app.get("/api/public/projects/c", None).await.body["previous"], Value::Null);

    // A partial, duplicated or foreign list is refused and changes nothing.
    for bad in [
        json!({ "ids": [ids[0], ids[1]] }),
        json!({ "ids": [ids[0], ids[0], ids[1]] }),
        json!({ "ids": [ids[0], ids[1], "00000000-0000-0000-0000-000000000000"] }),
    ] {
        let reply = app.call(Method::PUT, "/api/admin/projects/order", bad, &login).await;
        assert_eq!((reply.status, reply.code()), (StatusCode::CONFLICT, "order_mismatch"));
    }
    assert_eq!(order(&app.get("/api/public/projects", None).await.body), ["c", "a", "b"]);

    // Updating keeps the position and renames the slug.
    let renamed =
        app.call(Method::PUT, &format!("/api/admin/projects/{}", ids[0]), project_body("a-renamed"), &login).await;
    assert_eq!(renamed.status, StatusCode::OK, "{:?}", renamed.body);
    assert_eq!(renamed.body["position"], 1);
    assert_eq!(order(&app.get("/api/public/projects", None).await.body), ["c", "a-renamed", "b"]);

    let deleted = app
        .send(TestApp::request(Method::DELETE, &format!("/api/admin/projects/{}", ids[2]), None, Some(&login)))
        .await;
    assert_eq!(deleted.status, StatusCode::NO_CONTENT);
    let gone = app
        .send(TestApp::request(Method::DELETE, &format!("/api/admin/projects/{}", ids[2]), None, Some(&login)))
        .await;
    assert_eq!(gone.status, StatusCode::NOT_FOUND);
    assert_eq!(order(&app.get("/api/public/projects", None).await.body), ["a-renamed", "b"]);
}
