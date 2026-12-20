//! Files from outside the app — copied in Finder, or dragged in from it —
//! brought into a workspace. Only documents come: a folder brings its
//! markdown and html with their comments, and leaves the rest out.
//!
//! The sidebar's Paste reads the system pasteboard here (`pasteboard`) next
//! to the app's own file clipboard (`FileClipboard` in lib.rs). A file comes
//! in through `copy_path` like any copy; a folder through `bring_folder`.

use std::collections::HashSet;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::AppHandle;

use crate::{edits, is_document_part, is_hidden_or_ignored, is_html, is_markdown, meta_file_of, ClipboardItem};

/// What bringing a folder in did: the documents that came, counted as the
/// tree lists them (a markdown file and its html rendition are one), and the
/// names of the files left out for being no document. Hidden and ignored
/// names and symlinks are neither: the tree never shows them.
#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BroughtIn {
    documents: usize,
    left_out: Vec<String>,
}

/// Each path as a file or a folder; one that is gone is left out.
pub(crate) fn entries_at(paths: Vec<String>) -> Vec<ClipboardItem> {
    paths
        .into_iter()
        .filter_map(|path| {
            let meta = std::fs::metadata(&path).ok()?;
            let kind = if meta.is_dir() { "dir" } else { "file" };
            Some(ClipboardItem { path, kind: kind.to_string() })
        })
        .collect()
}

/// What was dropped on a window, as files and folders.
#[tauri::command]
pub fn file_entries(paths: Vec<String>) -> Vec<ClipboardItem> {
    entries_at(paths)
}

/// The system pasteboard's change count, and the files on it.
///
/// macOS-only. Finder puts one item per file, each a file reference URL
/// (`file:///.file/id=…`): its path is where that file is now. An item with
/// no file URL (text, a picture's bytes, a web address) is not a file.
#[cfg(target_os = "macos")]
pub(crate) fn pasteboard() -> (isize, Vec<String>) {
    let pb = objc2_app_kit::NSPasteboard::generalPasteboard();
    (pb.changeCount(), files_on(&pb))
}

/// macOS-only: no other platform has a pasteboard here.
#[cfg(not(target_os = "macos"))]
pub(crate) fn pasteboard() -> (isize, Vec<String>) {
    (0, Vec::new())
}

#[cfg(target_os = "macos")]
fn files_on(pb: &objc2_app_kit::NSPasteboard) -> Vec<String> {
    use objc2_app_kit::NSPasteboardTypeFileURL;
    use objc2_foundation::NSURL;

    let Some(items) = pb.pasteboardItems() else {
        return Vec::new();
    };
    let mut paths = Vec::new();
    for i in 0..items.count() {
        let item = items.objectAtIndex(i);
        let Some(url) = item.stringForType(unsafe { NSPasteboardTypeFileURL }) else {
            continue;
        };
        let path = NSURL::URLWithString(&url)
            .and_then(|u| u.filePathURL())
            .and_then(|u| u.path());
        if let Some(path) = path {
            paths.push(path.to_string());
        }
    }
    paths
}

/// Copies the folder `from` to `to`, holding only its documents. A folder is
/// made only where a document lands, so one with none is not made at all.
/// `to` must not exist yet: the app picked a free name.
#[tauri::command]
pub async fn bring_folder(app: AppHandle, from: String, to: String) -> Result<BroughtIn, String> {
    let (from_buf, to_buf) = (PathBuf::from(&from), PathBuf::from(&to));
    let brought = tauri::async_runtime::spawn_blocking(move || bring_folder_at(&from_buf, &to_buf))
        .await
        .map_err(|e| format!("Could not copy the folder: {}.", e))??;
    if brought.documents > 0 {
        edits::touched(&app, &to);
    }
    Ok(brought)
}

