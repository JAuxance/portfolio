//! One-shot import of v1's content (Prisma tables in `public`) into `app`.
//!
//! The legacy tables are only ever read, through a separate connection — the
//! API's own role has no rights on `public`. The import replaces the whole
//! content of `app` in one transaction, so it can be re-run until the cutover;
//! `legacy lock` then makes further imports refuse to run.
//!
//! Chapters get special care: the body exactly as v1 stored it is kept as
//! revision 0 (`legacy_import`), and what is served is its sanitised form.
//!
//! Queries against the legacy tables are the one place where SQL is not
//! compile-time checked: that schema is not part of this application.

use crate::{
    domain::{ArchitectureLayer, Decision, Lesson, Localized},
    html, text,
};
use anyhow::Context;
use chrono::{DateTime, NaiveDateTime, Utc};
use regex::Regex;
use serde_json::Value;
use sqlx::{PgPool, Row, types::Json};
use std::sync::LazyLock;
use uuid::Uuid;

const LOCK_KEY: &str = "legacy_import_locked";
static SLUG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-z0-9]+(-[a-z0-9]+)*$").expect("valid regex"));

/// What an import did, or would do.
#[derive(Debug, Default)]
pub struct Report {
    pub dry_run: bool,
    /// Rows per destination table, in import order.
    pub counts: Vec<(&'static str, usize)>,
    /// Things worth a look that do not prevent the import.
    pub notes: Vec<String>,
    /// Problems that make the import impossible until fixed in v1.
    pub blocking: Vec<String>,
    /// Book words counted on v1's raw chapter bodies, and on the imported ones.
    pub words_before: usize,
    pub words_after: usize,
}

impl Report {
    pub fn count(&self, table: &str) -> usize {
        self.counts.iter().find(|(name, _)| *name == table).map_or(0, |(_, count)| *count)
    }
}

impl std::fmt::Display for Report {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        writeln!(f, "{}", if self.dry_run { "Dry run — nothing was written." } else { "Import complete." })?;
        for (table, count) in &self.counts {
            writeln!(f, "  {table:<22} {count}")?;
        }
        writeln!(f, "  book words             {} in v1, {} imported", self.words_before, self.words_after)?;
        for note in &self.notes {
            writeln!(f, "  note: {note}")?;
        }
        for problem in &self.blocking {
            writeln!(f, "  BLOCKING: {problem}")?;
        }
        Ok(())
    }
}

pub async fn is_locked(pool: &PgPool) -> sqlx::Result<bool> {
    let value =
        sqlx::query_scalar!("SELECT value FROM app.setting WHERE key = $1", LOCK_KEY).fetch_optional(pool).await?;
    Ok(value.as_deref() == Some("true"))
}

/// Makes every later import refuse to run. Call it once v2 is live.
pub async fn lock(pool: &PgPool) -> sqlx::Result<()> {
    sqlx::query!(
        "INSERT INTO app.setting (key, value) VALUES ($1, 'true')
         ON CONFLICT (key) DO UPDATE SET value = 'true', updated_at = now()",
        LOCK_KEY
    )
    .execute(pool)
    .await?;
    Ok(())
}

// ───────────────────────────── transformations ─────────────────────────────

fn utc(naive: NaiveDateTime) -> DateTime<Utc> {
    // Prisma stores `timestamp(3)` without a zone, always in UTC.
    naive.and_utc()
}

fn field(item: &Value, key: &str, origin: &str, notes: &mut Vec<String>) -> String {
    match item.get(key).and_then(Value::as_str) {
        Some(text) => text.to_owned(),
        None => {
            notes.push(format!("{origin}: missing \"{key}\", imported as empty"));
            String::new()
        }
    }
}

/// Items of a legacy JSON column: an array, or nothing.
fn items<'a>(value: &'a Option<Value>, origin: &str, notes: &mut Vec<String>) -> &'a [Value] {
    match value {
        None | Some(Value::Null) => &[],
        Some(Value::Array(list)) => list,
        Some(_) => {
            notes.push(format!("{origin}: not a list, ignored"));
            &[]
        }
    }
}

