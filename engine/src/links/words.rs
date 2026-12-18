//! The links a comment's words write, and the link records a sidecar is to
//! hold with them.
//!
//! A comment links a document the way a note does, `[words](destination)`,
//! and its words are never written again: what finds the file after a rename
//! or a move is the record its document's sidecar holds, under the
//! destination the comment says. The app files those records when it saves
//! (`linksInWords`, `linksForSidecar`, src/docLinks.ts); the engine does
//! when it writes a note's links after a move (`moved.rs`). Held to the
//! app's by the fixture's `inWords` and `sidecar` cases: change both.

use std::collections::{HashMap, HashSet};

use super::rule::{drive_target, js_trim, key_target, link_key, Docs, Place};

/// A link found in a comment's words (`FoundLink`): where its `[` is and
/// where it ends, in UTF-16 units as the app counts them, and its words and
/// destination with markdown's backslashes read.
#[derive(Clone, Debug, PartialEq)]
pub struct Found {
    pub at: usize,
    pub end: usize,
    pub words: String,
    pub href: String,
}

const fn unit(c: char) -> u16 {
    c as u16
}

/// What a backslash escapes in markdown: ASCII punctuation.
fn escapable(u: u16) -> bool {
    matches!(u, 0x21..=0x2f | 0x3a..=0x40 | 0x5b..=0x60 | 0x7b..=0x7e)
}

fn is_blank(u: u16) -> bool {
    u == unit(' ') || u == unit('\t')
}

/// The links `text` writes, in order (`linksInWords`): `[words](destination)`
/// on one line. The words may hold brackets in pairs; the destination is one
/// run with no space in it (parentheses in pairs), or anything inside `<…>`;
/// spaces may stand either side of it. A backslash before punctuation is
/// read past, in both. No title, and words that are blank are no link.
pub fn links_in_words(text: &str) -> Vec<Found> {
    // By UTF-16 units, as the app reads it: every mark of a link is one.
    let text: Vec<u16> = text.encode_utf16().collect();
    let mut found = Vec::new();
    let mut i = 0;
    while i < text.len() {
        if text[i] == unit('\\') {
            i += 2;
            continue;
        }
        match (text[i] == unit('[')).then(|| link_at(&text, i)).flatten() {
            Some(link) => {
                i = link.end;
                found.push(link);
            }
            None => i += 1,
        }
    }
    found
}

/// The link whose `[` is at `at`, when `text` writes one there.
fn link_at(text: &[u16], at: usize) -> Option<Found> {
    let escape = |i: usize| text[i] == unit('\\') && text.get(i + 1).is_some_and(|next| escapable(*next));
    // The words: to the `]` that closes the first `[`.
    let mut words: Vec<u16> = Vec::new();
    let mut depth = 1;
    let mut i = at + 1;
    while i < text.len() {
        let ch = text[i];
        if ch == unit('\n') {
            return None;
        }
        if escape(i) {
            words.push(text[i + 1]);
            i += 2;
            continue;
        }
        if ch == unit('[') {
            depth += 1;
        } else if ch == unit(']') {
            depth -= 1;
            if depth == 0 {
                break;
            }
        }
        words.push(ch);
        i += 1;
    }
    let words = String::from_utf16_lossy(&words);
    if i >= text.len() || text.get(i + 1) != Some(&unit('(')) || js_trim(&words).is_empty() {
        return None;
    }
    i += 2;
    while i < text.len() && is_blank(text[i]) {
        i += 1;
    }
    // The destination.
    let mut href: Vec<u16> = Vec::new();
    if text.get(i) == Some(&unit('<')) {
        i += 1;
        loop {
            let ch = *text.get(i)?;
            if ch == unit('\n') || ch == unit('<') {
                return None;
            }
            if ch == unit('>') {
                break;
            }
            if escape(i) {
                href.push(text[i + 1]);
                i += 2;
            } else {
                href.push(ch);
                i += 1;
            }
        }
        i += 1;
    } else {
        let mut open = 0;
        while i < text.len() {
            let ch = text[i];
            // A space or a control character ends it, as in markdown.
            if ch <= 0x20 || (ch == unit(')') && open == 0) {
                break;
            }
            if escape(i) {
                href.push(text[i + 1]);
                i += 2;
                continue;
            }
            if ch == unit('(') {
                open += 1;
            } else if ch == unit(')') {
                open -= 1;
            }
            href.push(ch);
            i += 1;
        }
        if open != 0 {
            return None;
        }
    }
    while i < text.len() && is_blank(text[i]) {
        i += 1;
    }
    if href.is_empty() || text.get(i) != Some(&unit(')')) {
        return None;
    }
    Some(Found { at, end: i + 1, words, href: String::from_utf16_lossy(&href) })
}

