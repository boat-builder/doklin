//! The rules of a link between documents, ported from src/docLinks.ts and
//! held to it by verify-harness/links-fixture.json: change both.
//!
//! - `link_key` (`linkKey`): the key a link's record is filed under;
//! - `key_target` (`keyTarget`): where a key leads from a note, and
//!   `drive_target` the Drive file a Drive link's key names (`keyTarget`
//!   answers both in TypeScript);
//! - `drive_link` (`driveDestinationOf`, src/pageLink.ts): a Drive file's *Copy
//!   link* as a note's destination writes it;
//! - `relative_path` (`relativePath`): the path from a note to a document,
//!   and `href_of` (`hrefOf`): the address a note writes for it;
//! - `links_to_save` (`linksToSave`): what a save writes for a note's
//!   links, its rules 2 to 4. Rule 1 is the editor's alone: a link somebody
//!   just made there.
//!
//! Paths are workspace-relative, with forward slashes.

use std::collections::{HashMap, HashSet};

use super::written::is_js_space;

/// What JavaScript's `trim` takes off.
pub(super) fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_space)
}

/// Whether `raw` starts with a scheme: `^[a-z][a-z0-9+.-]*:`, in any case.
fn has_scheme(raw: &str) -> bool {
    let mut chars = raw.chars();
    if !chars.next().is_some_and(|c| c.is_ascii_alphabetic()) {
        return false;
    }
    for c in chars {
        if c == ':' {
            return true;
        }
        if !(c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-')) {
            return false;
        }
    }
    false
}

/// `decodeURIComponent`: every `%XX` as the byte it names, the whole read as
/// UTF-8. None where JavaScript throws: a `%` without two hex digits after
/// it, or bytes that are not UTF-8.
fn decode_uri_component(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'%' {
            out.push(bytes[i]);
            i += 1;
            continue;
        }
        let hex = bytes.get(i + 1..i + 3)?;
        let high = (hex[0] as char).to_digit(16)?;
        let low = (hex[1] as char).to_digit(16)?;
        out.push((high * 16 + low) as u8);
        i += 3;
    }
    String::from_utf8(out).ok()
}

/// `.` and `..` folded out of a slash path, the way the filesystem would
/// (`normalizePath`). A `..` that climbs past the start of a relative path
/// is kept.
fn normalize_path(p: &str) -> String {
    let absolute = p.starts_with('/');
    let mut out: Vec<&str> = Vec::new();
    for seg in p.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                if out.last().is_some_and(|last| *last != "..") {
                    out.pop();
                } else if !absolute {
                    out.push("..");
                }
            }
            seg => out.push(seg),
        }
    }
    format!("{}{}", if absolute { "/" } else { "" }, out.join("/"))
}

const MARKDOWN_SUFFIXES: [&str; 4] = [".md", ".markdown", ".mdown", ".mkd"];

/// Whether a path names a markdown note.
pub(crate) fn is_markdown(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    MARKDOWN_SUFFIXES.iter().any(|suffix| lower.ends_with(suffix))
}

/// Whether a path names a document, as a link's key is read
/// (`isDocumentPath`): by its ending alone.
fn is_document_path(path: &str) -> bool {
    is_markdown(path) || path.to_ascii_lowercase().ends_with(".html")
}

/* ---------- A Drive file's link ---------- */

/// A Drive file's *Copy link* in a note (`DriveDestination`, src/pageLink.ts): what
/// it names, read as every port reads it.
#[derive(Clone, Debug, PartialEq)]
pub struct DriveLink {
    /// Lower-cased.
    pub domain: String,
    pub ws_id: String,
    /// "" for Library.
    pub space: String,
    pub file: String,
    pub version: Option<u64>,
}

/// What a Drive link's key leads to: the file, never a path.
#[derive(Clone, Debug, PartialEq)]
pub struct DriveTarget {
    pub space: String,
    pub file: String,
    pub version: Option<u64>,
}

