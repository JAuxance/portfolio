//! Types shared by the database layer and the HTTP API.
//!
//! JSON is camelCase (it is consumed by the TypeScript front end); bilingual
//! copy is always an `{ "en": …, "fr": … }` pair.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// A piece of copy in both site languages.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, ToSchema)]
pub struct Localized {
    pub en: String,
    pub fr: String,
}

impl Localized {
    pub fn new(en: impl Into<String>, fr: impl Into<String>) -> Self {
        Self { en: en.into(), fr: fr.into() }
    }
}

/// Optional bilingual copy: either side may be missing.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, ToSchema)]
pub struct OptLocalized {
    pub en: Option<String>,
    pub fr: Option<String>,
}

impl OptLocalized {
    pub fn new(en: Option<String>, fr: Option<String>) -> Self {
        Self { en, fr }
    }

    /// Trims both sides and turns blank strings into `None`.
    pub fn normalised(self) -> Self {
        let clean = |value: Option<String>| value.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
        Self { en: clean(self.en), fr: clean(self.fr) }
    }
}

macro_rules! text_enum {
    ($(#[$meta:meta])* $name:ident { $($variant:ident => $text:literal),+ $(,)? }) => {
        $(#[$meta])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
        #[serde(rename_all = "lowercase")]
        pub enum $name { $($variant),+ }

        impl $name {
            pub const ALL: &'static [$name] = &[$($name::$variant),+];

            /// The value stored in the database and sent over the wire.
            pub fn as_str(self) -> &'static str {
                match self { $($name::$variant => $text),+ }
            }

            pub fn parse(value: &str) -> Option<Self> {
                match value { $($text => Some($name::$variant),)+ _ => None }
            }
        }

        impl TryFrom<String> for $name {
            type Error = String;
            fn try_from(value: String) -> Result<Self, Self::Error> {
                Self::parse(&value).ok_or_else(|| format!("unknown {}: {value}", stringify!($name)))
            }
        }
    };
}

text_enum!(
    /// Where a project stands.
    ProjectStatus { Building => "building", Shipped => "shipped", Learning => "learning", Studying => "studying", Essay => "essay" }
);

text_enum!(
    /// State of a step on the trajectory.
    StationState { Past => "past", Current => "current", Planned => "planned", Goal => "goal" }
);

text_enum!(
    /// Site language.
    Locale { En => "en", Fr => "fr" }
);

// ───────────────────────────── profile ─────────────────────────────

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub name: String,
    pub handle: String,
    pub email_public: String,
    pub github: Option<String>,
    pub linkedin: Option<String>,
    pub twitter: Option<String>,
    pub readcv: Option<String>,
    #[serde(rename = "abstract")]
    pub abstract_text: Localized,
    pub contact_blurb: Localized,
    pub default_locale: Locale,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProfileInput {
    pub name: String,
    pub handle: String,
    pub email_public: String,
    pub github: Option<String>,
    pub linkedin: Option<String>,
    pub twitter: Option<String>,
    pub readcv: Option<String>,
    #[serde(rename = "abstract")]
    pub abstract_text: Localized,
    pub contact_blurb: Localized,
    pub default_locale: Locale,
}

// ───────────────────────────── projects ─────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ArchitectureLayer {
    pub layer: String,
    pub primary: String,
    pub notes: Localized,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct Decision {
    /// Display number, e.g. "01".
    pub n: String,
    pub title: Localized,
    pub body: Localized,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct Lesson {
    /// Free-form category, e.g. "TECHNICAL".
    pub label: String,
    pub text: Localized,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: Uuid,
    pub slug: String,
    pub name: Localized,
    pub tagline: Localized,
    pub status: ProjectStatus,
    pub stack: Vec<String>,
    pub live_url: Option<String>,
    pub repo_url: Option<String>,
    pub featured: bool,
    pub position: i32,
    pub published: bool,
    /// One entry per paragraph.
    pub context: Vec<Localized>,
    pub architecture: Vec<ArchitectureLayer>,
    pub decisions: Vec<Decision>,
    pub lessons: Vec<Lesson>,
    /// Path or URL of the hero image or video.
    pub hero_media: Option<String>,
    pub timeline: OptLocalized,
    pub role: OptLocalized,
    pub team: OptLocalized,
    pub context_label: OptLocalized,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProjectInput {
    pub slug: String,
    pub name: Localized,
    pub tagline: Localized,
    pub status: ProjectStatus,
    #[serde(default)]
    pub stack: Vec<String>,
    pub live_url: Option<String>,
    pub repo_url: Option<String>,
    #[serde(default)]
    pub featured: bool,
    #[serde(default = "yes")]
    pub published: bool,
    #[serde(default)]
    pub context: Vec<Localized>,
    #[serde(default)]
    pub architecture: Vec<ArchitectureLayer>,
    #[serde(default)]
    pub decisions: Vec<Decision>,
    #[serde(default)]
    pub lessons: Vec<Lesson>,
    pub hero_media: Option<String>,
    #[serde(default)]
    pub timeline: OptLocalized,
    #[serde(default)]
    pub role: OptLocalized,
    #[serde(default)]
    pub team: OptLocalized,
    #[serde(default)]
    pub context_label: OptLocalized,
}

fn yes() -> bool {
    true
}

/// A new order for a whole collection: every id, exactly once.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Reorder {
    pub ids: Vec<Uuid>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enums_round_trip_through_their_text_form() {
        for status in ProjectStatus::ALL {
            assert_eq!(ProjectStatus::parse(status.as_str()), Some(*status));
            assert_eq!(serde_json::to_value(status).unwrap(), status.as_str());
        }
        assert_eq!(ProjectStatus::parse("SHIPPED"), None);
        assert_eq!(StationState::try_from("goal".to_owned()), Ok(StationState::Goal));
        assert!(Locale::try_from("de".to_owned()).is_err());
    }

    #[test]
    fn optional_copy_is_normalised() {
        let value = OptLocalized::new(Some("  2024  ".into()), Some("   ".into())).normalised();
        assert_eq!(value, OptLocalized::new(Some("2024".into()), None));
    }

    #[test]
    fn profile_abstract_is_named_abstract_in_json() {
        let input: ProfileInput = serde_json::from_value(serde_json::json!({
            "name": "A", "handle": "a", "emailPublic": "a@b.c",
            "github": null, "linkedin": null, "twitter": null, "readcv": null,
            "abstract": { "en": "x", "fr": "y" },
            "contactBlurb": { "en": "x", "fr": "y" },
            "defaultLocale": "fr"
        }))
        .unwrap();
        assert_eq!(input.abstract_text, Localized::new("x", "y"));
        assert_eq!(input.default_locale, Locale::Fr);
    }

    #[test]
    fn unknown_fields_are_rejected() {
        let result: Result<Reorder, _> = serde_json::from_value(serde_json::json!({ "ids": [], "extra": 1 }));
        assert!(result.is_err());
    }
}
