//! Links from one note to another, as a device reads them off its own files.
//!
//! A link between documents is a relative markdown link, and its note's
//! sidecar files the id of the file each one means (docs/cloud.md *Links*).
//! The editor resolves the links of the one note it shows (src/docLinks.ts).
//! Which notes link to a document takes every note the device holds, so the
//! engine says it (`cloud_linkers`): for the Mac and the iPhone alike, in a
//! workspace that syncs and in a folder that doesn't, offline.
//!
//! What is here is ported, and held to verify-harness/links-fixture.json
//! with what it mirrors — change both:
//!
//! - `links_in`: the inline links of a note's markdown, as the worker finds
//!   them (`linksIn`, cloud-worker/src/noteLinks.ts; the fixture's `written`);
//! - `link_key` and `key_target`: the key a link's record is filed under and
//!   where a key leads (`linkKey`, `keyTarget`, src/docLinks.ts; the
//!   fixture's `key` and `target`).
//!
//! And when a note links to a document is the rule of the worker's `links`
//! index (`targetsOf`, cloud-worker/src/search.ts), which a browser and
//! `doklin links --to` answer from: change both.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use pulldown_cmark::{Event, LinkType, Options, Parser, Tag};

use crate::cloud::link::PageLink;
use crate::cloud::scan::{scan_local, ScanEntry};
use crate::cloud::space::{split_name, Reach};
use crate::sidecar;

/* ---------- A link, as a note writes it ---------- */

