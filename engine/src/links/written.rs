//! The inline links of a note's markdown, and where each one is in its text.
//!
//! A port of `linksIn` (cloud-worker/src/noteLinks.ts), held to it by the
//! fixture's `written` cases: change both. Only an inline link has a place a
//! rewrite can change: `[words](address)`, with `<…>` around an address that
//! needs it and a title after it. A reference link, an autolink and a bare
//! web address are not links to documents, and neither is anything in code,
//! in an html block or in a picture's words. A picture is no link, except a
//! Drive file put into a note: `![name](its Copy link)` links to the file as
//! a chip does (docs/drive-plan.md, *Files in notes*).
//!
//! The two parsers (pulldown-cmark here, marked there) are held to each
//! other where an editor writes. They differ where none does: an entity in
//! an address, brackets nested twice in a link's words, and a link over two
//! lines of a quote or a list item that leaves out the line's marker.

use std::ops::Range;

use pulldown_cmark::{Event, LinkType, Options, Parser, Tag, TagEnd};

use super::rule::drive_link;

/// Where a link's words and its address are in the text, in bytes.
#[derive(Clone, Debug, PartialEq)]
pub struct Place {
    pub label: Range<usize>,
    pub dest: Range<usize>,
}

/// One inline link of a note.
#[derive(Clone, Debug, PartialEq)]
pub struct Written {
    /// The address as markdown means it: `<…>` and escapes undone.
    pub href: String,
    /// The words, as a reader sees them: no formatting, no escapes.
    pub words: String,
    /// None when the link could not be placed, and is left as written.
    pub at: Option<Place>,
}

/// Every inline link of `md`, in the order the text has them.
pub fn links_in(md: &str) -> Vec<Written> {
    // The worker's parser reads `\r\n` as `\n`, so places in such a text are
    // not its own: nothing in one is placed, here either.
    let placeable = !md.contains('\r');
    let options = Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS;
    let mut out = Vec::new();
    // The link being read: its address, where it is, its words so far, and
    // whether it is a Drive file's picture.
    let mut open: Option<(String, Range<usize>, String, bool)> = None;
    // How deep in quotes and list items, in pictures, and in a table.
    let (mut held, mut pictured, mut tabled) = (0usize, 0usize, false);
    for (event, range) in Parser::new_ext(md, options).into_offset_iter() {
        match event {
            Event::Start(Tag::BlockQuote(_) | Tag::Item) => held += 1,
            Event::End(TagEnd::BlockQuote(_) | TagEnd::Item) => held = held.saturating_sub(1),
            Event::Start(Tag::Table(_)) => tabled = true,
            Event::End(TagEnd::Table) => tabled = false,
            Event::Start(Tag::Image { link_type, dest_url, .. }) => {
                if pictured == 0 && open.is_none() && link_type == LinkType::Inline && drive_link(&dest_url).is_some() {
                    open = Some((dest_url.into_string(), range, String::new(), true));
                }
                pictured += 1;
            }
            Event::Start(Tag::Link { link_type: LinkType::Inline, dest_url, .. }) if pictured == 0 => {
                open = Some((dest_url.into_string(), range, String::new(), false));
            }
            Event::End(end @ (TagEnd::Link | TagEnd::Image)) => {
                let picture = matches!(end, TagEnd::Image);
                if picture {
                    pictured = pictured.saturating_sub(1);
                }
                if picture != open.as_ref().is_some_and(|o| o.3) || (picture && pictured > 0) {
                    continue;
                }
                let Some((href, range, words, _)) = open.take() else { continue };
                // A picture's place is its link's, past the `!`.
                let range = if picture { range.start + 1..range.end } else { range };
                let raw = &md[range.clone()];
                // Any other kind of link is none of these.
                let Some(parts) = inline_parts(raw) else { continue };
                // The worker finds a link by its own source, which a line's
                // marker inside it, or a `\|` in a table, is not part of.
                let found = placeable && !(held > 0 && raw.contains('\n')) && !(tabled && raw.contains("\\|"));
                let shift = |r: Range<usize>| r.start + range.start..r.end + range.start;
                out.push(Written { href, words, at: found.then(|| Place { label: shift(parts.label), dest: shift(parts.dest) }) });
            }
            Event::Text(text) | Event::Code(text) | Event::InlineHtml(text) => {
                if let Some((_, _, words, _)) = open.as_mut() {
                    words.push_str(&text);
                }
            }
            Event::SoftBreak => {
                if let Some((_, _, words, _)) = open.as_mut() {
                    words.push('\n');
                }
            }
            _ => {}
        }
    }
    out
}

