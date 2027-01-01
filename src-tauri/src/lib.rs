//! Doklin backend.
//!
//! This app currently targets **macOS only**. Anywhere we lean
//! on a platform-specific API we tag the spot with the literal comment
//! `macOS-only` so a future cross-platform effort can `grep "macOS-only"` to find
//! every place that needs a portable fallback.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, UNIX_EPOCH};

// The sync engine and the version store are a crate of their own (engine/),
// shared with the iPhone app: engine.rs is this app's side of it, and
// cloud.rs and versions.rs are the commands the frontend calls.
mod engine;
// The cloud: one engine per connected workspace, the only writer to the
// workspace's domain — see engine/src/cloud/mod.rs.
mod cloud;
// Versioning: one local snapshot store per open folder — see
// engine/src/versions/mod.rs.
mod versions;
// The one call every write command ends with; it feeds both of the above.
mod edits;
// Untitled notes: the buffers behind tabs that have no file yet.
mod untitled;
mod external_open;
// A link to a page (engine/src/cloud/link.rs), followed on this Mac.
mod links;
// A note's tags, read for the search: the engine's (engine/src/cloud/tags.rs).
use doklin_engine::cloud::tags;
// Files copied in Finder, or dragged in from it, brought into a workspace.
mod bring_in;
// A folder's boards.json, and what its board shows of each note.
mod boards;
#[cfg(target_os = "macos")]
mod cli_install;
// macOS-only: the Mac's own banners for what this person was told.
#[cfg(target_os = "macos")]
mod banners;

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use notify_debouncer_full::{new_debouncer, DebounceEventResult, Debouncer, FileIdMap};
use serde::{Deserialize, Serialize};
#[cfg(target_os = "macos")]
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WindowEvent};

/// Folder waiting to be adopted by the main window on cold start: the first
/// one an external open asks for before that window is up
/// (`external_open::handle_external_open`). What it should then show inside
/// the folder is queued apart, in `external_open::PendingShows`.
#[derive(Default)]
struct PendingOpen {
    folder: Mutex<Option<String>>,
}

/// A window's frame in logical screen coordinates, captured from Moved/Resized
/// events so the session can restore each window where the user left it.
#[derive(Clone, Copy, Serialize, Deserialize)]
struct WindowGeometry {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// What a tab shows: a file, an `Untitled` note — its path is the buffer
/// of a note not saved to a file yet (see `untitled.rs`) — or a folder shown
/// as a `Board`. Mirrors `TabKind` in the renderer's src/tabs.ts.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum TabKind {
    File,
    Untitled,
    Board,
}

/// One tab, as the renderer describes it. The id is the renderer's own, kept
/// so a restored window gets its tabs back rather than lookalikes — and an
/// untitled note's buffer is named after it.
#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct WindowTab {
    pub(crate) id: String,
    pub(crate) kind: TabKind,
    pub(crate) path: String,
}

/// What a single window currently shows: its workspace folder (if any), its
/// tabs in tab order, which of them is active, and its last-known frame. The
/// renderer keeps the content current via `register_window_content`; geometry
/// is tracked backend-side from window events. Serves double duty: live
/// routing (focus an existing window that already shows a path instead of
/// opening a duplicate) and session persistence (this is exactly what
/// `session.json` stores per window).
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct WindowContent {
    pub(crate) folder: Option<String>,
    pub(crate) tabs: Vec<WindowTab>,
    active_id: Option<String>,
    geometry: Option<WindowGeometry>,
}

impl WindowContent {
    /// The tab showing this file, if the window has one.
    fn file_tab(&self, path: &str) -> Option<&WindowTab> {
        self.tabs.iter().find(|t| t.kind == TabKind::File && t.path == path)
    }
}

#[derive(Default)]
pub(crate) struct WindowRegistry(pub(crate) Mutex<HashMap<String, WindowContent>>);

/// The on-disk session (<app_data_dir>/session.json): every window open at the
/// last snapshot, in stable `win_order`. Non-main windows are respawned from
/// this on launch; the main window only takes its frame from here (its tabs
/// restore from the renderer's localStorage session, which is keyed by
/// workspace folder).
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct PersistedSession {
    version: u32,
    windows: Vec<PersistedWindow>,
}

#[derive(Serialize, Deserialize)]
struct PersistedWindow {
    label: String,
    #[serde(flatten)]
    content: WindowContent,
}

/// Flipped true when the app starts quitting (⌘Q, or the exit that follows the
/// last window closing), so the teardown's per-window Destroyed events don't
/// prune those windows from the persisted session — the quit-time window set is
/// exactly what the next launch restores.
#[derive(Default)]
struct Quitting(AtomicBool);

/// Monotonic counter for spawned-window labels (`win-1`, `win-2`, …). Never
/// reused within a process, so labels stay unique among live windows.
#[derive(Default)]
struct WindowSeq(Mutex<u32>);

/// Flipped true once the main window has taken the folder it was launched with
/// (`take_pending_folder`). Until then an external folder open is treated as
/// the cold-start path (handed to the main window via `PendingOpen`);
/// afterwards it routes to a focused/new window. File opens bypass this
/// entirely — they always spawn their own window.
#[derive(Default)]
struct AppReady(AtomicBool);

/// Labels of windows that still owe a `quit_flush_ack` for an in-flight quit.
/// `None` means no quit is in progress. See `begin_quit_flush`.
#[derive(Default)]
struct QuitFlush(Mutex<Option<HashSet<String>>>);

/// Menu id of the custom Quit item that replaces the predefined one (macOS-only).
#[cfg(target_os = "macos")]
const QUIT_MENU_ID: &str = "doklin-quit-flush";
/// Menu id of the custom Close Window item that replaces the predefined ⌘W ones
/// so ⌘W is free for the renderer's close-tab handler (macOS-only). See
/// `build_app_menu`.
#[cfg(target_os = "macos")]
const CLOSE_WINDOW_MENU_ID: &str = "doklin-close-window";
/// The Edit menu's *Add Tag…*: the focused window opens its note's tag menu.
#[cfg(target_os = "macos")]
const ADD_TAG_MENU_ID: &str = "doklin-add-tag";
/// The Edit menu's *Copy as Markdown* (macOS-only): the focused window copies
/// what is selected in its note as markdown source (src/clipboard.ts).
#[cfg(target_os = "macos")]
const COPY_MARKDOWN_MENU_ID: &str = "doklin-copy-markdown";
/// The File menu's *Version History* (macOS-only): the focused window shows
/// its open document's versions, or puts them away (src/HistoryRail.tsx).
#[cfg(target_os = "macos")]
const VERSION_HISTORY_MENU_ID: &str = "doklin-version-history";
/// The File menu's *New Private Library…* (macOS-only): the focused window
/// opens the dialog that makes one in its workspace (src/LibraryDialog.tsx).
#[cfg(target_os = "macos")]
const NEW_LIBRARY_MENU_ID: &str = "doklin-new-library";
/// How long a quit waits for window acks before exiting anyway — the escape
/// hatch if a webview is hung, mid-load, or otherwise never answers.
#[cfg(target_os = "macos")]
const QUIT_FLUSH_TIMEOUT_MS: u64 = 1000;
/// How long the exit then waits for every versioner to capture what the
/// windows just flushed. A capture with nothing
/// to do answers at once; this only bounds the worst case.
const VERSIONS_FLUSH_TIMEOUT_MS: u64 = 2000;

/// Initial content for spawned windows, keyed by window label. Populated by
/// `spawn_window` before the window is built and drained by the renderer via
/// `take_window_init`. Passing content backend-side (rather than through the URL
/// query) keeps it reliable in release builds, where the custom asset protocol
/// can drop query strings. `file` is a fresh external/in-app open (one file);
/// `tabs`/`active_id` carry a session-restored tab list.
#[derive(Clone, Default)]
struct PendingInit {
    folder: Option<String>,
    file: Option<String>,
    tabs: Vec<WindowTab>,
    active_id: Option<String>,
    restored: bool,
}

#[derive(Default)]
struct PendingWindowOpen(Mutex<HashMap<String, PendingInit>>);

/// What a freshly-mounted window should become: whether it's the main window
/// (owns the shared session) and what it was spawned to show — a fresh
/// file/folder open, or (`restored`) a saved tab list from the last session.
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct WindowInit {
    is_main: bool,
    folder: Option<String>,
    file: Option<String>,
    tabs: Vec<WindowTab>,
    active_id: Option<String>,
    restored: bool,
}

/// Where the cross-launch window session lives.
fn session_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("session.json"))
}

