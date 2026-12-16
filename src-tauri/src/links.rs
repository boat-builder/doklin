//! A link to a page (engine/src/cloud/link.rs), followed on this Mac from
//! outside the window it was clicked in. It arrives from macOS — the page at
//! doklin.cc hands it on as `doklin://open#…`, the scheme Info.plist
//! registers — or from `open_external`, for a link in a note whose page is
//! in another window's workspace (one of this window's is followed in the
//! note's own tab: `cloud_follow_link`, cloud.rs).
//!
//! A page this Mac holds opens at once, in its workspace's window, as a file
//! opened from Finder is shown (external_open.rs): the engine finds it in
//! what it last wrote down, whatever sync is busy with. One that isn't here
//! yet goes to that window too, which says it is on its way and opens it
//! once sync brings it. A link that opens nothing says why, in a dialog: it
//! can arrive with no window up to say it in.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use doklin_engine::cloud::link::PageLink;
use doklin_engine::cloud::status::LinkTarget;
use doklin_engine::Core;
use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

use crate::external_open::Show;

/// How long a link that launched the app waits for the engine to be up.
const READY_WAIT: Duration = Duration::from_secs(10);

/// Whether `url` is a link to a page, which the app follows rather than a
/// browser.
pub(crate) fn is_page_link(url: &str) -> bool {
    PageLink::parse(url).is_some()
}

/// Open the file `url` names in its workspace's window, or say why it can't
/// be. Returns at once.
pub(crate) fn follow(app: &AppHandle, url: String) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let Some(core) = ready_core(&app).await else {
            say(&app, "Doklin wasn't ready to open that link. Try it again in a moment.");
            return;
        };
        let handle = app.clone();
        match doklin_engine::cloud::cloud_link_target(&core, url.clone()) {
            Ok(LinkTarget { path: Some(path), .. }) => {
                let _ = app.run_on_main_thread(move || {
                    crate::external_open::handle_external_open(&handle, vec![PathBuf::from(path)]);
                });
            }
            Ok(LinkTarget { root: Some(root), .. }) => {
                let _ = app.run_on_main_thread(move || {
                    crate::external_open::show_chosen(&handle, Show::link(root, url));
                });
            }
            // No link, or a workspace this Mac isn't in: the engine's words,
            // which it says without asking its domain.
            _ => {
                if let Err(words) = doklin_engine::cloud::cloud_follow_link(&core, url).await {
                    say(&app, &sentence(&words));
                }
            }
        }
    });
}

/// The engine, once the app's setup has made it and its cloud manager is
/// up. A link that launched the app arrives before either.
async fn ready_core(app: &AppHandle) -> Option<Arc<Core>> {
    let started = std::time::Instant::now();
    loop {
        if let Some(core) = crate::engine::try_core(app) {
            if doklin_engine::cloud::cloud_status(&core).is_ok() {
                return Some(core);
            }
        }
        if started.elapsed() > READY_WAIT {
            return None;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// The engine answers a refusal as a phrase; a dialog says it as a sentence.
pub(crate) fn sentence(words: &str) -> String {
    let words = words.trim();
    let mut chars = words.chars();
    let Some(first) = chars.next() else { return String::new() };
    let capital: String = first.to_uppercase().chain(chars).collect();
    if capital.ends_with(['.', '?', '!']) {
        capital
    } else {
        format!("{}.", capital)
    }
}

fn say(app: &AppHandle, words: &str) {
    app.dialog().message(words).title("Can't open that link").kind(MessageDialogKind::Info).show(|_| {});
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refusal_is_said_as_a_sentence() {
        assert_eq!(sentence("that page is in notes.example.com"), "That page is in notes.example.com.");
        assert_eq!(sentence(" done already. "), "Done already.");
        assert_eq!(sentence(""), "");
    }

    #[test]
    fn only_a_link_to_a_page_is_kept_from_the_browser() {
        assert!(is_page_link("https://doklin.cc/open#d=notes.example.com&w=w-0a1b2c3d4e5f&f=f-9c8b7a6d5e4f"));
        assert!(!is_page_link("https://doklin.cc/"));
        assert!(!is_page_link("https://notes.example.com/roadmap"));
    }
}
