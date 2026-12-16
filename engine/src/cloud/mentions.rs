//! Whom a change newly mentions.
//!
//! A mention is an `@` and a person's name in a note's text or in a comment
//! on it, and whom it means is a record in the document's sidecar
//! (src/docPeople.ts, src/metaFile.ts). A person is told of one once: when a
//! change leaves the document mentioning them more often than it did.
//! Moving a mention, or typing around one, changes no count.
//!
//! The engine counts when a push of a document's file lands, against what
//! this device last synced of it (unit.rs, `new_mentions`). It reads the
//! files as they are stored, with no editor: an `@` at the start or after a
//! space, punctuation or a symbol, then a name the sidecar's records hold,
//! then anything but a letter or a digit; never in the markdown's code.
//!
//! The same rule as `mentionsIn`, `proseOf`, `mentionCounts` and
//! `newlyMentioned` in src/docPeople.ts, which a browser and the worker
//! count by: change both. Held to verify-harness/mentions-fixture.json, and
//! to the `find` cases of verify-harness/people-fixture.json.

use std::collections::BTreeMap;

use unicode_properties::{GeneralCategoryGroup, UnicodeGeneralCategory};

use super::parse_u32;

/// How many documents one request says new mentions of, and how many a pass
/// tells of (`MENTION_DOCS`, src/docPeople.ts, read by build.rs).
pub(crate) const MENTION_DOCS: usize = parse_u32(env!("DOKLIN_MENTION_DOCS")) as usize;

/// A mention found in text: where its `@` is and where its name ends, in
/// bytes, and the name it says, folded.
#[derive(Debug, PartialEq)]
pub(crate) struct Found {
    pub at: usize,
    pub end: usize,
    pub name: String,
}

/// A space as JavaScript's `\s` has it.
fn js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}'
            | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}'
    )
}

/// A name as a record is filed under it, and as two names are compared
/// (`foldName`, src/docPeople.ts): its ends trimmed, each run of spaces one
/// space, and each character in lower case on its own.
pub(crate) fn fold_name(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    let mut space = false;
    for c in name.trim_matches(js_space).chars() {
        if js_space(c) {
            space = true;
            continue;
        }
        if space {
            out.push(' ');
            space = false;
        }
        out.extend(c.to_lowercase());
    }
    out
}

/// What an `@` may follow: a space, punctuation or a symbol.
fn opens(c: char) -> bool {
    js_space(c)
        || matches!(c.general_category_group(), GeneralCategoryGroup::Punctuation | GeneralCategoryGroup::Symbol)
}

/// What a name may not run into: a letter or a digit.
fn word(c: char) -> bool {
    matches!(c.general_category_group(), GeneralCategoryGroup::Letter | GeneralCategoryGroup::Number)
}

/// A space inside a name, as text may write it. Never a line's end.
fn gap(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\u{a0}')
}

/// Whether an `@` at `at` can start a mention: at the start, or after a
/// space, punctuation or a symbol. A backslash before it is its escape.
fn opens_after(text: &str, at: usize) -> bool {
    let mut before = text[..at].chars().rev();
    let mut c = before.next();
    if c == Some('\\') {
        c = before.next();
    }
    c.is_none_or(opens)
}

/// Where the folded `name` ends when the text says it from `from`; None
/// when it does not, or runs on into a letter or a digit.
fn name_end(text: &str, from: usize, name: &str) -> Option<usize> {
    let mut i = from;
    let mut j = 0;
    while j < name.len() {
        if name[j..].starts_with(' ') {
            let run: usize = text[i..].chars().take_while(|c| gap(*c)).map(char::len_utf8).sum();
            if run == 0 {
                return None;
            }
            i += run;
            j += 1;
            continue;
        }
        let mut rest = text[i..].chars();
        let mut ch = rest.next()?;
        // Markdown's escape: a backslash before ASCII punctuation is read past.
        if ch == '\\' {
            if let Some(next) = rest.next().filter(char::is_ascii_punctuation) {
                i += 1;
                ch = next;
            }
        }
        let low: String = ch.to_lowercase().collect();
        if !name[j..].starts_with(&low) {
            return None;
        }
        i += ch.len_utf8();
        j += low.len();
    }
    match text[i..].chars().next() {
        Some(c) if word(c) => None,
        _ => Some(i),
    }
}

/// The mentions `text` makes of `names` (folded). Where two names fit, the
/// longer is the one meant.
pub(crate) fn mentions_in<'a>(text: &str, names: impl IntoIterator<Item = &'a str>) -> Vec<Found> {
    // Two names that fit at one place are one the start of the other, so
    // any measure of length puts the longer first.
    let mut longest_first: Vec<&str> = names.into_iter().filter(|n| !n.is_empty()).collect();
    longest_first.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));
    longest_first.dedup();
    let mut out = Vec::new();
    if longest_first.is_empty() {
        return out;
    }
    let mut i = 0;
    while let Some(found) = text[i..].find('@') {
        let at = i + found;
        i = at + 1;
        if !opens_after(text, at) {
            continue;
        }
        for name in &longest_first {
            if let Some(end) = name_end(text, at + 1, name) {
                out.push(Found { at, end, name: name.to_string() });
                i = end;
                break;
            }
        }
    }
    out
}