fn read_persisted_session(app: &AppHandle) -> PersistedSession {
    session_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

/// Snapshots the window registry to disk. Runs whenever a window's content
/// changes, when a window closes, and at quit — so the file always reflects the
/// windows a relaunch should bring back (a crash restores the last snapshot).
fn persist_session(app: &AppHandle) {
    let Some(path) = session_path(app) else { return };
    let windows = {
        let registry = app.state::<WindowRegistry>();
        let Ok(map) = registry.0.lock() else { return };
        let mut labels: Vec<String> = map.keys().cloned().collect();
        labels.sort_by_key(|l| win_order(l));
        labels
            .into_iter()
            .map(|label| PersistedWindow { content: map[&label].clone(), label })
            .collect::<Vec<_>>()
    };
    let Ok(json) = serde_json::to_string_pretty(&PersistedSession { version: 2, windows }) else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Err(e) = std::fs::write(&path, json) {
        eprintln!("failed to persist session: {}", e);
    }
}

/// Refreshes the registry's frame snapshot for `label` from the live window.
/// Fullscreen and minimized frames are skipped — restoring those transient
/// coordinates would pin the window to a state it shouldn't reopen in. Runs on
/// the main thread (called from the RunEvent loop).
fn capture_window_geometry(app: &AppHandle, label: &str) {
    let Some(win) = app.get_webview_window(label) else { return };
    if win.is_fullscreen().unwrap_or(false) || win.is_minimized().unwrap_or(false) {
        return;
    }
    let Ok(scale) = win.scale_factor() else { return };
    let Ok(pos) = win.outer_position() else { return };
    let Ok(size) = win.inner_size() else { return };
    let pos = pos.to_logical::<f64>(scale);
    let size = size.to_logical::<f64>(scale);
    if size.width <= 0.0 || size.height <= 0.0 {
        return;
    }
    if let Ok(mut map) = app.state::<WindowRegistry>().0.lock() {
        map.entry(label.to_string()).or_default().geometry = Some(WindowGeometry {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
        });
    }
}

/// True when the frame's title bar lands on a connected screen, so a session
/// saved on a since-disconnected display doesn't restore a window off-screen.
fn geometry_visible(app: &AppHandle, g: &WindowGeometry) -> bool {
    let Ok(monitors) = app.available_monitors() else { return false };
    let (px, py) = (g.x + g.width / 2.0, g.y + 12.0);
    monitors.iter().any(|m| {
        let scale = m.scale_factor();
        let pos = m.position().to_logical::<f64>(scale);
        let size = m.size().to_logical::<f64>(scale);
        px >= pos.x && px <= pos.x + size.width && py >= pos.y && py <= pos.y + size.height
    })
}

/// Stable cross-window ordering for ⌘` cycling: the config window ("main")
/// first, then spawned windows ("win-N") in creation order.
fn win_order(label: &str) -> (u8, u32) {
    if label == "main" {
        (0, 0)
    } else if let Some(n) = label.strip_prefix("win-").and_then(|s| s.parse::<u32>().ok()) {
        (1, n)
    } else {
        (2, 0)
    }
}

/// Per-window diagonal offset (logical px) so stacked windows are visibly
/// staggered (like VS Code) — otherwise toggling between instances looks like
/// one window whose content just changed.
const CASCADE_STEP: f64 = 32.0;
/// How many steps before the cascade wraps back, so windows never march off the
/// bottom-right of the screen.
const CASCADE_WRAP: u32 = 8;

/// Where to place spawned window number `n`: anchored on the lowest-ordered live
/// window (the main window when present) and offset diagonally by a bounded,
/// cycling step. Logical screen coordinates. None when no anchor/position is
/// available, in which case the OS default placement is used.
fn cascade_position(app: &AppHandle, n: u32) -> Option<(f64, f64)> {
    let wins = app.webview_windows();
    let anchor = wins.values().min_by_key(|w| win_order(w.label()))?;
    let scale = anchor.scale_factor().ok()?;
    let base = anchor.outer_position().ok()?.to_logical::<f64>(scale);
    let step = CASCADE_STEP * (((n - 1) % CASCADE_WRAP) + 1) as f64;
    Some((base.x + step, base.y + step))
}

/// Finds a live window already showing the requested content. Folder identity
/// wins (a window *is* its workspace); otherwise match a window that has the
/// file open. Stale registry entries (window already closed) are skipped.
fn find_window_for(
    app: &AppHandle,
    folder: &Option<String>,
    file: &Option<String>,
) -> Option<String> {
    let map = app.state::<WindowRegistry>();
    let map = map.0.lock().ok()?;
    if let Some(f) = folder {
        for (label, c) in map.iter() {
            if c.folder.as_deref() == Some(f.as_str()) && app.get_webview_window(label).is_some() {
                return Some(label.clone());
            }
        }
    }
    if let Some(f) = file {
        for (label, c) in map.iter() {
            if c.file_tab(f).is_some() && app.get_webview_window(label).is_some() {
                return Some(label.clone());
            }
        }
    }
    None
}

/// Builds a `win-N` window showing `init`. The init content is stashed for the
/// renderer to drain via `take_window_init` once it mounts (reliable across dev
/// and release builds), and the window registry is pre-seeded with the same
/// content so external opens can route to this window before its renderer has
/// registered. `geometry` (when it maps to a connected screen) fixes the frame;
/// otherwise the window cascades off the lowest-ordered live window. Must run
/// on the main thread.
fn spawn_window(
    app: &AppHandle,
    init: PendingInit,
    geometry: Option<WindowGeometry>,
) -> Option<tauri::WebviewWindow> {
    let n = {
        let seq = app.state::<WindowSeq>();
        let mut g = seq.0.lock().unwrap();
        *g += 1;
        *g
    };
    let label = format!("win-{}", n);

    // A fresh open's file is seeded as a tab under an id of our own — enough
    // for routing to find this window, and a real tab if the app quits before
    // the renderer's first report replaces it.
    let seed = WindowContent {
        folder: init.folder.clone(),
        tabs: if init.tabs.is_empty() {
            init.file
                .iter()
                .map(|path| WindowTab { id: format!("{}-0", label), kind: TabKind::File, path: path.clone() })
                .collect()
        } else {
            init.tabs.clone()
        },
        active_id: init.active_id.clone(),
        geometry,
    };
    if let Ok(mut map) = app.state::<WindowRegistry>().0.lock() {
        map.insert(label.clone(), seed);
    }
    if let Ok(mut map) = app.state::<PendingWindowOpen>().0.lock() {
        map.insert(label.clone(), init);
    }

    let mut builder = tauri::WebviewWindowBuilder::new(
        app,
        &label,
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title("Doklin")
    .inner_size(960.0, 720.0)
    .min_inner_size(480.0, 320.0)
    .on_new_window(windows_go_outside(app));
    match geometry {
        Some(g) if geometry_visible(app, &g) => {
            builder = builder.position(g.x, g.y).inner_size(g.width, g.height);
        }
        _ => {
            if let Some((x, y)) = cascade_position(app, n) {
                builder = builder.position(x, y);
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(16.0, 18.0));
    }
    match builder.build() {
        Ok(win) => Some(win),
        Err(e) => {
            eprintln!("failed to open new window: {}", e);
            // Drop the stashes for the label that never materialized so a dead
            // entry can't linger in the registry (and thus in session.json).
            if let Ok(mut map) = app.state::<WindowRegistry>().0.lock() {
                map.remove(&label);
            }
            if let Ok(mut map) = app.state::<PendingWindowOpen>().0.lock() {
                map.remove(&label);
            }
            None
        }
    }
}

/// Opens a fresh window for an external/in-app file or folder open. Must run on
/// the main thread.
fn spawn_open_window(app: &AppHandle, folder: Option<String>, file: Option<String>) {
    let init = PendingInit {
        folder,
        file,
        tabs: Vec::new(),
        active_id: None,
        restored: false,
    };
    // Bring the new window (and the app) to the foreground. When the spawn
    // is triggered from `doklin open`, Doklin is a background app, so the
    // window would otherwise open behind whatever is focused. set_focus
    // activates the app and makes the window key.
    if let Some(win) = spawn_window(app, init, None) {
        let _ = win.set_focus();
    }
}

/// Focus a window already showing this content, or spawn a new one. A file is
/// only ever *focused* in a window that already has it open — it is never
/// injected as a tab into some other window's workspace. Must run on the main
/// thread (window creation/focus is main-thread only on macOS).
fn route_open(app: &AppHandle, folder: Option<String>, file: Option<String>) {
    if let Some(label) = find_window_for(app, &folder, &file) {
        if let Some(win) = app.get_webview_window(&label) {
            let _ = win.unminimize();
            let _ = win.set_focus();
            return;
        }
    }
    spawn_open_window(app, folder, file);
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct FileSnapshot {
    pub(crate) mtime_ms: u64,
    pub(crate) size: u64,
}

#[derive(Clone, Serialize)]
pub(crate) struct ReadFileResult {
    pub(crate) contents: String,
    pub(crate) snapshot: FileSnapshot,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind")]
pub(crate) enum WriteError {
    #[serde(rename = "io")]
    Io { message: String },
    #[serde(rename = "conflict")]
    Conflict { current: FileSnapshot },
}

/// A watched file changed: written, made, or (`snapshot` null) gone.
#[derive(Clone, Debug, PartialEq, Serialize)]
struct ExternalChangePayload {
    path: String,
    snapshot: Option<FileSnapshot>,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum TreeNode {
    File {
        name: String,
        path: String,
        // True when this markdown row also has an html rendition folded into it
        // (a same-stem .html sibling). Lets the sidebar mark md-only, html-only,
        // and bundled md+html rows with distinct icons. Always false for a
        // standalone html file (it renders as its own html row).
        paired: bool,
        // False for a row the app can't open — only ever produced in
        // "show every file" mode, where the tree lists non-document files so
        // their existence is visible. The sidebar greys those rows out.
        supported: bool,
    },
    Dir {
        name: String,
        path: String,
        children: Vec<TreeNode>,
        // True when the folder holds a boards.json (src/boards.ts): the
        // sidebar opens it as a board.
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        board: bool,
    },
}

const MAX_TREE_DEPTH: usize = 12;
const MAX_TREE_ENTRIES: usize = 5000;

// Caps for workspace search, so a one-character query over a huge folder stays
// bounded in time and payload size.
const MAX_SEARCH_FILES: usize = 2000;
const MAX_MATCHES_PER_FILE: usize = 200;
const MAX_TOTAL_MATCHES: usize = 5000;
const SEARCH_PREVIEW_MAX: usize = 200;

pub(crate) fn is_markdown(path: &Path) -> bool {
    match path.extension().and_then(|e| e.to_str()) {
        Some(ext) => matches!(ext.to_ascii_lowercase().as_str(), "md" | "markdown" | "mdown" | "mkd"),
        None => false,
    }
}

/// The entity meta file for a document path — same naming rule as the
/// frontend's metaFile.ts: the stem (document extension stripped) plus
/// ".meta.jsonl". Extensions are ASCII, so byte slicing is UTF-8 safe.
pub(crate) fn meta_file_of(doc_path: &str) -> String {
    let lower = doc_path.to_ascii_lowercase();
    for ext in [".markdown", ".mdown", ".mkd", ".md", ".html"] {
        if lower.ends_with(ext) {
            return format!("{}.meta.jsonl", &doc_path[..doc_path.len() - ext.len()]);
        }
    }
    format!("{}.meta.jsonl", doc_path)
}

/// True for the file Doklin writes beside a document to store what the
/// editor already shows: the entity meta (`<stem>.meta.jsonl`, comment
/// threads and table widths). It's part of the document, not content of the
/// user's own — so even "show every file" leaves it out.
pub(crate) fn is_app_sidecar(path: &Path) -> bool {
    match path.file_name().and_then(|n| n.to_str()) {
        Some(name) => name.to_ascii_lowercase().ends_with(".meta.jsonl"),
        None => false,
    }
}

/// True for a file a document keeps beside its text: its sidecar, or a
/// note's custom view (`<stem>.view`, docs/views.md). Each goes wherever its
/// document goes and is never a row of its own.
pub(crate) fn is_document_part(path: &Path) -> bool {
    is_app_sidecar(path) || path.file_name().and_then(|n| n.to_str()).is_some_and(doklin_engine::view::is_view)
}

pub(crate) fn is_html(path: &Path) -> bool {
    match path.extension().and_then(|e| e.to_str()) {
        Some(ext) => ext.eq_ignore_ascii_case("html"),
        None => false,
    }
}

/// The names no tree walk or search looks at: the sync scan's own rule, so
/// the sidebar and the engine never disagree about what a folder holds.
pub(crate) use doklin_engine::is_hidden_or_ignored;

/// Recursively walks `dir`, returning a tree of every non-hidden directory and
/// the markdown/html documents inside. An html file whose stem matches a
/// markdown file in the same directory is a *rendition* of that document, not a
/// separate one — it folds into the markdown row (the app discovers it by
/// probing for the sibling path). Directories are kept even when they
/// (currently) contain no documents — the sidebar creates files and folders in
/// place, so an empty folder must stay visible as a creation target. Returns
/// None only when the directory is unreadable or a traversal cap is hit.
/// Mutates `budget` to enforce a global entry cap.
///
/// With `all`, every other file is listed too (marked `supported: false`) so
/// the sidebar can show the real filesystem, greyed out. Hidden/ignored names
/// stay excluded either way — this is "show every file", not "show hidden
/// files", and letting node_modules in would eat the entry budget whole. The
/// app's own per-document sidecars and views are excluded too (see
/// `is_document_part`).
fn walk(dir: &Path, depth: usize, budget: &mut usize, all: bool) -> Option<TreeNode> {
    if depth > MAX_TREE_DEPTH || *budget == 0 {
        return None;
    }

    let entries = std::fs::read_dir(dir).ok()?;
    let mut subdirs: Vec<PathBuf> = Vec::new();
    let mut files: Vec<PathBuf> = Vec::new();
    let mut html_files: Vec<PathBuf> = Vec::new();
    // Non-document files, gathered only in `all` mode.
    let mut others: Vec<PathBuf> = Vec::new();

    let mut board = false;
    for entry in entries.flatten() {
        if *budget == 0 {
            break;
        }
        *budget -= 1;
        let path = entry.path();
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if is_hidden_or_ignored(&name_str) {
            continue;
        }
        let ft = match entry.file_type() {
            Ok(ft) => ft,
            Err(_) => continue,
        };
        if ft.is_file() && boards::is_boards_file(&name_str) {
            board = true;
        }
        if ft.is_dir() {
            subdirs.push(path);
        } else if ft.is_file() && is_markdown(&path) {
            files.push(path);
        } else if ft.is_file() && is_html(&path) {
            html_files.push(path);
        } else if ft.is_file() && all && !is_document_part(&path) {
            others.push(path);
        }
    }

    let md_stems: std::collections::HashSet<std::ffi::OsString> =
        files.iter().filter_map(|p| p.file_stem().map(|s| s.to_os_string())).collect();
    // Stems of every html file in this directory, so a markdown row can report
    // whether a same-stem rendition folded into it (`paired`).
    let html_stems: std::collections::HashSet<std::ffi::OsString> =
        html_files.iter().filter_map(|p| p.file_stem().map(|s| s.to_os_string())).collect();
    for h in html_files {
        let paired = h.file_stem().is_some_and(|s| md_stems.contains(s));
        if !paired {
            files.push(h);
        }
    }

    // Documents and (in `all` mode) everything else sort together, so the
    // greyed rows sit in plain alphabetical order among the openable ones.
    let mut rows: Vec<(PathBuf, bool)> = files.into_iter().map(|f| (f, true)).collect();
    rows.extend(others.into_iter().map(|f| (f, false)));

    subdirs.sort_by(|a, b| a.file_name().cmp(&b.file_name()));
    rows.sort_by(|a, b| a.0.file_name().cmp(&b.0.file_name()));

    let mut children: Vec<TreeNode> = Vec::new();
    for sub in subdirs {
        if let Some(node) = walk(&sub, depth + 1, budget, all) {
            children.push(node);
        }
    }
    for (f, supported) in rows {
        // A markdown file whose stem matches an html file is a bundled pair; a
        // standalone html file (or a markdown file with no rendition) is not.
        let paired = is_markdown(&f) && f.file_stem().is_some_and(|s| html_stems.contains(s));
        children.push(TreeNode::File {
            name: f.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
            path: f.to_string_lossy().to_string(),
            paired,
            supported,
        });
    }

    Some(TreeNode::Dir {
        name: dir.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| dir.to_string_lossy().to_string()),
        path: dir.to_string_lossy().to_string(),
        children,
        board,
    })
}

struct WatcherState {
    // Every watched file with the snapshot last seen for it, None while it is
    // not there: the files of the documents on screen, the ones a document
    // can come to have among them (its sidecar, the other half of a pair).
    files: Vec<(PathBuf, Option<FileSnapshot>)>,
    _debouncer: Debouncer<RecommendedWatcher, FileIdMap>,
}

#[derive(Clone)]
struct WatcherStore(Arc<Mutex<Option<WatcherState>>>);

impl Default for WatcherStore {
    fn default() -> Self {
        Self(Arc::new(Mutex::new(None)))
    }
}

pub(crate) fn stat_snapshot(path: &Path) -> std::io::Result<FileSnapshot> {
    let meta = std::fs::metadata(path)?;
    let size = meta.len();
    let mtime_ms = meta
        .modified()?
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    Ok(FileSnapshot { mtime_ms, size })
}

// Re-stat every watched file and answer the ones whose snapshot moved: one
// written, one that came, one that went. A file replaced by a rename, or gone
// and back within the debounce, is there when it is looked at.
fn changed_files(files: &mut [(PathBuf, Option<FileSnapshot>)]) -> Vec<ExternalChangePayload> {
    let mut changed = Vec::new();
    for (path, last_snapshot) in files.iter_mut() {
        let now = stat_snapshot(path).ok();
        if *last_snapshot != now {
            *last_snapshot = now.clone();
            changed.push(ExternalChangePayload {
                path: path.to_string_lossy().to_string(),
                snapshot: now,
            });
        }
    }
    changed
}

// On any debounced event, emit for each watched file that changed. The store
// — not the closure — is the authority on what is watched, so a stale
// debouncer firing after a re-watch is harmless.
fn handle_debounced_events(store: &Arc<Mutex<Option<WatcherState>>>, app: &AppHandle) {
    let mut guard = match store.lock() {
        Ok(g) => g,
        Err(_) => return,
    };
    let state = match guard.as_mut() {
        Some(s) => s,
        None => return,
    };
    let changed = changed_files(&mut state.files);
    drop(guard);

    for payload in changed {
        let _ = app.emit("file-externally-changed", payload);
    }
}

#[tauri::command]
fn read_file(path: String) -> Result<ReadFileResult, String> {
    let path_buf = PathBuf::from(&path);
    let contents =
        std::fs::read_to_string(&path_buf).map_err(|e| format!("read {}: {}", path, e))?;
    let snapshot = stat_snapshot(&path_buf).map_err(|e| format!("stat {}: {}", path, e))?;
    Ok(ReadFileResult { contents, snapshot })
}

/// Put a workspace file down the way the app does everywhere else: write,
/// re-stat, tell the watcher store the new snapshot so our own write is not
/// reported back as an external change, then ring the edit bus.
///
/// Shared with the versioner's restore, which cannot be two calls from the
/// frontend (a capture, then a write): the cadence could capture between
/// them and the state being left would go unrecorded.
pub(crate) fn write_workspace_file(
    app: &AppHandle,
    path: &Path,
    contents: &str,
) -> Result<FileSnapshot, String> {
    write_workspace_bytes(app, path, contents.as_bytes())
}

/// `write_workspace_file` for content that isn't text: a workspace restore
/// puts back every file a snapshot held, images and all, and those never
/// survive a round trip through `String`.
pub(crate) fn write_workspace_bytes(
    app: &AppHandle,
    path: &Path,
    contents: &[u8],
) -> Result<FileSnapshot, String> {
    std::fs::write(path, contents).map_err(|e| format!("write {}: {}", path.display(), e))?;
    let new_snapshot = stat_snapshot(path).map_err(|e| format!("stat {}: {}", path.display(), e))?;

    if let Some(store) = app.try_state::<WatcherStore>() {
        if let Ok(mut guard) = store.0.lock() {
            if let Some(state) = guard.as_mut() {
                for (watched, last_snapshot) in state.files.iter_mut() {
                    if watched == path {
                        *last_snapshot = Some(new_snapshot.clone());
                    }
                }
            }
        }
    }

    // The edit bus: the cloud engine (if this path is in a connected
    // workspace) and the folder's versioner hear about the write now, not
    // when their watchers settle.
    edits::touched(app, &path.to_string_lossy());
    Ok(new_snapshot)
}

#[tauri::command]
fn write_file(
    app: AppHandle,
    path: String,
    contents: String,
    expected: Option<FileSnapshot>,
) -> Result<FileSnapshot, WriteError> {
    let path_buf = PathBuf::from(&path);

    if let Some(expected) = expected {
        if path_buf.exists() {
            let current = stat_snapshot(&path_buf).map_err(|e| WriteError::Io {
                message: format!("stat {}: {}", path, e),
            })?;
            if current != expected {
                return Err(WriteError::Conflict { current });
            }
        }
    }

    write_workspace_file(&app, &path_buf, &contents).map_err(|message| WriteError::Io { message })
}

/// Watch the files of the documents on screen: every one `paths` names,
/// there or not. The folders they are in are watched, so a file that comes or
/// goes is heard of as surely as one that is written. An empty list stops
/// watching. A folder that can't be watched leaves its files unwatched and is
/// named in the error; the rest are watched all the same.
#[tauri::command]
fn watch_files(
    paths: Vec<String>,
    app: AppHandle,
    store: State<'_, WatcherStore>,
) -> Result<(), String> {
    // Drop the previous watcher OUTSIDE the lock so its worker thread can shut down
    // without contending with the lock our event handler will try to take.
    let previous = store.0.lock().unwrap().take();
    drop(previous);
    if paths.is_empty() {
        return Ok(());
    }

    let store_arc = store.0.clone();
    let app_clone = app.clone();

    let mut debouncer = new_debouncer(
        Duration::from_millis(250),
        None,
        move |result: DebounceEventResult| {
            if result.is_err() {
                return;
            }
            handle_debounced_events(&store_arc, &app_clone);
        },
    )
    .map_err(|e| format!("watcher init: {}", e))?;

    let files: Vec<(PathBuf, Option<FileSnapshot>)> = paths
        .iter()
        .map(|p| {
            let path = PathBuf::from(p);
            let snapshot = stat_snapshot(&path).ok();
            (path, snapshot)
        })
        .collect();
    let mut folders: Vec<&Path> = Vec::new();
    for (path, _) in &files {
        if let Some(folder) = path.parent() {
            if !folders.contains(&folder) {
                folders.push(folder);
            }
        }
    }
    // Every event only says "look again": nothing reads which file it named,
    // so no file ids are cached for the folders (a folder can hold thousands).
    let failed: Vec<String> = folders
        .into_iter()
        .filter_map(|folder| {
            debouncer
                .watcher()
                .watch(folder, RecursiveMode::NonRecursive)
                .err()
                .map(|e| format!("watch {}: {}", folder.display(), e))
        })
        .collect();

    *store.0.lock().unwrap() = Some(WatcherState {
        files,
        _debouncer: debouncer,
    });

    if failed.is_empty() {
        Ok(())
    } else {
        Err(failed.join("; "))
    }
}

/// Creates a new empty file at `path`, refusing to clobber anything that already
/// exists (the sidebar's inline-create flow surfaces the error next to the name
/// input). The parent directory must already exist — creation targets always
/// come from the visible tree.
#[tauri::command]
fn create_file(app: AppHandle, path: String) -> Result<(), String> {
    let path_buf = PathBuf::from(&path);
    let name = path_buf
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| path.clone());
    match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path_buf)
    {
        Ok(_) => {
            edits::touched(&app, &path);
            Ok(())
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            Err(format!("A file or folder named \"{}\" already exists", name))
        }
        Err(e) => Err(format!("create {}: {}", path, e)),
    }
}

/// Creates a new directory at `path`. Same contract as `create_file`: fails if
/// the name is taken, parent must exist.
#[tauri::command]
fn create_dir(app: AppHandle, path: String) -> Result<(), String> {
    let path_buf = PathBuf::from(&path);
    let name = path_buf
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| path.clone());
    match std::fs::create_dir(&path_buf) {
        Ok(()) => {
            edits::touched(&app, &path);
            Ok(())
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            Err(format!("A file or folder named \"{}\" already exists", name))
        }
        Err(e) => Err(format!("create folder {}: {}", path, e)),
    }
}

/// Moves (or renames) a file or folder from `from` to `to` via `fs::rename`.
/// Refuses to clobber an existing destination — except when `from` and `to`
/// resolve to the same entry, which is a case-only rename on macOS's default
/// case-insensitive APFS ("notes.md" → "Notes.md") and must be allowed.
/// Backs the sidebar's inline Rename, its drag-and-drop move, and Cut/Paste.
/// A cut pasted into another workspace can cross volumes, where `rename` fails
/// with EXDEV — that one error falls back to copy + delete.
#[tauri::command]
fn move_path(app: AppHandle, from: String, to: String) -> Result<(), String> {
    let from_buf = PathBuf::from(&from);
    let to_buf = PathBuf::from(&to);
    if !from_buf.exists() {
        return Err(format!("\"{}\" no longer exists", from));
    }
    let same_entry = match (std::fs::canonicalize(&from_buf), std::fs::canonicalize(&to_buf)) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    };
    if to_buf.exists() && !same_entry {
        let name = to_buf
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| to.clone());
        return Err(format!("A file or folder named \"{}\" already exists", name));
    }
    std::fs::rename(&from_buf, &to_buf)
        .or_else(|e| {
            if e.kind() != std::io::ErrorKind::CrossesDevices {
                return Err(e);
            }
            copy_recursive(&from_buf, &to_buf)?;
            if from_buf.is_dir() {
                std::fs::remove_dir_all(&from_buf)
            } else {
                std::fs::remove_file(&from_buf)
            }
        })
        .map_err(|e| format!("move {}: {}", from, e))?;
    // Which file went where, for the engine that holds both ends (a move to
    // another workspace is that one's new file). Then both ends: a move can
    // cross from one connected workspace to another.
    edits::moved(&app, &from, &to);
    edits::touched(&app, &from);
    edits::touched(&app, &to);
    Ok(())
}