/// The link records a document's sidecar is to hold (`linksForSidecar`),
/// each (the key, the file): the ones its text uses (`note`) and one for
/// each document a comment on it links (`bodies`), found by the record
/// there is (`records`), else by its path where that is the same file for
/// everyone who reads it (rule 3 of `links_to_save`: in the document's own
/// section or in Library). A Drive file's link files the file it names. A comment keeps the words it was written with,
/// so its record stays under the destination it says, through a rename or a
/// move.
///
/// `note` None is a write that is not of the text: every record there is
/// stays. `docs` None is before the workspace's documents are known: only
/// the records there are. In the order the app's are in: by key, as
/// JavaScript compares two strings.
pub fn links_for_sidecar(
    note: Option<&[(String, String)]>,
    bodies: &[String],
    records: &[(String, String)],
    from: Place,
    docs: Option<&Docs>,
) -> Vec<(String, String)> {
    let mut kept: Vec<(String, String)> = Vec::new();
    let mut held: HashSet<String> = HashSet::new();
    for (key, file) in note.unwrap_or(records) {
        if held.insert(key.clone()) {
            kept.push((key.clone(), file.clone()));
        }
    }
    let filed: HashMap<&str, &str> = records.iter().map(|(key, file)| (key.as_str(), file.as_str())).collect();
    let by_path = |key: &str| -> Option<String> {
        let doc = docs?.by_path(&key_target(key, from.path)?.to_lowercase())?;
        let file = doc.file.as_ref().filter(|file| !file.is_empty())?;
        (doc.section.is_none() || doc.section.as_deref() == from.section).then(|| file.clone())
    };
    for body in bodies {
        for link in links_in_words(body) {
            let Some(key) = link_key(&link.href).filter(|key| !held.contains(key)) else { continue };
            // A Drive file's link names its file itself.
            let named = drive_target(&key).map(|drive| drive.file);
            if let Some(file) = named.or_else(|| filed.get(key.as_str()).map(|file| file.to_string())).or_else(|| by_path(&key)) {
                held.insert(key.clone());
                kept.push((key, file));
            }
        }
    }
    kept.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
    kept
}

#[cfg(test)]
mod tests {
    use super::super::rule::{fixture, Doc};
    use super::*;

    fn text_of(v: &serde_json::Value) -> Option<String> {
        v.as_str().map(str::to_string)
    }

    fn records_of(v: &serde_json::Value) -> Vec<(String, String)> {
        let list = v.as_array().expect("records");
        list.iter().map(|r| (text_of(&r["id"]).unwrap(), text_of(&r["file"]).unwrap())).collect()
    }

    #[test]
    fn the_links_in_a_comments_words_are_the_apps() {
        let cases = fixture()["inWords"].as_array().expect("inWords").clone();
        assert!(cases.len() >= 30, "the cases were not read");
        for case in cases {
            let want: Vec<Found> = case["links"]
                .as_array()
                .expect("links")
                .iter()
                .map(|l| Found {
                    at: l["at"].as_u64().unwrap() as usize,
                    end: l["end"].as_u64().unwrap() as usize,
                    words: text_of(&l["words"]).unwrap(),
                    href: text_of(&l["href"]).unwrap(),
                })
                .collect();
            assert_eq!(links_in_words(case["text"].as_str().unwrap()), want, "{}", case["about"]);
        }
        assert_eq!(links_in_words("no links here, [just] (brackets) and a ](stray)"), []);
        assert_eq!(links_in_words(""), []);
        // A backslash at the very end, and a bracket that opens nothing.
        assert_eq!(links_in_words("[a](a.md) \\"), [Found { at: 0, end: 9, words: "a".into(), href: "a.md".into() }]);
        assert_eq!(links_in_words("[a](<a.md"), []);
        assert_eq!(links_in_words("[a]"), []);
    }

    #[test]
    fn a_sidecars_link_records_are_the_apps() {
        let fx = fixture();
        let documents = fx["documents"].as_array().expect("documents");
        let docs = Docs::new(
            documents
                .iter()
                .map(|d| Doc { path: text_of(&d["path"]).unwrap(), file: text_of(&d["fileId"]), section: text_of(&d["section"]) })
                .collect(),
        );
        let cases = fx["sidecar"].as_array().expect("sidecar");
        assert!(cases.len() >= 12, "the cases were not read");
        for case in cases {
            let note = case["note"].is_array().then(|| records_of(&case["note"]));
            let bodies: Vec<String> = case["bodies"].as_array().expect("bodies").iter().map(|b| text_of(b).unwrap()).collect();
            let from = (text_of(&case["from"]["path"]).unwrap(), text_of(&case["from"]["section"]));
            let got = links_for_sidecar(
                note.as_deref(),
                &bodies,
                &records_of(&case["records"]),
                Place { path: &from.0, section: from.1.as_deref() },
                case["known"].as_bool().unwrap().then_some(&docs),
            );
            assert_eq!(got, records_of(&case["out"]), "{}", case["about"]);
        }
    }
}