/// Where the words and the address are in an inline link's own source
/// (`inlineParts`); None for any other kind of link. The words: a level of
/// brackets, escapes, code spans.
fn inline_parts(raw: &str) -> Option<Place> {
    let bytes = raw.as_bytes();
    if bytes.first() != Some(&b'[') {
        return None;
    }
    // The words end at the first `]` of their own, which `(` must follow.
    let mut i = 1;
    let label_end = loop {
        match *bytes.get(i)? {
            b']' => break i,
            b'\\' => i += 1 + raw[i + 1..].chars().next()?.len_utf8(),
            b'`' => i += 2 + raw[i + 1..].find('`')?,
            b'[' => {
                i += 1;
                loop {
                    match *bytes.get(i)? {
                        b']' => break,
                        b'[' => return None,
                        b'\\' => i += 1 + raw[i + 1..].chars().next()?.len_utf8(),
                        _ => i += 1,
                    }
                }
                i += 1;
            }
            _ => i += 1,
        }
    };
    if bytes.get(label_end + 1) != Some(&b'(') {
        return None;
    }
    i = label_end + 2;
    while matches!(bytes.get(i), Some(b' ' | b'\t' | b'\n')) {
        i += 1;
    }
    let start = i;
    if bytes.get(i) == Some(&b'<') {
        i += 1;
        loop {
            match *bytes.get(i)? {
                b'>' => break,
                b'\n' => return None,
                b'\\' => i += 2,
                _ => i += 1,
            }
        }
        i += 1;
    } else {
        let mut depth = 0usize;
        while let Some(c) = raw[i..].chars().next() {
            match c {
                '\\' => {
                    i += 1 + raw[i + 1..].chars().next().map_or(0, char::len_utf8);
                    continue;
                }
                c if is_js_space(c) => break,
                '(' => depth += 1,
                ')' if depth == 0 => break,
                ')' => depth -= 1,
                _ => {}
            }
            i += c.len_utf8();
        }
    }
    Some(Place { label: 1..label_end, dest: start..i.min(raw.len()) })
}

/// What JavaScript's `\s` matches.
pub(crate) fn is_js_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_notes_links_are_found_as_the_worker_finds_them() {
        let cases = crate::links::rule::fixture()["written"].as_array().expect("written").clone();
        assert!(cases.len() > 10, "the cases were not read");
        for case in cases {
            let md = case["md"].as_str().unwrap();
            let strings = |key: &str| -> Vec<String> {
                case[key].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect()
            };
            let links = links_in(md);
            assert_eq!(links.iter().map(|l| l.href.clone()).collect::<Vec<_>>(), strings("hrefs"), "{}", case["about"]);
            assert_eq!(links.iter().map(|l| l.words.clone()).collect::<Vec<_>>(), strings("words"), "the words: {}", case["about"]);
            // Each link's words written L<i> and its address D<i>, from the end back.
            let mut placed = md.to_string();
            for (i, link) in links.iter().enumerate().rev() {
                let Some(at) = &link.at else { continue };
                placed.replace_range(at.dest.clone(), &format!("D{i}"));
                placed.replace_range(at.label.clone(), &format!("L{i}"));
            }
            assert_eq!(placed, case["placed"].as_str().unwrap(), "where each is: {}", case["about"]);
        }
    }
}