/// Recursively copies `from` into `to`. `to` must not exist yet (the caller
/// picked a free name); intermediate failures leave a partial copy behind,
/// which the no-clobber contract surfaces on retry rather than silently merging.
fn copy_recursive(from: &Path, to: &Path) -> std::io::Result<()> {
    if from.is_dir() {
        std::fs::create_dir(to)?;
        for entry in std::fs::read_dir(from)? {
            let entry = entry?;
            // What says a folder is shared stays with that folder: a copy of
            // it is an ordinary folder, shared with nobody. The iPhone's copy
            // leaves it out too (`WorkspaceFiles.copy`): change both.
            if entry.file_name() == doklin_engine::cloud::config::MARKER_DIR {
                continue;
            }
            copy_recursive(&entry.path(), &to.join(entry.file_name()))?;
        }
        Ok(())
    } else {
        std::fs::copy(from, to).map(|_| ())
    }
}

/// Copies a file or folder (recursively) from `from` to `to` — the sidebar's
/// Copy/Paste. Same no-clobber contract as `move_path`, plus a guard against
/// copying a folder into its own subtree (which would recurse forever). Unlike
/// `move_path` this is volume-agnostic, so paste works between any two
/// workspaces.
#[tauri::command]
fn copy_path(app: AppHandle, from: String, to: String) -> Result<(), String> {
    let from_buf = PathBuf::from(&from);
    let to_buf = PathBuf::from(&to);
    if !from_buf.exists() {
        return Err(format!("\"{}\" no longer exists", from));
    }
    let name = |p: &PathBuf, s: &str| {
        p.file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| s.to_string())
    };
    if to_buf.exists() {
        return Err(format!(
            "A file or folder named \"{}\" already exists",
            name(&to_buf, &to)
        ));
    }
    if from_buf.is_dir() && (to == from || to.starts_with(&format!("{}/", from))) {
        return Err(format!(
            "Can't copy \"{}\" into itself",
            name(&from_buf, &from)
        ));
    }
    copy_recursive(&from_buf, &to_buf).map_err(|e| format!("copy {}: {}", from, e))?;
    edits::touched(&app, &to);
    Ok(())
}

