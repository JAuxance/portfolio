//! Text helpers shared by the book studio: slugs, plain text and word counts.
//! Ported from v1 (`src/actions/book.ts`, `src/lib/book-html.ts`) so the
//! numbers shown to the author do not change with the rewrite.

use regex::Regex;
use std::sync::LazyLock;
use unicode_normalization::UnicodeNormalization;

macro_rules! regex {
    ($name:ident, $pattern:expr) => {
        static $name: LazyLock<Regex> = LazyLock::new(|| Regex::new($pattern).expect("valid regex"));
    };
}

regex!(HTML, r"(?is)</?[a-z].*>");
regex!(LINE_BREAK_TAG, r"(?i)<(br|hr)\s*/?>");
regex!(BLOCK_END_TAG, r"(?i)</(p|h[1-6]|blockquote|li|pre)>");
regex!(ANY_TAG, r"<[^>]+>");
regex!(MD_FENCE, r"(?s)```.*?```");
regex!(MD_IMAGE, r"!\[[^\]]*\]\([^)]+\)");
regex!(MD_LINK, r"\[([^\]]+)\]\([^)]+\)");
regex!(MD_HEADING, r"(?m)^#{1,6}\s+");
regex!(MD_QUOTE, r"(?m)^>\s+");
regex!(MD_LIST, r"(?m)^\s*(?:[-*]|\d+\.)\s+");
regex!(MD_MARKS, r"[*_`~]");
regex!(WHITESPACE, r"\s+");
regex!(WORD, r"[\p{L}\p{N}]+(?:[’'-][\p{L}\p{N}]+)*");
regex!(NON_SLUG, r"[^a-z0-9]+");

/// URL-safe slug: accents folded, lower case, runs of anything else become one
/// dash. Falls back to `fallback` when nothing usable is left.
pub fn slugify(value: &str, fallback: &str) -> String {
    let folded: String =
        value.nfd().filter(|c| !('\u{0300}'..='\u{036f}').contains(c)).collect::<String>().to_lowercase();
    let slug = NON_SLUG.replace_all(folded.trim(), "-");
    let slug = slug.trim_matches('-');
    if slug.is_empty() { fallback.to_owned() } else { slug.to_owned() }
}

/// Whether a chapter body is HTML (from the rich-text editor) rather than the
/// plain text / light Markdown some early chapters were written in.
pub fn is_html(value: &str) -> bool {
    HTML.is_match(value)
}

fn decode_entities(value: &str) -> String {
    // Order matters: `&amp;` must be decoded before the entities it could be hiding.
    let pairs = [("&nbsp;", " "), ("&amp;", "&"), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&#39;", "'")];
    let mut out = value.to_owned();
    for (entity, replacement) in pairs {
        let pattern = Regex::new(&format!("(?i){}", regex::escape(entity))).expect("valid regex");
        out = pattern.replace_all(&out, replacement).into_owned();
    }
    out
}

/// Readable text of a chapter body, markup removed and whitespace collapsed.
pub fn plain_text(value: &str) -> String {
    if value.is_empty() {
        return String::new();
    }
    let stripped = if is_html(value) {
        let text = LINE_BREAK_TAG.replace_all(value, "\n");
        let text = BLOCK_END_TAG.replace_all(&text, "\n");
        ANY_TAG.replace_all(&text, " ").into_owned()
    } else {
        let text = MD_FENCE.replace_all(value, " ");
        let text = MD_IMAGE.replace_all(&text, " ");
        let text = MD_LINK.replace_all(&text, "$1");
        let text = MD_HEADING.replace_all(&text, "");
        let text = MD_QUOTE.replace_all(&text, "");
        let text = MD_LIST.replace_all(&text, "");
        MD_MARKS.replace_all(&text, "").into_owned()
    };
    WHITESPACE.replace_all(&decode_entities(&stripped), " ").trim().to_owned()
}

/// Turns a plain-text chapter into HTML the way v1's reader displayed it:
/// blank lines separate paragraphs, single line breaks are kept.
pub fn plain_text_to_html(value: &str) -> String {
    static PARAGRAPH_BREAK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\n{2,}").expect("valid regex"));
    PARAGRAPH_BREAK
        .split(value)
        .map(|paragraph| {
            let escaped = paragraph
                .replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;")
                .replace('"', "&quot;")
                .replace('\'', "&#39;");
            format!("<p>{}</p>", escaped.replace('\n', "<br>"))
        })
        .collect()
}

/// Number of words in a chapter body. Hyphenated and apostrophised forms
/// ("l'encre", "full-stack") count once.
pub fn count_words(value: &str) -> usize {
    WORD.find_iter(&plain_text(value)).count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugify_folds_accents_and_punctuation() {
        assert_eq!(slugify("Écrire, c'est déjà comprendre !", "x"), "ecrire-c-est-deja-comprendre");
        assert_eq!(slugify("  Chapitre 1 — L'encre  ", "x"), "chapitre-1-l-encre");
        assert_eq!(slugify("Ça & là", "x"), "ca-la");
        assert_eq!(slugify("———", "chapitre-3"), "chapitre-3");
        assert_eq!(slugify("", "chapitre-1"), "chapitre-1");
    }

    #[test]
    fn detects_html_bodies() {
        assert!(is_html("<p>Bonjour</p>"));
        assert!(is_html("Texte <br> coupé"));
        assert!(!is_html("Du texte simple, 2 < 3."));
        assert!(!is_html("# Titre\n\nUn *paragraphe*."));
    }

    #[test]
    fn plain_text_from_html() {
        let html = "<h2>Titre</h2><p>Un <strong>mot</strong>&nbsp;et&amp;un autre.<br>Ligne&#39;s</p><ul><li>a</li><li>b</li></ul>";
        assert_eq!(plain_text(html), "Titre Un mot et&un autre. Ligne's a b");
    }

    #[test]
    fn plain_text_from_light_markdown() {
        let markdown = "# Titre\n\n> Une citation\n\n- un *point*\n1. un `autre`\n\nVoir [ce lien](https://example.com) et ![img](a.png).\n\n```\ncode ignoré\n```";
        assert_eq!(plain_text(markdown), "Titre Une citation un point un autre Voir ce lien et .");
    }

    #[test]
    fn plain_text_becomes_paragraphs() {
        assert_eq!(
            plain_text_to_html("Un.\nDeux.\n\n\nTrois & <b>"),
            "<p>Un.<br>Deux.</p><p>Trois &amp; &lt;b&gt;</p>"
        );
        assert_eq!(plain_text_to_html("Seul"), "<p>Seul</p>");
    }

    #[test]
    fn counts_words_like_v1() {
        assert_eq!(count_words(""), 0);
        assert_eq!(count_words("<p>L’encre et l'eau, full-stack : 3 mots&nbsp;?</p>"), 6);
        assert_eq!(count_words("<p>Un</p><p>deux</p><p>trois</p>"), 3);
        assert_eq!(count_words("学习 中文 2026"), 3);
        assert_eq!(count_words("# Titre\n\nDeux mots"), 3);
    }
}