impl DriveLink {
    /// The link as Copy link writes it: its key, the destination folded.
    pub fn key(&self) -> String {
        let mut out = format!("https://doklin.cc/open#d={}&w={}", self.domain.replace(':', "%3A"), self.ws_id);
        if !self.space.is_empty() {
            out.push_str(&format!("&s={}", self.space));
        }
        out.push_str(&format!("&f={}", self.file));
        if let Some(version) = self.version {
            out.push_str(&format!("&v={version}"));
        }
        out
    }
}

/// The addresses a link has before its `#`: as it is sent, and as the page
/// hands it to the app (link.rs `PAGE`, `SCHEME`).
const DRIVE_HEADS: [&str; 3] = ["https://doklin.cc/open", "http://doklin.cc/open", "doklin://open"];

/// The Drive file's link `href` is (`driveDestinationOf`, src/pageLink.ts ⇄
/// `DocLinks.driveLink`, Links.swift: change all three), by one grammar so
/// every port files it under one key: trimmed; before its `#`, in any case,
/// one of the addresses a link has, a `/` after it allowed; after it, `&`
/// pairs, the first of each key counting, its value with `+` a space and
/// percent-decoded (a malformed escape: no link). `d` a domain (lower-cased),
/// `w` an id, `f` a Drive file's id, `s` absent or empty (Library) or a
/// space's id, `v` absent or a version's number. Anything else is None.
pub fn drive_link(href: &str) -> Option<DriveLink> {
    use crate::cloud::link::{is_domain, is_drive_file, is_id, is_space_id, version_of};
    let raw = js_trim(href);
    let (head, fragment) = raw.split_once('#')?;
    let head = head.to_ascii_lowercase();
    let head = head.strip_suffix('/').unwrap_or(&head);
    if !DRIVE_HEADS.contains(&head) {
        return None;
    }
    let mut said: HashMap<&str, String> = HashMap::new();
    for pair in fragment.split('&').filter(|pair| !pair.is_empty()) {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        if !matches!(key, "d" | "w" | "s" | "f" | "v") || said.contains_key(key) {
            continue;
        }
        said.insert(key, decode_uri_component(&value.replace('+', " "))?);
    }
    let domain = said.get("d")?.to_ascii_lowercase();
    let ws_id = said.get("w")?.clone();
    let file = said.get("f")?.clone();
    let space = said.get("s").cloned().unwrap_or_default();
    let version = match said.get("v") {
        Some(v) => Some(version_of(v)?),
        None => None,
    };
    let well_formed = is_domain(&domain) && is_id(&ws_id) && is_drive_file(&file) && (space.is_empty() || is_space_id(&space));
    well_formed.then_some(DriveLink { domain, ws_id, space, file, version })
}

/// The Drive file a key names, when it is a Drive link's (`keyTarget`'s
/// `drive`): a key never leads from it to a path.
pub fn drive_target(key: &str) -> Option<DriveTarget> {
    drive_link(key).map(|link| DriveTarget { space: link.space, file: link.file, version: link.version })
}

/// The key a link's record is filed under: its address's path, decoded, with
/// `.` and `..` folded; for a Drive file's link, the link as Copy link
/// writes it (`DriveLink::key`), whose record names the file. None for a
/// link that is not to a document of the workspace or a Drive file: another
/// address with a scheme, a `#heading` of the note itself, a path from a
/// disk's root, a file that is not a document.
pub fn link_key(href: &str) -> Option<String> {
    if let Some(link) = drive_link(href) {
        return Some(link.key());
    }
    let raw = js_trim(href);
    if has_scheme(raw) || raw.starts_with("//") {
        return None;
    }
    let path = raw.find(['#', '?']).map_or(raw, |at| &raw[..at]);
    if path.is_empty() || path.starts_with('/') {
        return None;
    }
    // A malformed escape sequence: the path as written.
    let key = normalize_path(&decode_uri_component(path).unwrap_or_else(|| path.to_string()));
    (!key.is_empty() && is_document_path(&key)).then_some(key)
}

/// Where a key leads from the note at `from`; None when it climbs out of
/// what `from` is relative to, and for a Drive link's key, which leads to
/// no path (`drive_target`).
pub fn key_target(key: &str, from: &str) -> Option<String> {
    if drive_link(key).is_some() {
        return None;
    }
    let path = match from.rfind('/').map(|at| &from[..at]).filter(|folder| !folder.is_empty()) {
        Some(folder) => normalize_path(&format!("{folder}/{key}")),
        None => normalize_path(key),
    };
    (!(path.is_empty() || path == ".." || path.starts_with("../"))).then_some(path)
}