/// The app-wide file clipboard behind the sidebar's Cut/Copy/Paste. It lives
/// in the Rust process so every workspace window shares it — copy in one
/// window, paste in another. The sidebar's Cut and Copy never reach the
/// system pasteboard: Finder can't paste them, and text copy/paste is
/// untouched. Paste reads the pasteboard too, for files another app copied
/// (`bring_in::pasteboard`): whichever was copied last is pasted.
#[derive(Default)]
struct FileClipboard(Mutex<ClipboardState>);

#[derive(Default)]
struct ClipboardState {
    payload: Option<ClipboardPayload>,
    /// The pasteboard's change count at the sidebar's last Cut or Copy. Files
    /// on the pasteboard are newer only once it has moved on; with no Cut or
    /// Copy yet, any are.
    stamp: Option<isize>,
}

impl ClipboardState {
    /// What Paste pastes, given the pasteboard's change count and a reading
    /// of the files on it.
    fn to_paste(&self, count: isize, files: impl FnOnce() -> Vec<ClipboardItem>) -> Option<ClipboardPayload> {
        if self.stamp != Some(count) {
            let items = files();
            if !items.is_empty() {
                return Some(ClipboardPayload { items, cut: false, elsewhere: true });
            }
        }
        self.payload.clone()
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct ClipboardItem {
    pub(crate) path: String,
    pub(crate) kind: String, // "file" | "dir"
}

#[derive(Clone, Serialize)]
struct ClipboardPayload {
    items: Vec<ClipboardItem>,
    cut: bool,
    /// Copied by another app (Finder), not by the sidebar: never a cut.
    elsewhere: bool,
}

/// Stores entries on the file clipboard (the sidebar's Cut/Copy) and notifies
/// every window, so Paste enablement and cut-row dimming stay in sync across
/// workspaces.
#[tauri::command]
fn clipboard_set_files(
    app: AppHandle,
    items: Vec<ClipboardItem>,
    cut: bool,
    state: State<'_, FileClipboard>,
) {
    let payload = ClipboardPayload { items, cut, elsewhere: false };
    if let Ok(mut guard) = state.0.lock() {
        guard.payload = Some(payload.clone());
        guard.stamp = Some(bring_in::pasteboard().0);
    }
    let _ = app.emit("file-clipboard-changed", Some(payload));
}

/// What Paste would paste: files another app copied since the sidebar's last
/// Cut or Copy, else what that Cut or Copy parked.
#[tauri::command]
fn clipboard_get_files(state: State<'_, FileClipboard>) -> Option<ClipboardPayload> {
    let guard = state.0.lock().ok()?;
    let (count, paths) = bring_in::pasteboard();
    guard.to_paste(count, || bring_in::entries_at(paths))
}

/// Clears the file clipboard — a cut is consumed by its paste. Notifies all
/// windows so cut-dimmed rows light back up. The stamp stays: files copied
/// elsewhere before that Cut are still older than it.
#[tauri::command]
fn clipboard_clear_files(app: AppHandle, state: State<'_, FileClipboard>) {
    if let Ok(mut guard) = state.0.lock() {
        guard.payload = None;
    }
    let _ = app.emit("file-clipboard-changed", None::<ClipboardPayload>);
}

/// True if anything (file or folder) exists at `path`. The in-app Save As
/// prompt checks this before saving an untitled note, because that write
/// itself is deliberately unconditional (Save As overwrites its target).
#[tauri::command]
fn path_exists(path: String) -> bool {
    Path::new(&path).exists()
}

/// The sidebar tree. `all` (absent = false) switches from documents-only to
/// every file, with non-documents marked unsupported for the greyed rows.
#[tauri::command]
fn list_md_tree(path: String, all: Option<bool>) -> Result<TreeNode, String> {
    let root = PathBuf::from(&path);
    if !root.is_dir() {
        return Err(format!("not a directory: {}", path));
    }
    let mut budget = MAX_TREE_ENTRIES;
    // Always return a Dir node for the root, even when empty, so the UI can
    // show "no markdown files here" rather than an error.
    if let Some(node) = walk(&root, 0, &mut budget, all.unwrap_or(false)) {
        Ok(node)
    } else {
        Ok(TreeNode::Dir {
            name: root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| root.to_string_lossy().to_string()),
            path: root.to_string_lossy().to_string(),
            children: Vec::new(),
            board: false,
        })
    }
}

#[derive(Serialize)]
struct SearchMatchInfo {
    /// 1-based line number of the match within the file.
    line: usize,
    /// 0-based character column of the first match on the line.
    column: usize,
    /// The (trimmed, truncated) line text, for display in the results list.
    preview: String,
}

#[derive(Serialize)]
struct FileMatches {
    path: String,
    name: String,
    /// The document's name — its file name without the extension, as the
    /// tree shows it — holds the query.
    named: bool,
    matches: Vec<SearchMatchInfo>,
    /// When the document was made and last changed, and by whom, as the
    /// engine holds it (`cloud_facts`); None in a folder that doesn't sync.
    facts: Option<tags::DocFacts>,
}

/// Collects the documents under `dir` (depth-first) as the file tree lists
/// them: every markdown file, and each html file with no markdown of its stem
/// beside it (`walk`'s rule), skipping the same hidden/ignored names.
fn collect_documents(dir: &Path, depth: usize, budget: &mut usize, out: &mut Vec<PathBuf>) {
    if depth > MAX_TREE_DEPTH || *budget == 0 {
        return;
    }
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return,
    };
    let mut subdirs: Vec<PathBuf> = Vec::new();
    let mut markdown: Vec<PathBuf> = Vec::new();
    let mut html: Vec<PathBuf> = Vec::new();
    for entry in entries.flatten() {
        if *budget == 0 {
            break;
        }
        *budget -= 1;
        let path = entry.path();
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if is_hidden_or_ignored(&name_str) {
            continue;
        }
        let ft = match entry.file_type() {
            Ok(ft) => ft,
            Err(_) => continue,
        };
        if ft.is_dir() {
            subdirs.push(path);
        } else if ft.is_file() && is_markdown(&path) {
            markdown.push(path);
        } else if ft.is_file() && is_html(&path) {
            html.push(path);
        }
    }
    let md_stems: std::collections::HashSet<std::ffi::OsString> =
        markdown.iter().filter_map(|p| p.file_stem().map(|s| s.to_os_string())).collect();
    out.extend(markdown);
    out.extend(html.into_iter().filter(|h| h.file_stem().is_none_or(|s| !md_stems.contains(s))));
    subdirs.sort();
    for sub in subdirs {
        collect_documents(&sub, depth + 1, budget, out);
    }
}

/// The lines of a markdown file holding `needle` (already lower-cased unless
/// `case_sensitive`), then the comment bodies that do, counted into `total`
/// and stopping at the MAX_* caps.
fn lines_matching(
    file: &Path,
    needle: &str,
    case_sensitive: bool,
    total: &mut usize,
) -> Vec<SearchMatchInfo> {
    let mut matches: Vec<SearchMatchInfo> = Vec::new();
    let contents = match std::fs::read_to_string(file) {
        Ok(c) => c,
        Err(_) => return matches, // skip binary/unreadable files
    };
    for (i, line) in contents.lines().enumerate() {
        let hay = if case_sensitive {
            line.to_string()
        } else {
            line.to_lowercase()
        };
        if let Some(byte_idx) = hay.find(needle) {
            let column = hay[..byte_idx].chars().count();
            let preview: String = line.trim().chars().take(SEARCH_PREVIEW_MAX).collect();
            matches.push(SearchMatchInfo {
                line: i + 1,
                column,
                preview,
            });
            *total += 1;
            if matches.len() >= MAX_MATCHES_PER_FILE || *total >= MAX_TOTAL_MATCHES {
                return matches;
            }
        }
    }
    // Markdown comment-thread bodies live in the entity meta file, not in
    // the markdown itself (the file keeps only `{>>#id<<}` markers — see
    // the frontend's metaFile.ts). Search them too, attributing each hit
    // to the thread's marker line so a result click lands on the anchor.
    let meta_path = meta_file_of(&file.to_string_lossy());
    let Ok(meta_raw) = std::fs::read_to_string(&meta_path) else {
        return matches;
    };
    for mline in meta_raw.lines() {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(mline) else {
            continue;
        };
        if v.get("t").and_then(|t| t.as_str()) != Some("mthread") {
            continue;
        }
        let Some(id) = v.get("id").and_then(|i| i.as_str()) else {
            continue;
        };
        let Some(comments) = v.get("comments").and_then(|c| c.as_array()) else {
            continue;
        };
        for c in comments {
            let Some(body) = c.get("body").and_then(|b| b.as_str()) else {
                continue;
            };
            let hay = if case_sensitive {
                body.to_string()
            } else {
                body.to_lowercase()
            };
            if !hay.contains(needle) {
                continue;
            }
            let marker = format!("{{>>#{}", id);
            let (line_no, column) = contents
                .lines()
                .enumerate()
                .find_map(|(i, l)| l.find(&marker).map(|c| (i + 1, l[..c].chars().count())))
                .unwrap_or((1, 0));
            let preview: String = body.trim().chars().take(SEARCH_PREVIEW_MAX).collect();
            matches.push(SearchMatchInfo {
                line: line_no,
                column,
                preview,
            });
            *total += 1;
            if matches.len() >= MAX_MATCHES_PER_FILE || *total >= MAX_TOTAL_MATCHES {
                return matches;
            }
        }
    }
    matches
}

