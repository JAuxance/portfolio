//! The site owner's profile: a single row.

use crate::domain::{Locale, Localized, Profile, ProfileInput};
use chrono::{DateTime, Utc};
use sqlx::PgPool;

struct ProfileRow {
    name: String,
    handle: String,
    email_public: String,
    github: Option<String>,
    linkedin: Option<String>,
    twitter: Option<String>,
    readcv: Option<String>,
    abstract_en: String,
    abstract_fr: String,
    contact_blurb_en: String,
    contact_blurb_fr: String,
    default_locale: String,
    updated_at: DateTime<Utc>,
}

impl From<ProfileRow> for Profile {
    fn from(row: ProfileRow) -> Self {
        Profile {
            name: row.name,
            handle: row.handle,
            email_public: row.email_public,
            github: row.github,
            linkedin: row.linkedin,
            twitter: row.twitter,
            readcv: row.readcv,
            abstract_text: Localized::new(row.abstract_en, row.abstract_fr),
            contact_blurb: Localized::new(row.contact_blurb_en, row.contact_blurb_fr),
            // The column has a CHECK constraint, so the fallback is never reached.
            default_locale: Locale::parse(&row.default_locale).unwrap_or(Locale::En),
            updated_at: row.updated_at,
        }
    }
}

pub async fn get(pool: &PgPool) -> sqlx::Result<Option<Profile>> {
    let row = sqlx::query_as!(
        ProfileRow,
        "SELECT name, handle, email_public, github, linkedin, twitter, readcv,
                abstract_en, abstract_fr, contact_blurb_en, contact_blurb_fr, default_locale, updated_at
         FROM app.profile"
    )
    .fetch_optional(pool)
    .await?;
    Ok(row.map(Profile::from))
}

/// Creates the profile or replaces it.
pub async fn save(pool: &PgPool, input: &ProfileInput) -> sqlx::Result<Profile> {
    let row = sqlx::query_as!(
        ProfileRow,
        "INSERT INTO app.profile
            (id, name, handle, email_public, github, linkedin, twitter, readcv,
             abstract_en, abstract_fr, contact_blurb_en, contact_blurb_fr, default_locale)
         VALUES (true, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         ON CONFLICT (id) DO UPDATE SET
            name = EXCLUDED.name, handle = EXCLUDED.handle, email_public = EXCLUDED.email_public,
            github = EXCLUDED.github, linkedin = EXCLUDED.linkedin, twitter = EXCLUDED.twitter,
            readcv = EXCLUDED.readcv, abstract_en = EXCLUDED.abstract_en, abstract_fr = EXCLUDED.abstract_fr,
            contact_blurb_en = EXCLUDED.contact_blurb_en, contact_blurb_fr = EXCLUDED.contact_blurb_fr,
            default_locale = EXCLUDED.default_locale, updated_at = now()
         RETURNING name, handle, email_public, github, linkedin, twitter, readcv,
                   abstract_en, abstract_fr, contact_blurb_en, contact_blurb_fr, default_locale, updated_at",
        input.name,
        input.handle,
        input.email_public,
        input.github,
        input.linkedin,
        input.twitter,
        input.readcv,
        input.abstract_text.en,
        input.abstract_text.fr,
        input.contact_blurb.en,
        input.contact_blurb.fr,
        input.default_locale.as_str(),
    )
    .fetch_one(pool)
    .await?;
    Ok(row.into())
}