/// v1 kept two parallel arrays of paragraphs; v2 keeps one list of pairs.
pub fn zip_paragraphs(en: Vec<String>, fr: Vec<String>, origin: &str, notes: &mut Vec<String>) -> Vec<Localized> {
    if en.len() != fr.len() {
        notes.push(format!("{origin}: {} English paragraph(s) for {} French, padded with blanks", en.len(), fr.len()));
    }
    let length = en.len().max(fr.len());
    let (mut en, mut fr) = (en.into_iter(), fr.into_iter());
    (0..length).map(|_| Localized::new(en.next().unwrap_or_default(), fr.next().unwrap_or_default())).collect()
}

pub fn architecture(value: &Option<Value>, origin: &str, notes: &mut Vec<String>) -> Vec<ArchitectureLayer> {
    let origin = format!("{origin} architecture");
    items(value, &origin, notes)
        .iter()
        .map(|item| ArchitectureLayer {
            layer: field(item, "layer", &origin, notes),
            primary: field(item, "primary", &origin, notes),
            notes: Localized::new(field(item, "notesEn", &origin, notes), field(item, "notesFr", &origin, notes)),
        })
        .collect()
}

pub fn decisions(value: &Option<Value>, origin: &str, notes: &mut Vec<String>) -> Vec<Decision> {
    let origin = format!("{origin} decisions");
    items(value, &origin, notes)
        .iter()
        .map(|item| Decision {
            n: field(item, "n", &origin, notes),
            title: Localized::new(field(item, "titleEn", &origin, notes), field(item, "titleFr", &origin, notes)),
            body: Localized::new(field(item, "bodyEn", &origin, notes), field(item, "bodyFr", &origin, notes)),
        })
        .collect()
}

pub fn lessons(value: &Option<Value>, origin: &str, notes: &mut Vec<String>) -> Vec<Lesson> {
    let origin = format!("{origin} lessons");
    items(value, &origin, notes)
        .iter()
        .map(|item| Lesson {
            label: field(item, "label", &origin, notes),
            text: Localized::new(field(item, "textEn", &origin, notes), field(item, "textFr", &origin, notes)),
        })
        .collect()
}

/// The body v2 serves for a v1 chapter: sanitised HTML, with plain-text
/// chapters turned into paragraphs the way v1's reader rendered them.
pub fn chapter_html(raw: &str) -> String {
    if raw.trim().is_empty() {
        String::new()
    } else if text::is_html(raw) {
        html::sanitise_chapter(raw)
    } else {
        html::sanitise_chapter(&text::plain_text_to_html(raw))
    }
}

fn check_slug(kind: &str, slug: &str, blocking: &mut Vec<String>) {
    if !SLUG.is_match(slug) {
        blocking.push(format!("{kind} slug \"{slug}\" is not a valid v2 slug (lowercase, digits, single dashes)"));
    }
}

// ───────────────────────────── import ─────────────────────────────