/// Finds the documents under `root` whose name holds `query` or whose text
/// does: per-file matches with 1-based line numbers and a preview of each
/// matching line. Markdown is read for its text; an html page is found by
/// its name. Documents named for the query come first. Case-insensitive
/// unless `case_sensitive`. Results are bounded by the MAX_* caps so a broad
/// query stays responsive.
///
/// `tags` narrows it to the notes that have every one (`matches_tags`,
/// engine/src/cloud/tags.rs), and an automatic tag's to the documents whose
/// facts hold it — an html page's too, which has no other tags. With tags
/// and no query, those notes are the results, with no lines. Each result
/// says its document's facts, which the engine holds for a folder that
/// syncs (`cloud_facts`).
#[tauri::command]
async fn search_workspace(
    app: AppHandle,
    root: String,
    query: String,
    case_sensitive: bool,
    tags: Vec<tags::TagFilter>,
) -> Result<Vec<FileMatches>, String> {
    let facts = match engine::try_core(&app) {
        Some(core) => doklin_engine::cloud::cloud_facts(&core, root.clone()).await?,
        None => Default::default(),
    };
    tauri::async_runtime::spawn_blocking(move || search_documents(root, query, case_sensitive, tags, &facts))
        .await
        .map_err(|e| e.to_string())?
}

/// `search_workspace` over the folder, with each document's facts by its
/// workspace-relative path.
fn search_documents(
    root: String,
    query: String,
    case_sensitive: bool,
    tags: Vec<tags::TagFilter>,
    facts: &std::collections::BTreeMap<String, tags::DocFacts>,
) -> Result<Vec<FileMatches>, String> {
    let root_path = PathBuf::from(&root);
    if !root_path.is_dir() {
        return Err(format!("not a directory: {}", root));
    }
    let needle_raw = query.trim();
    if needle_raw.is_empty() && tags.is_empty() {
        return Ok(Vec::new());
    }
    let needle = if case_sensitive {
        needle_raw.to_string()
    } else {
        needle_raw.to_lowercase()
    };
    let is_named = |file: &Path| {
        !needle.is_empty() && file.file_stem().is_some_and(|stem| {
            let stem = stem.to_string_lossy();
            if case_sensitive {
                stem.contains(&needle)
            } else {
                stem.to_lowercase().contains(&needle)
            }
        })
    };

    let mut files: Vec<PathBuf> = Vec::new();
    let mut budget = MAX_TREE_ENTRIES;
    collect_documents(&root_path, 0, &mut budget, &mut files);
    files.sort();
    let facts_of = |f: &Path| {
        f.strip_prefix(&root_path).ok().and_then(|rel| facts.get(&rel.to_string_lossy().replace('\\', "/")))
    };
    // Only a markdown note has a frontmatter block, and so tags: an html
    // page has the automatic ones alone. A filter of a person reads whom a
    // line names from the note's sidecar.
    if !tags.is_empty() {
        let people = tags.iter().any(|f| f.person.is_some());
        files.retain(|f| {
            let text = if is_markdown(f) {
                match std::fs::read_to_string(f) {
                    Ok(text) => text,
                    Err(_) => return false,
                }
            } else {
                String::new()
            };
            let records = if people && is_markdown(f) {
                std::fs::read_to_string(meta_file_of(&f.to_string_lossy()))
                    .map(|raw| doklin_engine::sidecar::people_of(&raw))
                    .unwrap_or_default()
            } else {
                Vec::new()
            };
            tags::matches_tags(&text, &tags, &records, facts_of(f))
        });
    }
    let mut docs: Vec<(PathBuf, bool)> = files
        .into_iter()
        .map(|f| {
            let named = is_named(&f);
            (f, named)
        })
        .collect();
    // Whoever typed a name is after that document: named ones first, each
    // run in path order (the sort is stable).
    docs.sort_by_key(|(_, named)| !named);
    docs.truncate(MAX_SEARCH_FILES);

    let mut results: Vec<FileMatches> = Vec::new();
    let mut total = 0usize;
    for (file, named) in docs {
        // Named documents come first, so past the cap nothing more is found.
        if total >= MAX_TOTAL_MATCHES && !named {
            break;
        }
        let matches = if !needle.is_empty() && is_markdown(&file) && total < MAX_TOTAL_MATCHES {
            lines_matching(&file, &needle, case_sensitive, &mut total)
        } else {
            Vec::new()
        };
        if named || !matches.is_empty() || needle.is_empty() {
            results.push(FileMatches {
                path: file.to_string_lossy().to_string(),
                name: file
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_default(),
                named,
                matches,
                facts: facts_of(&file).cloned(),
            });
        }
    }
    Ok(results)
}

/// The main window, starting up, takes the folder a cold start was asked to
/// open (if any). That ends the cold start: from here an external folder open
/// routes to a window instead of waiting here for one. Both this and
/// `external_open::handle_external_open` run on the main thread, so no open
/// can fall between the take and the flag.
#[tauri::command]
fn take_pending_folder(state: State<'_, PendingOpen>, ready: State<'_, AppReady>) -> Option<String> {
    let folder = state.folder.lock().ok().and_then(|mut g| g.take());
    ready.0.store(true, Ordering::SeqCst);
    folder
}

/// The renderer reports what this window currently shows (its workspace folder,
/// its tabs, and which is active) so external opens can focus the right window
/// instead of duplicating it, and so the persisted session tracks what a
/// relaunch should restore — untitled notes included: their text is in their
/// buffers, and this is what says a tab was showing one. A window first
/// reports once it has restored its tabs; until then its entry is the seed it
/// was spawned with. Geometry is tracked separately (window events), so only
/// the content fields are replaced here.
#[tauri::command]
fn register_window_content(
    app: AppHandle,
    window: tauri::Window,
    folder: Option<String>,
    tabs: Vec<WindowTab>,
    active_id: Option<String>,
    registry: State<'_, WindowRegistry>,
) {
    if let Ok(mut map) = registry.0.lock() {
        let entry = map.entry(window.label().to_string()).or_default();
        entry.folder = folder;
        entry.tabs = tabs;
        entry.active_id = active_id;
    }
    persist_session(&app);
    // Which folders are open is the versioner's cue to start or stop; the
    // registry above is the only place that knows.
    engine::reconcile_versions(&app);
    // And a focused window that now shows another folder moves its focus.
    if window.is_focused().unwrap_or(false) {
        cloud::window_focus(&app, window.label(), true);
    }
}

/// Tells a freshly-mounted window what it is and what to open. The label is the
/// authority for window identity (read backend-side, never inferred in JS): only
/// "main" owns the shared session; every other label is a spawned window that
/// initializes from the content stashed for it by `spawn_window` — a fresh
/// file/folder open, or a restored tab list from the previous session.
#[tauri::command]
fn take_window_init(window: tauri::Window, pending: State<'_, PendingWindowOpen>) -> WindowInit {
    let label = window.label();
    let is_main = label == "main";
    let init = pending
        .0
        .lock()
        .ok()
        .and_then(|mut m| m.remove(label))
        .unwrap_or_default();
    WindowInit {
        is_main,
        folder: init.folder,
        file: init.file,
        tabs: init.tabs,
        active_id: init.active_id,
        restored: init.restored,
    }
}

/// Open a file/folder in a new window (focusing an existing window that already
/// shows it). Invoked by the in-app "open in new window" shortcuts. Dispatches
/// to the main thread because window creation is main-thread only on macOS.
#[tauri::command]
fn open_in_window(app: AppHandle, folder: Option<String>, file: Option<String>) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || route_open(&handle, folder, file));
}

/// Cycle focus to the next (or previous, with `backward`) app window — the
/// backing for ⌘` (Safari-style window switching). Windows are visited in a
/// stable order (main, then win-N). Main-thread only on macOS.
#[tauri::command]
fn focus_next_window(window: tauri::Window, app: AppHandle, backward: bool) {
    let current = window.label().to_string();
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let mut labels: Vec<String> = handle.webview_windows().into_keys().collect();
        if labels.len() < 2 {
            return;
        }
        labels.sort_by_key(|l| win_order(l));
        let idx = labels.iter().position(|l| l == &current).unwrap_or(0);
        let n = labels.len();
        let next = if backward { (idx + n - 1) % n } else { (idx + 1) % n };
        if let Some(win) = handle.get_webview_window(&labels[next]) {
            let _ = win.unminimize();
            let _ = win.set_focus();
        }
    });
}

/// macOS-only: a menu item that is the front window's to answer. Every
/// window hears `event`; the one it names acts (`chosenHere`,
/// src/mac/backend.ts).
#[cfg(target_os = "macos")]
fn tell_front(app: &AppHandle, event: &str) {
    let front = app.webview_windows().into_values().find(|w| w.is_focused().unwrap_or(false));
    if let Some(win) = front {
        let _ = app.emit(event, win.label().to_string());
    }
}

/// macOS-only: the default app menu, but with the predefined Quit item swapped
/// for a custom one (same title, same ⌘Q accelerator). The predefined item
/// invokes `NSApp terminate:` directly, which tears the process down without
/// firing any window CloseRequested events — so a ⌘Q within the renderer's
/// autosave debounce would lose the last keystrokes. The custom item instead
/// surfaces as a menu event handled by `begin_quit_flush`.
///
/// Known gap: Dock-icon → Quit (and logout/shutdown) still go straight through
/// `terminate:` and can't be intercepted here.
#[cfg(target_os = "macos")]
fn build_app_menu<R: tauri::Runtime>(handle: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let menu = Menu::default(handle)?;
    // The app submenu is the menu's first entry; its last item is the
    // predefined Quit (see tauri's Menu::default).
    if let Some(app_submenu) = menu.items()?.first().and_then(|i| i.as_submenu().cloned()) {
        if let Some(quit) = app_submenu.items()?.last() {
            app_submenu.remove(quit)?;
        }
        app_submenu.append(&MenuItem::with_id(
            handle,
            QUIT_MENU_ID,
            format!("Quit {}", handle.package_info().name),
            true,
            Some("CmdOrCtrl+Q"),
        )?)?;
        // After About and its separator: the `doklin` command (cli_install.rs).
        app_submenu.insert(
            &MenuItem::with_id(handle, cli_install::MENU_ID, "Install Command Line Tool", true, None::<&str>)?,
            2,
        )?;
        app_submenu.insert(&PredefinedMenuItem::separator(handle)?, 3)?;
    }

    // Free ⌘W for the renderer's close-tab handler (src/App.tsx). The default
    // menu binds ⌘W to predefined "Close Window" items — on macOS there's one
    // under both File and Window — and native menu key equivalents are dispatched
    // before the key ever reaches the web view, so they'd shadow ⌘W-closes-tab.
    // Drop those and add a single ⌘⇧W "Close Window" (the Chrome / VS Code
    // convention), routed through CLOSE_WINDOW_MENU_ID so the window still closes
    // via the normal CloseRequested path and its autosave flushes.
    let mut added_close = false;
    for kind in menu.items()? {
        let Some(submenu) = kind.as_submenu() else { continue };
        for item in submenu.items()? {
            let Some(predefined) = item.as_predefined_menuitem() else { continue };
            if predefined.text().ok().as_deref() != Some("Close Window") {
                continue;
            }
            submenu.remove(predefined)?;
            if !added_close {
                submenu.append(&MenuItem::with_id(
                    handle,
                    CLOSE_WINDOW_MENU_ID,
                    "Close Window",
                    true,
                    Some("CmdOrCtrl+Shift+W"),
                )?)?;
                added_close = true;
            }
        }
    }

    // File → New Private Library…, first: the window hears the menu event
    // (`onNewLibrary`) and says why when its workspace cannot have one. Then
    // Version History. Its key is the menu's, as Copy as Markdown's is below,
    // and has a ⇧ because ⌥⌘H is the app menu's Hide Others.
    for kind in menu.items()? {
        let Some(submenu) = kind.as_submenu() else { continue };
        if submenu.text().ok().as_deref() != Some("File") {
            continue;
        }
        submenu.insert(
            &MenuItem::with_id(handle, NEW_LIBRARY_MENU_ID, "New Private Library…", true, None::<&str>)?,
            0,
        )?;
        submenu.insert(&PredefinedMenuItem::separator(handle)?, 1)?;
        submenu.insert(
            &MenuItem::with_id(
                handle,
                VERSION_HISTORY_MENU_ID,
                "Version History",
                true,
                Some("CmdOrCtrl+Alt+Shift+H"),
            )?,
            2,
        )?;
        submenu.insert(&PredefinedMenuItem::separator(handle)?, 3)?;
        break;
    }

    // Edit → Copy as Markdown under Copy, and Add Tag… after what the default
    // menu has there. ⇧⌘C is the menu's, so the web view never sees the key:
    // the window hears the menu event instead (`onCopyAsMarkdown`).
    for kind in menu.items()? {
        let Some(submenu) = kind.as_submenu() else { continue };
        if submenu.text().ok().as_deref() != Some("Edit") {
            continue;
        }
        let copy_markdown = MenuItem::with_id(
            handle,
            COPY_MARKDOWN_MENU_ID,
            "Copy as Markdown",
            true,
            Some("CmdOrCtrl+Shift+C"),
        )?;
        // A predefined item's text may carry its `&`.
        let copy_at = submenu.items()?.iter().position(|item| {
            item.as_predefined_menuitem()
                .and_then(|predefined| predefined.text().ok())
                .map(|text| text.replace('&', ""))
                .as_deref()
                == Some("Copy")
        });
        match copy_at {
            Some(at) => submenu.insert(&copy_markdown, at + 1)?,
            None => submenu.append(&copy_markdown)?,
        }
        submenu.append(&PredefinedMenuItem::separator(handle)?)?;
        submenu.append(&MenuItem::with_id(handle, ADD_TAG_MENU_ID, "Add Tag…", true, None::<&str>)?)?;
        break;
    }

    Ok(menu)
}

