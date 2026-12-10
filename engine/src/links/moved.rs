//! What a move does to a note's links.
//!
//! One rule, the worker's too (`afterMove`, cloud-worker/src/movedLinks.ts),
//! held to it by the fixture's `moved` cases: change both. A note after a
//! move is the note saved twice:
//!
//! 1. as it was, where everything was: a link that went by its path alone
//!    gets the record a save would have given it (rule 3 of `links_to_save`);
//! 2. that, where everything is now: each link with a record is written from
//!    where its document is (rule 2), unless that would say where something
//!    is to people who cannot open it (rule 4).
//!
//! The note itself may be what moved: its own links are written from its new
//! place by the same two saves.
//!
//! A comment on the note links a document too, and its words are never
//! written again: what keeps its link working is its record, under the
//! destination it says. So each of the two saves files the sidecar's records
//! as a save does (`links_for_sidecar`, words.rs): the ones the text uses,
//! and one for each link in a comment, the one there is or, where there is
//! none, by its path as it led at that save.
//!
//! A document with no file id (in a folder that doesn't sync, a file no
//! manifest carries yet, a note's html version, which has none of its own to
//! the apps: `documents_of`) is given a stand-in by the walk (`stand_in`), so
//! that a link by its path follows it through the move. A stand-in is the
//! walk's own: no record is written with one.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use serde::Serialize;

use super::rule::{folder_of, is_markdown, key_target, label_of, link_key, links_to_save, markdown_destination, Doc, Docs, Link, Place};
use super::words::links_for_sidecar;
use super::written::links_in;
use super::{notes, walk, Cache, Section};
use crate::cloud::manifest::lease_key;
use crate::cloud::scan::{stat_pair, write_atomic};
use crate::sidecar;

/// The id the walk gives the document at `path` (where it was before the
/// move) when it has none (`standIn`).
pub fn stand_in(path: &str) -> String {
    format!("\0{}", path.to_lowercase())
}

fn is_stand_in(file: &str) -> bool {
    file.starts_with('\0')
}

/// A note after a move: its text, and the link records its sidecar is to
/// hold, each (the key, the file).
#[derive(Debug, PartialEq)]
pub struct Moved {
    pub text: String,
    pub records: Vec<(String, String)>,
}

/// What a note is stored with: its text, the link records of its sidecar,
/// each (the key, the file), and the words of each comment on it.
#[derive(Clone, Copy)]
pub struct Stored<'a> {
    pub text: &'a str,
    pub records: &'a [(String, String)],
    pub said: &'a [String],
}