fn name_of(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

pub(crate) fn bring_folder_at(from: &Path, to: &Path) -> Result<BroughtIn, String> {
    if to.exists() {
        return Err(format!("A file or folder named \"{}\" is already there.", name_of(to)));
    }
    if to.starts_with(from) {
        return Err(format!("\"{}\" can't be copied into itself.", name_of(from)));
    }
    let mut out = BroughtIn::default();
    bring_dir(from, to, &mut out)?;
    Ok(out)
}

fn bring_dir(from: &Path, to: &Path, out: &mut BroughtIn) -> Result<(), String> {
    let entries = std::fs::read_dir(from)
        .map_err(|e| format!("Could not read \"{}\": {}.", name_of(from), e))?;
    let mut docs: Vec<OsString> = Vec::new();
    let mut parts: Vec<OsString> = Vec::new();
    let mut subdirs: Vec<OsString> = Vec::new();
    let mut left_out: Vec<String> = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name();
        if is_hidden_or_ignored(&name.to_string_lossy()) {
            continue;
        }
        let Ok(ft) = entry.file_type() else { continue };
        let path = entry.path();
        if ft.is_dir() {
            subdirs.push(name);
        } else if !ft.is_file() {
            // A symlink is not followed: it could lead back up the folder.
        } else if is_markdown(&path) || is_html(&path) {
            docs.push(name);
        } else if is_document_part(&path) {
            parts.push(name);
        } else {
            left_out.push(name.to_string_lossy().into_owned());
        }
    }
    docs.sort();
    parts.sort();
    subdirs.sort();
    left_out.sort();
    out.left_out.extend(left_out);

    if !docs.is_empty() {
        std::fs::create_dir_all(to)
            .map_err(|e| format!("Could not make the folder \"{}\": {}.", name_of(to), e))?;
    }
    let copy = |name: &OsString| {
        std::fs::copy(from.join(name), to.join(name))
            .map(|_| ())
            .map_err(|e| format!("Could not copy \"{}\": {}.", name.to_string_lossy(), e))
    };
    let md_stems: HashSet<OsString> = docs
        .iter()
        .filter(|n| is_markdown(Path::new(n)))
        .filter_map(|n| Path::new(n).file_stem().map(|s| s.to_os_string()))
        .collect();
    for name in &docs {
        copy(name)?;
        let p = Path::new(name);
        // An html file beside a markdown one of its stem is that document's
        // rendition, not a document of its own.
        let rendition = is_html(p) && p.file_stem().is_some_and(|s| md_stems.contains(s));
        if !rendition {
            out.documents += 1;
        }
    }
    // A document's comments and its view come with it; one whose document
    // isn't here is nobody's.
    let ours: HashSet<String> = docs
        .iter()
        .flat_map(|n| [meta_file_of(&n.to_string_lossy()), doklin_engine::view::view_of(&n.to_string_lossy())])
        .collect();
    for name in parts.iter().filter(|n| ours.contains(&*n.to_string_lossy())) {
        copy(name)?;
    }
    for sub in &subdirs {
        bring_dir(&from.join(sub), &to.join(sub), out)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("doklin-bring-{}-{}", tag, std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write(root: &Path, rel: &str) {
        let p = root.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, rel).unwrap();
    }

    fn listing(root: &Path) -> Vec<String> {
        fn go(root: &Path, dir: &Path, out: &mut Vec<String>) {
            for e in std::fs::read_dir(dir).unwrap().flatten() {
                let p = e.path();
                let rel = p.strip_prefix(root).unwrap().to_string_lossy().into_owned();
                if p.is_dir() {
                    out.push(format!("{}/", rel));
                    go(root, &p, out);
                } else {
                    out.push(rel);
                }
            }
        }
        let mut out = Vec::new();
        go(root, root, &mut out);
        out.sort();
        out
    }

    /// Only documents, their comments and their views come; folders are made only where
    /// a document lands; hidden and build folders are not walked, and what
    /// was left out is named.
    #[test]
    fn brings_only_documents() {
        let dir = scratch("docs");
        let from = dir.join("Project");
        write(&from, "plan.md");
        write(&from, "plan.html");
        write(&from, "plan.meta.jsonl");
        write(&from, "plan.view");
        write(&from, "page.html");
        write(&from, "stray.meta.jsonl");
        write(&from, "stray.view");
        write(&from, "logo.png");
        write(&from, "notes/deep/idea.markdown");
        write(&from, "notes/deep/data.csv");
        write(&from, "pictures/a.png");
        write(&from, ".git/HEAD.md");
        write(&from, "node_modules/x/readme.md");
        write(&from, ".DS_Store");

        let to = dir.join("into/Project");
        std::fs::create_dir_all(to.parent().unwrap()).unwrap();
        let brought = bring_folder_at(&from, &to).unwrap();

        assert_eq!(brought.documents, 3, "plan (md + its html), page, idea");
        assert_eq!(brought.left_out, vec!["logo.png", "data.csv", "a.png"]);
        assert_eq!(
            listing(&to),
            vec![
                "notes/",
                "notes/deep/",
                "notes/deep/idea.markdown",
                "page.html",
                "plan.html",
                "plan.md",
                "plan.meta.jsonl",
                "plan.view",
            ]
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A folder with no document anywhere in it is not made.
    #[test]
    fn nothing_to_bring_makes_nothing() {
        let dir = scratch("none");
        let from = dir.join("Photos");
        write(&from, "a.jpg");
        write(&from, "trip/b.jpg");
        let to = dir.join("into/Photos");
        std::fs::create_dir_all(to.parent().unwrap()).unwrap();

        let brought = bring_folder_at(&from, &to).unwrap();
        assert_eq!(brought.documents, 0);
        assert_eq!(brought.left_out, vec!["a.jpg", "b.jpg"]);
        assert!(!to.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Never over something that is there, never into itself.
    #[test]
    fn refuses_a_taken_name_and_itself() {
        let dir = scratch("refuse");
        let from = dir.join("Notes");
        write(&from, "a.md");
        let taken = dir.join("Taken");
        std::fs::create_dir_all(&taken).unwrap();

        assert!(bring_folder_at(&from, &taken).unwrap_err().contains("already there"));
        assert!(bring_folder_at(&from, &from.join("Notes")).unwrap_err().contains("into itself"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Finder's file reference URLs read as the paths they refer to; an item
    /// with no file URL is no file. A private pasteboard: the general one is
    /// the user's.
    #[cfg(target_os = "macos")]
    #[test]
    fn reads_files_from_a_pasteboard() {
        use objc2::runtime::ProtocolObject;
        use objc2_app_kit::{NSPasteboard, NSPasteboardItem, NSPasteboardTypeFileURL, NSPasteboardTypeString, NSPasteboardWriting};
        use objc2_foundation::{NSArray, NSString, NSURL};

        let dir = scratch("pasteboard");
        write(&dir, "one.md");
        std::fs::create_dir_all(dir.join("Folder")).unwrap();
        // The scratch folder's real path: /var is /private/var.
        let dir = std::fs::canonicalize(&dir).unwrap();

        let item_for = |path: &Path| {
            let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
            let reference = url.fileReferenceURL().unwrap();
            let s = reference.absoluteString().unwrap();
            assert!(s.to_string().starts_with("file:///.file/id="), "a reference URL, as Finder copies");
            let item = NSPasteboardItem::new();
            assert!(item.setString_forType(&s, unsafe { NSPasteboardTypeFileURL }));
            ProtocolObject::<dyn NSPasteboardWriting>::from_retained(item)
        };
        let text = NSPasteboardItem::new();
        assert!(text.setString_forType(&NSString::from_str("just words"), unsafe { NSPasteboardTypeString }));

        let pb = NSPasteboard::pasteboardWithUniqueName();
        pb.clearContents();
        let items = NSArray::from_retained_slice(&[
            item_for(&dir.join("one.md")),
            ProtocolObject::<dyn NSPasteboardWriting>::from_retained(text),
            item_for(&dir.join("Folder")),
        ]);
        assert!(pb.writeObjects(&items));

        let want = vec![
            dir.join("one.md").to_string_lossy().into_owned(),
            dir.join("Folder").to_string_lossy().into_owned(),
        ];
        assert_eq!(files_on(&pb), want);
        let kinds: Vec<String> = entries_at(want).into_iter().map(|e| e.kind).collect();
        assert_eq!(kinds, vec!["file", "dir"]);

        // Not in the bindings: gives the private pasteboard back to the system.
        let _: () = unsafe { objc2::msg_send![&*pb, releaseGlobally] };
        let _ = std::fs::remove_dir_all(&dir);
    }
}