/// The address of every inline link of `md`, in the order the text has
/// them: `[words](address)`, with `<…>` around an address and its escapes
/// undone. A reference link, an autolink and a bare web address are not
/// links to documents, and neither is anything in code or in an html block.
pub fn links_in(md: &str) -> Vec<String> {
    let options = Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS;
    Parser::new_ext(md, options)
        .filter_map(|event| match event {
            Event::Start(Tag::Link { link_type: LinkType::Inline, dest_url, .. }) => Some(dest_url.into_string()),
            _ => None,
        })
        .collect()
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
fn is_markdown(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    MARKDOWN_SUFFIXES.iter().any(|suffix| lower.ends_with(suffix))
}

/// Whether a path names a document, as a link's key is read
/// (`isDocumentPath`): by its ending alone.
fn is_document_path(path: &str) -> bool {
    is_markdown(path) || path.to_ascii_lowercase().ends_with(".html")
}

/// The key a link's record is filed under: its address's path, decoded, with
/// `.` and `..` folded. None for a link that is not to a document of the
/// workspace: an address with a scheme, a `#heading` of the note itself, a
/// path from a disk's root, a file that is not a document.
pub fn link_key(href: &str) -> Option<String> {
    // What JavaScript's `trim` takes off.
    let raw = href.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}');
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
/// what `from` is relative to.
pub fn key_target(key: &str, from: &str) -> Option<String> {
    let path = match from.rfind('/').map(|at| &from[..at]).filter(|folder| !folder.is_empty()) {
        Some(folder) => normalize_path(&format!("{folder}/{key}")),
        None => normalize_path(key),
    };
    (!(path.is_empty() || path == ".." || path.starts_with("../"))).then_some(path)
}

/* ---------- What a note links to ---------- */

/// What the links of one note name, before anything is known of where a
/// file is: read once for each version of the note and its sidecar.
#[derive(Clone, Debug, Default, PartialEq)]
struct NoteLinks {
    /// The file each link with a record means.
    files: Vec<String>,
    /// Each *Copy link*: its workspace's id, and the file's.
    pages: Vec<(String, String)>,
    /// The key of each link with no record, which goes by its path.
    keys: Vec<String>,
}

/// The links of a note's markdown, with the records its sidecar holds for them.
fn note_links(text: &str, meta: Option<&str>) -> NoteLinks {
    let mut out = NoteLinks::default();
    // Every inline link has one.
    if !text.contains("](") {
        return out;
    }
    let records: HashMap<String, String> = meta.map(sidecar::links_of).unwrap_or_default().into_iter().collect();
    for href in links_in(text) {
        if let Some(page) = PageLink::parse(&href) {
            out.pages.push((page.ws_id, page.file));
            continue;
        }
        let Some(key) = link_key(&href) else { continue };
        match records.get(&key) {
            Some(file) => out.files.push(file.clone()),
            None => out.keys.push(key),
        }
    }
    out
}

/// The document whose linkers are asked for, as its files are found.
struct Target {
    /// Its files' ids, where a manifest carries them.
    files: Vec<String>,
    /// Its files' paths, workspace-relative, lower-cased: the workspace
    /// lives on a disk that ignores case.
    paths: Vec<String>,
    /// It is in Library, which every reader of every note can open.
    library: bool,
}

impl NoteLinks {
    /// Whether the note at `path` links to `target`. A link with a record
    /// names its file, wherever that is; so does a *Copy link* to a page of
    /// this `workspace`. A link with neither goes by its path, and only to a
    /// document of the note's `own` section or of Library: a path into a My
    /// files or into something shared may be another person's file on
    /// another device (rule 3 of what a save writes, `linksToSave`).
    fn lead_to(&self, path: &str, own: bool, target: &Target, workspace: &str) -> bool {
        self.files.iter().any(|file| target.files.contains(file))
            || self.pages.iter().any(|(ws, file)| ws == workspace && target.files.contains(file))
            || ((own || target.library)
                && self.keys.iter().any(|key| {
                    key_target(key, path).is_some_and(|to| target.paths.contains(&to.to_lowercase()))
                }))
    }
}

/* ---------- Which notes link to a document ---------- */

/// Whether two paths of one section name files of one document: its
/// markdown and its html are one document, by their folder and their name
/// without the extension.
pub(crate) fn same_document(a: &str, b: &str) -> bool {
    let parts = |path: &str| {
        let (dir, name) = path.rsplit_once('/').unwrap_or(("", path));
        (dir.to_lowercase(), split_name(name).0.to_lowercase())
    };
    crate::is_document(a) && crate::is_document(b) && parts(a) == parts(b)
}

/// One section of a workspace on this device, as a walk needs it.
pub struct Section {
    /// Its id; a folder that doesn't sync is one section, "".
    pub id: String,
    /// It is Library: what everyone in the workspace has.
    pub library: bool,
    /// The folder it keeps, and what of that folder is its own.
    pub root: PathBuf,
    pub reach: Reach,
    /// That folder inside the workspace, as the disk spells it; "" for the
    /// workspace's own.
    pub prefix: String,
}

impl Section {
    /// A path of this section as the workspace spells it.
    fn ws_rel(&self, rel: &str) -> String {
        let local = self.reach.local(rel);
        if self.prefix.is_empty() {
            local
        } else {
            format!("{}/{}", self.prefix, local)
        }
    }
}

/// What `linkers` reads: the sections to walk, and the document.
pub struct Ask {
    /// The workspace's id, which a *Copy link* to one of its pages names;
    /// "" in a folder that doesn't sync.
    pub workspace: String,
    pub sections: Vec<Section>,
    /// The section the document is in, and its path there.
    pub section: String,
    pub rel: String,
    /// The ids of its files (`same_document`), where a manifest carries them.
    pub files: Vec<String>,
}

impl Ask {
    /// The document at `rel` of a folder that doesn't sync: the folder is
    /// one section, no file has an id, and every link goes by its path.
    pub(crate) fn folder(root: &Path, rel: String) -> Ask {
        Ask {
            workspace: String::new(),
            sections: vec![Section {
                id: String::new(),
                library: false,
                root: root.to_path_buf(),
                reach: Reach::default(),
                prefix: String::new(),
            }],
            section: String::new(),
            rel,
            files: Vec::new(),
        }
    }
}

/// A file's size and when it last changed (`stat_pair`), a note's then its
/// sidecar's: what says a note's links are still the ones read.
type Seen = ((u64, u64), Option<(u64, u64)>);

/// The links read off each note of a folder, by the note's path on disk.
type Read = HashMap<PathBuf, (Seen, Arc<NoteLinks>)>;

/// What was read of every folder's notes the last time its linkers were
/// asked for, so that asking again reads only the notes that changed since.
#[derive(Default)]
pub(crate) struct Cache(Mutex<HashMap<String, Arc<Read>>>);

impl Cache {
    fn of(&self, root: &str) -> Arc<Read> {
        self.0.lock().ok().and_then(|held| held.get(root).cloned()).unwrap_or_default()
    }

    fn keep(&self, root: &str, read: Read) {
        if let Ok(mut held) = self.0.lock() {
            held.insert(root.to_string(), Arc::new(read));
        }
    }
}

/// The documents that link to the one `ask` names, by their paths in the
/// workspace, in order. Every markdown note of every section is read — once,
/// and again only after it or its sidecar changed (`cache`, by the folder
/// open at `root`). The document itself is never one of them.
pub(crate) fn linkers(cache: &Cache, root: &str, ask: &Ask) -> Vec<String> {
    let walked: Vec<(&Section, BTreeMap<String, ScanEntry>)> = ask
        .sections
        .iter()
        .map(|section| (section, scan_local(&section.root, &section.reach).unwrap_or_default()))
        .collect();

    let mut target = Target { files: ask.files.clone(), paths: Vec::new(), library: false };
    for (section, files) in &walked {
        if section.id != ask.section {
            continue;
        }
        target.library = section.library;
        target.paths.push(section.ws_rel(&ask.rel).to_lowercase());
        target.paths.extend(
            files.keys().filter(|rel| same_document(rel, &ask.rel)).map(|rel| section.ws_rel(rel).to_lowercase()),
        );
    }

    let was = cache.of(root);
    let mut now = Read::new();
    let mut out = Vec::new();
    for (section, files) in &walked {
        let own = section.id == ask.section;
        for (rel, note) in files {
            if !is_markdown(rel) {
                continue;
            }
            let meta = files.get(&sidecar::sidecar_of(rel));
            let seen: Seen = ((note.size, note.mtime_ms), meta.map(|m| (m.size, m.mtime_ms)));
            let links = match was.get(&note.abs) {
                Some((then, links)) if *then == seen => links.clone(),
                _ => Arc::new(read_note(&note.abs, meta.map(|m| m.abs.as_path()))),
            };
            let path = section.ws_rel(rel);
            if !target.paths.contains(&path.to_lowercase()) && links.lead_to(&path, own, &target, &ask.workspace) {
                out.push(path);
            }
            now.insert(note.abs.clone(), (seen, links));
        }
    }
    cache.keep(root, now);
    out.sort_by_cached_key(|path| path.to_lowercase());
    out
}

/// A note's links as its files have them now. A note that can't be read as
/// text links to nothing.
fn read_note(note: &Path, meta: Option<&Path>) -> NoteLinks {
    let Ok(text) = std::fs::read_to_string(note) else { return NoteLinks::default() };
    let meta = meta.and_then(|path| std::fs::read_to_string(path).ok());
    note_links(&text, meta.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn fixture() -> Value {
        let at = concat!(env!("CARGO_MANIFEST_DIR"), "/../verify-harness/links-fixture.json");
        serde_json::from_str(&std::fs::read_to_string(at).expect("the fixture")).expect("the fixture is JSON")
    }

    #[test]
    fn a_notes_links_are_found_as_the_worker_finds_them() {
        let cases = fixture()["written"].as_array().expect("written").clone();
        assert!(cases.len() > 10, "the cases were not read");
        for case in cases {
            let md = case["md"].as_str().unwrap();
            let hrefs: Vec<&str> = case["hrefs"].as_array().unwrap().iter().map(|h| h.as_str().unwrap()).collect();
            assert_eq!(links_in(md), hrefs, "{}", case["about"]);
        }
    }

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
        }
    }

    fn write(root: &Path, rel: &str, text: &str) {
        let path = root.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn meta(records: &[(&str, &str)]) -> String {
        let mut out = String::from("{\"doklin\":\"meta\",\"v\":1}\n");
        for (id, file) in records {
            out.push_str(&format!("{{\"t\":\"link\",\"id\":\"{id}\",\"file\":\"{file}\"}}\n"));
        }
        out
    }

    fn section(root: &Path, id: &str, prefix: &str) -> Section {
        Section {
            id: id.to_string(),
            library: id.is_empty(),
            root: root.join(prefix),
            reach: Reach::default(),
            prefix: prefix.to_string(),
        }
    }

    /// A workspace of two sections, and the document `rel` of `section`.
    fn asked(root: &Path, section_id: &str, rel: &str, files: &[&str]) -> Ask {
        Ask {
            workspace: "w-here".to_string(),
            sections: vec![section(root, "", "Library"), section(root, "p-me", "My files")],
            section: section_id.to_string(),
            rel: rel.to_string(),
            files: files.iter().map(|f| f.to_string()).collect(),
        }
    }

    #[test]
    fn a_link_with_a_record_names_its_file_wherever_that_is() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "Library/GTM/launch.md", "# Launch\n");
        // Written when the plan was `plan.md` beside it: the record still names the file.
        write(root, "Library/Roadmap/q1.md", "See [plan](plan.md) and [the web](https://example.com/launch.md).\n");
        write(root, "Library/Roadmap/q1.meta.jsonl", &meta(&[("plan.md", "f-launch")]));
        // Its path leads there, and its record names another file: the record decides.
        write(root, "Library/GTM/other.md", "[launch](launch.md)\n");
        write(root, "Library/GTM/other.meta.jsonl", &meta(&[("launch.md", "f-else")]));
        // From another section, by its record.
        write(root, "My files/mine.md", "[launch](../Library/GTM/old-name.md)\n");
        write(root, "My files/mine.meta.jsonl", &meta(&[("../Library/GTM/old-name.md", "f-launch")]));

        let found = linkers(&Cache::default(), "/ws", &asked(root, "", "GTM/launch.md", &["f-launch"]));
        assert_eq!(found, ["Library/Roadmap/q1.md", "My files/mine.md"]);
    }

    #[test]
    fn a_link_with_no_record_goes_by_its_path_within_its_section_or_into_library() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "Library/GTM/launch.md", "# Launch\n");
        write(root, "Library/GTM/launch.html", "<h1>Launch</h1>");
        write(root, "My files/launch.md", "mine\n");
        // Beside it, by any spelling of the path; and a link to its html is a link to it.
        write(root, "Library/GTM/a.md", "[x](./LAUNCH.md#when)\n");
        write(root, "Library/GTM/b.md", "[the page](launch.html)\n");
        // The note itself is never one of its linkers.
        write(root, "Library/GTM/launch.meta.jsonl", &meta(&[]));
        // From My files into Library.
        write(root, "My files/c.md", "[x](<../Library/GTM/launch.md>)\n");
        // From Library into a My files: whose is not known, so it is not followed.
        write(root, "Library/d.md", "[x](<../My files/launch.md>) and `[y](GTM/launch.md)`\n");
        // Not links: code, an image, a reference.
        write(root, "Library/e.md", "```\n[x](GTM/launch.md)\n```\n\n![x](GTM/launch.md)\n\n[x][r]\n\n[r]: GTM/launch.md\n");

        let cache = Cache::default();
        let library = linkers(&cache, "/ws", &asked(root, "", "GTM/launch.md", &[]));
        assert_eq!(library, ["Library/GTM/a.md", "Library/GTM/b.md", "My files/c.md"]);
        let mine = linkers(&cache, "/ws", &asked(root, "p-me", "launch.md", &[]));
        assert_eq!(mine, Vec::<String>::new());
        write(root, "My files/f.md", "[x](launch.md)\n");
        assert_eq!(linkers(&cache, "/ws", &asked(root, "p-me", "launch.md", &[])), ["My files/f.md"]);
    }

    #[test]
    fn a_copy_link_names_its_file_in_its_own_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "Library/launch.md", "# Launch\n");
        let here = PageLink { domain: "notes.example.com".into(), ws_id: "w-here".into(), space: None, file: "f-launch".into() };
        let there = PageLink { ws_id: "w-there".into(), ..here.clone() };
        write(root, "Library/a.md", &format!("[launch]({})\n", here.url()));
        write(root, "Library/b.md", &format!("[launch]({})\n", there.url()));
        let found = linkers(&Cache::default(), "/ws", &asked(root, "", "launch.md", &["f-launch"]));
        assert_eq!(found, ["Library/a.md"]);
    }

    #[test]
    fn a_note_is_read_again_only_when_it_or_its_sidecar_changed() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "Library/launch.md", "# Launch\n");
        write(root, "Library/a.md", "[launch](launch.md)\n");
        let cache = Cache::default();
        let ask = asked(root, "", "launch.md", &["f-launch"]);
        assert_eq!(linkers(&cache, "/ws", &ask), ["Library/a.md"]);
        let read = |cache: &Cache| cache.of("/ws").get(&root.join("Library/a.md")).map(|(_, links)| links.clone()).unwrap();
        let first = read(&cache);
        assert_eq!(linkers(&cache, "/ws", &ask), ["Library/a.md"]);
        assert!(Arc::ptr_eq(&first, &read(&cache)), "an untouched note is not read twice");

        // The link goes, and a longer note says so.
        write(root, "Library/a.md", "Nothing to see here any more.\n");
        assert_eq!(linkers(&cache, "/ws", &ask), Vec::<String>::new());
        // A record arrives beside a note whose text did not change.
        write(root, "Library/b.md", "[plan](plan.md)\n");
        assert_eq!(linkers(&cache, "/ws", &ask), Vec::<String>::new());
        write(root, "Library/b.meta.jsonl", &meta(&[("plan.md", "f-launch")]));
        assert_eq!(linkers(&cache, "/ws", &ask), ["Library/b.md"]);
        // A note that is gone is forgotten.
        std::fs::remove_file(root.join("Library/a.md")).unwrap();
        linkers(&cache, "/ws", &ask);
        assert!(!cache.of("/ws").contains_key(&root.join("Library/a.md")));
    }

    #[test]
    fn a_folder_that_doesnt_sync_is_one_section_read_by_path() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "plan.md", "# Plan\n");
        write(root, "notes/a.md", "[plan](../plan.md)\n");
        write(root, "notes/deep/b.md", "[plan](../../plan.md) [again](../../plan.md)\n");
        write(root, "notes/c.md", "[plan](plan.md)\n");
        write(root, ".hidden/d.md", "[plan](../plan.md)\n");
        let found = linkers(&Cache::default(), "/folder", &Ask::folder(root, "plan.md".to_string()));
        assert_eq!(found, ["notes/a.md", "notes/deep/b.md"]);
    }
}