/// The note that was at `before` and is at `after`, as it is `stored`, after
/// a move that took the documents of `docs_before` to where `docs_after` has
/// them. None where the move changes neither its text nor its records.
pub fn after_move(before: Place, after: Place, stored: Stored, docs_before: &Docs, docs_after: &Docs) -> Option<Moved> {
    let Stored { text, records, said } = stored;
    let links = links_in(text);
    let keys: Vec<Option<String>> = links.iter().map(|link| link_key(&link.href)).collect();
    let written: Vec<Link> = links.iter().map(|l| Link { href: l.href.clone(), words: l.words.clone() }).collect();
    let then = links_to_save(before, &written, records, docs_before);
    let now = links_to_save(after, &then.links, &then.records, docs_after);
    let file_of: HashMap<&str, &str> = now.records.iter().map(|(key, file)| (key.as_str(), file.as_str())).collect();

    // Each change to the text, and the records the text uses after it.
    let mut edits: Vec<(std::ops::Range<usize>, String)> = Vec::new();
    let mut used: Vec<(String, String)> = Vec::new();
    for ((link, out_link), key_written) in links.iter().zip(&now.links).zip(&keys) {
        let key_now = link_key(&out_link.href);
        let file = key_now.as_deref().and_then(|key| file_of.get(key));
        if let Some(at) = &link.at {
            if out_link.href != link.href {
                edits.push((at.dest.clone(), markdown_destination(&out_link.href)));
            }
            if out_link.words != link.words {
                edits.push((at.label.clone(), label_of(&out_link.words)));
            }
        }
        // A link that could not be placed stays as written, under its key.
        let key = if link.at.is_some() { key_now.as_ref() } else { key_written.as_ref() };
        if let (Some(file), Some(key)) = (file.filter(|file| !is_stand_in(file)), key) {
            if !used.iter().any(|(held, _)| held == key) {
                used.push((key.clone(), file.to_string()));
            }
        }
    }
    // The comments' links, by the same two saves.
    let first = links_for_sidecar(Some(&then.records), said, records, before, Some(docs_before));
    let mut out = links_for_sidecar(Some(&used), said, &first, after, Some(docs_after));
    out.retain(|(_, file)| !is_stand_in(file));
    let mut moved = text.to_string();
    edits.sort_by(|a, b| b.0.start.cmp(&a.0.start));
    for (at, with) in edits {
        moved.replace_range(at, &with);
    }
    // A record the note no longer uses goes with the next write, as in any
    // save; alone it is no reason for one.
    let filed: HashMap<&str, &str> = records.iter().map(|(key, file)| (key.as_str(), file.as_str())).collect();
    let held = out.iter().all(|(key, file)| filed.get(key.as_str()) == Some(&file.as_str()));
    (moved != text || !held).then_some(Moved { text: moved, records: out })
}

/* ---------- The notes a device holds ---------- */

/// What the rewrite after a move reads: the sections to walk, and what moved.
pub struct MovedAsk {
    pub sections: Vec<Section>,
    /// The file a path names, where a manifest carries one: by the path in
    /// the workspace as the engine last synced it, lower-cased. What moved
    /// is found under where it was until a pass has gone through, and under
    /// where it is after. Empty in a folder that doesn't sync.
    pub ids: HashMap<String, String>,
    /// What the app moved, each a file or a folder, from where to where in
    /// the workspace, in the order it moved them.
    pub moves: Vec<(String, String)>,
    /// The notes another device is editing, by the keys their leases go by
    /// (`lease_key`): left as they are, for that device's next save.
    pub held: HashSet<String>,
}

impl MovedAsk {
    /// In a folder that doesn't sync: the folder is one section, no file
    /// has an id, and nobody else is editing.
    pub(crate) fn folder(root: &Path, moves: Vec<(String, String)>) -> MovedAsk {
        MovedAsk { sections: vec![Section::folder(root)], ids: HashMap::new(), moves, held: HashSet::new() }
    }
}

/// What a rewrite did, by paths in the workspace: the notes it wrote, and
/// the ones it could not write.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Rewritten {
    pub written: Vec<String>,
    pub failed: Vec<String>,
}

/// Where the file at `now` was before `moves`: each undone, last first.
fn was_at(now: &str, moves: &[(String, String)]) -> String {
    let mut at = now.to_string();
    for (from, to) in moves.iter().rev() {
        if at == *to {
            at = from.clone();
        } else if let Some(rest) = at.strip_prefix(to.as_str()).and_then(|rest| rest.strip_prefix('/')) {
            at = format!("{from}/{rest}");
        }
    }
    at
}

/// A path without its extension, lower-cased: what a note and its html
/// version share.
fn stem(rel: &str) -> String {
    rel.rsplit_once('.').map_or(rel, |(stem, _)| stem).to_lowercase()
}

