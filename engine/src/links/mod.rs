//! Links from one note to another, as a device reads them off its own files.
//!
//! A link between documents is a relative markdown link, and its note's
//! sidecar files the id of the file each one means (docs/cloud.md *Links*).
//! The editor resolves the links of the one note it shows (src/docLinks.ts).
//! What takes every note the device holds is the engine's, for the Mac and
//! the iPhone alike, in a workspace that syncs and in a folder that
//! doesn't, offline:
//!
//! - which notes link to a document (`cloud_linkers`, here);
//! - writing the links to what the app moved from where it is now
//!   (`cloud_links_moved`, `moved.rs`).
//!
//! The rules are ported, and held to verify-harness/links-fixture.json with
//! what they mirror — change both:
//!
//! - `written.rs`: the inline links of a note's markdown and where each is
//!   (`linksIn`, cloud-worker/src/noteLinks.ts; the fixture's `written`);
//! - `rule.rs`: a link's key, where a key leads, the path between two
//!   notes, and what a save writes (src/docLinks.ts; `key`, `target`,
//!   `relativePath`);
//! - `words.rs`: the links a comment's words write, and the link records a
//!   sidecar is to hold with them (`linksInWords`, `linksForSidecar`,
//!   src/docLinks.ts; `inWords`, `sidecar`);
//! - `moved.rs`: what a move does to a note's links (`afterMove`,
//!   cloud-worker/src/movedLinks.ts; `moved`).
//!
//! And when a note links to a document is the rule of the worker's `links`
//! index (`targetsOf`, cloud-worker/src/search.ts), which a browser and
//! `doklin links --to` answer from: change both.

pub(crate) mod moved;
pub(crate) mod rule;
pub(crate) mod words;
pub(crate) mod written;

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use crate::cloud::link::PageLink;
use crate::cloud::scan::{scan_local, ScanEntry};
use crate::cloud::space::{split_name, Reach};
use crate::sidecar;

pub use moved::Rewritten;
pub use rule::{key_target, link_key};
use rule::is_markdown;
use words::links_in_words;
use written::links_in;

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

/// The links of a note's markdown and of every comment on it, with the
/// records its sidecar holds for them. A comment links a document as the
/// text does and shares its records (`links_in_words`, words.rs).
fn note_links(text: &str, meta: Option<&str>) -> NoteLinks {
    let mut out = NoteLinks::default();
    let said = meta.map(sidecar::said_of).unwrap_or_default();
    // Every inline link has one.
    let written = |text: &str| text.contains("](");
    if !written(text) && !said.iter().any(|body| written(body)) {
        return out;
    }
    let records: HashMap<String, String> = meta.map(sidecar::links_of).unwrap_or_default().into_iter().collect();
    let in_text = if written(text) { links_in(text).into_iter().map(|link| link.href).collect() } else { Vec::new() };
    let in_comments = said.iter().flat_map(|body| links_in_words(body)).map(|link| link.href);
    for href in in_text.into_iter().chain(in_comments) {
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
    /// Its files' ids, where a list carries them.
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
    /// A folder that doesn't sync, which is one section.
    fn folder(root: &Path) -> Section {
        Section { id: String::new(), library: false, root: root.to_path_buf(), reach: Reach::default(), prefix: String::new() }
    }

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
    /// The ids of its files (`same_document`), where a list carries them.
    pub files: Vec<String>,
}

impl Ask {
    /// The document at `rel` of a folder that doesn't sync: the folder is
    /// one section, no file has an id, and every link goes by its path.
    pub(crate) fn folder(root: &Path, rel: String) -> Ask {
        Ask { workspace: String::new(), sections: vec![Section::folder(root)], section: String::new(), rel, files: Vec::new() }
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

/// Each section with the files a walk of its folder found.
type Walked<'a> = Vec<(&'a Section, BTreeMap<String, ScanEntry>)>;

fn walk(sections: &[Section]) -> Walked<'_> {
    sections.iter().map(|section| (section, scan_local(&section.root, &section.reach).unwrap_or_default())).collect()
}

/// One markdown note of a walk: its section, its path there, its file, and
/// what its links name.
struct Note<'a> {
    section: &'a Section,
    rel: &'a str,
    file: &'a ScanEntry,
    links: Arc<NoteLinks>,
}

/// Every markdown note of every section walked, with its links: each is
/// read once, and again only after it or its sidecar changed (`cache`, by
/// the folder open at `root`).
fn notes<'a>(cache: &Cache, root: &str, walked: &'a Walked<'a>) -> Vec<Note<'a>> {
    let was = cache.of(root);
    let mut now = Read::new();
    let mut out = Vec::new();
    for (section, files) in walked {
        for (rel, file) in files {
            if !is_markdown(rel) {
                continue;
            }
            let meta = files.get(&sidecar::sidecar_of(rel));
            let seen: Seen = ((file.size, file.mtime_ms), meta.map(|m| (m.size, m.mtime_ms)));
            let links = match was.get(&file.abs) {
                Some((then, links)) if *then == seen => links.clone(),
                _ => Arc::new(read_note(&file.abs, meta.map(|m| m.abs.as_path()))),
            };
            now.insert(file.abs.clone(), (seen, links.clone()));
            out.push(Note { section, rel, file, links });
        }
    }
    cache.keep(root, now);
    out
}

