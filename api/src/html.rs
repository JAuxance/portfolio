//! Sanitising of chapter HTML coming from the rich-text editor.
//!
//! Same allow-list as v1 (`src/actions/book.ts`): a handful of prose tags,
//! links limited to http / https / mailto, and a single style — `text-align`.
//! Everything else is dropped, and what is kept is re-serialised by a real
//! HTML parser, so malformed markup cannot smuggle anything through.

use ammonia::Builder;
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

const TAGS: [&str; 17] =
    ["p", "br", "h2", "h3", "h4", "strong", "em", "s", "u", "blockquote", "ul", "ol", "li", "pre", "code", "hr", "a"];
const ALIGNABLE: [&str; 4] = ["p", "h2", "h3", "h4"];
const ALIGNMENTS: [&str; 4] = ["left", "center", "right", "justify"];

/// Reduces a `style` attribute to at most `text-align: <allowed value>`.
fn keep_text_align(style: &str) -> Option<String> {
    style.split(';').find_map(|declaration| {
        let (property, value) = declaration.split_once(':')?;
        let value = value.trim().to_ascii_lowercase();
        (property.trim().eq_ignore_ascii_case("text-align") && ALIGNMENTS.contains(&value.as_str()))
            .then(|| format!("text-align:{value}"))
    })
}

static SANITISER: LazyLock<Builder<'static>> = LazyLock::new(|| {
    let mut builder = Builder::default();
    builder
        .tags(HashSet::from(TAGS))
        .clean_content_tags(HashSet::from(["script", "style"]))
        .generic_attributes(HashSet::new())
        .tag_attributes(
            ALIGNABLE
                .into_iter()
                .map(|tag| (tag, HashSet::from(["style"])))
                .chain([("a", HashSet::from(["href", "target"]))])
                .collect::<HashMap<_, _>>(),
        )
        .tag_attribute_values(HashMap::new())
        .set_tag_attribute_values(HashMap::new())
        .url_schemes(HashSet::from(["http", "https", "mailto"]))
        // Every link gets a safe `rel`; the editor does not get to choose it.
        .link_rel(Some("noopener noreferrer"))
        .attribute_filter(|_element, attribute, value| match attribute {
            "style" => keep_text_align(value).map(Cow::Owned),
            "target" => (value == "_blank").then_some(Cow::Borrowed("_blank")),
            _ => Some(Cow::Borrowed(value)),
        });
    builder
});

/// Returns the safe subset of `input`.
pub fn sanitise_chapter(input: &str) -> String {
    SANITISER.clean(input).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_prose_the_editor_produces() {
        let html = "<h2>Titre</h2><p>Un <strong>mot</strong>, <em>deux</em>, <s>trois</s>, <u>quatre</u>.</p>\
                    <blockquote><p>Citation</p></blockquote><ul><li>a</li></ul><ol><li>b</li></ol>\
                    <pre><code>let x = 1;</code></pre><hr><p>fin<br>de ligne</p>";
        assert_eq!(sanitise_chapter(html), html);
    }

    #[test]
    fn drops_scripts_handlers_and_unknown_tags() {
        assert_eq!(sanitise_chapter("<p onclick=\"steal()\">ok</p><script>alert(1)</script>"), "<p>ok</p>");
        assert_eq!(sanitise_chapter("<style>p{display:none}</style><p>ok</p>"), "<p>ok</p>");
        assert_eq!(sanitise_chapter("<h1>Trop gros</h1><div><span>texte</span></div>"), "Trop grostexte");
        assert_eq!(sanitise_chapter("<img src=x onerror=alert(1)><iframe src=\"//evil\"></iframe>"), "");
    }

    #[test]
    fn only_text_align_survives_in_styles() {
        assert_eq!(
            sanitise_chapter("<p style=\"color:red; text-align: CENTER; position:fixed\">x</p>"),
            "<p style=\"text-align:center\">x</p>"
        );
        assert_eq!(
            sanitise_chapter("<h2 style=\"text-align:justify\">x</h2>"),
            "<h2 style=\"text-align:justify\">x</h2>"
        );
        assert_eq!(sanitise_chapter("<p style=\"text-align:expression(alert(1))\">x</p>"), "<p>x</p>");
        assert_eq!(sanitise_chapter("<li style=\"text-align:center\">x</li>"), "<li>x</li>");
    }

    #[test]
    fn links_are_limited_to_safe_schemes_and_get_a_rel() {
        assert_eq!(
            sanitise_chapter("<a href=\"https://example.com\" target=\"_blank\" rel=\"opener\">lien</a>"),
            "<a href=\"https://example.com\" target=\"_blank\" rel=\"noopener noreferrer\">lien</a>"
        );
        assert_eq!(
            sanitise_chapter("<a href=\"mailto:a@b.c\">mail</a>"),
            "<a href=\"mailto:a@b.c\" rel=\"noopener noreferrer\">mail</a>"
        );
        assert_eq!(sanitise_chapter("<a href=\"javascript:alert(1)\">x</a>"), "<a rel=\"noopener noreferrer\">x</a>");
        assert_eq!(
            sanitise_chapter("<a href=\"data:text/html,x\" target=\"evil\">x</a>"),
            "<a rel=\"noopener noreferrer\">x</a>"
        );
    }

    #[test]
    fn repairs_malformed_markup() {
        assert_eq!(sanitise_chapter("<p>ouvert<strong>gras"), "<p>ouvert<strong>gras</strong></p>");
    }
}