/// Quit, but let every window persist first: broadcast `quit-flush-requested`,
/// which each renderer answers with `quit_flush_ack` once its pending autosave
/// is on disk, then exit when all acks are in. A parallel timeout thread exits
/// regardless, so a wedged window can only delay quit, never block it. Runs on
/// the main thread (menu event), so it must not wait in place — the acks arrive
/// over IPC that is itself pumped by the main run loop.
#[cfg(target_os = "macos")]
fn begin_quit_flush(app: &AppHandle) {
    let windows: Vec<String> = app.webview_windows().into_keys().collect();
    {
        let state = app.state::<QuitFlush>();
        let mut pending = state.0.lock().unwrap();
        if pending.is_some() {
            return; // a quit is already in flight; let it finish
        }
        *pending = Some(windows.iter().cloned().collect());
    }
    if windows.is_empty() {
        app.exit(0);
        return;
    }
    let _ = app.emit("quit-flush-requested", ());
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(QUIT_FLUSH_TIMEOUT_MS));
        handle.exit(0);
    });
}

/// A renderer finished flushing its pending autosave ahead of quit. Once every
/// window in the pending set has acked, exit for real (usually well before
/// `begin_quit_flush`'s timeout). An ack with no quit in flight is a no-op.
#[tauri::command]
fn quit_flush_ack(window: tauri::Window, app: AppHandle, state: State<'_, QuitFlush>) {
    let all_acked = {
        let mut pending = state.0.lock().unwrap();
        match pending.as_mut() {
            Some(set) => {
                set.remove(window.label());
                set.is_empty()
            }
            None => false,
        }
    };
    if all_acked {
        app.exit(0);
    }
}

/// macOS-only: moves `path` to the system Trash via `NSFileManager` and returns
/// the resulting location inside the Trash. The renderer keeps that location so
/// `restore_trashed` can move the file straight back out of the Trash on undo —
/// a true restore that leaves no stale copy behind. NSFileManager (rather than
/// the Finder/AppleScript route) is what hands back the resulting Trash URL.
#[cfg(target_os = "macos")]
pub(crate) fn trash_path_impl(path: &str) -> Result<String, String> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};

    let ns_path = NSString::from_str(path);
    let url = NSURL::fileURLWithPath(&ns_path);
    let mut resulting = None;
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, Some(&mut resulting))
        .map_err(|e| format!("trash {}: {}", path, e))?;

    resulting
        .and_then(|u| u.path())
        .map(|s| s.to_string())
        .ok_or_else(|| format!("trash {}: no resulting trash path", path))
}

#[cfg(target_os = "macos")]
#[tauri::command]
fn trash_file(app: AppHandle, path: String, store: State<'_, WatcherStore>) -> Result<String, String> {
    let path_buf = PathBuf::from(&path);
    // Stop watching first so the impending removal doesn't surface as an
    // external-change conflict for the file we're deleting. Matching either
    // half of a watched pair drops the whole watcher — by the time a watched
    // document is trashed its tabs are already closed, so nothing re-arms it.
    if let Ok(mut guard) = store.0.lock() {
        if guard
            .as_ref()
            .map(|s| s.files.iter().any(|(p, _)| *p == path_buf))
            .unwrap_or(false)
        {
            *guard = None;
        }
    }

    let trashed = trash_path_impl(&path)?;
    edits::touched(&app, &path);
    Ok(trashed)
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn trash_file(_app: AppHandle, _path: String, _store: State<'_, WatcherStore>) -> Result<String, String> {
    // macOS-only: see the macOS implementation above for a cross-platform port.
    Err("trash_file is only supported on macOS".to_string())
}

/// Restores a trashed file by moving it from its Trash location (returned by
/// `trash_file`) back to its original path. `rename` itself is portable, but the
/// Trash path it operates on is produced by the macOS-only `trash_file`.
#[tauri::command]
fn restore_trashed(app: AppHandle, trash_path: String, original_path: String) -> Result<(), String> {
    std::fs::rename(&trash_path, &original_path)
        .map_err(|e| format!("restore {} -> {}: {}", trash_path, original_path, e))?;
    edits::touched(&app, &original_path);
    Ok(())
}

/// macOS-only: reveals `path` in Finder via `open -R`. The non-macOS arm just
/// errors; a cross-platform port would shell out to the host file manager.
#[tauri::command]
fn reveal_in_finder(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .args(["-R", &path])
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("reveal {}: {}", path, e))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        Err("reveal_in_finder is only supported on macOS".to_string())
    }
}

/// This Mac's user-facing name (System Settings → General → About), the
/// hostname as a fallback: the author stamped on comments written here. The
/// same name the cloud engine attributes revisions and presence to.
#[tauri::command]
fn device_name() -> String {
    doklin_engine::cloud::device_display_name()
}

/// What a window does when a page in it asks for another (`target="_blank"`,
/// `window.open`): an HTML file of the Drive, whose page may (docs/drive.md,
/// *The viewer*). The app opens no window of the web: the address goes where
/// a link in a note goes (`open_external`), and nothing opens here.
fn windows_go_outside(
    app: &AppHandle,
) -> impl Fn(tauri::Url, tauri::webview::NewWindowFeatures) -> tauri::webview::NewWindowResponse<tauri::Wry>
       + Send
       + 'static {
    let app = app.clone();
    move |url, _| {
        if let Err(e) = open_external(app.clone(), url.to_string()) {
            eprintln!("a page's new window: {e}");
        }
        tauri::webview::NewWindowResponse::Deny
    }
}

/// Opens a URL with the system handler: http(s) in the default browser (links
/// followed inside a note, the releases page) and mailto: in the mail client. Every
/// other scheme is refused — `open` would happily launch a local app for a
/// custom scheme, and nothing in the app has a reason to ask for that.
/// macOS-only, like `reveal_in_finder`; a cross-platform port would use
/// xdg-open / `start`.
#[tauri::command]
fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    // A link to a page opens here, in its workspace's window, not in a
    // browser that would only hand it back.
    if links::is_page_link(&url) {
        links::follow(&app, url);
        return Ok(());
    }
    let scheme_ok = ["https://", "http://", "mailto:"].iter().any(|prefix| {
        url.len() > prefix.len()
            // get(): a url starting with a multi-byte char must not panic the slice
            && url.get(..prefix.len()).is_some_and(|head| head.eq_ignore_ascii_case(prefix))
    });
    if !scheme_ok {
        return Err(format!("refusing to open url: {}", url));
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&url)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("open {}: {}", url, e))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("open_external is only supported on macOS".to_string())
    }
}

