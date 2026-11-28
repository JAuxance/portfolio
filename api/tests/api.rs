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
    /// An app with its own empty uploads directory and a 64 KiB upload limit.
    async fn with_uploads(pool: PgPool) -> (Self, std::path::PathBuf) {
        let directory = std::env::temp_dir().join(format!("portfolio-api-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&directory).unwrap();
        let hash = bcrypt::hash(PASSWORD, 4).unwrap();
        db::auth::create_user(&pool, EMAIL, &hash).await.unwrap();
        let settings = Settings { uploads_dir: directory.clone(), max_upload_bytes: 64 * 1024, ..Settings::local() };
        (Self { router: http::router(AppState::new(pool.clone(), settings)), pool }, directory)
    }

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

// ───────────────────────────── simple collections ─────────────────────────────

fn now_body(title: &str) -> Value {
    json!({
        "label": " BUILDING ",
        "title": { "en": title, "fr": format!("{title} (fr)") },
        "body": { "en": "Body.", "fr": "Corps." },
        "stack": " Flask · PostgreSQL "
    })
}

fn topic_body(title: &str) -> Value {
    json!({ "number": "01", "title": { "en": title, "fr": format!("{title} (fr)") }, "body": { "en": "Body.", "fr": "Corps." } })
}

fn reference_body(citation: &str) -> Value {
    json!({ "citation": citation })
}

fn station_body(title: &str) -> Value {
    json!({
        "year": "2026",
        "institution": { "en": title, "fr": format!("{title} (fr)") },
        "objective": { "en": "Objective.", "fr": "Objectif." },
        "state": "current"
    })
}

/// Field that names an entry in each collection's JSON, to read lists back.
fn label_of(entry: &Value) -> String {
    for path in ["/title/en", "/institution/en", "/citation"] {
        if let Some(text) = entry.pointer(path).and_then(Value::as_str) {
            return text.to_owned();
        }
    }
    panic!("no label in {entry}");
}

/// A collection under test: its admin path, a body builder, and the JSON
/// pointer of one required field.
type Collection = (&'static str, fn(&str) -> Value, &'static str);

#[sqlx::test]
async fn every_simple_collection_supports_the_same_operations(pool: PgPool) {
    let app = TestApp::new(pool).await;
    let login = app.login().await;
    let collections: [Collection; 4] = [
        ("/api/admin/now-items", now_body, "/title/fr"),
        ("/api/admin/research-topics", topic_body, "/body/en"),
        ("/api/admin/references", reference_body, "/citation"),
        ("/api/admin/trajectory", station_body, "/objective/fr"),
    ];

    for (base, body, required_field) in collections {
        assert_eq!(app.get(base, None).await.status, StatusCode::UNAUTHORIZED, "{base}");

        let mut ids = Vec::new();
        for (index, name) in ["first", "second", "third"].into_iter().enumerate() {
            let created = app.call(Method::POST, base, body(name), &login).await;
            assert_eq!(created.status, StatusCode::CREATED, "{base}: {:?}", created.body);
            assert_eq!(created.body["position"], index, "{base}: appended at the end");
            ids.push(created.body["id"].as_str().unwrap().to_owned());
        }
        let names = |list: &Value| -> Vec<String> { list.as_array().unwrap().iter().map(label_of).collect() };
        assert_eq!(names(&app.get(base, Some(&login)).await.body), ["first", "second", "third"], "{base}");

        // Every field is required, in both languages.
        let mut invalid = body("invalid");
        *invalid.pointer_mut(required_field).unwrap() = json!("  ");
        let reply = app.call(Method::POST, base, invalid, &login).await;
        assert_eq!((reply.status, reply.code()), (StatusCode::UNPROCESSABLE_ENTITY, "validation_failed"), "{base}");
        let expected_path = required_field.trim_start_matches('/').replace('/', ".");
        assert_eq!(reply.error_codes(), [(expected_path, "required".to_owned())], "{base}");

        let updated = app.call(Method::PUT, &format!("{base}/{}", ids[1]), body("renamed"), &login).await;
        assert_eq!(updated.status, StatusCode::OK, "{base}: {:?}", updated.body);
        assert_eq!(label_of(&updated.body), "renamed");
        assert_eq!(updated.body["position"], 1, "{base}: an update keeps the position");
        assert_eq!(app.get(&format!("{base}/{}", ids[1]), Some(&login)).await.body, updated.body);

        let order = json!({ "ids": [ids[2], ids[1], ids[0]] });
        assert_eq!(app.call(Method::PUT, &format!("{base}/order"), order, &login).await.status, StatusCode::NO_CONTENT);
        assert_eq!(names(&app.get(base, Some(&login)).await.body), ["third", "renamed", "first"], "{base}");

        let partial = app.call(Method::PUT, &format!("{base}/order"), json!({ "ids": [ids[0]] }), &login).await;
        assert_eq!((partial.status, partial.code()), (StatusCode::CONFLICT, "order_mismatch"), "{base}");

        let delete = |id: &str| TestApp::request(Method::DELETE, &format!("{base}/{id}"), None, Some(&login));
        assert_eq!(app.send(delete(&ids[0])).await.status, StatusCode::NO_CONTENT, "{base}");
        assert_eq!(app.send(delete(&ids[0])).await.status, StatusCode::NOT_FOUND, "{base}");
        assert_eq!(names(&app.get(base, Some(&login)).await.body), ["third", "renamed"], "{base}");
    }

    // Text is trimmed on the way in.
    let item = app.call(Method::POST, "/api/admin/now-items", now_body("trim"), &login).await;
    assert_eq!(item.body["label"], "BUILDING");
    assert_eq!(item.body["stack"], "Flask · PostgreSQL");
    assert_eq!(item.body["published"], true);
}

#[sqlx::test]
async fn the_site_aggregate_only_carries_published_content(pool: PgPool) {
    let app = TestApp::new(pool).await;
    let login = app.login().await;

    let empty = app.get("/api/public/site", None).await;
    assert_eq!(empty.status, StatusCode::OK);
    assert_eq!(empty.body["profile"], Value::Null);
    assert_eq!(empty.body["book"], Value::Null);
    assert_eq!(empty.body["projects"], json!([]));

    app.call(Method::PUT, "/api/admin/profile", profile_body(), &login).await;
    let draft = |mut body: Value| {
        body["published"] = json!(false);
        body
    };
    app.call(Method::POST, "/api/admin/projects", project_body("shown"), &login).await;
    app.call(Method::POST, "/api/admin/projects", draft(project_body("hidden")), &login).await;
    app.call(Method::POST, "/api/admin/now-items", now_body("shown"), &login).await;
    app.call(Method::POST, "/api/admin/now-items", draft(now_body("hidden")), &login).await;
    app.call(Method::POST, "/api/admin/research-topics", topic_body("shown"), &login).await;
    app.call(Method::POST, "/api/admin/research-topics", draft(topic_body("hidden")), &login).await;
    app.call(Method::POST, "/api/admin/references", reference_body("shown"), &login).await;
    app.call(Method::POST, "/api/admin/references", draft(reference_body("hidden")), &login).await;
    app.call(Method::POST, "/api/admin/trajectory", station_body("Holberton"), &login).await;

    let site = app.get("/api/public/site", None).await.body;
    assert_eq!(site["profile"]["handle"], "Auxance");
    let labels = |list: &Value| -> Vec<String> { list.as_array().unwrap().iter().map(label_of).collect() };
    assert_eq!(site["projects"].as_array().unwrap().len(), 1);
    assert_eq!(site["projects"][0]["slug"], "shown");
    assert_eq!(labels(&site["now"]), ["shown"]);
    assert_eq!(labels(&site["research"]["topics"]), ["shown"]);
    assert_eq!(labels(&site["research"]["references"]), ["shown"]);
    assert_eq!(labels(&site["trajectory"]), ["Holberton"]);
    assert_eq!(site["trajectory"][0]["state"], "current");

    let sitemap = app.get("/api/public/sitemap", None).await.body;
    assert_eq!(sitemap["projects"].as_array().unwrap().len(), 1);
    assert_eq!(sitemap["projects"][0]["slug"], "shown");
    assert_eq!(sitemap["book"], Value::Null);
    assert_eq!(sitemap["chapters"], json!([]));
}

// ───────────────────────────── book ─────────────────────────────

fn book_body(published: bool) -> Value {
    json!({
        "slug": "  Mon Livre, l'été ! ",
        "title": " Un livre ",
        "subtitle": "  ",
        "description": "Ce que j'ai fini par comprendre.",
        "language": "fr",
        "status": "writing",
        "targetWords": 50000,
        "published": published
    })
}

fn chapter_body(slug: &str, title: &str, html: &str, status: &str) -> Value {
    json!({ "slug": slug, "title": title, "summary": null, "contentHtml": html, "status": status })
}

#[sqlx::test]
async fn the_book_is_created_validated_and_hidden_until_published(pool: PgPool) {
    let app = TestApp::new(pool).await;
    let login = app.login().await;

    assert_eq!(app.get("/api/admin/book", Some(&login)).await.status, StatusCode::NOT_FOUND);
    let no_book = app.send(TestApp::request(Method::POST, "/api/admin/book/chapters", None, Some(&login))).await;
    assert_eq!(no_book.status, StatusCode::NOT_FOUND);

    let mut invalid = book_body(false);
    invalid["title"] = json!(" ");
    invalid["targetWords"] = json!(-1);
    let reply = app.call(Method::PUT, "/api/admin/book", invalid, &login).await;
    let paths: Vec<String> = reply.error_codes().into_iter().map(|(path, _)| path).collect();
    assert_eq!(paths, ["title", "targetWords"]);

    let saved = app.call(Method::PUT, "/api/admin/book", book_body(false), &login).await;
    assert_eq!(saved.status, StatusCode::OK, "{:?}", saved.body);
    assert_eq!(saved.body["slug"], "mon-livre-l-ete", "the slug is derived, accents folded");
    assert_eq!(saved.body["title"], "Un livre");
    assert_eq!(saved.body["subtitle"], Value::Null);

    assert_eq!(app.get("/api/public/book", None).await.status, StatusCode::NOT_FOUND);
    assert_eq!(app.get("/api/public/site", None).await.body["book"], Value::Null);

    // Saving again updates the same book rather than adding one.
    let published = app.call(Method::PUT, "/api/admin/book", book_body(true), &login).await;
    assert_eq!(published.body["id"], saved.body["id"]);
    let public = app.get("/api/public/book", None).await;
    assert_eq!(public.status, StatusCode::OK);
    assert_eq!(public.body["chapters"], json!([]));
    assert_eq!(public.body["totalWords"], 0);
    assert_eq!(app.get("/api/public/site", None).await.body["book"]["book"]["slug"], "mon-livre-l-ete");
}

#[sqlx::test]
async fn chapters_are_sanitised_counted_versioned_and_published(pool: PgPool) {
    let app = TestApp::new(pool).await;
    let login = app.login().await;
    app.call(Method::PUT, "/api/admin/book", book_body(true), &login).await;

    let created = app.send(TestApp::request(Method::POST, "/api/admin/book/chapters", None, Some(&login))).await;
    assert_eq!(created.status, StatusCode::CREATED, "{:?}", created.body);
    let chapter = &created.body;
    assert_eq!((chapter["title"].as_str(), chapter["slug"].as_str()), (Some("Chapitre 1"), Some("chapitre-1")));
    assert_eq!((chapter["status"].as_str(), chapter["version"].as_i64()), (Some("draft"), Some(1)));
    let id = chapter["id"].as_str().unwrap().to_owned();
    let url = format!("/api/admin/book/chapters/{id}");

    // A draft is saved: markup is sanitised, words are counted, a revision is kept.
    let html = "<h2>Début</h2><p onclick=\"x()\">L'encre et l'eau.</p><script>alert(1)</script>";
    let draft = app.call(Method::PUT, &url, chapter_body("Le Début !", " Le début ", html, "draft"), &login).await;
    assert_eq!(draft.status, StatusCode::OK, "{:?}", draft.body);
    assert_eq!(draft.body["slug"], "le-debut");
    assert_eq!(draft.body["title"], "Le début");
    assert_eq!(draft.body["contentHtml"], "<h2>Début</h2><p>L'encre et l'eau.</p>");
    assert_eq!(draft.body["wordCount"], 4);
    assert_eq!(draft.body["version"], 2);
    assert_eq!(draft.body["publishedAt"], Value::Null);

    // Drafts are invisible to visitors, but their words count toward the total.
    assert_eq!(app.get("/api/public/book/chapters/le-debut", None).await.status, StatusCode::NOT_FOUND);
    let overview = app.get("/api/public/book", None).await.body;
    assert_eq!((overview["chapters"].as_array().unwrap().len(), overview["totalWords"].as_i64()), (0, Some(4)));

    // Publishing stamps the date; the text did not change, so neither does the version.
    let published = app.call(Method::PUT, &url, chapter_body("le-debut", "Le début", html, "published"), &login).await;
    assert_eq!(published.body["version"], 2);
    let published_at = published.body["publishedAt"].as_str().expect("a publication date").to_owned();
    let page = app.get("/api/public/book/chapters/le-debut", None).await;
    assert_eq!(page.status, StatusCode::OK);
    assert_eq!(page.body["chapter"]["contentHtml"], "<h2>Début</h2><p>L'encre et l'eau.</p>");
    assert_eq!(page.body["book"]["slug"], "mon-livre-l-ete");
    assert_eq!(app.get("/api/public/book", None).await.body["publishedChapters"], 1);
    assert_eq!(app.get("/api/public/sitemap", None).await.body["chapters"][0]["slug"], "le-debut");

    // Editing a published chapter keeps its original publication date.
    let edited_html = "<p>Une suite, plus longue cette fois.</p>";
    let edited =
        app.call(Method::PUT, &url, chapter_body("le-debut", "Le début", edited_html, "published"), &login).await;
    assert_eq!(edited.body["version"], 3);
    assert_eq!(edited.body["publishedAt"], published_at.as_str());
    assert_eq!(edited.body["wordCount"], 6);

    // A stale editor is refused instead of overwriting newer work.
    let mut stale = chapter_body("le-debut", "Le début", "<p>Écrasement.</p>", "published");
    stale["baseVersion"] = json!(2);
    let conflict = app.call(Method::PUT, &url, stale.clone(), &login).await;
    assert_eq!((conflict.status, conflict.code()), (StatusCode::CONFLICT, "version_conflict"));
    stale["baseVersion"] = json!(3);
    assert_eq!(app.call(Method::PUT, &url, stale, &login).await.body["version"], 4);

    // Sending it back to review unpublishes it.
    let review =
        app.call(Method::PUT, &url, chapter_body("le-debut", "Le début", "<p>Écrasement.</p>", "review"), &login).await;
    assert_eq!(review.body["publishedAt"], Value::Null);
    assert_eq!(app.get("/api/public/book/chapters/le-debut", None).await.status, StatusCode::NOT_FOUND);

    // Revisions: every text change is kept, newest first, and can be brought back.
    let revisions = app.get(&format!("{url}/revisions"), Some(&login)).await.body;
    let versions: Vec<i64> = revisions.as_array().unwrap().iter().map(|r| r["version"].as_i64().unwrap()).collect();
    assert_eq!(versions, [4, 3, 2]);
    let second = app.get(&format!("{url}/revisions/2"), Some(&login)).await.body;
    assert_eq!(second["contentHtml"], "<h2>Début</h2><p>L'encre et l'eau.</p>");
    assert_eq!(app.get(&format!("{url}/revisions/99"), Some(&login)).await.status, StatusCode::NOT_FOUND);

    let restored =
        app.send(TestApp::request(Method::POST, &format!("{url}/revisions/2/restore"), None, Some(&login))).await;
    assert_eq!(restored.status, StatusCode::OK, "{:?}", restored.body);
    assert_eq!(restored.body["contentHtml"], "<h2>Début</h2><p>L'encre et l'eau.</p>");
    assert_eq!(restored.body["version"], 5, "restoring adds a version; nothing is overwritten");
    assert_eq!(restored.body["status"], "review", "restoring text does not change the status");

    // Validation.
    let reply = app.call(Method::PUT, &url, chapter_body("x", "  ", "<p>x</p>", "draft"), &login).await;
    assert_eq!(reply.error_codes(), [("title".to_owned(), "required".to_owned())]);

    // Deleting a chapter takes its revisions with it.
    assert_eq!(
        app.send(TestApp::request(Method::DELETE, &url, None, Some(&login))).await.status,
        StatusCode::NO_CONTENT
    );
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM app.chapter_revision").fetch_one(&app.pool).await.unwrap();
    assert_eq!(left, 0);
}

#[sqlx::test]
async fn chapters_keep_unique_slugs_and_a_reading_order(pool: PgPool) {
    let app = TestApp::new(pool).await;
    let login = app.login().await;
    app.call(Method::PUT, "/api/admin/book", book_body(true), &login).await;

    let mut ids = Vec::new();
    for _ in 0..3 {
        let created = app.send(TestApp::request(Method::POST, "/api/admin/book/chapters", None, Some(&login))).await;
        ids.push(created.body["id"].as_str().unwrap().to_owned());
    }
    let slugs = |list: &Value| -> Vec<String> {
        list.as_array().unwrap().iter().map(|c| c["slug"].as_str().unwrap().to_owned()).collect()
    };
    let admin = app.get("/api/admin/book", Some(&login)).await.body;
    assert_eq!(slugs(&admin["chapters"]), ["chapitre-1", "chapitre-2", "chapitre-3"]);

    // A slug already used in the book is refused.
    let url = |id: &str| format!("/api/admin/book/chapters/{id}");
    let taken = app.call(Method::PUT, &url(&ids[1]), chapter_body("chapitre-1", "Deux", "", "draft"), &login).await;
    assert_eq!(taken.error_codes(), [("slug".to_owned(), "taken".to_owned())]);

    // An empty slug falls back to the chapter's place in the book.
    let fallback = app.call(Method::PUT, &url(&ids[1]), chapter_body(" !! ", "Deux", "", "draft"), &login).await;
    assert_eq!(fallback.body["slug"], "chapitre-2");

    // After a deletion, a new chapter still gets a free slug.
    app.send(TestApp::request(Method::DELETE, &url(&ids[0]), None, Some(&login))).await;
    let fresh = app.send(TestApp::request(Method::POST, "/api/admin/book/chapters", None, Some(&login))).await;
    assert_eq!(fresh.body["slug"], "chapitre-4", "chapitre-3 is taken, so the number moves on");
    let fresh_id = fresh.body["id"].as_str().unwrap().to_owned();

    let order = json!({ "ids": [fresh_id, ids[2], ids[1]] });
    assert_eq!(
        app.call(Method::PUT, "/api/admin/book/chapters/order", order, &login).await.status,
        StatusCode::NO_CONTENT
    );
    let admin = app.get("/api/admin/book", Some(&login)).await.body;
    assert_eq!(slugs(&admin["chapters"]), ["chapitre-4", "chapitre-3", "chapitre-2"]);

    let mismatch = app.call(Method::PUT, "/api/admin/book/chapters/order", json!({ "ids": [ids[2]] }), &login).await;
    assert_eq!((mismatch.status, mismatch.code()), (StatusCode::CONFLICT, "order_mismatch"));

    // Neighbours on a public chapter page only count published chapters.
    for id in [&fresh_id, &ids[1]] {
        let current = app.get(&url(id), Some(&login)).await.body;
        let body = chapter_body(
            current["slug"].as_str().unwrap(),
            current["title"].as_str().unwrap(),
            "<p>Texte.</p>",
            "published",
        );
        assert_eq!(app.call(Method::PUT, &url(id), body, &login).await.status, StatusCode::OK);
    }
    let last = app.get("/api/public/book/chapters/chapitre-2", None).await.body;
    assert_eq!(last["previous"]["slug"], "chapitre-4", "the draft in between is skipped");
    assert_eq!(last["next"], Value::Null);
}

// ───────────────────────────── account security ─────────────────────────────

#[sqlx::test]
async fn changing_the_password_needs_the_current_one_and_ends_other_sessions(pool: PgPool) {
    let app = TestApp::new(pool).await;
    let here = app.login().await;
    let elsewhere = app.login().await;
    let change = |current: &str, new: &str| json!({ "currentPassword": current, "newPassword": new });
    let url = "/api/admin/security/password";

    let wrong = app.call(Method::PUT, url, change("not my password", "a brand new password"), &here).await;
    assert_eq!(wrong.error_codes(), [("currentPassword".to_owned(), "incorrect".to_owned())]);
    let short = app.call(Method::PUT, url, change(PASSWORD, "too short"), &here).await;
    assert_eq!(short.error_codes(), [("newPassword".to_owned(), "too_short".to_owned())]);
    // Nothing changed yet.
    assert_eq!(app.get("/api/admin/session", Some(&elsewhere)).await.status, StatusCode::OK);

    let changed = app.call(Method::PUT, url, change(PASSWORD, "a brand new password"), &here).await;
    assert_eq!(changed.status, StatusCode::NO_CONTENT, "{:?}", changed.body);

    assert_eq!(app.get("/api/admin/session", Some(&here)).await.status, StatusCode::OK, "this session survives");
    assert_eq!(app.get("/api/admin/session", Some(&elsewhere)).await.status, StatusCode::UNAUTHORIZED);
    assert_eq!(app.try_login(json!({ "email": EMAIL, "password": PASSWORD })).await.status, StatusCode::UNAUTHORIZED);
    assert_eq!(
        app.try_login(json!({ "email": EMAIL, "password": "a brand new password" })).await.status,
        StatusCode::OK
    );
}

#[sqlx::test]
async fn two_factor_is_enrolled_enforced_and_removed_with_codes(pool: PgPool) {
    let app = TestApp::new(pool).await;
    let login = app.login().await;
    let post = |path: &'static str, body: Value| app.call(Method::POST, path, body, &login);
    let now = || chrono::Utc::now().timestamp() as u64;

    // Nothing to confirm or disable before enrolment starts.
    let early = post("/api/admin/security/totp/confirm", json!({ "code": "123456" })).await;
    assert_eq!((early.status, early.code()), (StatusCode::CONFLICT, "totp_not_pending"));
    let early = post("/api/admin/security/totp/disable", json!({ "code": "123456" })).await;
    assert_eq!((early.status, early.code()), (StatusCode::CONFLICT, "totp_not_enabled"));

    let setup = post("/api/admin/security/totp/setup", json!({})).await;
    assert_eq!(setup.status, StatusCode::OK, "{:?}", setup.body);
    let secret = setup.body["secret"].as_str().unwrap().to_owned();
    let uri = setup.body["otpauthUri"].as_str().unwrap();
    assert!(uri.starts_with("otpauth://totp/Auxance%20Studio%3Aadmin%40example.com?secret="), "{uri}");
    assert!(uri.contains(&secret));

    // Until confirmed, the secret is not enforced: signing in still needs no code.
    assert_eq!(app.try_login(json!({ "email": EMAIL, "password": PASSWORD })).await.status, StatusCode::OK);

    let wrong = post("/api/admin/security/totp/confirm", json!({ "code": "000000" })).await;
    assert_eq!(wrong.error_codes(), [("code".to_owned(), "invalid".to_owned())]);

    let step = totp::step_at(now());
    let code = totp::code_at(&secret, step);
    let confirmed = post("/api/admin/security/totp/confirm", json!({ "code": code })).await;
    assert_eq!(confirmed.status, StatusCode::NO_CONTENT, "{:?}", confirmed.body);
    assert_eq!(app.get("/api/admin/session", Some(&login)).await.body["totpEnabled"], true);

    let again = post("/api/admin/security/totp/setup", json!({})).await;
    assert_eq!((again.status, again.code()), (StatusCode::CONFLICT, "totp_already_enabled"));

    // Signing in now needs a code, and the one that confirmed enrolment is spent.
    assert_eq!(app.try_login(json!({ "email": EMAIL, "password": PASSWORD })).await.code(), "totp_required");
    let spent = app.try_login(json!({ "email": EMAIL, "password": PASSWORD, "code": code })).await;
    assert_eq!(spent.code(), "totp_invalid");

    // Turning it off needs a fresh code too (the next step is inside the accepted drift).
    let stale = post("/api/admin/security/totp/disable", json!({ "code": code })).await;
    assert_eq!(stale.error_codes(), [("code".to_owned(), "invalid".to_owned())]);
    let fresh = totp::code_at(&secret, step + 1);
    let disabled = post("/api/admin/security/totp/disable", json!({ "code": fresh })).await;
    assert_eq!(disabled.status, StatusCode::NO_CONTENT, "{:?}", disabled.body);

    assert_eq!(app.try_login(json!({ "email": EMAIL, "password": PASSWORD })).await.status, StatusCode::OK);
    let secret_left: Option<String> =
        sqlx::query_scalar("SELECT totp_secret FROM app.admin_user").fetch_one(&app.pool).await.unwrap();
    assert_eq!(secret_left, None, "the secret is forgotten");
}

#[sqlx::test]
async fn sessions_are_listed_and_other_ones_can_be_ended(pool: PgPool) {
    let app = TestApp::new(pool).await;
    let here = app.login().await;
    let elsewhere = app.login().await;

    let list = app.get("/api/admin/security/sessions", Some(&here)).await.body;
    let sessions = list.as_array().unwrap();
    assert_eq!(sessions.len(), 2);
    let current: Vec<&Value> = sessions.iter().filter(|s| s["current"] == true).collect();
    assert_eq!(current.len(), 1);
    let other = sessions.iter().find(|s| s["current"] == false).unwrap()["id"].as_str().unwrap().to_owned();
    let mine = current[0]["id"].as_str().unwrap().to_owned();

    let delete =
        |id: &str| TestApp::request(Method::DELETE, &format!("/api/admin/security/sessions/{id}"), None, Some(&here));
    let own = app.send(delete(&mine)).await;
    assert_eq!((own.status, own.code()), (StatusCode::CONFLICT, "current_session"));
    assert_eq!(app.send(delete("00000000-0000-0000-0000-000000000000")).await.status, StatusCode::NOT_FOUND);

    assert_eq!(app.send(delete(&other)).await.status, StatusCode::NO_CONTENT);
    assert_eq!(app.get("/api/admin/session", Some(&elsewhere)).await.status, StatusCode::UNAUTHORIZED);
    assert_eq!(app.get("/api/admin/session", Some(&here)).await.status, StatusCode::OK);
    assert_eq!(app.get("/api/admin/security/sessions", Some(&here)).await.body.as_array().unwrap().len(), 1);
}

// ───────────────────────────── media ─────────────────────────────

/// A multipart/form-data request body with a single file field.
fn multipart(field: &str, file_name: &str, bytes: &[u8]) -> (String, Vec<u8>) {
    let boundary = "portfolio-test-boundary-7f3a";
    let mut body = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"{field}\"; filename=\"{file_name}\"\r\nContent-Type: application/octet-stream\r\n\r\n"
    )
    .into_bytes();
    body.extend_from_slice(bytes);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    (format!("multipart/form-data; boundary={boundary}"), body)
}

fn upload_request(field: &str, file_name: &str, bytes: &[u8], login: Option<&Login>) -> Request<Body> {
    let (content_type, body) = multipart(field, file_name, bytes);
    let mut builder = Request::builder()
        .method(Method::POST)
        .uri("/api/admin/media")
        .header(header::ORIGIN, ORIGIN)
        .header(header::CONTENT_TYPE, content_type);
    if let Some(login) = login {
        builder = builder.header(header::COOKIE, &login.cookie).header("x-csrf-token", &login.csrf);
    }
    builder.body(Body::from(body)).unwrap()
}

fn png(width: u32, height: u32) -> Vec<u8> {
    let picture =
        image::RgbImage::from_fn(width, height, |x, y| image::Rgb([(x * 7 % 256) as u8, (y * 5 % 256) as u8, 90]));
    let mut bytes = std::io::Cursor::new(Vec::new());
    picture.write_to(&mut bytes, image::ImageFormat::Png).unwrap();
    bytes.into_inner()
}

/// Bytes that pass for a WebM file (the store checks the signature, as v1 did).
fn webm(len: usize) -> Vec<u8> {
    let mut bytes = vec![0x1a, 0x45, 0xdf, 0xa3];
    bytes.extend((0..len - 4).map(|i| (i % 251) as u8));
    bytes
}

async fn raw_get(app: &TestApp, uri: &str, range: Option<&str>) -> (StatusCode, HeaderMap, Vec<u8>) {
    let mut builder = Request::get(uri);
    if let Some(range) = range {
        builder = builder.header(header::RANGE, range);
    }
    let response = app.router.clone().oneshot(builder.body(Body::empty()).unwrap()).await.unwrap();
    let (status, headers) = (response.status(), response.headers().clone());
    (status, headers, response.into_body().collect().await.unwrap().to_bytes().to_vec())
}

fn files_in(directory: &std::path::Path) -> Vec<String> {
    let mut names: Vec<String> =
        std::fs::read_dir(directory).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
    names.sort();
    names
}

#[sqlx::test]
async fn an_uploaded_image_is_stored_as_webp_and_served(pool: PgPool) {
    let (app, directory) = TestApp::with_uploads(pool).await;
    let login = app.login().await;

    let reply = app.send(upload_request("file", "Mon écran.png", &png(320, 200), Some(&login))).await;
    assert_eq!(reply.status, StatusCode::CREATED, "{:?}", reply.body);
    let media = &reply.body;
    assert_eq!(
        (media["kind"].as_str(), media["width"].as_i64(), media["height"].as_i64()),
        (Some("image"), Some(320), Some(200))
    );
    assert_eq!(media["originalName"], "Mon écran.png");
    let file_name = media["fileName"].as_str().unwrap().to_owned();
    assert!(file_name.ends_with(".webp") && file_name.len() == 21, "{file_name}");
    assert_eq!(media["url"], format!("/media/{file_name}"));
    assert_eq!(files_in(&directory), std::slice::from_ref(&file_name), "exactly the stored file, no temporary left");

    for uri in [format!("/media/{file_name}"), format!("/uploads/{file_name}")] {
        let (status, headers, body) = raw_get(&app, &uri, None).await;
        assert_eq!(status, StatusCode::OK, "{uri}");
        assert_eq!(headers[header::CONTENT_TYPE], "image/webp");
        assert_eq!(headers[header::CACHE_CONTROL], "public, max-age=31536000, immutable");
        assert_eq!(headers[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        assert_eq!(&body[..4], b"RIFF");
        assert_eq!(body.len() as i64, media["bytes"].as_i64().unwrap());
    }

    let list = app.get("/api/admin/media", Some(&login)).await;
    assert_eq!(list.body.as_array().unwrap().len(), 1);
    assert_eq!(list.body[0]["id"], media["id"]);
    std::fs::remove_dir_all(directory).unwrap();
}

#[sqlx::test]
async fn a_video_is_kept_as_is_and_can_be_seeked(pool: PgPool) {
    let (app, directory) = TestApp::with_uploads(pool).await;
    let login = app.login().await;
    let original = webm(5004);

    let reply = app.send(upload_request("file", "demo.webm", &original, Some(&login))).await;
    assert_eq!(reply.status, StatusCode::CREATED, "{:?}", reply.body);
    assert_eq!((reply.body["kind"].as_str(), reply.body["bytes"].as_i64()), (Some("video"), Some(5004)));
    assert_eq!(reply.body["width"], Value::Null);
    let url = reply.body["url"].as_str().unwrap().to_owned();
    assert!(url.ends_with(".webm"));

    let (status, headers, body) = raw_get(&app, &url, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers[header::CONTENT_TYPE], "video/webm");
    assert_eq!(headers[header::ACCEPT_RANGES], "bytes");
    assert_eq!(body, original, "stored byte for byte");

    // A player seeking into the file asks for a range and gets only that.
    let (status, headers, body) = raw_get(&app, &url, Some("bytes=1000-1099")).await;
    assert_eq!(status, StatusCode::PARTIAL_CONTENT);
    assert_eq!(headers[header::CONTENT_RANGE], "bytes 1000-1099/5004");
    assert_eq!(body, &original[1000..1100]);

    let (status, _, _) = raw_get(&app, &url, Some("bytes=9000-9100")).await;
    assert_eq!(status, StatusCode::RANGE_NOT_SATISFIABLE);
    std::fs::remove_dir_all(directory).unwrap();
}

#[sqlx::test]
async fn bad_uploads_are_refused_and_leave_nothing_behind(pool: PgPool) {
    let (app, directory) = TestApp::with_uploads(pool).await;
    let login = app.login().await;

    let anonymous = app.send(upload_request("file", "a.png", &png(8, 8), None)).await;
    assert_eq!(anonymous.status, StatusCode::UNAUTHORIZED);

    let script = app
        .send(upload_request(
            "file",
            "x.svg",
            b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>",
            Some(&login),
        ))
        .await;
    assert_eq!((script.status, script.code()), (StatusCode::UNSUPPORTED_MEDIA_TYPE, "unsupported_media"));

    let fake = [&[0x89, b'P', b'N', b'G'][..], &[0u8; 200]].concat();
    let broken = app.send(upload_request("file", "fake.png", &fake, Some(&login))).await;
    assert_eq!((broken.status, broken.code()), (StatusCode::UNPROCESSABLE_ENTITY, "unreadable_media"));
    assert!(broken.body["detail"].as_str().unwrap().contains("could not be read"));

    let wrong_field = app.send(upload_request("attachment", "a.png", &png(8, 8), Some(&login))).await;
    assert_eq!((wrong_field.status, wrong_field.code()), (StatusCode::BAD_REQUEST, "missing_file"));
    let empty = app.send(upload_request("file", "empty.png", b"", Some(&login))).await;
    assert_eq!((empty.status, empty.code()), (StatusCode::BAD_REQUEST, "missing_file"));

    // This app accepts 64 KiB at most.
    let too_big = app.send(upload_request("file", "big.webm", &webm(100 * 1024), Some(&login))).await;
    assert_eq!((too_big.status, too_big.code()), (StatusCode::PAYLOAD_TOO_LARGE, "too_large"));
    let far_too_big = app.send(upload_request("file", "huge.webm", &webm(3 * 1024 * 1024), Some(&login))).await;
    assert_eq!(far_too_big.status, StatusCode::PAYLOAD_TOO_LARGE);

    assert_eq!(files_in(&directory), Vec::<String>::new(), "no stored or temporary file survives a refusal");
    assert_eq!(app.get("/api/admin/media", Some(&login)).await.body, json!([]));
    std::fs::remove_dir_all(directory).unwrap();
}

#[sqlx::test]
async fn only_stored_names_are_ever_served(pool: PgPool) {
    let (app, directory) = TestApp::with_uploads(pool).await;
    std::fs::write(directory.join(".upload-0123456789abcdef"), b"partial").unwrap();
    std::fs::write(directory.join("notes.txt"), b"private").unwrap();
    std::fs::write(directory.parent().unwrap().join("portfolio-outside.webp"), b"outside").unwrap();

    for uri in [
        "/media/.upload-0123456789abcdef",
        "/media/notes.txt",
        "/media/..%2Fportfolio-outside.webp",
        "/media/%2e%2e%2fportfolio-outside.webp",
        "/media/0123456789abcdef.webp",
        "/uploads/0123456789ABCDEF.webp",
    ] {
        let (status, _, body) = raw_get(&app, uri, None).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
        assert!(body.is_empty(), "{uri}");
    }
    std::fs::remove_file(directory.parent().unwrap().join("portfolio-outside.webp")).unwrap();
    std::fs::remove_dir_all(directory).unwrap();
}

#[sqlx::test]
async fn media_in_use_cannot_be_deleted(pool: PgPool) {
    let (app, directory) = TestApp::with_uploads(pool).await;
    let login = app.login().await;
    let media = app.send(upload_request("file", "hero.png", &png(64, 64), Some(&login))).await.body;
    let (id, url) = (media["id"].as_str().unwrap().to_owned(), media["url"].as_str().unwrap().to_owned());

    let mut project = project_body("stela");
    project["heroMedia"] = json!(url);
    let created = app.call(Method::POST, "/api/admin/projects", project, &login).await;
    let project_id = created.body["id"].as_str().unwrap().to_owned();

    let delete = || TestApp::request(Method::DELETE, &format!("/api/admin/media/{id}"), None, Some(&login));
    let refused = app.send(delete()).await;
    assert_eq!((refused.status, refused.code()), (StatusCode::CONFLICT, "media_in_use"));
    assert_eq!(raw_get(&app, &url, None).await.0, StatusCode::OK, "the file is still there");

    let mut without = project_body("stela");
    without["heroMedia"] = Value::Null;
    app.call(Method::PUT, &format!("/api/admin/projects/{project_id}"), without, &login).await;

    assert_eq!(app.send(delete()).await.status, StatusCode::NO_CONTENT);
    assert_eq!(raw_get(&app, &url, None).await.0, StatusCode::NOT_FOUND);
    assert_eq!(files_in(&directory), Vec::<String>::new());
    assert_eq!(app.send(delete()).await.status, StatusCode::NOT_FOUND);
    std::fs::remove_dir_all(directory).unwrap();
}

#[sqlx::test]
async fn files_already_on_disk_can_be_brought_into_the_library(pool: PgPool) {
    let (app, directory) = TestApp::with_uploads(pool).await;
    let login = app.login().await;

    // What v1 leaves in its uploads volume, plus things that must be ignored.
    let picture = image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(40, 30, image::Rgb([200, 50, 30])));
    picture.save_with_format(directory.join("aaaaaaaaaaaaaaaa.webp"), image::ImageFormat::WebP).unwrap();
    std::fs::write(directory.join("bbbbbbbbbbbbbbbb.mp4"), webm(2048)).unwrap();
    std::fs::write(directory.join("readme.txt"), b"ignored").unwrap();
    std::fs::write(directory.join("cccccccccccccccc.webm"), b"").unwrap();

    assert_eq!(portfolio_api::media::library::ingest(&app.pool, &directory).await.unwrap(), 2);
    assert_eq!(
        portfolio_api::media::library::ingest(&app.pool, &directory).await.unwrap(),
        0,
        "running it again adds nothing"
    );

    let list = app.get("/api/admin/media", Some(&login)).await.body;
    let mut found: Vec<(String, String, Value)> = list
        .as_array()
        .unwrap()
        .iter()
        .map(|m| {
            (m["fileName"].as_str().unwrap().to_owned(), m["kind"].as_str().unwrap().to_owned(), m["width"].clone())
        })
        .collect();
    found.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(
        found,
        [
            ("aaaaaaaaaaaaaaaa.webp".to_owned(), "image".to_owned(), json!(40)),
            ("bbbbbbbbbbbbbbbb.mp4".to_owned(), "video".to_owned(), Value::Null),
        ]
    );
    // v1's URL for the same file keeps working.
    assert_eq!(raw_get(&app, "/uploads/aaaaaaaaaaaaaaaa.webp", None).await.0, StatusCode::OK);
    std::fs::remove_dir_all(directory).unwrap();
}