/// Write the links of every note `ask.moves` left stale: the notes that
/// link to a document that moved, and the notes that moved themselves. Each
/// is written as `after_move` says, the way the app saves a note; `touched`
/// hears of each file written. A note another device is editing is left as
/// it is, and so is one that changed while this read it: a save writes its
/// links from where everything is. The notes are found off what the last
/// walk read of each (`cache`, by the folder open at `root`), so only the
/// ones a move reaches are read here.
pub(crate) fn rewrite(cache: &Cache, root: &str, ask: &MovedAsk, touched: &dyn Fn(&Path)) -> Rewritten {
    let walked = walk(&ask.sections);
    // A section as a document's place says it: None is Library.
    let named = |section: &Section| (!section.library).then(|| section.id.clone());
    // The section a path of the workspace is in: the most specific one
    // (`Engine::place`).
    let place = |path: &str| {
        let holding = ask.sections.iter().filter(|section| section.reach.within(&section.prefix, path).is_some());
        holding.max_by_key(|section| (section.reach.only.is_some(), section.prefix.len()))
    };

    // Every document: where it was, where it is, and the id it goes by.
    let (mut before, mut after) = (Vec::new(), Vec::new());
    let (mut moved_ids, mut moved_from) = (HashSet::new(), HashSet::new());
    for (section, files) in &walked {
        let noted: HashSet<String> = files.keys().filter(|rel| is_markdown(rel)).map(|rel| stem(rel)).collect();
        for rel in files.keys().filter(|rel| crate::is_document(rel)) {
            let now = section.ws_rel(rel);
            let was = was_at(&now, &ask.moves);
            // A note's html version has no id of its own to the apps.
            let rendition = !is_markdown(rel) && noted.contains(&stem(rel));
            let known = || ask.ids.get(&was.to_lowercase()).or_else(|| ask.ids.get(&now.to_lowercase())).cloned();
            let id = (!rendition).then(known).flatten().unwrap_or_else(|| stand_in(&was));
            if was == now {
                before.push(Doc { path: now.clone(), file: Some(id.clone()), section: named(section) });
            } else {
                moved_ids.insert(id.clone());
                moved_from.insert(was.to_lowercase());
                // What came from no section was no document of the workspace.
                if let Some(then) = place(&was) {
                    before.push(Doc { path: was, file: Some(id.clone()), section: named(then) });
                }
            }
            after.push(Doc { path: now, file: Some(id), section: named(section) });
        }
    }
    let mut out = Rewritten::default();
    if moved_ids.is_empty() {
        return out;
    }
    let (before, after) = (Docs::new(before), Docs::new(after));

    for note in notes(cache, root, &walked) {
        let now = note.section.ws_rel(note.rel);
        let was = was_at(&now, &ask.moves);
        let then = if was == now { note.section } else { place(&was).unwrap_or(note.section) };
        let links = &note.links;
        // Its own links are written from another folder, or read by other people.
        let moved = was != now && (folder_of(&was) != folder_of(&now) || then.id != note.section.id);
        let reached = links.files.iter().any(|file| moved_ids.contains(file))
            || links.keys.iter().any(|key| key_target(key, &was).is_some_and(|to| moved_from.contains(&to.to_lowercase())))
            || (moved && !(links.files.is_empty() && links.keys.is_empty()));
        if !reached || ask.held.contains(&lease_key(&was)) || ask.held.contains(&lease_key(&now)) {
            continue;
        }
        let (then, here) = (named(then), named(note.section));
        let places = (Place { path: &was, section: then.as_deref() }, Place { path: &now, section: here.as_deref() });
        match rewrite_note(&note.file.abs, places, (&before, &after), touched) {
            Ok(true) => out.written.push(now),
            Ok(false) => {}
            Err(_) => out.failed.push(now),
        }
    }
    out.written.sort_by_cached_key(|path| path.to_lowercase());
    out.failed.sort_by_cached_key(|path| path.to_lowercase());
    out
}