/// Paste where the selection of the calling window's page is: the paste ⌘V
/// makes, for a Paste chosen from one of the app's own menus. A page cannot
/// press ⌘V, and one that reads the clipboard itself (`navigator.clipboard`)
/// has the web view ask the person about anything another app copied.
///
/// macOS-only: `paste:` is the action Edit > Paste sends, which a WKWebView
/// takes as every AppKit view that edits text does. It asks nothing, and the
/// page gets the paste it gets from ⌘V, with all the clipboard holds.
#[tauri::command]
fn paste_at_selection(window: tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use objc2::runtime::AnyObject;

        window
            .with_webview(|webview| {
                // SAFETY: `inner` is this window's WKWebView, alive while the
                // closure runs, and `with_webview` runs it on the main
                // thread. `paste:` takes its sender, which may be nil.
                unsafe {
                    let view: &AnyObject = &*webview.inner().cast();
                    let _: () = objc2::msg_send![view, paste: None::<&AnyObject>];
                }
            })
            .map_err(|e| format!("The window couldn't be asked to paste: {}.", e))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        Err("Pasting from a menu is only supported on macOS.".to_string())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let initial_paths = external_open::argv_paths(&std::env::args().collect::<Vec<_>>());

    let mut builder = tauri::Builder::default();

    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(
            |app, argv, _cwd| {
                // A second launch (`doklin open`) hands its paths over. On the
                // main thread: placing them may create or focus windows.
                let paths = external_open::argv_paths(&argv);
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || {
                    external_open::handle_external_open(&handle, paths);
                });
            },
        ));
        // In-app updater: checks the GitHub `latest.json` manifest, downloads the
        // signed .app.tar.gz, verifies it against the pubkey in tauri.conf.json,
        // swaps the bundle and relaunches (process plugin). See `updater` in
        // src/mac/backend.ts.
        builder = builder
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_process::init());
    }

    // macOS-only: custom Quit item (see build_app_menu) so ⌘Q flushes pending
    // autosaves instead of terminating mid-debounce.
    #[cfg(target_os = "macos")]
    {
        builder = builder.menu(build_app_menu).on_menu_event(|app, event| {
            if event.id() == QUIT_MENU_ID {
                begin_quit_flush(app);
            } else if event.id() == cli_install::MENU_ID {
                cli_install::install(app);
            } else if event.id() == CLOSE_WINDOW_MENU_ID {
                // ⌘⇧W: close the focused window via the normal CloseRequested
                // path (the renderer flushes its autosave, then destroys it).
                if let Some(win) = app
                    .webview_windows()
                    .into_values()
                    .find(|w| w.is_focused().unwrap_or(false))
                {
                    let _ = win.close();
                }
            } else if event.id() == ADD_TAG_MENU_ID {
                tell_front(app, "menu-add-tag");
            } else if event.id() == NEW_LIBRARY_MENU_ID {
                tell_front(app, "menu-new-library");
            } else if event.id() == VERSION_HISTORY_MENU_ID {
                tell_front(app, "menu-version-history");
            } else if event.id() == COPY_MARKDOWN_MENU_ID {
                tell_front(app, "menu-copy-markdown");
            }
        });
    }

    let app = builder
        .plugin(tauri_plugin_dialog::init())
        // An HTML file's page in the Drive's viewer, from the engine's cache.
        .register_asynchronous_uri_scheme_protocol(cloud::DRIVE_PAGE_SCHEME, cloud::drive_page)
        .manage(QuitFlush::default())
        .manage(PendingOpen::default())
        .manage(external_open::PendingShows::default())
        .manage(WatcherStore::default())
        .manage(WindowRegistry::default())
        .manage(WindowSeq::default())
        .manage(AppReady::default())
        .manage(PendingWindowOpen::default())
        .manage(Quitting::default())
        .manage(FileClipboard::default())
        .invoke_handler(tauri::generate_handler![
            read_file,
            write_file,
            boards::board_read,
            boards::board_write,
            boards::board_folders,
            boards::board_cards,
            watch_files,
            list_md_tree,
            create_file,
            create_dir,
            move_path,
            copy_path,
            clipboard_set_files,
            clipboard_get_files,
            clipboard_clear_files,
            bring_in::file_entries,
            bring_in::bring_folder,
            path_exists,
            search_workspace,
            take_pending_folder,
            external_open::take_window_shows,
            register_window_content,
            take_window_init,
            open_in_window,
            focus_next_window,
            untitled::untitled_dir,
            untitled::discard_untitled,
            untitled::orphaned_untitled,
            trash_file,
            restore_trashed,
            reveal_in_finder,
            open_external,
            paste_at_selection,
            device_name,
            quit_flush_ack,
            cloud::cloud_status,
            cloud::cloud_mint_token,
            cloud::cloud_parse_invite,
            cloud::cloud_redeem,
            cloud::cloud_probe,
            cloud::cloud_marker,
            cloud::cloud_held,
            cloud::cloud_device_code,
            cloud::cloud_invite,
            cloud::cloud_people,
            cloud::cloud_recover,
            cloud::cloud_removed,
            cloud::cloud_set_role,
            cloud::cloud_revoke_person,
            cloud::cloud_revoke_device,
            cloud::cloud_withdraw_invite,
            cloud::cloud_agents,
            cloud::cloud_agent_add,
            cloud::cloud_agent_code,
            cloud::cloud_agent_update,
            cloud::cloud_agent_remove,
            cloud::cloud_agent_revoke_machine,
            cloud::cloud_webhook,
            cloud::cloud_webhook_added,
            cloud::cloud_agent_login,
            cloud::cloud_agent_tag,
            cloud::cloud_agent_tags,
            cloud::cloud_integrations,
            cloud::cloud_integration_key,
            cloud::cloud_integration_sign_in,
            cloud::cloud_integration_folders,
            cloud::cloud_integration_change,
            cloud::cloud_integration_webhook,
            cloud::cloud_integration_catch_up,
            cloud::cloud_integration_remove,
            cloud::cloud_worker_status,
            cloud::cloud_worker_connect,
            cloud::cloud_usage,
            cloud::cloud_worker_update,
            cloud::cloud_connect,
            cloud::cloud_join,
            cloud::cloud_resume,
            cloud::cloud_disconnect,
            cloud::cloud_sync_now,
            cloud::cloud_pause,
            cloud::cloud_confirm_deletes,
            cloud::cloud_confirm_adds,
            cloud::cloud_lift_wait,
            cloud::cloud_set_plan,
            cloud::cloud_set_workspace_push,
            cloud::cloud_set_activity,
            cloud::cloud_take_over,
            cloud::cloud_link,
            cloud::cloud_follow_link,
            cloud::cloud_await_link,
            cloud::cloud_recent,
            cloud::cloud_facts_of,
            cloud::cloud_directory,
            cloud::cloud_documents,
            cloud::cloud_linkers,
            cloud::cloud_links_moved,
            cloud::cloud_notifications,
            cloud::cloud_notifications_held,
            cloud::cloud_notifications_read,
            cloud::cloud_drive_state,
            cloud::cloud_drive_places,
            cloud::cloud_drive_folders,
            cloud::cloud_drive_list,
            cloud::cloud_drive_deleted,
            cloud::cloud_drive_file,
            cloud::cloud_drive_versions,
            cloud::cloud_drive_folder_new,
            cloud::cloud_drive_folder_change,
            cloud::cloud_drive_folder_delete,
            cloud::cloud_drive_folder_restore,
            cloud::cloud_drive_folder_move,
            cloud::cloud_drive_file_change,
            cloud::cloud_drive_tags,
            cloud::cloud_drive_search,
            cloud::cloud_drive_rename_tag,
            cloud::cloud_drive_file_delete,
            cloud::cloud_drive_file_restore,
            cloud::cloud_drive_file_move,
            cloud::cloud_drive_make_current,
            cloud::cloud_drive_seen,
            cloud::cloud_drive_link_new,
            cloud::cloud_drive_link_revoke,
            cloud::cloud_drive_comments,
            cloud::cloud_drive_comment,
            cloud::cloud_drive_resolve,
            cloud::cloud_drive_remove_thread,
            cloud::cloud_drive_copy_link,
            cloud::cloud_drive_links_words,
            cloud::cloud_drive_storage,
            cloud::cloud_drive_set_limits,
            cloud::cloud_drive_share,
            cloud::cloud_drive_share_member,
            cloud::cloud_drive_share_rename,
            cloud::cloud_drive_share_place,
            cloud::cloud_drive_share_delete,
            cloud::cloud_drive_share_restore,
            cloud::cloud_drive_upload,
            cloud::cloud_drive_uploads,
            cloud::cloud_drive_upload_pause,
            cloud::cloud_drive_upload_cancel,
            cloud::cloud_drive_upload_answer,
            cloud::cloud_drive_open,
            cloud::cloud_drive_preview,
            cloud::cloud_drive_save,
            cloud::cloud_drive_cache,
            cloud::cloud_drive_cache_clear,
            cloud::cloud_drive_read,
            cloud::cloud_drive_open_in_app,
            cloud::cloud_drive_upload_picture,
            cloud::cloud_drive_hold,
            cloud::cloud_banners,
            cloud::cloud_set_banners,
            cloud::cloud_publish,
            cloud::cloud_unpublish,
            cloud::cloud_set_root,
            cloud::cloud_set_tag,
            cloud::cloud_remove_tag,
            cloud::cloud_layout_moved,
            cloud::cloud_share,
            cloud::cloud_share_member,
            cloud::cloud_share_delete,
            cloud::cloud_share_restore,
            cloud::cloud_library_new,
            cloud::cloud_library_rename,
            cloud::cloud_libraries_unowned,
            cloud::cloud_library_adopt,
            cloud::cloud_pages,
            cloud::cloud_page_take_down,
            cloud::cloud_wipe,
            versions::versions_status,
            versions::versions_snapshots,
            versions::versions_set_enabled,
            versions::versions_history,
            versions::versions_read,
            versions::versions_name,
            versions::versions_restore_file,
            versions::versions_snapshot_diff,
            versions::versions_deleted,
            versions::versions_restore_snapshot,
            versions::versions_set_horizon,
            versions::versions_set_cloud_horizon,
            versions::versions_stores,
            versions::versions_forget,
            versions::versions_export
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            // The window of tauri.conf.json ("main", `create: false`), built
            // here so it takes the same handler as every other window.
            for config in app.config().app.windows.iter().filter(|w| !w.create) {
                tauri::WebviewWindowBuilder::from_config(&handle, config)?
                    .on_new_window(windows_go_outside(&handle))
                    .build()?;
            }
            // The cloud engines start with the app: one per connected
            // workspace, from cloud.json.
            engine::init(&handle);
            // macOS-only: a banner chosen comes back to this app.
            #[cfg(target_os = "macos")]
            banners::init(&handle);
            // The versioners start with it too: one per open folder.
            // `reconcile` starts the rest as windows report in.
            engine::init_versions(&handle);
            let saved = read_persisted_session(&handle);
            for w in &saved.windows {
                if w.label == "main" {
                    // The config-created main window restores its own tabs from
                    // the renderer's localStorage; only its frame (and a registry
                    // seed, so an immediate quit keeps the entry and external
                    // opens can dedupe against its folder) comes from here.
                    if let Ok(mut map) = handle.state::<WindowRegistry>().0.lock() {
                        map.insert(w.label.clone(), w.content.clone());
                    }
                    if let (Some(g), Some(main)) =
                        (&w.content.geometry, handle.get_webview_window("main"))
                    {
                        if geometry_visible(&handle, g) {
                            let _ = main.set_position(tauri::LogicalPosition::new(g.x, g.y));
                            let _ = main.set_size(tauri::LogicalSize::new(g.width, g.height));
                        }
                    }
                    continue;
                }
                let content = &w.content;
                if content.folder.is_none() && content.tabs.is_empty() {
                    continue; // an empty window isn't worth resurrecting
                }
                spawn_window(
                    &handle,
                    PendingInit {
                        folder: content.folder.clone(),
                        file: None,
                        tabs: content.tabs.clone(),
                        active_id: content.active_id.clone(),
                        restored: true,
                    },
                    content.geometry,
                );
            }

            // The config window starts hidden (tauri.conf.json) so the saved
            // frame can be applied without a visible jump; show it now.
            if let Some(main) = handle.get_webview_window("main") {
                let _ = main.show();
                let _ = main.set_focus();
            }

            // The launch's own paths go the way every later open does — after
            // the restore, so a path a restored window already shows goes to
            // that window instead of a copy of it.
            external_open::handle_external_open(app.handle(), initial_paths);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app, event| {
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        if let RunEvent::Opened { urls } = &event {
            // The RunEvent loop is already on the main thread, so routing
            // (which may create/focus a window) is safe to call directly.
            let paths = urls.iter().filter_map(|u| u.to_file_path().ok()).collect();
            external_open::handle_external_open(app, paths);
            // Anything else macOS hands the app is a link to a page: the
            // `doklin` scheme is the one it is registered for (Info.plist).
            for url in urls.iter().filter(|u| u.scheme() != "file") {
                links::follow(app, url.to_string());
            }
        }
        match &event {
            // The quitting window set is exactly what the next launch restores:
            // flag the teardown (so any Destroyed events it produces don't prune
            // entries) and snapshot the session with the final frames. BOTH exit
            // events are handled because macOS quit paths differ: ⌘Q surfaces as
            // the custom menu item (see build_app_menu) whose flush ends in
            // exit(), which — like last-window-close — fires ExitRequested first;
            // but Dock-icon Quit still goes through NSApp terminate → tao fires
            // only `Exit` (never ExitRequested). The double persist on the
            // former path is harmless.
            RunEvent::ExitRequested { .. } | RunEvent::Exit => {
                let first = !app.state::<Quitting>().0.swap(true, Ordering::SeqCst);
                persist_session(app);
                // Quitting mid-edit still ends in a snapshot. Only on the
                // first of the two exit events, and bounded — a wedged
                // versioner can delay the quit, never block it.
                if first {
                    engine::flush_versions_blocking(app, Duration::from_millis(VERSIONS_FLUSH_TIMEOUT_MS));
                }
            }
            RunEvent::WindowEvent {
                label,
                event: WindowEvent::Moved(_) | WindowEvent::Resized(_),
                ..
            } => {
                capture_window_geometry(app, label);
            }
            RunEvent::WindowEvent { label, event: WindowEvent::Focused(focused), .. } => {
                // How quickly a workspace's engine polls follows whether a
                // window showing it has focus.
                cloud::window_focus(app, label, *focused);
            }
            RunEvent::WindowEvent {
                label,
                event: WindowEvent::Destroyed,
                ..
            } => {
                // A window the user closed mid-session shouldn't come back on
                // relaunch. The main window is the exception: it exists every
                // launch regardless, so its entry (frame + folder) is kept.
                cloud::window_focus(app, label, false);
                if !app.state::<Quitting>().0.load(Ordering::SeqCst) {
                    if label != "main" {
                        if let Ok(mut map) = app.state::<WindowRegistry>().0.lock() {
                            map.remove(label);
                        }
                    }
                    persist_session(app);
                    // The last window on a folder closing ends its session:
                    // the versioner captures on the way out.
                    engine::reconcile_versions(app);
                }
            }
            _ => {}
        }
    });
}

#[cfg(test)]
mod clipboard_tests {
    use super::*;

    fn item(path: &str) -> ClipboardItem {
        ClipboardItem { path: path.to_string(), kind: "file".to_string() }
    }