/// The folder a path is in; "" at the top.
pub(super) fn folder_of(path: &str) -> &str {
    path.rfind('/').map_or("", |at| &path[..at])
}

/// The path from the note at `from` to the document at `to`, between their
/// folders: the key a link from one to the other is filed under, and the
/// address the note writes for it as `href_of` says it.
pub fn relative_path(from: &str, to: &str) -> String {
    let mine: Vec<&str> = folder_of(from).split('/').filter(|seg| !seg.is_empty()).collect();
    let theirs: Vec<&str> = to.split('/').collect();
    let mut same = 0;
    while same < mine.len() && same + 1 < theirs.len() && mine[same] == theirs[same] {
        same += 1;
    }
    let mut out: Vec<&str> = mine[same..].iter().map(|_| "..").collect();
    out.extend(&theirs[same..]);
    out.join("/")
}

/// A path as a link's address says it (`hrefOf`): `%`, `#` and `?`
/// percent-encoded, since in an address `#` begins a heading, `?` a query and
/// `%` an escape, and a name may hold any of them. So `link_key` reads the
/// path back whatever it holds. Nothing else is encoded: a space is
/// markdown's to write (`markdown_destination`).
pub fn href_of(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for c in path.chars() {
        match c {
            '%' => out.push_str("%25"),
            '#' => out.push_str("%23"),
            '?' => out.push_str("%3F"),
            c => out.push(c),
        }
    }
    out
}