/// Only spaces, tabs and a carriage return.
fn blank(bytes: &[u8]) -> bool {
    bytes.iter().all(|b| matches!(b, b' ' | b'\t' | b'\r'))
}

/// A note's markdown with its code taken out (`proseOf`): every line of a
/// fenced block an empty line, every code span one space.
pub(crate) fn prose_of(md: &str) -> String {
    let mut fence: Option<(u8, usize)> = None;
    let mut lines: Vec<&str> = Vec::new();
    for line in md.split('\n') {
        let bytes = line.as_bytes();
        let mut at = 0;
        while at < 3 && bytes.get(at) == Some(&b' ') {
            at += 1;
        }
        let mark = bytes.get(at).copied().filter(|b| matches!(b, b'`' | b'~'));
        let mut run = at;
        if let Some(mark) = mark {
            while bytes.get(run) == Some(&mark) {
                run += 1;
            }
        }
        let length = run - at;
        match (fence, mark) {
            (Some((open, least)), _) => {
                if mark == Some(open) && length >= least && blank(&bytes[run..]) {
                    fence = None;
                }
                lines.push("");
            }
            (None, Some(mark)) if length >= 3 && (mark == b'~' || !bytes[run..].contains(&b'`')) => {
                fence = Some((mark, length));
                lines.push("");
            }
            _ => lines.push(line),
        }
    }
    let text = lines.join("\n");
    // By bytes: a backslash, a backtick and a line's end are each one, and
    // no byte of a longer character is any of them.
    let bytes = text.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => {
                let end = (i + 2).min(bytes.len());
                out.extend_from_slice(&bytes[i..end]);
                i = end;
            }
            b'`' => {
                let end = i + bytes[i..].iter().take_while(|b| **b == b'`').count();
                match span_end(bytes, end, end - i) {
                    Some(close) => {
                        out.push(b' ');
                        i = close;
                    }
                    None => {
                        out.extend_from_slice(&bytes[i..end]);
                        i = end;
                    }
                }
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Where a code span opened with `length` backticks ends when its text
/// starts at `from`: past the next run of exactly as many. None when an
/// empty line or the end comes first.
fn span_end(bytes: &[u8], from: usize, length: usize) -> Option<usize> {
    let mut i = from;
    while i < bytes.len() {
        match bytes[i] {
            b'\n' => {
                let rest = &bytes[i + 1..];
                let next = rest.iter().position(|b| *b == b'\n').unwrap_or(rest.len());
                if blank(&rest[..next]) {
                    return None;
                }
                i += 1;
            }
            b'`' => {
                let end = i + bytes[i..].iter().take_while(|b| **b == b'`').count();
                if end - i == length {
                    return Some(end);
                }
                i = end;
            }
            _ => i += 1,
        }
    }
    None
}

/// How many times a document mentions each person, by member id
/// (`mentionCounts`): over its markdown outside code (None for a document
/// with none) and over every comment's body, by the names its records hold:
/// (the name folded, the member), the first of a name.
pub(crate) fn mention_counts(md: Option<&str>, bodies: &[String], records: &[(String, String)]) -> BTreeMap<String, u32> {
    let mut counts = BTreeMap::new();
    let mut meant: BTreeMap<&str, &str> = BTreeMap::new();
    for (name, member) in records {
        meant.entry(name.as_str()).or_insert(member.as_str());
    }
    if meant.is_empty() {
        return counts;
    }
    let prose = md.map(prose_of);
    for text in prose.iter().map(String::as_str).chain(bodies.iter().map(String::as_str)) {
        for found in mentions_in(text, meant.keys().copied()) {
            *counts.entry(meant[found.name.as_str()].to_string()).or_insert(0) += 1;
        }
    }
    counts
}

/// The count of a document as its files hold it: its markdown, and its
/// sidecar's records and comments.
pub(crate) fn counts_of(md: Option<&[u8]>, sidecar: Option<&[u8]>) -> BTreeMap<String, u32> {
    let (records, bodies) = sidecar.map(|raw| crate::sidecar::mentions_of(&String::from_utf8_lossy(raw))).unwrap_or_default();
    mention_counts(md.map(String::from_utf8_lossy).as_deref(), &bodies, &records)
}

/// The people `after` mentions more often than `before` did, in the order
/// of their ids (`newlyMentioned`): whom the change is to tell.
pub(crate) fn newly_mentioned(before: &BTreeMap<String, u32>, after: &BTreeMap<String, u32>) -> Vec<String> {
    after
        .iter()
        .filter(|(member, count)| **count > before.get(*member).copied().unwrap_or(0))
        .map(|(member, _)| member.clone())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn fixture(name: &str) -> Value {
        let at = format!("{}/../verify-harness/{name}", env!("CARGO_MANIFEST_DIR"));
        serde_json::from_str(&std::fs::read_to_string(at).expect("the fixture")).expect("the fixture is JSON")
    }

    fn text(v: &Value) -> &str {
        v.as_str().expect("a string")
    }

    /// A document of the fixture: its markdown, its comments' bodies, its records.
    fn counted(doc: &Value) -> BTreeMap<String, u32> {
        let bodies: Vec<String> = doc["bodies"].as_array().unwrap().iter().map(|b| text(b).to_string()).collect();
        let records: Vec<(String, String)> = doc["records"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| (text(&r["id"]).to_string(), text(&r["member"]).to_string()))
            .collect();
        mention_counts(doc["md"].as_str(), &bodies, &records)
    }

    #[test]
    fn names_fold_as_the_apps_fold_them() {
        for case in fixture("people-fixture.json")["fold"].as_array().unwrap() {
            assert_eq!(fold_name(text(&case["name"])), text(&case["folded"]), "{case}");
        }
    }

    #[test]
    fn mentions_are_found_as_the_apps_find_them() {
        let fx = fixture("people-fixture.json");
        // The fixture counts in UTF-16 units, as JavaScript does.
        let units = |s: &str, to: usize| s[..to].encode_utf16().count() as u64;
        for case in fx["find"].as_array().unwrap() {
            let said = text(&case["text"]);
            let names: Vec<&str> = case["names"].as_array().unwrap().iter().map(text).collect();
            let found: Vec<(u64, u64, String)> =
                mentions_in(said, names).into_iter().map(|f| (units(said, f.at), units(said, f.end), f.name)).collect();
            let want: Vec<(u64, u64, String)> = case["found"]
                .as_array()
                .unwrap()
                .iter()
                .map(|f| (f["at"].as_u64().unwrap(), f["end"].as_u64().unwrap(), text(&f["name"]).to_string()))
                .collect();
            assert_eq!(found, want, "{}", case["about"]);
        }
    }

    #[test]
    fn code_is_taken_out_of_a_note_as_the_apps_take_it() {
        for case in fixture("mentions-fixture.json")["prose"].as_array().unwrap() {
            assert_eq!(prose_of(text(&case["md"])), text(&case["prose"]), "{}", case["about"]);
        }
    }

    #[test]
    fn a_document_counts_its_mentions_as_the_apps_count_them() {
        for case in fixture("mentions-fixture.json")["counts"].as_array().unwrap() {
            let want: BTreeMap<String, u32> =
                case["counts"].as_object().unwrap().iter().map(|(m, n)| (m.clone(), n.as_u64().unwrap() as u32)).collect();
            assert_eq!(counted(case), want, "{}", case["about"]);
        }
    }

    #[test]
    fn a_change_tells_whom_the_apps_would_tell() {
        for case in fixture("mentions-fixture.json")["news"].as_array().unwrap() {
            let want: Vec<String> = case["new"].as_array().unwrap().iter().map(|m| text(m).to_string()).collect();
            assert_eq!(newly_mentioned(&counted(&case["before"]), &counted(&case["after"])), want, "{}", case["about"]);
        }
    }

    #[test]
    fn a_document_is_counted_from_its_files() {
        let md = "Ask @Maya Chen.\n\n```\n@Maya Chen\n```\n";
        let sidecar = concat!(
            "{\"doklin\":\"meta\",\"v\":1}\n",
            "{\"t\":\"hthread\",\"id\":\"h1\",\"anchor\":{\"path\":\"\",\"tag\":\"p\",\"text\":\"x\"},\"comments\":[{\"author\":\"Bo\",\"at\":1,\"body\":\"@Bo Li here\"}]}\n",
            "{\"t\":\"mthread\",\"id\":\"abcd\",\"comments\":[{\"author\":\"Bo\",\"at\":1,\"body\":\"@maya chen ?\"},{\"author\":\"Ada\",\"at\":2,\"body\":\"and @Bo Li\"}]}\n",
            "{\"t\":\"person\",\"id\":\"bo li\",\"member\":\"m-2\"}\n",
            "{\"t\":\"person\",\"id\":\"maya chen\",\"member\":\"m-1\"}\n",
        );
        let counts = counts_of(Some(md.as_bytes()), Some(sidecar.as_bytes()));
        assert_eq!(counts, BTreeMap::from([("m-1".to_string(), 2), ("m-2".to_string(), 2)]));
        // With no sidecar nothing says whom a name means.
        assert!(counts_of(Some(md.as_bytes()), None).is_empty());
        // An html page's own text holds no mentions: its comments do.
        assert_eq!(counts_of(None, Some(sidecar.as_bytes())), BTreeMap::from([("m-1".to_string(), 1), ("m-2".to_string(), 2)]));
    }
}
