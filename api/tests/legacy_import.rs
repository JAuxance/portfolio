//! The v1 → v2 import, run against v1's real schema.
//!
//! Each test database gets v1's four Prisma migrations applied to `public`
//! (copied to `tests/fixtures/legacy_schema/`), a set of v1 rows, and then the
//! import. One connection plays both roles here; in production the legacy side
//! is read through a separate, read-only connection.

use axum::{
    body::Body,
    http::{Method, Request, StatusCode, header},
};
use http_body_util::BodyExt;
use portfolio_api::{
    http, legacy_import,
    state::{AppState, Settings},
};
use serde_json::{Value, json};
use sqlx::PgPool;
use tower::ServiceExt;

const PASSWORD: &str = "the password used on v1";
const RAW_HTML_CHAPTER: &str = "<h2>Début</h2><p onclick=\"x()\">L'encre et l'eau.</p><script>alert(1)</script><p style=\"text-align:center;color:red\">Fin</p>";
const RAW_TEXT_CHAPTER: &str = "Premier paragraphe,\nsur deux lignes.\n\nSecond paragraphe & fin.";

async fn create_v1(pool: &PgPool) {
    for migration in [
        include_str!("fixtures/legacy_schema/01_init.sql"),
        include_str!("fixtures/legacy_schema/02_add_book_studio.sql"),
        include_str!("fixtures/legacy_schema/03_add_admin_totp.sql"),
        include_str!("fixtures/legacy_schema/04_add_station_past.sql"),
    ] {
        sqlx::raw_sql(migration).execute(pool).await.unwrap();
    }

    sqlx::raw_sql(
        r#"
        INSERT INTO "Profile" (id, github, "abstractEn", "abstractFr", "contactBlurbEn", "contactBlurbFr", "defaultLocale", "updatedAt")
        VALUES ('prof1', 'https://github.com/JAuxance', 'Abstract.', 'Résumé.', 'Blurb.', 'Accroche.', 'FR', '2026-10-01 10:00:00');

        INSERT INTO "NowItem" (id, label, "titleEn", "titleFr", "bodyEn", "bodyFr", stack, "order", published, "updatedAt") VALUES
          ('now2', 'LEARNING', 'Second', 'Deuxième', 'B', 'B', '', 1, false, '2026-10-01 10:00:00'),
          ('now1', 'BUILDING', 'First', 'Premier', 'B', 'B', 'Flask · Docker', 0, true, '2026-10-01 10:00:00');

        INSERT INTO "Project" (id, slug, "nameEn", "nameFr", "taglineEn", "taglineFr", status, stack, "liveUrl", featured, "order",
                               published, "contextEn", "contextFr", architecture, decisions, lessons, "heroImage", "timelineEn",
                               "createdAt", "updatedAt") VALUES
          ('proj1', 'stela', 'Stela', 'Stela', 'Notes.', 'Notes.', 'SHIPPED', ARRAY['Tauri v2', 'Rust'], NULL, true, 0, true,
           ARRAY['Para one.', 'Para two.'], ARRAY['Para un.'],
           '[{"layer": "Core", "primary": "Rust", "notesEn": "Fast.", "notesFr": "Rapide."}]',
           '[{"n": "01", "titleEn": "Local first", "titleFr": "Local d''abord", "bodyEn": "Why.", "bodyFr": "Pourquoi."}]',
           '[{"label": "TECHNICAL", "textEn": "Learned."}]',
           '/uploads/0123456789abcdef.webp', '2026', '2026-05-01 08:00:00', '2026-10-02 09:30:00.123'),
          ('proj2', 'taskflow', 'TaskFlow', 'TaskFlow', 'Tasks.', 'Tâches.', 'BUILDING', NULL, 'https://taskflow.auxance.dev', true, 1, false,
           NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2026-06-01 08:00:00', '2026-10-02 09:30:00');

        INSERT INTO "ResearchTopic" (id, number, "titleEn", "titleFr", "bodyEn", "bodyFr", "order", published, "updatedAt")
        VALUES ('topic1', '01', 'Interpretability', 'Interprétabilité', 'B', 'B', 0, true, '2026-10-01 10:00:00');
        INSERT INTO "Reference" (id, citation, "order", published) VALUES ('ref1', 'Elhage et al. (2022). Toy Models of Superposition.', 0, true);

        INSERT INTO "TrajectoryStation" (id, year, "instEn", "instFr", "objEn", "objFr", state, "order", "updatedAt") VALUES
          ('st1', '2025 — 2026', 'Holberton School', 'École Holberton', 'O', 'O', 'PAST', 0, '2026-10-01 10:00:00'),
          ('st2', '~2033 →', 'PhD in China', 'Thèse en Chine', 'O', 'O', 'GOAL', 1, '2026-10-01 10:00:00');

        INSERT INTO "Book" (id, slug, title, subtitle, language, status, "targetWords", published, "createdAt", "updatedAt")
        VALUES ('book1', 'mon-livre', 'Mon livre', NULL, 'FR', 'PAUSED', 50000, true, '2026-07-25 17:00:00', '2026-10-03 12:00:00');
        "#,
    )
    .execute(pool)
    .await
    .unwrap();

    let chapter = r#"INSERT INTO "Chapter" (id, "bookId", slug, title, summary, content, status, "order", "publishedAt", "createdAt", "updatedAt")
                     VALUES ($1, 'book1', $2, $3, $4, $5, $6::"ChapterStatus", $7, $8::timestamp, '2026-08-01 09:00:00', '2026-10-03 12:00:00')"#;
    for (id, slug, title, summary, content, status, order, published_at) in [
        (
            "ch1",
            "le-debut",
            "Le début",
            Some("Où tout commence."),
            RAW_HTML_CHAPTER,
            "PUBLISHED",
            0,
            Some("2026-08-15 18:00:00"),
        ),
        ("ch2", "la-suite", "La suite", None, RAW_TEXT_CHAPTER, "REVIEW", 1, None),
        ("ch3", "chapitre-3", "Chapitre 3", None, "", "DRAFT", 2, None),
    ] {
        sqlx::query(chapter)
            .bind(id)
            .bind(slug)
            .bind(title)
            .bind(summary)
            .bind(content)
            .bind(status)
            .bind(order)
            .bind(published_at)
            .execute(pool)
            .await
            .unwrap();
    }

    sqlx::query(
        r#"INSERT INTO "AdminUser" (id, email, "passwordHash", "totpSecret", "totpEnabled", "totpLastStep")
           VALUES ('admin1', 'Admin@Example.com', $1, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', false, 58000000)"#,
    )
    .bind(bcrypt::hash(PASSWORD, 4).unwrap())
    .execute(pool)
    .await
    .unwrap();
}

/// Row count of a table. `table` is always a constant written in this file.
async fn count(pool: &PgPool, table: &str) -> i64 {
    sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT count(*) FROM {table}"))).fetch_one(pool).await.unwrap()
}

async fn get_json(pool: &PgPool, uri: &str) -> (StatusCode, Value) {
    let router = http::router(AppState::new(pool.clone(), Settings::local()));
    let response = router.oneshot(Request::get(uri).body(Body::empty()).unwrap()).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

#[sqlx::test]
async fn a_dry_run_reports_everything_and_writes_nothing(pool: PgPool) {
    create_v1(&pool).await;
    let report = legacy_import::run(&pool, &pool, true).await.unwrap();

    assert!(report.dry_run);
    assert!(report.blocking.is_empty(), "{:?}", report.blocking);
    for (table, expected) in [
        ("profile", 1),
        ("now_item", 2),
        ("project", 2),
        ("research_topic", 1),
        ("reference", 1),
        ("trajectory_station", 2),
        ("book", 1),
        ("chapter", 3),
        ("chapter_revision", 3),
        ("admin_user", 1),
    ] {
        assert_eq!(report.count(table), expected, "{table}");
        assert_eq!(count(&pool, &format!("app.{table}")).await, 0, "the dry run left app.{table} empty");
    }
    // What the author should look at before the real run.
    let notes = report.notes.join("\n");
    assert!(notes.contains("project \"stela\": 2 English paragraph(s) for 1 French"), "{notes}");
    assert!(notes.contains("project \"stela\" lessons: missing \"textFr\""), "{notes}");
    assert!(notes.contains("project \"taskflow\": a project is already featured"), "{notes}");
    assert!(report.to_string().contains("Dry run — nothing was written."));
}

#[sqlx::test]
async fn the_import_carries_v1_over_faithfully(pool: PgPool) {
    create_v1(&pool).await;
    let report = legacy_import::run(&pool, &pool, false).await.unwrap();
    assert!(!report.dry_run);

    // ── content, as the public API now serves it ──
    let (status, site) = get_json(&pool, "/api/public/site").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(site["profile"]["abstract"], json!({ "en": "Abstract.", "fr": "Résumé." }));
    assert_eq!(site["profile"]["defaultLocale"], "fr");
    assert_eq!(site["profile"]["github"], "https://github.com/JAuxance");
    assert_eq!(site["now"].as_array().unwrap().len(), 1, "the unpublished item stays hidden");
    assert_eq!(site["now"][0]["title"]["fr"], "Premier");
    assert_eq!(site["research"]["topics"][0]["title"]["fr"], "Interprétabilité");
    assert_eq!(site["research"]["references"][0]["citation"], "Elhage et al. (2022). Toy Models of Superposition.");
    let states: Vec<&str> =
        site["trajectory"].as_array().unwrap().iter().map(|s| s["state"].as_str().unwrap()).collect();
    assert_eq!(states, ["past", "goal"]);

    let projects = site["projects"].as_array().unwrap();
    assert_eq!(projects.len(), 1, "the unpublished project stays hidden");
    let stela = &projects[0];
    assert_eq!((stela["slug"].as_str(), stela["status"].as_str()), (Some("stela"), Some("shipped")));
    assert_eq!(stela["stack"], json!(["Tauri v2", "Rust"]));
    assert_eq!(stela["featured"], true);
    assert_eq!(stela["heroMedia"], "/uploads/0123456789abcdef.webp");
    assert_eq!(
        stela["context"],
        json!([{ "en": "Para one.", "fr": "Para un." }, { "en": "Para two.", "fr": "" }]),
        "parallel arrays become pairs"
    );
    assert_eq!(
        stela["architecture"],
        json!([{ "layer": "Core", "primary": "Rust", "notes": { "en": "Fast.", "fr": "Rapide." } }])
    );
    assert_eq!(stela["decisions"][0]["title"], json!({ "en": "Local first", "fr": "Local d'abord" }));
    assert_eq!(stela["lessons"], json!([{ "label": "TECHNICAL", "text": { "en": "Learned.", "fr": "" } }]));
    assert_eq!(stela["timeline"], json!({ "en": "2026", "fr": null }));
    assert_eq!(stela["updatedAt"], "2026-10-02T09:30:00.123Z", "v1 timestamps are UTC");

    // The second project lost its duplicate "featured" flag and kept its nulls as empty lists.
    let hidden: (bool, Value, Vec<String>) =
        sqlx::query_as("SELECT featured, context, stack FROM app.project WHERE slug = 'taskflow'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(hidden, (false, json!([]), vec![]));

    // ── the book ──
    let (status, book) = get_json(&pool, "/api/public/book").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!((book["book"]["status"].as_str(), book["book"]["language"].as_str()), (Some("paused"), Some("fr")));
    assert_eq!(book["chapters"].as_array().unwrap().len(), 1, "only the published chapter is public");
    assert_eq!(book["publishedChapters"], 1);

    let (_, page) = get_json(&pool, "/api/public/book/chapters/le-debut").await;
    assert_eq!(
        page["chapter"]["contentHtml"], "<h2>Début</h2><p>L'encre et l'eau.</p><p style=\"text-align:center\">Fin</p>",
        "served content is sanitised"
    );
    assert_eq!(page["chapter"]["summary"], "Où tout commence.");
    assert_eq!(page["chapter"]["publishedAt"], "2026-08-15T18:00:00Z");
    assert_eq!(page["chapter"]["wordCount"], 5);

    // The plain-text chapter became paragraphs, as v1's reader showed it.
    let text_chapter: String = sqlx::query_scalar("SELECT content_html FROM app.chapter WHERE slug = 'la-suite'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(text_chapter, "<p>Premier paragraphe,<br>sur deux lignes.</p><p>Second paragraphe &amp; fin.</p>");

    // Nothing of the author's text can be lost: revision 0 is the v1 body, byte for byte.
    let originals: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT c.slug, r.content_html, r.source FROM app.chapter_revision r JOIN app.chapter c ON c.id = r.chapter_id
         WHERE r.version = 0 ORDER BY c.position",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        originals,
        [
            ("le-debut".to_owned(), RAW_HTML_CHAPTER.to_owned(), "legacy_import".to_owned()),
            ("la-suite".to_owned(), RAW_TEXT_CHAPTER.to_owned(), "legacy_import".to_owned()),
            ("chapitre-3".to_owned(), String::new(), "legacy_import".to_owned()),
        ]
    );
    // The only words that disappear are the ones inside the stripped <script>,
    // and the report says so, chapter by chapter.
    assert_eq!((report.words_before, report.words_after), (15, 13));
    assert!(
        report.notes.iter().any(|note| note == "chapter \"le-debut\": 7 words in v1, 5 after sanitising"),
        "{:?}",
        report.notes
    );

    // ── the admin signs in with the v1 password ──
    let admin: (String, bool, Option<String>, Option<i64>) =
        sqlx::query_as("SELECT email, totp_enabled, totp_secret, totp_last_step FROM app.admin_user")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        admin,
        ("admin@example.com".to_owned(), false, Some("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ".to_owned()), Some(58_000_000))
    );
    let router = http::router(AppState::new(pool.clone(), Settings::local()));
    let login = Request::builder()
        .method(Method::POST)
        .uri("/api/auth/login")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({ "email": "admin@example.com", "password": PASSWORD }).to_string()))
        .unwrap();
    assert_eq!(router.oneshot(login).await.unwrap().status(), StatusCode::OK);

    // ── v1 is left exactly as it was ──
    for (table, expected) in [("\"Project\"", 2), ("\"Chapter\"", 3), ("\"AdminUser\"", 1), ("\"NowItem\"", 2)] {
        assert_eq!(count(&pool, &format!("public.{table}")).await, expected, "{table}");
    }
    let v1_body: String =
        sqlx::query_scalar(r#"SELECT content FROM public."Chapter" WHERE id = 'ch1'"#).fetch_one(&pool).await.unwrap();
    assert_eq!(v1_body, RAW_HTML_CHAPTER);
}

#[sqlx::test]
async fn importing_again_replaces_instead_of_duplicating_until_locked(pool: PgPool) {
    create_v1(&pool).await;
    legacy_import::run(&pool, &pool, false).await.unwrap();

    // v1 keeps changing until the cutover: the next import must reflect it.
    sqlx::raw_sql(r#"UPDATE public."Project" SET "nameFr" = 'Stela (renommé)' WHERE id = 'proj1'; DELETE FROM public."NowItem" WHERE id = 'now2';"#)
        .execute(&pool)
        .await
        .unwrap();
    let second = legacy_import::run(&pool, &pool, false).await.unwrap();
    assert_eq!(second.count("now_item"), 1);
    assert_eq!(count(&pool, "app.project").await, 2);
    assert_eq!(count(&pool, "app.now_item").await, 1);
    assert_eq!(count(&pool, "app.chapter_revision").await, 3);
    let name: String =
        sqlx::query_scalar("SELECT name_fr FROM app.project WHERE slug = 'stela'").fetch_one(&pool).await.unwrap();
    assert_eq!(name, "Stela (renommé)");

    // Once v2 is live, an import would overwrite real work: it refuses.
    legacy_import::lock(&pool).await.unwrap();
    let refused = legacy_import::run(&pool, &pool, false).await.unwrap_err();
    assert!(refused.to_string().contains("locked"), "{refused}");
    assert_eq!(count(&pool, "app.project").await, 2, "nothing was touched");
    // A dry run stays possible: it writes nothing.
    assert!(legacy_import::run(&pool, &pool, true).await.is_ok());
}

#[sqlx::test]
async fn a_slug_v2_cannot_hold_blocks_the_import_with_an_explanation(pool: PgPool) {
    create_v1(&pool).await;
    sqlx::raw_sql(r#"UPDATE public."Project" SET slug = 'task--flow-' WHERE id = 'proj2'"#)
        .execute(&pool)
        .await
        .unwrap();

    let dry = legacy_import::run(&pool, &pool, true).await.unwrap();
    assert_eq!(dry.blocking.len(), 1);
    assert!(dry.blocking[0].contains("task--flow-"), "{:?}", dry.blocking);

    let real = legacy_import::run(&pool, &pool, false).await.unwrap_err();
    assert!(real.to_string().contains("task--flow-"), "{real}");
    assert_eq!(count(&pool, "app.project").await, 0, "a refused import writes nothing");
    assert_eq!(count(&pool, "app.profile").await, 0);
}