    fn pasted(state: &ClipboardState, count: isize, files: &[&str]) -> Option<(Vec<String>, bool)> {
        state
            .to_paste(count, || files.iter().map(|f| item(f)).collect())
            .map(|p| (p.items.into_iter().map(|i| i.path).collect(), p.elsewhere))
    }

    /// Whichever was copied last is pasted: files on the pasteboard once its
    /// count has moved past the sidebar's last Cut/Copy, else that Cut/Copy.
    /// Text copied since moves the count but holds no files.
    #[test]
    fn the_last_copy_is_pasted() {
        let fresh = ClipboardState::default();
        assert_eq!(pasted(&fresh, 3, &["/f/a.md"]), Some((vec!["/f/a.md".into()], true)), "Finder before any Cut/Copy");
        assert_eq!(pasted(&fresh, 3, &[]), None);

        let copied = ClipboardState {
            payload: Some(ClipboardPayload { items: vec![item("/w/b.md")], cut: false, elsewhere: false }),
            stamp: Some(5),
        };
        assert_eq!(pasted(&copied, 5, &["/f/a.md"]), Some((vec!["/w/b.md".into()], false)), "Finder's are older");
        assert_eq!(pasted(&copied, 6, &[]), Some((vec!["/w/b.md".into()], false)), "text copied since");
        assert_eq!(pasted(&copied, 7, &["/f/a.md"]), Some((vec!["/f/a.md".into()], true)), "Finder copied since");

        let consumed = ClipboardState { payload: None, stamp: Some(5) };
        assert_eq!(pasted(&consumed, 5, &["/f/a.md"]), None, "a pasted cut leaves nothing older behind");
    }
}

#[cfg(test)]
mod watcher_tests {
    use super::*;

    /// A file the watcher was given before it was there is heard of when it
    /// comes, when it is written and when it goes; one left alone is not.
    #[test]
    fn a_file_is_heard_coming_changing_and_going() {
        let dir = std::env::temp_dir().join(format!("doklin-watch-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let note = dir.join("a.md");
        let page = dir.join("a.html");
        std::fs::write(&note, "note").unwrap();
        let mut files = vec![
            (note.clone(), stat_snapshot(&note).ok()),
            (page.clone(), stat_snapshot(&page).ok()),
        ];
        assert_eq!(changed_files(&mut files), vec![], "nothing moved yet");

        let named = |path: &Path| path.to_string_lossy().to_string();
        std::fs::write(&page, "<p>page</p>").unwrap();
        let came = changed_files(&mut files);
        assert_eq!(came.len(), 1);
        assert_eq!(came[0].path, named(&page));
        assert!(came[0].snapshot.is_some(), "the page came");

        std::fs::write(&page, "<p>a longer page</p>").unwrap();
        let written = changed_files(&mut files);
        assert_eq!(written.iter().map(|c| c.path.clone()).collect::<Vec<_>>(), vec![named(&page)]);

        std::fs::remove_file(&page).unwrap();
        let went = changed_files(&mut files);
        assert_eq!(went, vec![ExternalChangePayload { path: named(&page), snapshot: None }], "the page went");
        assert_eq!(changed_files(&mut files), vec![], "gone is said once");

        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod tree_tests {
    use super::*;

    fn rows(node: &TreeNode) -> Vec<(&str, bool, bool)> {
        match node {
            TreeNode::Dir { children, .. } => children
                .iter()
                .filter_map(|c| match c {
                    TreeNode::File { name, paired, supported, .. } => {
                        Some((name.as_str(), *paired, *supported))
                    }
                    TreeNode::Dir { .. } => None,
                })
                .collect(),
            TreeNode::File { .. } => Vec::new(),
        }
    }

    /// Documents-only listing skips other files; "show all" adds them as
    /// unsupported rows, in one alphabetical run with the documents, and the
    /// md+html fold is unchanged either way. The app's own entity meta and a
    /// note's view stay out of both — they reach the user as threads in the
    /// editor and as the note's look, not as files.
    #[test]
    fn all_mode_adds_unsupported_rows() {
        let dir = std::env::temp_dir().join(format!("doklin-tree-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        for name in [
            "a.md",
            "a.html",
            "b.html",
            "c.png",
            "d.txt",
            "a.meta.jsonl",
            "a.view",
        ] {
            std::fs::write(dir.join(name), "x").unwrap();
        }

        let mut budget = MAX_TREE_ENTRIES;
        let docs = walk(&dir, 0, &mut budget, false).unwrap();
        assert_eq!(rows(&docs), vec![("a.md", true, true), ("b.html", false, true)]);

        let mut budget = MAX_TREE_ENTRIES;
        let all = walk(&dir, 0, &mut budget, true).unwrap();
        assert_eq!(
            rows(&all),
            vec![
                ("a.md", true, true),
                ("b.html", false, true),
                ("c.png", false, false),
                ("d.txt", false, false),
            ]
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}


#[cfg(test)]
mod search_tests {
    use super::*;

    /// What a search found, in its order: path under the root, whether by
    /// name, and the lines.
    fn found(root: &Path, query: &str, case_sensitive: bool) -> Vec<(String, bool, Vec<usize>)> {
        found_tagged(root, query, case_sensitive, &[])
    }

    fn found_tagged(
        root: &Path,
        query: &str,
        case_sensitive: bool,
        tags: &[(&str, Option<&str>)],
    ) -> Vec<(String, bool, Vec<usize>)> {
        let tags = tags
            .iter()
            .map(|(name, value)| tags::TagFilter { name: name.to_string(), value: value.map(str::to_string), ..Default::default() })
            .collect();
        search_documents(root.to_string_lossy().to_string(), query.to_string(), case_sensitive, tags, &Default::default())
            .unwrap()
            .into_iter()
            .map(|f| {
                let path = Path::new(&f.path).strip_prefix(root).unwrap().to_string_lossy().to_string();
                (path, f.named, f.matches.iter().map(|m| m.line).collect())
            })
            .collect()
    }

    /// A document is found by its own name (not its folder's, not its
    /// extension) as well as its text, named ones first; an html page by its
    /// name alone, and the html beside a markdown is that one document.
    #[test]
    fn names_are_searched_with_the_text_and_come_first() {
        let dir = std::env::temp_dir().join(format!("doklin-search-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("Otter")).unwrap();
        for (name, text) in [
            ("aaa.md", "# First\n\nAn otter swam by.\n"),
            ("otter.md", "# River\n\nNotes from the bank.\n"),
            ("sea-otter-facts.md", "# Facts\n\nThe otter holds hands.\n"),
            ("Otter Poster.html", "<p>Come and see.</p>\n"),
            ("twin.md", "# Left\n"),
            ("twin.html", "<p>Right.</p>\n"),
            ("Otter/zoo.md", "# Animals\n"),
        ] {
            std::fs::write(dir.join(name), text).unwrap();
        }
        let own = |rows: &[(&str, bool, &[usize])]| -> Vec<(String, bool, Vec<usize>)> {
            rows.iter().map(|(p, n, l)| (p.to_string(), *n, l.to_vec())).collect()
        };

        assert_eq!(
            found(&dir, "otter", false),
            own(&[
                ("Otter Poster.html", true, &[]),
                ("otter.md", true, &[]),
                ("sea-otter-facts.md", true, &[3]),
                ("aaa.md", false, &[3]),
            ])
        );
        assert_eq!(found(&dir, "OTTER", false), found(&dir, "otter", false));
        assert_eq!(found(&dir, "Otter", true), own(&[("Otter Poster.html", true, &[])]));
        assert_eq!(found(&dir, "twin", false), own(&[("twin.md", true, &[])]));
        assert!(found(&dir, ".md", false).is_empty());
        assert!(found(&dir, ".html", false).is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The automatic tags narrow a search by each document's facts, an html
    /// page's too; every result says its document's.
    #[test]
    fn the_automatic_tags_narrow_a_search_by_each_documents_facts() {
        let dir = std::env::temp_dir().join(format!("doklin-search-facts-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for (name, text) in [("old.md", "---\nstatus: Done\n---\nOld.\n"), ("new.md", "New.\n"), ("page.html", "<p>Page</p>\n")] {
            std::fs::write(dir.join(name), text).unwrap();
        }
        let facts = |created: u64, by: &str| tags::DocFacts {
            created: Some(created),
            created_by: Some(by.into()),
            edited: Some(created + 10),
            edited_by: Some(by.into()),
        };
        let known: std::collections::BTreeMap<String, tags::DocFacts> = [
            ("old.md".to_string(), facts(1000, "m-1")),
            ("new.md".to_string(), facts(5000, "m-2")),
            ("page.html".to_string(), facts(5000, "a-3")),
        ]
        .into();
        let search = |filters: Vec<tags::TagFilter>| -> Vec<(String, Option<tags::DocFacts>)> {
            search_documents(dir.to_string_lossy().to_string(), String::new(), false, filters, &known)
                .unwrap()
                .into_iter()
                .map(|f| (Path::new(&f.path).strip_prefix(&dir).unwrap().to_string_lossy().to_string(), f.facts))
                .collect()
        };
        let created = |op: Option<tags::TagCompare>| tags::TagFilter {
            name: "Created".into(),
            value: Some("2026-12-16".into()),
            op,
            span: Some([4000, 6000]),
            ..Default::default()
        };
        let paths = |found: Vec<(String, Option<tags::DocFacts>)>| found.into_iter().map(|(p, _)| p).collect::<Vec<_>>();
        assert_eq!(paths(search(vec![created(None)])), ["new.md", "page.html"], "made that day, a page too");
        assert_eq!(paths(search(vec![created(Some(tags::TagCompare::Before))])), ["old.md"]);
        let by = tags::TagFilter { name: "edited by".into(), value: Some("Scout".into()), person: Some("a-3".into()), ..Default::default() };
        assert_eq!(search(vec![by]), [("page.html".to_string(), Some(facts(5000, "a-3")))], "with its facts");
        let done = tags::TagFilter { name: "status".into(), value: Some("Done".into()), ..Default::default() };
        assert_eq!(paths(search(vec![done, created(Some(tags::TagCompare::Other))])), ["old.md"], "lines and facts at once");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Tag tokens narrow a search to the notes that have every one; with no
    /// words, those notes are the results, by name and with no lines.
    #[test]
    fn tags_narrow_a_search() {
        let dir = std::env::temp_dir().join(format!("doklin-search-tags-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for (name, text) in [
            ("a.md", "---\nstatus: Doing\npriority: p1\n---\nThe launch plan.\n"),
            ("b.md", "---\nStatus: doing\n---\nLaunch notes.\n"),
            ("c.md", "---\nstatus: Done\n---\nThe launch is done.\n"),
            ("d.md", "No block. status: Doing\n"),
            ("doing.html", "<p>status: Doing</p>\n"),
        ] {
            std::fs::write(dir.join(name), text).unwrap();
        }
        let own = |rows: &[(&str, bool, &[usize])]| -> Vec<(String, bool, Vec<usize>)> {
            rows.iter().map(|(p, n, l)| (p.to_string(), *n, l.to_vec())).collect()
        };

        assert_eq!(
            found_tagged(&dir, "", false, &[("status", Some("Doing"))]),
            own(&[("a.md", false, &[]), ("b.md", false, &[])])
        );
        assert_eq!(
            found_tagged(&dir, "plan", false, &[("status", Some("Doing"))]),
            own(&[("a.md", false, &[5])])
        );
        assert_eq!(
            found_tagged(&dir, "", false, &[("status", Some("doing")), ("priority", Some("P1"))]),
            own(&[("a.md", false, &[])])
        );
        assert_eq!(
            found_tagged(&dir, "", false, &[("status", None)]),
            own(&[("a.md", false, &[]), ("b.md", false, &[]), ("c.md", false, &[])])
        );
        assert!(found_tagged(&dir, "", false, &[("owner", None)]).is_empty());
        assert!(found_tagged(&dir, "", false, &[]).is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
