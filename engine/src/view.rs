//! A note's custom view, `<stem>.view` (docs/views.md): how the note looks
//! and behaves, a file beside it. The engine syncs it, carries it with its
//! note (a rename, a move, a share, a delete: it is one of the document's
//! files, `space::of_document`) and keeps it in the version store, but never
//! reads it: the format is the apps' and the worker's (`src/viewFile.ts`).
//! It is merged as text, as a note is; a conflict copy of a view comes with
//! a copy of its note, so the copy is a note that opens in the other side's
//! view (`Unit::apply_remote`).

/// What a view's name ends with. Mirrored by the app and the worker
/// (`VIEW_SUFFIX`, src/metaFile.ts) and the iPhone (`DocLinks.viewFile`):
/// change all three.
pub const VIEW_SUFFIX: &str = ".view";

/// Whether `rel` is a view.
pub fn is_view(rel: &str) -> bool {
    let name = rel.rsplit('/').next().unwrap_or(rel).to_ascii_lowercase();
    name.len() > VIEW_SUFFIX.len() && name.ends_with(VIEW_SUFFIX)
}

/// The view of the note at `rel`: its path without a markdown extension,
/// then without `.html`, and `.view`, as its sidecar is named
/// (`viewFileOf`, src/metaFile.ts).
pub fn view_of(rel: &str) -> String {
    let sidecar = crate::sidecar::sidecar_of(rel);
    format!("{}{VIEW_SUFFIX}", &sidecar[..sidecar.len() - ".meta.jsonl".len()])
}

/// The note a view at `rel` draws, among `files` (paths spelled as `rel`
/// is): the markdown file of its name, in any case. None for a view with no
/// note beside it.
pub fn note_of<'a>(rel: &str, files: impl IntoIterator<Item = &'a str>) -> Option<&'a str> {
    let stem = rel.get(..rel.len().checked_sub(VIEW_SUFFIX.len())?)?;
    files.into_iter().find(|file| crate::links::rule::is_markdown(file) && view_of(file).eq_ignore_ascii_case(&format!("{stem}{VIEW_SUFFIX}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_view_is_named_by_its_note() {
        assert_eq!(view_of("Notes/plan.md"), "Notes/plan.view");
        assert_eq!(view_of("Notes/Plan.MARKDOWN"), "Notes/Plan.view");
        assert_eq!(view_of("v1.2 plan.mkd"), "v1.2 plan.view");
        assert_eq!(view_of("Notes/plan.html"), "Notes/plan.view");
        assert!(is_view("Notes/plan.view") && is_view("PLAN.VIEW"));
        assert!(!is_view(".view") && !is_view("plan.md") && !is_view("plan.viewer") && !is_view("Notes/.view"));
    }

    #[test]
    fn a_view_finds_its_note_in_any_case() {
        let files = ["a/plan.html", "a/Plan.md", "a/plan.meta.jsonl", "b/plan.md"];
        assert_eq!(note_of("a/plan.view", files), Some("a/Plan.md"));
        assert_eq!(note_of("c/plan.view", files), None);
    }
}