/// Write one note as the move leaves it: whether anything was written.
fn rewrite_note(file: &Path, places: (Place, Place), docs: (&Docs, &Docs), touched: &dyn Fn(&Path)) -> std::io::Result<bool> {
    let seen = stat_pair(file);
    // A note that can't be read as text links to nothing.
    let Ok(text) = std::fs::read_to_string(file) else { return Ok(false) };
    let name = file.file_name().map(|name| name.to_string_lossy().to_string()).unwrap_or_default();
    let meta_at = file.with_file_name(sidecar::sidecar_of(&name));
    let meta = std::fs::read_to_string(&meta_at).ok();
    let records = meta.as_deref().map(sidecar::links_of).unwrap_or_default();
    let said = meta.as_deref().map(sidecar::said_of).unwrap_or_default();
    let stored = Stored { text: &text, records: &records, said: &said };
    let Some(moved) = after_move(places.0, places.1, stored, docs.0, docs.1) else { return Ok(false) };
    let next = sidecar::with_links(meta.as_deref(), &moved.records).filter(|next| Some(next.as_str()) != meta.as_deref());
    // Saved while this read it: that save stands.
    if stat_pair(file) != seen {
        return Ok(false);
    }
    if moved.text == text {
        let Some(next) = next else { return Ok(false) };
        write_atomic(&meta_at, next.as_bytes())?;
        touched(&meta_at);
        return Ok(true);
    }
    // As the app saves (`save`, src/mac/backend.ts): the sidecar first, and
    // while the text is written it holds the records of the text on disk and
    // of the new one, so a stop between the two leaves no text without its
    // records; what the new text drops goes once it is down.
    let meanwhile = next.as_ref().map(|next| sidecar::with_records_of(Some(next), meta.as_deref().unwrap_or("")));
    if let Some(meanwhile) = meanwhile.as_ref().filter(|meanwhile| Some(meanwhile.as_str()) != meta.as_deref()) {
        write_atomic(&meta_at, meanwhile.as_bytes())?;
        touched(&meta_at);
    }
    write_atomic(file, moved.text.as_bytes())?;
    touched(file);
    if let Some(next) = next.filter(|next| Some(next) != meanwhile.as_ref()) {
        // Only drops are left: failing them leaves records nothing uses.
        if write_atomic(&meta_at, next.as_bytes()).is_ok() {
            touched(&meta_at);
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::super::rule::{fixture, Doc};
    use super::super::tests::{meta, section, write};
    use super::*;

    /// A workspace of two sections, after the app made `moves` in it.
    fn moved(root: &Path, ids: &[(&str, &str)], moves: &[(&str, &str)]) -> MovedAsk {
        for (from, to) in moves {
            std::fs::create_dir_all(root.join(to).parent().unwrap()).unwrap();
            std::fs::rename(root.join(from), root.join(to)).unwrap();
        }
        MovedAsk {
            sections: vec![section(root, "", "Library"), section(root, "p-me", "My files")],
            ids: ids.iter().map(|(path, file)| (path.to_lowercase(), file.to_string())).collect(),
            moves: moves.iter().map(|(from, to)| (from.to_string(), to.to_string())).collect(),
            held: HashSet::new(),
        }
    }

    fn read(root: &Path, rel: &str) -> String {
        std::fs::read_to_string(root.join(rel)).unwrap_or_else(|_| panic!("{rel} is there"))
    }

    #[test]
    fn a_rename_writes_every_note_that_links_to_the_document() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "Library/GTM/launch-plan.md", "# Launch\n\n[q1](../Roadmap/q1.md)\n");
        write(root, "Library/GTM/launch-plan.html", "<h1>Launch</h1>");
        // By its record, with a comment and a table's widths beside it.
        write(root, "Library/Roadmap/q1.md", "[launch-plan](../GTM/launch-plan.md#friday) and [the page](../GTM/launch-plan.html)\n");
        let thread = r#"{"t":"mthread","id":"c1","comments":[{"author":"m-ada","at":1,"body":"Friday?"}]}"#;
        let widths = r#"{"t":"tcols","id":"t1","cols":[120,80]}"#;
        let beside = |link: &str| format!("{{\"doklin\":\"meta\",\"v\":1}}\n{link}\n{thread}\n{widths}\n");
        write(root, "Library/Roadmap/q1.meta.jsonl", &beside(r#"{"t":"link","id":"../GTM/launch-plan.md","file":"f-launch"}"#));
        // From another section, with words of its own.
        write(root, "My files/mine.md", "[the plan](<../Library/GTM/launch-plan.md>)\n");
        write(root, "My files/mine.meta.jsonl", &meta(&[("../Library/GTM/launch-plan.md", "f-launch")]));
        // By its path alone: it gets the record a save would give it.
        write(root, "Library/GTM/by-path.md", "[launch-plan](launch-plan.md)\n");
        // Somebody is editing this one on another device.
        write(root, "Library/held.md", "[launch-plan](GTM/launch-plan.md)\n");
        // And this one links elsewhere.
        write(root, "Library/other.md", "[q1](Roadmap/q1.md)\n");

        let ids = [("Library/GTM/launch-plan.md", "f-launch"), ("Library/GTM/launch-plan.html", "f-page"), ("Library/Roadmap/q1.md", "f-q1")];
        let mut ask = moved(
            root,
            &ids,
            &[("Library/GTM/launch-plan.md", "Library/GTM/launch.md"), ("Library/GTM/launch-plan.html", "Library/GTM/launch.html")],
        );
        ask.held.insert(lease_key("Library/held.md"));
        let heard = RefCell::new(Vec::new());
        let touched = |path: &Path| heard.borrow_mut().push(path.strip_prefix(root).unwrap().to_string_lossy().to_string());
        let cache = Cache::default();
        let did = rewrite(&cache, "/ws", &ask, &touched);

        assert_eq!(did.written, ["Library/GTM/by-path.md", "Library/Roadmap/q1.md", "My files/mine.md"]);
        assert_eq!(did.failed, Vec::<String>::new());
        assert_eq!(read(root, "Library/Roadmap/q1.md"), "[launch](../GTM/launch.md#friday) and [the page](../GTM/launch.html)\n");
        assert_eq!(
            read(root, "Library/Roadmap/q1.meta.jsonl"),
            beside(r#"{"t":"link","id":"../GTM/launch.md","file":"f-launch"}"#),
            "the record is under the new address, and the rest of the sidecar is as it was"
        );
        assert_eq!(read(root, "My files/mine.md"), "[the plan](../Library/GTM/launch.md)\n");
        assert_eq!(read(root, "My files/mine.meta.jsonl"), meta(&[("../Library/GTM/launch.md", "f-launch")]));
        assert_eq!(read(root, "Library/GTM/by-path.md"), "[launch](launch.md)\n");
        assert_eq!(read(root, "Library/GTM/by-path.meta.jsonl"), meta(&[("launch.md", "f-launch")]));
        assert_eq!(read(root, "Library/held.md"), "[launch-plan](GTM/launch-plan.md)\n", "left for whoever is editing it");
        assert_eq!(read(root, "Library/GTM/launch.md"), "# Launch\n\n[q1](../Roadmap/q1.md)\n", "renamed where it is: its own links hold");
        let mut heard = heard.into_inner();
        heard.sort();
        heard.dedup();
        assert_eq!(
            heard,
            [
                "Library/GTM/by-path.md",
                "Library/GTM/by-path.meta.jsonl",
                "Library/Roadmap/q1.md",
                "Library/Roadmap/q1.meta.jsonl",
                "My files/mine.md",
                "My files/mine.meta.jsonl"
            ]
        );

        // Asked again, there is nothing left to write.
        assert_eq!(rewrite(&cache, "/ws", &ask, &|_| panic!("nothing is written twice")), Rewritten::default());
    }

    #[test]
    fn a_note_that_moves_has_its_own_links_written_from_its_new_place() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "Library/GTM/launch.md", "# Launch\n");
        write(root, "Library/Roadmap/plan.md", "# Plan\n");
        write(root, "Library/Roadmap/q1.md", "[launch](../GTM/launch.md), [plan](plan.md) and [the web](https://example.com/a.md)\n");
        write(root, "Library/Roadmap/q1.meta.jsonl", &meta(&[("../GTM/launch.md", "f-launch"), ("plan.md", "f-plan")]));
        write(root, "Library/index.md", "[q1](Roadmap/q1.md)\n");
        let ids = [("Library/GTM/launch.md", "f-launch"), ("Library/Roadmap/plan.md", "f-plan"), ("Library/Roadmap/q1.md", "f-q1")];
        // With its sidecar, as the app carries a document's parts.
        let ask = moved(
            root,
            &ids,
            &[("Library/Roadmap/q1.md", "Library/Archive/2026/q1.md"), ("Library/Roadmap/q1.meta.jsonl", "Library/Archive/2026/q1.meta.jsonl")],
        );
        let did = rewrite(&Cache::default(), "/ws", &ask, &|_| {});
        assert_eq!(did.written, ["Library/Archive/2026/q1.md", "Library/index.md"]);
        assert_eq!(
            read(root, "Library/Archive/2026/q1.md"),
            "[launch](../../GTM/launch.md), [plan](../../Roadmap/plan.md) and [the web](https://example.com/a.md)\n"
        );
        assert_eq!(
            read(root, "Library/Archive/2026/q1.meta.jsonl"),
            meta(&[("../../GTM/launch.md", "f-launch"), ("../../Roadmap/plan.md", "f-plan")])
        );
        assert_eq!(read(root, "Library/index.md"), "[q1](Archive/2026/q1.md)\n");
        assert_eq!(read(root, "Library/index.meta.jsonl"), meta(&[("Archive/2026/q1.md", "f-q1")]));
    }

    #[test]
    fn a_move_keeps_the_record_a_comments_link_goes_by() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "Library/GTM/launch-plan.md", "# Launch\n");
        write(root, "Library/Roadmap/risks.md", "# Risks\n");
        // Its text links the plan, and so does a comment on it; another
        // comment links the risks, which no record names yet.
        write(root, "Library/Roadmap/q1.md", "[launch-plan](../GTM/launch-plan.md)\n");
        let said = [
            r#"{"author":"m-ada","at":1,"body":"As [launch-plan](../GTM/launch-plan.md) says."}"#,
            r#"{"author":"m-bo","at":2,"body":"And [risks](risks.md)?"}"#,
        ];
        let thread = format!(r#"{{"t":"mthread","id":"c1","comments":[{}]}}"#, said.join(","));
        let beside = |records: &[(&str, &str)]| format!("{}{thread}\n", meta(records));
        write(root, "Library/Roadmap/q1.meta.jsonl", &beside(&[("../GTM/launch-plan.md", "f-launch")]));
        let ids = [("Library/GTM/launch-plan.md", "f-launch"), ("Library/Roadmap/risks.md", "f-risks"), ("Library/Roadmap/q1.md", "f-q1")];

        // The plan renamed: the text says its new name, and the comment,
        // whose words stay, still finds it by the record under what it says.
        let ask = moved(root, &ids, &[("Library/GTM/launch-plan.md", "Library/GTM/launch.md")]);
        let did = rewrite(&Cache::default(), "/ws", &ask, &|_| {});
        assert_eq!(did.written, ["Library/Roadmap/q1.md"]);
        assert_eq!(read(root, "Library/Roadmap/q1.md"), "[launch](../GTM/launch.md)\n");
        assert_eq!(
            read(root, "Library/Roadmap/q1.meta.jsonl"),
            beside(&[("../GTM/launch-plan.md", "f-launch"), ("../GTM/launch.md", "f-launch"), ("risks.md", "f-risks")]),
            "the comment's record stays, the text's is under the new address, and the other comment's link got its own"
        );

        // The note itself moved: the comments' records are as they were.
        let ids = [("Library/GTM/launch.md", "f-launch"), ("Library/Roadmap/risks.md", "f-risks"), ("Library/Roadmap/q1.md", "f-q1")];
        let ask = moved(
            root,
            &ids,
            &[("Library/Roadmap/q1.md", "Library/Archive/2026/q1.md"), ("Library/Roadmap/q1.meta.jsonl", "Library/Archive/2026/q1.meta.jsonl")],
        );
        let did = rewrite(&Cache::default(), "/ws", &ask, &|_| {});
        assert_eq!(did.written, ["Library/Archive/2026/q1.md"]);
        assert_eq!(read(root, "Library/Archive/2026/q1.md"), "[launch](../../GTM/launch.md)\n");
        assert_eq!(
            read(root, "Library/Archive/2026/q1.meta.jsonl"),
            beside(&[("../../GTM/launch.md", "f-launch"), ("../GTM/launch-plan.md", "f-launch"), ("risks.md", "f-risks")])
        );
    }

    #[test]
    fn a_move_never_says_where_a_document_went_to_people_who_cannot_open_it() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "Library/GTM/pricing.md", "# Pricing\n");
        write(root, "Library/GTM/launch.md", "[pricing](pricing.md)\n");
        write(root, "Library/GTM/launch.meta.jsonl", &meta(&[("pricing.md", "f-pricing")]));
        write(root, "My files/todo.md", "[pricing](../Library/GTM/pricing.md)\n");
        write(root, "My files/todo.meta.jsonl", &meta(&[("../Library/GTM/pricing.md", "f-pricing")]));
        // Out of Library, into this person's own files, under another name.
        let ask = moved(root, &[("Library/GTM/pricing.md", "f-pricing")], &[("Library/GTM/pricing.md", "My files/drafts/new-pricing.md")]);
        let did = rewrite(&Cache::default(), "/ws", &ask, &|_| {});
        assert_eq!(did.written, ["My files/todo.md"]);
        assert_eq!(read(root, "Library/GTM/launch.md"), "[pricing](pricing.md)\n", "everyone reads this note");
        assert_eq!(read(root, "Library/GTM/launch.meta.jsonl"), meta(&[("pricing.md", "f-pricing")]));
        assert_eq!(read(root, "My files/todo.md"), "[new-pricing](drafts/new-pricing.md)\n");
        assert_eq!(read(root, "My files/todo.meta.jsonl"), meta(&[("drafts/new-pricing.md", "f-pricing")]));
    }

    #[test]
    fn in_a_folder_that_doesnt_sync_links_follow_by_their_paths_and_no_record_is_written() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "todo.md", "[the idea](notes/ideas/idea.md) and [idea](<notes/ideas/idea.md>)\n");
        write(root, "notes/ideas/idea.md", "[todo](../../todo.md) and [more](more.md)\n");
        write(root, "notes/ideas/more.md", "# More\n");
        write(root, "notes/ideas/sketch.png", "png");
        std::fs::create_dir_all(root.join("archive")).unwrap();
        std::fs::rename(root.join("notes/ideas"), root.join("archive/2026-ideas")).unwrap();
        let ask = MovedAsk::folder(root, vec![("notes/ideas".to_string(), "archive/2026-ideas".to_string())]);
        let did = rewrite(&Cache::default(), "/folder", &ask, &|_| {});
        assert_eq!(did.written, ["todo.md"]);
        assert_eq!(read(root, "todo.md"), "[the idea](archive/2026-ideas/idea.md) and [idea](archive/2026-ideas/idea.md)\n");
        assert!(!root.join("todo.meta.jsonl").exists(), "nothing has an id to file");
        assert_eq!(read(root, "archive/2026-ideas/idea.md"), "[todo](../../todo.md) and [more](more.md)\n", "as far from the top as it was");

        // Deeper, the notes in it are written from where they are now.
        std::fs::create_dir_all(root.join("archive/old")).unwrap();
        std::fs::rename(root.join("archive/2026-ideas"), root.join("archive/old/ideas")).unwrap();
        let ask = MovedAsk::folder(root, vec![("archive/2026-ideas".to_string(), "archive/old/ideas".to_string())]);
        let did = rewrite(&Cache::default(), "/folder", &ask, &|_| {});
        assert_eq!(did.written, ["archive/old/ideas/idea.md", "todo.md"]);
        assert_eq!(read(root, "archive/old/ideas/idea.md"), "[todo](../../../todo.md) and [more](more.md)\n");
        assert_eq!(read(root, "todo.md"), "[the idea](archive/old/ideas/idea.md) and [idea](archive/old/ideas/idea.md)\n");
    }

    #[test]
    fn a_rename_to_a_name_with_a_hash_writes_the_links_to_it_percent_encoded() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "Library/Briefs/brief.md", "# Brief\n");
        write(root, "Library/q1.md", "[brief](Briefs/brief.md#numbers) and [the brief](Briefs/brief.md)\n");
        write(root, "Library/q1.meta.jsonl", &meta(&[("Briefs/brief.md", "f-brief")]));
        let ask = moved(root, &[("Library/Briefs/brief.md", "f-brief")], &[("Library/Briefs/brief.md", "Library/Briefs/Brief #5?.md")]);
        let did = rewrite(&Cache::default(), "/ws", &ask, &|_| {});
        assert_eq!(did.written, ["Library/q1.md"]);
        assert_eq!(read(root, "Library/q1.md"), "[Brief #5?](<Briefs/Brief %235%3F.md#numbers>) and [the brief](<Briefs/Brief %235%3F.md>)\n");
        assert_eq!(read(root, "Library/q1.meta.jsonl"), meta(&[("Briefs/Brief #5?.md", "f-brief")]));
        // And it links there still, for Linked from.
        let ask = super::super::Ask {
            workspace: "w-here".to_string(),
            sections: vec![section(root, "", "Library"), section(root, "p-me", "My files")],
            section: String::new(),
            rel: "Briefs/Brief #5?.md".to_string(),
            files: vec!["f-brief".to_string()],
        };
        assert_eq!(super::super::linkers(&Cache::default(), "/ws", &ask), ["Library/q1.md"]);
    }

    #[test]
    fn a_move_writes_a_notes_links_as_the_worker_writes_them() {
        let cases = fixture()["moved"].as_array().expect("moved").clone();
        assert!(cases.len() >= 30, "the cases were not read");
        for case in cases {
            let about = &case["about"];
            let text_of = |v: &serde_json::Value| v.as_str().map(str::to_string);
            let records_of = |v: &serde_json::Value| -> Vec<(String, String)> {
                let list = v.as_array().expect("records");
                list.iter().map(|r| (text_of(&r["id"]).unwrap(), text_of(&r["file"]).unwrap())).collect()
            };
            // A document, or the note, where it is `after` the move or before it.
            let placed = |v: &serde_json::Value, after: bool| -> (String, Option<String>) {
                let at = if after && v["to"].is_object() { &v["to"] } else { v };
                (text_of(&at["path"]).unwrap(), text_of(&at["section"]))
            };
            let docs = |after: bool| {
                let list = case["docs"].as_array().expect("docs");
                Docs::new(
                    list.iter()
                        .map(|d| {
                            let (path, section) = placed(d, after);
                            Doc { path, file: text_of(&d["fileId"]), section }
                        })
                        .collect(),
                )
            };
            let (was, is) = (placed(&case["note"], false), placed(&case["note"], true));
            // The words of each comment on the note, where a case has any.
            let said: Vec<String> = case["said"].as_array().map(|said| said.iter().map(|body| text_of(body).unwrap()).collect()).unwrap_or_default();
            let got = after_move(
                Place { path: &was.0, section: was.1.as_deref() },
                Place { path: &is.0, section: is.1.as_deref() },
                Stored { text: case["md"].as_str().unwrap(), records: &records_of(&case["records"]), said: &said },
                &docs(false),
                &docs(true),
            );
            let want = case["to"].is_object().then(|| Moved {
                text: text_of(&case["to"]["text"]).unwrap(),
                records: records_of(&case["to"]["records"]),
            });
            assert_eq!(got, want, "{about}");
        }
    }
}