/// An address as markdown writes it: inside `<…>` when it holds a space or
/// anything else that would end it there (`markdownDestination`).
pub fn markdown_destination(href: &str) -> String {
    if !href.chars().any(|c| is_js_space(c) || matches!(c, '(' | ')' | '<' | '>')) {
        return href.to_string();
    }
    let mut out = String::with_capacity(href.len() + 2);
    out.push('<');
    for c in href.chars() {
        if matches!(c, '\\' | '<' | '>') {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('>');
    out
}

/// Words as a link's label writes them: what markdown would read as
/// formatting is escaped (`labelOf`, cloud-worker/src/noteLinks.ts).
pub fn label_of(words: &str) -> String {
    let mut out = String::with_capacity(words.len());
    for c in words.chars() {
        if matches!(c, '\\' | '[' | ']' | '*' | '_' | '`' | '<' | '~') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// A document's name as a link to it says it: its file name without the
/// extension (`documentName`).
pub fn document_name(path: &str) -> &str {
    let name = match path.rfind('/').map(|at| &path[at + 1..]) {
        Some(name) if !name.is_empty() => name,
        _ => path,
    };
    let lower = name.to_ascii_lowercase();
    MARKDOWN_SUFFIXES
        .iter()
        .chain(&[".html"])
        .find(|suffix| lower.ends_with(*suffix))
        .map_or(name, |suffix| &name[..name.len() - suffix.len()])
}

/// An address's path, and what follows it (`#…` or `?…`, kept as written).
fn split_destination(href: &str) -> (&str, &str) {
    href.find(['#', '?']).map_or((href, ""), |at| href.split_at(at))
}

/* ---------- The documents a link can open ---------- */

/// A document a link can lead to (`WorkspaceDocument`).
#[derive(Clone, Debug, PartialEq)]
pub struct Doc {
    pub path: String,
    /// None for one no list carries, and in a folder that doesn't sync.
    pub file: Option<String>,
    /// The section it is in; None for Library, and in a folder that doesn't sync.
    pub section: Option<String>,
}

/// Documents by file id and by path (`indexDocuments`). An id in two
/// sections is Library's, else the one in the lowest section id; of two at
/// one path, in any case, the later one.
#[derive(Default)]
pub struct Docs {
    list: Vec<Doc>,
    by_id: HashMap<String, usize>,
    by_path: HashMap<String, usize>,
}

impl Docs {
    pub fn new(list: Vec<Doc>) -> Docs {
        let mut by_id: HashMap<String, usize> = HashMap::new();
        let mut by_path = HashMap::new();
        for (at, doc) in list.iter().enumerate() {
            by_path.insert(doc.path.to_lowercase(), at);
            let Some(file) = &doc.file else { continue };
            let section = |doc: &Doc| doc.section.clone().unwrap_or_default();
            match by_id.get(file) {
                Some(held) if section(doc) >= section(&list[*held]) => {}
                _ => {
                    by_id.insert(file.clone(), at);
                }
            }
        }
        Docs { list, by_id, by_path }
    }

    pub fn by_id(&self, file: &str) -> Option<&Doc> {
        self.by_id.get(file).map(|at| &self.list[*at])
    }

    /// `path`: lower-cased.
    pub fn by_path(&self, path: &str) -> Option<&Doc> {
        self.by_path.get(path).map(|at| &self.list[*at])
    }
}

/* ---------- What a save writes ---------- */

/// Where a note is: its path, and its section (None: Library).
#[derive(Clone, Copy, Debug)]
pub struct Place<'a> {
    pub path: &'a str,
    pub section: Option<&'a str>,
}

/// A link as a note writes it: its address and its words.
#[derive(Clone, Debug, PartialEq)]
pub struct Link {
    pub href: String,
    pub words: String,
}

/// What a save writes for each link, in the same order, and the records the
/// note's sidecar is to hold: (the key, the file).
#[derive(Debug, Default, PartialEq)]
pub struct Saved {
    pub links: Vec<Link>,
    pub records: Vec<(String, String)>,
}

/// Whether a link's words are its address's file name: a named link, whose
/// words follow its document's name (`isNamedLink`).
fn is_named(words: &str, key: &str) -> bool {
    words == document_name(key)
}

/// A link as it reads in the note at `from` with its document at `doc`
/// (`shownLink`): the address from this note to where the document is now,
/// its `#…` kept, and as written when it already leads there; a named
/// link's words the document's name now.
fn shown_link(from: &str, link: &Link, doc: &Doc) -> Link {
    let Some(key) = link_key(&link.href).filter(|key| drive_target(key).is_none()) else { return link.clone() };
    let now = relative_path(from, &doc.path);
    Link {
        href: if now == key { link.href.clone() } else { format!("{}{}", href_of(&now), split_destination(js_trim(&link.href)).1) },
        words: if is_named(&link.words, &key) { document_name(&doc.path).to_string() } else { link.words.clone() },
    }
}

/// What a save writes for the links of the note at `note`, given the
/// records it was read with (`linksToSave`, its rules by their numbers):
///
/// 2. A link that has a record keeps it, written from where its document
///    is now: its address, and a named link's words.
/// 3. A link with no record gets one by its path, but only when that path
///    leads into the note's own section or into Library.
/// 4. Writing back never reveals: a link whose document is in a section
///    other than the note's own and other than Library is written back as
///    it was.
///
/// A Drive file's link is written back as it was, and its record is the
/// file its link names: the link itself says that file to whoever reads it.
pub fn links_to_save(note: Place, links: &[Link], records: &[(String, String)], docs: &Docs) -> Saved {
    let filed: HashMap<&str, &str> = records.iter().map(|(key, file)| (key.as_str(), file.as_str())).collect();
    let mut out = Saved::default();
    let mut recorded: HashSet<String> = HashSet::new();
    let mut record = |out: &mut Saved, key: String, file: &str| {
        if recorded.insert(key.clone()) {
            out.records.push((key, file.to_string()));
        }
    };
    let opens_for_all = |doc: &Doc| doc.section.is_none() || doc.section.as_deref() == note.section;
    for link in links {
        let Some(key) = link_key(&link.href) else {
            out.links.push(link.clone());
            continue;
        };
        // A Drive file's link names its file: written as it is, its record
        // that file's.
        if let Some(drive) = drive_target(&key) {
            out.links.push(link.clone());
            record(&mut out, key, &drive.file);
            continue;
        }
        if let Some(file) = filed.get(key.as_str()) {
            match docs.by_id(file).filter(|doc| opens_for_all(doc)) {
                Some(doc) => {
                    out.links.push(shown_link(note.path, link, doc));
                    record(&mut out, relative_path(note.path, &doc.path), file);
                }
                None => {
                    out.links.push(link.clone());
                    record(&mut out, key, file);
                }
            }
            continue;
        }
        out.links.push(link.clone());
        let doc = key_target(&key, note.path).and_then(|path| docs.by_path(&path.to_lowercase()));
        if let Some((doc, file)) = doc.and_then(|doc| Some((doc, doc.file.as_deref()?))) {
            if opens_for_all(doc) {
                record(&mut out, key, file);
            }
        }
    }
    out
}

#[cfg(test)]
pub(crate) fn fixture() -> serde_json::Value {
    let at = concat!(env!("CARGO_MANIFEST_DIR"), "/../verify-harness/links-fixture.json");
    serde_json::from_str(&std::fs::read_to_string(at).expect("the fixture")).expect("the fixture is JSON")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_links_key_is_the_apps() {
        let cases = fixture()["key"].as_array().expect("key").clone();
        assert!(cases.len() > 10, "the cases were not read");
        for case in cases {
            let href = case["href"].as_str().unwrap();
            assert_eq!(link_key(href).as_deref(), case["key"].as_str(), "{href}");
        }
    }

    #[test]
    fn a_key_leads_where_the_app_says() {
        let cases = fixture()["target"].as_array().expect("target").clone();
        assert!(cases.len() > 5, "the cases were not read");
        for case in cases {
            let (key, from) = (case["key"].as_str().unwrap(), case["from"].as_str().unwrap());
            assert_eq!(key_target(key, from).as_deref(), case["path"].as_str(), "{key} from {from}");
            let drive = drive_target(key).map(|t| serde_json::json!({ "space": t.space, "file": t.file, "version": t.version }));
            assert_eq!(drive.as_ref(), case.get("drive"), "the Drive file {key} names");
        }
    }

    #[test]
    fn the_path_between_two_notes_is_the_apps_and_leads_back() {
        let cases = fixture()["relativePath"].as_array().expect("relativePath").clone();
        assert!(cases.len() > 3, "the cases were not read");
        for case in cases {
            let (from, to) = (case["from"].as_str().unwrap(), case["to"].as_str().unwrap());
            let path = relative_path(from, to);
            assert_eq!(path, case["path"].as_str().unwrap(), "{from} to {to}");
            assert_eq!(key_target(&path, from).as_deref(), Some(to), "and back");
            let href = href_of(&path);
            assert_eq!(href, case["href"].as_str().unwrap(), "the address written for {path}");
            assert_eq!(link_key(&href).as_deref(), Some(path.as_str()), "and read back");
        }
    }

    #[test]
    fn an_address_and_a_name_are_written_as_the_app_writes_them() {
        assert_eq!(markdown_destination("../GTM/launch.md"), "../GTM/launch.md");
        assert_eq!(markdown_destination("my notes/a (draft).md"), "<my notes/a (draft).md>");
        assert_eq!(markdown_destination("a<b>\\c d.md"), "<a\\<b\\>\\\\c d.md>");
        assert_eq!(href_of("../Briefs/Brief #5?.md"), "../Briefs/Brief %235%3F.md");
        assert_eq!(href_of("100%.md"), "100%25.md");
        assert_eq!(href_of("naïve 😀 (a)&b+c.md"), "naïve 😀 (a)&b+c.md");
        assert_eq!(markdown_destination(&href_of("Brief #5.md")), "<Brief %235.md>");
        assert_eq!(label_of("a_b [c] *d* `e` <f> ~g~ \\"), "a\\_b \\[c\\] \\*d\\* \\`e\\` \\<f> \\~g\\~ \\\\");
        assert_eq!(document_name("Library/GTM/launch-plan.md"), "launch-plan");
        assert_eq!(document_name("page.HTML"), "page");
        assert_eq!(document_name("notes.markdown"), "notes");
        assert_eq!(document_name("Library/GTM/"), "Library/GTM/");
        assert_eq!(document_name("chart.png"), "chart.png");
    }
}