/// Copies everything from v1 (`legacy`) into v2 (`pool`), replacing what v2 holds.
/// With `dry_run`, does all the work and rolls it back.
pub async fn run(legacy: &PgPool, pool: &PgPool, dry_run: bool) -> anyhow::Result<Report> {
    if !dry_run && is_locked(pool).await? {
        anyhow::bail!("the legacy import is locked: v2 is live and importing again would overwrite it");
    }
    let mut report = Report { dry_run, ..Report::default() };
    let mut tx = pool.begin().await?;

    sqlx::query!(
        "TRUNCATE app.profile, app.now_item, app.project, app.research_topic, app.reference,
                  app.trajectory_station, app.chapter_revision, app.chapter, app.book,
                  app.session, app.admin_user"
    )
    .execute(&mut *tx)
    .await?;

    // ── profile ──
    let profile = sqlx::query(
        r#"SELECT name, handle, "emailPublic", github, linkedin, twitter, readcv, "abstractEn", "abstractFr",
                  "contactBlurbEn", "contactBlurbFr", lower("defaultLocale"::text) AS locale, "updatedAt"
           FROM public."Profile" ORDER BY "updatedAt" DESC LIMIT 1"#,
    )
    .fetch_optional(legacy)
    .await
    .context("reading the v1 profile")?;
    if let Some(row) = &profile {
        sqlx::query!(
            "INSERT INTO app.profile (id, name, handle, email_public, github, linkedin, twitter, readcv, abstract_en,
                                      abstract_fr, contact_blurb_en, contact_blurb_fr, default_locale, updated_at)
             VALUES (true, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)",
            row.try_get::<String, _>("name")?,
            row.try_get::<String, _>("handle")?,
            row.try_get::<String, _>("emailPublic")?,
            row.try_get::<Option<String>, _>("github")?,
            row.try_get::<Option<String>, _>("linkedin")?,
            row.try_get::<Option<String>, _>("twitter")?,
            row.try_get::<Option<String>, _>("readcv")?,
            row.try_get::<String, _>("abstractEn")?,
            row.try_get::<String, _>("abstractFr")?,
            row.try_get::<String, _>("contactBlurbEn")?,
            row.try_get::<String, _>("contactBlurbFr")?,
            row.try_get::<String, _>("locale")?,
            utc(row.try_get("updatedAt")?),
        )
        .execute(&mut *tx)
        .await?;
    } else {
        report.notes.push("v1 has no profile".to_owned());
    }
    report.counts.push(("profile", usize::from(profile.is_some())));

    // ── now ──
    let rows = sqlx::query(
        r#"SELECT id, label, "titleEn", "titleFr", "bodyEn", "bodyFr", stack, "order", published, "updatedAt"
           FROM public."NowItem" ORDER BY "order", id"#,
    )
    .fetch_all(legacy)
    .await
    .context("reading v1 now items")?;
    for row in &rows {
        sqlx::query!(
            "INSERT INTO app.now_item (legacy_id, label, title_en, title_fr, body_en, body_fr, stack, position,
                                       published, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
            row.try_get::<String, _>("id")?,
            row.try_get::<String, _>("label")?,
            row.try_get::<String, _>("titleEn")?,
            row.try_get::<String, _>("titleFr")?,
            row.try_get::<String, _>("bodyEn")?,
            row.try_get::<String, _>("bodyFr")?,
            row.try_get::<String, _>("stack")?,
            row.try_get::<i32, _>("order")?,
            row.try_get::<bool, _>("published")?,
            utc(row.try_get("updatedAt")?),
        )
        .execute(&mut *tx)
        .await?;
    }
    report.counts.push(("now_item", rows.len()));

    // ── projects ──
    let rows = sqlx::query(
        r#"SELECT id, slug, "nameEn", "nameFr", "taglineEn", "taglineFr", lower(status::text) AS status, stack,
                  "liveUrl", "repoUrl", featured, "order", published, "contextEn", "contextFr", architecture,
                  decisions, lessons, "heroImage", "timelineEn", "timelineFr", "roleEn", "roleFr", "teamEn",
                  "teamFr", "contextLabelEn", "contextLabelFr", "createdAt", "updatedAt"
           FROM public."Project" ORDER BY "order", id"#,
    )
    .fetch_all(legacy)
    .await
    .context("reading v1 projects")?;
    let mut featured_seen = false;
    for row in &rows {
        let slug: String = row.try_get("slug")?;
        let origin = format!("project \"{slug}\"");
        check_slug("project", &slug, &mut report.blocking);
        // v2 allows a single featured project; v1 only enforced it in the admin.
        let mut featured: bool = row.try_get("featured")?;
        if featured && featured_seen {
            report.notes.push(format!("{origin}: a project is already featured, imported as not featured"));
            featured = false;
        }
        featured_seen |= featured;

        // Prisma declared these arrays nullable.
        let context = zip_paragraphs(
            row.try_get::<Option<Vec<String>>, _>("contextEn")?.unwrap_or_default(),
            row.try_get::<Option<Vec<String>>, _>("contextFr")?.unwrap_or_default(),
            &origin,
            &mut report.notes,
        );
        let architecture = architecture(&row.try_get("architecture")?, &origin, &mut report.notes);
        let decisions = decisions(&row.try_get("decisions")?, &origin, &mut report.notes);
        let lessons = lessons(&row.try_get("lessons")?, &origin, &mut report.notes);
        if !report.blocking.is_empty() {
            continue; // keep collecting problems, but a bad slug cannot be inserted
        }
        sqlx::query!(
            "INSERT INTO app.project
                (legacy_id, slug, name_en, name_fr, tagline_en, tagline_fr, status, stack, live_url, repo_url,
                 featured, position, published, context, architecture, decisions, lessons, hero_media,
                 timeline_en, timeline_fr, role_en, role_fr, team_en, team_fr, context_label_en,
                 context_label_fr, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
                     $21, $22, $23, $24, $25, $26, $27, $28)",
            row.try_get::<String, _>("id")?,
            slug,
            row.try_get::<String, _>("nameEn")?,
            row.try_get::<String, _>("nameFr")?,
            row.try_get::<String, _>("taglineEn")?,
            row.try_get::<String, _>("taglineFr")?,
            row.try_get::<String, _>("status")?,
            &row.try_get::<Option<Vec<String>>, _>("stack")?.unwrap_or_default(),
            row.try_get::<Option<String>, _>("liveUrl")?,
            row.try_get::<Option<String>, _>("repoUrl")?,
            featured,
            row.try_get::<i32, _>("order")?,
            row.try_get::<bool, _>("published")?,
            Json(&context) as _,
            Json(&architecture) as _,
            Json(&decisions) as _,
            Json(&lessons) as _,
            row.try_get::<Option<String>, _>("heroImage")?,
            row.try_get::<Option<String>, _>("timelineEn")?,
            row.try_get::<Option<String>, _>("timelineFr")?,
            row.try_get::<Option<String>, _>("roleEn")?,
            row.try_get::<Option<String>, _>("roleFr")?,
            row.try_get::<Option<String>, _>("teamEn")?,
            row.try_get::<Option<String>, _>("teamFr")?,
            row.try_get::<Option<String>, _>("contextLabelEn")?,
            row.try_get::<Option<String>, _>("contextLabelFr")?,
            utc(row.try_get("createdAt")?),
            utc(row.try_get("updatedAt")?),
        )
        .execute(&mut *tx)
        .await?;
    }
    report.counts.push(("project", rows.len()));

    // ── research ──
    let rows = sqlx::query(
        r#"SELECT id, number, "titleEn", "titleFr", "bodyEn", "bodyFr", "order", published, "updatedAt"
           FROM public."ResearchTopic" ORDER BY "order", id"#,
    )
    .fetch_all(legacy)
    .await
    .context("reading v1 research topics")?;
    for row in &rows {
        sqlx::query!(
            "INSERT INTO app.research_topic (legacy_id, number, title_en, title_fr, body_en, body_fr, position,
                                             published, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
            row.try_get::<String, _>("id")?,
            row.try_get::<String, _>("number")?,
            row.try_get::<String, _>("titleEn")?,
            row.try_get::<String, _>("titleFr")?,
            row.try_get::<String, _>("bodyEn")?,
            row.try_get::<String, _>("bodyFr")?,
            row.try_get::<i32, _>("order")?,
            row.try_get::<bool, _>("published")?,
            utc(row.try_get("updatedAt")?),
        )
        .execute(&mut *tx)
        .await?;
    }
    report.counts.push(("research_topic", rows.len()));

    let rows = sqlx::query(r#"SELECT id, citation, "order", published FROM public."Reference" ORDER BY "order", id"#)
        .fetch_all(legacy)
        .await
        .context("reading v1 references")?;
    for row in &rows {
        sqlx::query!(
            "INSERT INTO app.reference (legacy_id, citation, position, published) VALUES ($1, $2, $3, $4)",
            row.try_get::<String, _>("id")?,
            row.try_get::<String, _>("citation")?,
            row.try_get::<i32, _>("order")?,
            row.try_get::<bool, _>("published")?,
        )
        .execute(&mut *tx)
        .await?;
    }
    report.counts.push(("reference", rows.len()));

    // ── trajectory ──
    let rows = sqlx::query(
        r#"SELECT id, year, "instEn", "instFr", "objEn", "objFr", lower(state::text) AS state, "order", "updatedAt"
           FROM public."TrajectoryStation" ORDER BY "order", id"#,
    )
    .fetch_all(legacy)
    .await
    .context("reading v1 trajectory stations")?;
    for row in &rows {
        sqlx::query!(
            "INSERT INTO app.trajectory_station (legacy_id, year, institution_en, institution_fr, objective_en,
                                                 objective_fr, state, position, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
            row.try_get::<String, _>("id")?,
            row.try_get::<String, _>("year")?,
            row.try_get::<String, _>("instEn")?,
            row.try_get::<String, _>("instFr")?,
            row.try_get::<String, _>("objEn")?,
            row.try_get::<String, _>("objFr")?,
            row.try_get::<String, _>("state")?,
            row.try_get::<i32, _>("order")?,
            utc(row.try_get("updatedAt")?),
        )
        .execute(&mut *tx)
        .await?;
    }
    report.counts.push(("trajectory_station", rows.len()));

    // ── book and chapters ──
    let books = sqlx::query(
        r#"SELECT id, slug, title, subtitle, description, lower(language::text) AS language,
                  lower(status::text) AS status, "targetWords", published, "createdAt", "updatedAt"
           FROM public."Book" ORDER BY "createdAt", id"#,
    )
    .fetch_all(legacy)
    .await
    .context("reading the v1 book")?;
    if books.len() > 1 {
        report.notes.push(format!("v1 has {} books; the site shows the oldest", books.len()));
    }
    let (mut chapter_count, mut revision_count) = (0, 0);
    for book in &books {
        let legacy_book_id: String = book.try_get("id")?;
        let book_slug: String = book.try_get("slug")?;
        check_slug("book", &book_slug, &mut report.blocking);
        let chapters = sqlx::query(
            r#"SELECT id, slug, title, summary, content, lower(status::text) AS status, "order", "publishedAt",
                      "createdAt", "updatedAt"
               FROM public."Chapter" WHERE "bookId" = $1 ORDER BY "order", id"#,
        )
        .bind(&legacy_book_id)
        .fetch_all(legacy)
        .await
        .context("reading v1 chapters")?;
        for chapter in &chapters {
            check_slug("chapter", &chapter.try_get::<String, _>("slug")?, &mut report.blocking);
        }
        if !report.blocking.is_empty() {
            chapter_count += chapters.len();
            continue;
        }

        let book_id: Uuid = sqlx::query_scalar!(
            "INSERT INTO app.book (legacy_id, slug, title, subtitle, description, language, status, target_words,
                                   published, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id",
            legacy_book_id,
            book_slug,
            book.try_get::<String, _>("title")?,
            book.try_get::<Option<String>, _>("subtitle")?,
            book.try_get::<Option<String>, _>("description")?,
            book.try_get::<String, _>("language")?,
            book.try_get::<String, _>("status")?,
            book.try_get::<i32, _>("targetWords")?.max(0),
            book.try_get::<bool, _>("published")?,
            utc(book.try_get("createdAt")?),
            utc(book.try_get("updatedAt")?),
        )
        .fetch_one(&mut *tx)
        .await?;

        for chapter in &chapters {
            let slug: String = chapter.try_get("slug")?;
            let title: String = chapter.try_get("title")?;
            let raw: String = chapter.try_get("content")?;
            let content_html = chapter_html(&raw);
            let (words_raw, words) = (text::count_words(&raw), text::count_words(&content_html));
            report.words_before += words_raw;
            report.words_after += words;
            if words_raw != words {
                report.notes.push(format!("chapter \"{slug}\": {words_raw} words in v1, {words} after sanitising"));
            }
            let created_at = utc(chapter.try_get("createdAt")?);
            let chapter_id: Uuid = sqlx::query_scalar!(
                "INSERT INTO app.chapter (legacy_id, book_id, slug, title, summary, content_html, word_count, status,
                                          position, published_at, version, created_at, updated_at)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 1, $11, $12) RETURNING id",
                chapter.try_get::<String, _>("id")?,
                book_id,
                slug,
                title,
                chapter.try_get::<Option<String>, _>("summary")?,
                content_html,
                i32::try_from(words).unwrap_or(i32::MAX),
                chapter.try_get::<String, _>("status")?,
                chapter.try_get::<i32, _>("order")?,
                chapter.try_get::<Option<NaiveDateTime>, _>("publishedAt")?.map(utc),
                created_at,
                utc(chapter.try_get("updatedAt")?),
            )
            .fetch_one(&mut *tx)
            .await?;

            // The body exactly as v1 held it. Never edited, never pruned.
            sqlx::query!(
                "INSERT INTO app.chapter_revision (chapter_id, version, title, content_html, word_count, source, created_at)
                 VALUES ($1, 0, $2, $3, $4, 'legacy_import', $5)",
                chapter_id,
                title,
                raw,
                i32::try_from(words_raw).unwrap_or(i32::MAX),
                created_at,
            )
            .execute(&mut *tx)
            .await?;
            revision_count += 1;
        }
        chapter_count += chapters.len();
    }
    report.counts.push(("book", books.len()));
    report.counts.push(("chapter", chapter_count));
    report.counts.push(("chapter_revision", revision_count));

    // ── admin ──
    let rows = sqlx::query(
        r#"SELECT id, email, "passwordHash", "totpSecret", "totpEnabled", "totpLastStep", "createdAt"
           FROM public."AdminUser" ORDER BY "createdAt", id"#,
    )
    .fetch_all(legacy)
    .await
    .context("reading the v1 admin account")?;
    for row in &rows {
        let secret: Option<String> = row.try_get("totpSecret")?;
        // Same password, same phone: the hash and the secret are carried over as they are.
        sqlx::query!(
            "INSERT INTO app.admin_user (legacy_id, email, password_hash, totp_secret, totp_enabled, totp_last_step,
                                         created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7)",
            row.try_get::<String, _>("id")?,
            row.try_get::<String, _>("email")?.trim().to_lowercase(),
            row.try_get::<String, _>("passwordHash")?,
            secret,
            row.try_get::<bool, _>("totpEnabled")? && secret.is_some(),
            row.try_get::<Option<i32>, _>("totpLastStep")?.map(i64::from),
            utc(row.try_get("createdAt")?),
        )
        .execute(&mut *tx)
        .await?;
    }
    report.counts.push(("admin_user", rows.len()));

    if !report.blocking.is_empty() {
        tx.rollback().await?;
        if dry_run {
            return Ok(report);
        }
        anyhow::bail!("the import cannot proceed:\n  {}", report.blocking.join("\n  "));
    }
    if dry_run {
        tx.rollback().await?
    } else {
        tx.commit().await?
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn paragraphs_are_paired_and_padded() {
        let mut notes = Vec::new();
        let paired = zip_paragraphs(vec!["a".into(), "b".into()], vec!["x".into(), "y".into()], "p", &mut notes);
        assert_eq!(paired, [Localized::new("a", "x"), Localized::new("b", "y")]);
        assert!(notes.is_empty());

        let padded = zip_paragraphs(vec!["a".into()], vec!["x".into(), "y".into()], "p", &mut notes);
        assert_eq!(padded, [Localized::new("a", "x"), Localized::new("", "y")]);
        assert_eq!(notes.len(), 1);
    }

    #[test]
    fn json_columns_are_reshaped() {
        let mut notes = Vec::new();
        let value = Some(json!([{ "layer": "Core", "primary": "Rust", "notesEn": "Fast", "notesFr": "Rapide" }]));
        let layers = architecture(&value, "p", &mut notes);
        assert_eq!(layers[0].notes, Localized::new("Fast", "Rapide"));

        let value = Some(json!([{ "n": "01", "titleEn": "T", "titleFr": "T", "bodyEn": "B" }]));
        let list = decisions(&value, "p", &mut notes);
        assert_eq!(list[0].body, Localized::new("B", ""));
        assert_eq!(notes, ["p decisions: missing \"bodyFr\", imported as empty"]);

        notes.clear();
        assert!(lessons(&None, "p", &mut notes).is_empty());
        assert!(lessons(&Some(Value::Null), "p", &mut notes).is_empty());
        assert!(lessons(&Some(json!({ "not": "a list" })), "p", &mut notes).is_empty());
        assert_eq!(notes, ["p lessons: not a list, ignored"]);
    }

    #[test]
    fn chapter_bodies_are_made_safe_whatever_their_form() {
        assert_eq!(chapter_html(""), "");
        assert_eq!(chapter_html("  \n "), "");
        assert_eq!(chapter_html("<p>Bonjour</p><script>x()</script>"), "<p>Bonjour</p>");
        assert_eq!(
            chapter_html("Premier.\nMême paragraphe.\n\nSecond & \"fin\"."),
            "<p>Premier.<br>Même paragraphe.</p><p>Second &amp; \"fin\".</p>"
        );
    }
}
