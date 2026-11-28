//! Input validation. Checks accumulate, so one response lists every invalid
//! field instead of the first one found.

use crate::{
    domain::{Localized, OptLocalized},
    error::{ApiError, ApiResult, FieldError},
};
use regex::Regex;
use std::sync::LazyLock;

static SLUG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-z0-9]+(-[a-z0-9]+)*$").expect("valid regex"));
static EMAIL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[^@\s]+@[^@\s]+\.[^@\s]+$").expect("valid regex"));
static SCHEME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^[a-z][a-z0-9+.-]*://").expect("valid regex"));
static HTTP_URL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^https?://[^\s/?#.]+\.[^\s]+$|(?i)^https?://localhost(:\d+)?(/\S*)?$").expect("valid regex")
});

pub const SHORT: usize = 200;
pub const LONG: usize = 20_000;

/// Lenient URL field, as in v1's admin: trims, treats blank as absent, and
/// adds `https://` when the scheme is missing, so "github.com/x" just works.
pub fn normalise_url(value: Option<String>) -> Option<String> {
    let trimmed = value?.trim().to_owned();
    if trimmed.is_empty() {
        return None;
    }
    Some(if SCHEME.is_match(&trimmed) { trimmed } else { format!("https://{trimmed}") })
}

/// Trims, and turns a blank string into `None`.
pub fn optional_text(value: Option<String>) -> Option<String> {
    value.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty())
}

#[derive(Default)]
pub struct Validator {
    errors: Vec<FieldError>,
}

impl Validator {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn add(&mut self, path: &str, code: &'static str, message: impl Into<String>) {
        self.errors.push(FieldError::new(path, code, message));
    }

    /// Present (not blank) and at most `max` characters.
    pub fn required(&mut self, path: &str, value: &str, max: usize) {
        if value.trim().is_empty() {
            self.add(path, "required", "This field is required");
        } else {
            self.max_len(path, value, max);
        }
    }

    pub fn max_len(&mut self, path: &str, value: &str, max: usize) {
        if value.chars().count() > max {
            self.add(path, "too_long", format!("At most {max} characters"));
        }
    }

    /// Both languages present.
    pub fn localized(&mut self, path: &str, value: &Localized, max: usize) {
        self.required(&format!("{path}.en"), &value.en, max);
        self.required(&format!("{path}.fr"), &value.fr, max);
    }

    pub fn opt_localized(&mut self, path: &str, value: &OptLocalized, max: usize) {
        if let Some(en) = &value.en {
            self.max_len(&format!("{path}.en"), en, max);
        }
        if let Some(fr) = &value.fr {
            self.max_len(&format!("{path}.fr"), fr, max);
        }
    }

    pub fn slug(&mut self, path: &str, value: &str) {
        if !SLUG.is_match(value) || value.len() > 80 {
            self.add(path, "invalid_slug", "Lowercase letters, digits and single dashes only (80 characters at most)");
        }
    }

    pub fn email(&mut self, path: &str, value: &str) {
        if !EMAIL.is_match(value.trim()) || value.len() > 254 {
            self.add(path, "invalid_email", "Not a valid e-mail address");
        }
    }

    /// An already normalised URL (see [`normalise_url`]): http or https only.
    pub fn url(&mut self, path: &str, value: &Option<String>) {
        if let Some(url) = value
            && (!HTTP_URL.is_match(url) || url.len() > 2000)
        {
            self.add(path, "invalid_url", "Not a valid http(s) URL");
        }
    }

    pub fn finish(self) -> ApiResult<()> {
        if self.errors.is_empty() { Ok(()) } else { Err(ApiError::Validation(self.errors)) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn codes(validator: Validator) -> Vec<(String, &'static str)> {
        match validator.finish() {
            Ok(()) => vec![],
            Err(ApiError::Validation(errors)) => errors.into_iter().map(|e| (e.path, e.code)).collect(),
            Err(other) => panic!("unexpected error: {other}"),
        }
    }

    #[test]
    fn urls_are_normalised_like_v1() {
        assert_eq!(normalise_url(None), None);
        assert_eq!(normalise_url(Some("   ".into())), None);
        assert_eq!(normalise_url(Some(" github.com/x ".into())).as_deref(), Some("https://github.com/x"));
        assert_eq!(normalise_url(Some("http://a.b".into())).as_deref(), Some("http://a.b"));
        assert_eq!(normalise_url(Some("HTTPS://A.B/c".into())).as_deref(), Some("HTTPS://A.B/c"));
    }

    #[test]
    fn collects_every_error() {
        let mut v = Validator::new();
        v.required("name", "  ", SHORT);
        v.localized("tagline", &Localized::new("ok", ""), SHORT);
        v.slug("slug", "Not A Slug");
        v.email("email", "nope");
        v.url("liveUrl", &Some("javascript://alert(1)".into()));
        v.max_len("stack", &"x".repeat(11), 10);
        assert_eq!(
            codes(v),
            vec![
                ("name".to_owned(), "required"),
                ("tagline.fr".to_owned(), "required"),
                ("slug".to_owned(), "invalid_slug"),
                ("email".to_owned(), "invalid_email"),
                ("liveUrl".to_owned(), "invalid_url"),
                ("stack".to_owned(), "too_long"),
            ]
        );
    }

    #[test]
    fn accepts_valid_input() {
        let mut v = Validator::new();
        v.required("name", "Stela", SHORT);
        v.localized("tagline", &Localized::new("Notes", "Notes"), SHORT);
        v.slug("slug", "ai-journey-2");
        v.email("email", "a.b@example.co");
        v.url("liveUrl", &Some("https://taskflow.auxance.dev/demo?x=1".into()));
        v.url("liveUrl", &Some("http://localhost:3000/x".into()));
        v.url("repoUrl", &None);
        assert!(codes(v).is_empty());
    }

    #[test]
    fn slugs_reject_edge_cases() {
        for bad in ["", "-a", "a-", "a--b", "A", "a_b", "é"] {
            let mut v = Validator::new();
            v.slug("slug", bad);
            assert_eq!(codes(v).len(), 1, "{bad:?}");
        }
    }
}