/// The documents that link to the one `ask` names, by their paths in the
/// workspace, in order. Every markdown note of every section is read
/// (`notes`). The document itself is never one of them.
pub(crate) fn linkers(cache: &Cache, root: &str, ask: &Ask) -> Vec<String> {
    let walked = walk(&ask.sections);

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

    let mut out: Vec<String> = notes(cache, root, &walked)
        .into_iter()
        .filter_map(|note| {
            let path = note.section.ws_rel(note.rel);
            let own = note.section.id == ask.section;
            let links = !target.paths.contains(&path.to_lowercase()) && note.links.lead_to(&path, own, &target, &ask.workspace);
            links.then_some(path)
        })
        .collect();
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

    pub(super) fn write(root: &Path, rel: &str, text: &str) {
        let path = root.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    pub(super) fn meta(records: &[(&str, &str)]) -> String {
        let mut out = String::from("{\"doklin\":\"meta\",\"v\":1}\n");
        for (id, file) in records {
            out.push_str(&format!("{{\"t\":\"link\",\"id\":\"{id}\",\"file\":\"{file}\"}}\n"));
        }
        out
    }

    pub(super) fn section(root: &Path, id: &str, prefix: &str) -> Section {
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
    fn a_link_in_a_comment_links_its_note_as_one_in_the_text_does() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "Library/GTM/launch.md", "# Launch\n");
        let thread = |bodies: &[&str]| {
            let comments: Vec<String> = bodies
                .iter()
                .enumerate()
                .map(|(at, body)| format!(r#"{{"author":"m-ada","at":{at},"body":"{body}"}}"#))
                .collect();
            format!(r#"{{"t":"mthread","id":"c1","comments":[{}]}}"#, comments.join(","))
        };
        // Its text links nowhere; a comment on it, by the record it shares.
        write(root, "Library/Roadmap/q1.md", "Nothing here links.\n");
        let filed = meta(&[("../GTM/old-name.md", "f-launch")]);
        write(root, "Library/Roadmap/q1.meta.jsonl", &format!("{filed}{}\n", thread(&["Is [launch](../GTM/old-name.md) ready?"])));
        // A reply, by its path alone, from another section into Library.
        write(root, "My files/mine.md", "# Mine\n");
        write(root, "My files/mine.meta.jsonl", &format!("{}{}\n", meta(&[]), thread(&["Hm.", "See [it](<../Library/GTM/launch.md>)"])));
        // Words that only look like a link, and a link to the web, are none.
        write(root, "Library/other.md", "# Other\n");
        write(root, "Library/other.meta.jsonl", &format!("{}{}\n", meta(&[]), thread(&["[launch] (GTM/launch.md) and [web](https://example.com/GTM/launch.md)"])));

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
    fn a_name_with_a_hash_or_a_question_mark_is_linked_percent_encoded() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "Library/Briefs/Growth Intelligence Brief #5?.md", "# Brief\n");
        // By its path, as every app writes it, and by its record.
        write(root, "Library/a.md", "[brief](<Briefs/Growth Intelligence Brief %235%3F.md#numbers>)\n");
        write(root, "Library/b.md", "[brief](<Briefs/Brief 5.md>)\n");
        write(root, "Library/b.meta.jsonl", &meta(&[("Briefs/Brief 5.md", "f-brief")]));
        // Written as it is, its # begins a heading: no link to the brief.
        write(root, "Library/c.md", "[brief](<Briefs/Growth Intelligence Brief #5?.md>)\n");
        let found = linkers(&Cache::default(), "/ws", &asked(root, "", "Briefs/Growth Intelligence Brief #5?.md", &["f-brief"]));
        assert_eq!(found, ["Library/a.md", "Library/b.md"]);
    }

    #[test]
    fn a_copy_link_names_its_file_in_its_own_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "Library/launch.md", "# Launch\n");
        let here = PageLink { domain: "notes.example.com".into(), ws_id: "w-here".into(), space: None, file: "f-launch".into(), version: None };
        let there = PageLink { ws_id: "w-there".into(), ..here.clone() };
        write(root, "Library/a.md", &format!("[launch]({})\n", here.url()));
        write(root, "Library/b.md", &format!("[launch]({})\n", there.url()));
        let found = linkers(&Cache::default(), "/ws", &asked(root, "", "launch.md", &["f-launch"]));
        assert_eq!(found, ["Library/a.md"]);
    }

    #[test]
    fn a_link_to_a_drive_file_links_no_document() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "Library/launch.md", "# Launch\n");
        let logo = PageLink {
            domain: "notes.example.com".into(),
            ws_id: "w-here".into(),
            space: None,
            file: "d-0a1b2c3d4e5f".into(),
            version: Some(2),
        };
        let key = link_key(&logo.url()).expect("a Drive link has a key");
        assert_eq!(key, logo.url(), "filed under the link as Copy link writes it");
        assert_eq!(key_target(&key, "Library/a.md"), None, "which leads to no path");
        // Filed under its link, naming the Drive file; words that are a document's name.
        write(root, "Library/a.md", &format!("[launch]({})\n", logo.url()));
        write(root, "Library/a.meta.jsonl", &meta(&[(&key, "d-0a1b2c3d4e5f")]));
        // And beside a link to the document, which it is listed for.
        write(root, "Library/b.md", &format!("[logo]({}) and [launch](launch.md)\n", logo.url()));
        let found = linkers(&Cache::default(), "/ws", &asked(root, "", "launch.md", &["f-launch"]));
        assert_eq!(found, ["Library/b.md"]);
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
