//! The cloud: one domain per workspace, one engine per connected workspace,
//! the engine as the only writer. This file is the
//! manager — the engines, their watchers, the edit-bus routes, `cloud.json`
//! and the folder marker — and the commands an app calls (`cloud_*`: the Mac
//! frontend through src-tauri/src/cloud.rs, mirrored in src/cloud.ts; the
//! iPhone through command.rs). The engine itself is engine.rs; what it
//! says to the worker is remote.rs; the flows that run before an engine
//! exists are flows.rs.
//!
//! ```text
//! mod.rs        the manager, the commands, init at boot
//! agent_tags.rs tagging an agent of one's own in a comment: owed until the domain has it
//! engine.rs     Engine<R>: the task, the poll, presence, status, the sections
//! unit.rs       Unit<R>: one section and its list — the cycle, fold_public
//! space.rs      where a workspace's sections are on disk, and their markers
//! manifest.rs   the wire types (the list, the public map) + their grammar
//! tags.rs       the tags Library's list holds: its rules, and the changes queued
//! remote.rs     the Remote trait; HttpRemote (the real worker)
//! flows.rs      bind + upload, download, wipe — generic, tested
//! integrations.rs  what the Integrations page asks of the domain
//! invite.rs     the invite code and the paste blob — the grammar, and the
//!               only place a code is ever in the clear
//! layout.rs     the Library layout, and each device's one move into it
//! link.rs       a link to a page — the grammar of what *Copy link* copies
//! located.rs    where each synced file is, by id: links found without the task
//! notices.rs    what is unread and shown, and the Notifications list beside the task
//! merge.rs      the three-way merge and conflict copies
//! mentions.rs   whom a change newly mentions: the count of a document's mentions
//! pace.rs       the request counter, the daily allowances, the bulk lane
//! push.rs       being told while the app is closed: the device's sign-up
//! scan.rs       the local walk, hashing, atomic writes
//! bus.rs        the edit bus (every write command → the engine)
//! config.rs     cloud.json, the marker, endpoints and names
//! drive.rs     the Drive's client: files that are not documents, online only
//! drive_uploads.rs  its uploads: the list, parts, resume, the questions
//! drive_cache.rs    the versions of Drive files this device holds
//! status.rs     the status/event contract
//! terminal.rs   logging the bundled `doklin` in, as this person's agent
//! tests.rs      the in-memory worker and the two-device matrix
//! versions.rs   the version store's mirror: upload, the cloud ladder, reads
//! webhooks.rs   where the domain calls an agent, as its person sets it up
//! ```

mod agent_tags;
pub mod bus;
pub mod config;
pub mod drive;
pub mod drive_cache;
pub mod drive_uploads;
mod engine;
mod flows;
pub mod hand;
pub use flows::Wiped;
mod integrations;
pub mod invite;
pub mod layout;
pub mod link;
mod list;
mod located;
mod notices;
pub mod manifest;
mod mentions;
mod merge;
pub mod pace;
pub mod push;
pub mod remote;
// The versioner reuses the local walk, the hashing and the atomic write
// (scan) and the event sink (status) — see ../versions/.
pub(crate) mod scan;
// The versioner asks which folders are sections of their own.
pub(crate) mod space;
pub mod status;
pub mod tags;
mod terminal;
#[cfg(test)]
mod tests;
mod unit;
pub mod versions;
mod webhooks;
mod worker;

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[cfg(not(target_os = "ios"))]
use notify::Watcher as _;
use tokio::sync::{mpsc, oneshot, Notify};

use crate::Core;

pub use bus::EditBus;
pub use drive::{
    cloud_drive_cache, cloud_drive_cache_clear, cloud_drive_comment, cloud_drive_comments, cloud_drive_copy_link, cloud_drive_deleted, cloud_drive_file,
    cloud_drive_file_change, cloud_drive_file_delete, cloud_drive_file_move, cloud_drive_file_restore, cloud_drive_folder_change,
    cloud_drive_folder_delete, cloud_drive_folder_move, cloud_drive_folder_new, cloud_drive_folder_restore,
    cloud_drive_folders, cloud_drive_link_new, cloud_drive_link_revoke, cloud_drive_links_words, cloud_drive_list,
    cloud_drive_rename_tag, cloud_drive_search, cloud_drive_tags,
    cloud_drive_make_current, cloud_drive_open, cloud_drive_remove_thread, cloud_drive_resolve, cloud_drive_places, cloud_drive_read, cloud_drive_preview, cloud_drive_save, cloud_drive_seen,
    cloud_drive_set_limits, cloud_drive_share, cloud_drive_share_delete, cloud_drive_share_member,
    cloud_drive_share_place, cloud_drive_share_rename, cloud_drive_share_restore,
    cloud_drive_state, cloud_drive_storage, cloud_drive_hold, cloud_drive_upload, cloud_drive_upload_answer,
    cloud_drive_upload_cancel, cloud_drive_upload_pause, cloud_drive_uploads, cloud_drive_versions,
};
pub use config::device_display_name;
pub use integrations::{
    cloud_integration_catch_up, cloud_integration_change, cloud_integration_key, cloud_integration_remove,
    cloud_integration_webhook, cloud_integrations,
};
pub use webhooks::{
    cloud_agent_login, cloud_agent_tag, cloud_agent_tags, cloud_webhook, cloud_webhook_added, AgentFolder, WebhookAsk,
};
pub use terminal::log_cli_in;

use config::{
    domain_of, ensure_device, normalize_endpoint, read_cloud_file, read_marker, remove_marker, sanitize_folder_name,
    state_dir, write_cloud_file, write_marker, DeviceIdentity, Marker, WorkspaceEntry,
};
use engine::{Engine, EngineCmd, EngineConfig, Exit, PublishRequest, SpacesChanged, TellMoved, Trash};
use manifest::clean_name;
use push::{Push, PushDevice, SharedPush};
use remote::{HttpRemote, Remote as _, UnownedLibrary};
use scan::{rel_path, write_json};
use tags::{TagDef, TagOp};
use status::{
    emit_statuses, list_of, AgentAdded, AgentLogin, CloudStatus, DeviceCode, DirectoryPerson, DriveLinkTarget, HeldWorkspace,
    Invited, LinkTarget, Notifications, PageLinkCopy, People, Phase, Probe, RecentFiles, Redeemed, Removed, SpaceStatus,
    StatusList, StatusTable, WorkspaceDocument, EV_REMOVED,
};

/// The worker version this app was built against, parsed out of
/// cloud-worker/src/version.ts by build.rs — the number the update badge
/// compares a domain's `/api/meta` against.
pub const BUNDLED_WORKER_VERSION: u32 = parse_u32(env!("DOKLIN_WORKER_VERSION"));

/// The oldest worker this app syncs with, parsed out of the same file: on a
/// domain whose worker is older, the engine sends nothing and waits in
/// `WorkerOutdated` until it is updated.
pub const MINIMUM_WORKER: u32 = parse_u32(env!("DOKLIN_MINIMUM_WORKER"));

/// The first worker an app offers a new private library on, parsed out of
/// cloud-worker/src/version.ts by build.rs. The Mac and a browser read the
/// same line in their own build (`mayMakeLibrary`, src/cloud.ts); the
/// iPhone asks the engine (`libraries_from`).
pub const LIBRARIES_FROM: u32 = parse_u32(env!("DOKLIN_LIBRARIES_FROM"));

/// A decimal integer, at compile time (build.rs hands the versions over as
/// strings).
pub(crate) const fn parse_u32(s: &str) -> u32 {
    let bytes = s.as_bytes();
    assert!(!bytes.is_empty(), "empty version");
    let mut i = 0;
    let mut n: u32 = 0;
    while i < bytes.len() {
        let b = bytes[i];
        assert!(b >= b'0' && b <= b'9', "version is not a decimal integer");
        n = n * 10 + (b - b'0') as u32;
        i += 1;
    }
    n
}

/// The name this device signs work with: the cloud identity's when there is
/// one (so a device that renamed itself keeps signing as it always has),
/// else the device's display name. The versions store's `by` comes from here
/// too — a snapshot is attributed the same way a revision is.
pub fn device_name(core: &Core) -> String {
    read_cloud_file(&core.data_dir, core.secrets())
        .device
        .map(|d| d.name)
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| core.device_name.clone())
}

/// The sections of the connected workspace at `root`, where its engine last
/// said each is on this device and what of its folder is its own
/// (`Engine::set_reaches`). Empty for a folder that is not a connected
/// workspace, and until its engine has said.
pub(crate) fn sections_of(core: &Core, root: &str) -> Vec<status::SectionAt> {
    core.sections.lock().ok().and_then(|table| table.get(root).cloned()).unwrap_or_default()
}

/// Whether the folder at `root` keeps a version store of its own: every
/// folder but a connected workspace that has begun its move into the Library
/// layout. Once it has, each section keeps one (`sections_of`), and the
/// folder's root none — while it moves, not even that.
pub(crate) fn keeps_own_versions(root: &Path) -> bool {
    read_marker(root).is_none_or(|marker| marker.layout.is_none())
}

/* ---------- The manager ---------- */

struct EngineHandle {
    tx: mpsc::UnboundedSender<EngineCmd>,
    root: PathBuf,
    /// The engine's `stopped`.
    stopped: Arc<AtomicBool>,
    /// The engine's `located`: where each of the workspace's files is, read
    /// without asking the engine's task.
    located: Arc<Mutex<located::Located>>,
    /// The workspace's Drive client (drive.rs): asked by the commands
    /// themselves, never through the engine's task.
    drive: Arc<drive::Drive<HttpRemote>>,
    /// The workspace's Notifications list, read and marked without asking
    /// the engine's task.
    notices: Arc<notices::List<HttpRemote>>,
    /// The workspace's tags of agents, said and read the same way.
    tags: Arc<agent_tags::Desk<HttpRemote>>,
    // Held so the recursive watcher lives exactly as long as the engine.
    // None when the watcher couldn't start, or the app asked for none
    // (`Setup::watch`): the bus and the poll still carry the engine.
    _watcher: Option<Watcher>,
}

#[cfg(not(target_os = "ios"))]
pub(crate) type Watcher = notify_debouncer_full::Debouncer<notify::RecommendedWatcher, notify_debouncer_full::FileIdMap>;
/// iOS has no watcher (Cargo.toml says why).
#[cfg(target_os = "ios")]
pub(crate) type Watcher = ();

pub(crate) struct ManagerInner {
    data_dir: PathBuf,
    device: DeviceIdentity,
    /// Keyed by root.
    engines: HashMap<String, EngineHandle>,
    statuses: StatusTable,
    /// What each window is editing (absolute path), with a sequence number
    /// so the freshest report wins when two windows share a workspace.
    activity: HashMap<String, (Option<String>, u64)>,
    activity_seq: u64,
    /// The windows that have focus now, and the folder each shows (if any):
    /// what makes a workspace's engine poll at its quickest.
    focus: HashMap<String, Option<String>>,
    /// This device shows no banners (cloud.json's `quiet`), as every engine
    /// reads it.
    quiet: Arc<AtomicBool>,
    /// What the app last said of this device being told while it is closed
    /// (`cloud_set_push`), as every engine reads it.
    push: SharedPush,
    /// Every workspace taken off this Mac since the app started
    /// (`access_removed`). An event says so as it happens, but an engine can
    /// hear it on first contact — before any window is listening — so a
    /// window also asks for this list once it is up (`cloud_removed`).
    removed: Vec<Removed>,
    /// ONE-TIME (layout.rs, `from_library`): the folders that step moved
    /// since the app started (`cloud_layout_moved`).
    layout_moved: Vec<String>,
}

/// The folders of the workspaces this device is connected to, as the
/// cloud.json in `data_dir` spells them (and `secrets` keeps their sign-ins,
/// where the app keeps them): what an open from outside the app is placed
/// against. Read from disk, not from a running engine: a Mac asks before its
/// engine exists — a file opened from Finder on a cold launch arrives ahead
/// of the app's setup.
pub fn connected_roots(data_dir: &Path, secrets: Option<&dyn crate::Secrets>) -> Vec<String> {
    read_cloud_file(data_dir, secrets).workspaces.into_iter().map(|w| w.root).collect()
}

/// Called once as the app boots: load cloud.json, mint a device identity
/// on first run, spawn an engine per connected workspace.
pub fn init(core: &Arc<Core>) {
    let data_dir = core.data_dir.clone();
    let _ = std::fs::create_dir_all(&data_dir);

    let mut file = read_cloud_file(&data_dir, core.secrets());
    let device = ensure_device(&data_dir, &mut file, &core.device_name, core.secrets());

    let mut inner = ManagerInner {
        data_dir,
        device,
        engines: HashMap::new(),
        statuses: Arc::new(Mutex::new(Default::default())),
        activity: HashMap::new(),
        activity_seq: 0,
        focus: HashMap::new(),
        quiet: Arc::new(AtomicBool::new(file.quiet)),
        push: SharedPush::default(),
        removed: Vec::new(),
        layout_moved: Vec::new(),
    };
    for ws in &file.workspaces {
        // ONE-TIME (layout.rs, `from_library`): before its engine starts,
        // and before anything versions the folder (`versions::init` runs
        // after this) — nothing may watch a move. One that is refused leaves
        // the engine refusing to sync (`layout::ready`), with the sentence
        // that says what to rename. A folder whose marker cannot be read — a
        // disk not mounted yet — has nothing to move at this launch.
        if let Ok(true) = layout::from_library(Path::new(&ws.root), &inner.data_dir) {
            inner.layout_moved.push(ws.root.clone());
        }
        spawn_engine(core, &mut inner, ws);
    }

    *core.cloud.lock().unwrap() = Some(inner);
}

/// ONE-TIME (layout.rs, `from_library`): the workspace folders whose
/// `Private/` and `Restricted/` became `My files/` and `Shared with me/`
/// since the app started. What the app stored about paths under them
/// follows (`layout::moved_rel` says where each is now); asked again, the
/// answer is the same, so every window may ask.
pub fn cloud_layout_moved(core: &Arc<Core>) -> Result<Vec<String>, String> {
    with_inner(core, |inner| Ok(inner.layout_moved.clone()))
}

/// A recursive watcher on `root` (external editors, git, Finder): any
/// debounced event just pokes whoever holds `rx`, whose own scan decides
/// what actually changed. None when it couldn't start or the app asked for
/// none: the channel is then closed, which both read as "no watcher". Shared
/// with the versioners, which watch a folder for the same reason.
pub(crate) fn watch_folder(core: &Core, root: &Path, who: &str) -> (Option<Watcher>, mpsc::UnboundedReceiver<()>) {
    let (fs_tx, fs_rx) = mpsc::unbounded_channel::<()>();
    #[cfg(target_os = "ios")]
    let watcher: Option<Watcher> = {
        let _ = (core, root, who, fs_tx);
        None
    };
    #[cfg(not(target_os = "ios"))]
    let watcher: Option<Watcher> = if core.watch {
        let watcher = notify_debouncer_full::new_debouncer(
            Duration::from_millis(500),
            None,
            move |result: notify_debouncer_full::DebounceEventResult| {
                if result.is_ok() {
                    let _ = fs_tx.send(());
                }
            },
        )
        .ok()
        .and_then(|mut w| {
            w.watcher().watch(root, notify::RecursiveMode::Recursive).ok()?;
            w.cache().add_root(root, notify::RecursiveMode::Recursive);
            Some(w)
        });
        if watcher.is_none() {
            eprintln!("{}: no filesystem watcher for {} — following the edit bus alone", who, root.display());
        }
        watcher
    } else {
        None
    };
    (watcher, fs_rx)
}

fn spawn_engine(core: &Arc<Core>, inner: &mut ManagerInner, ws: &WorkspaceEntry) {
    let root = PathBuf::from(&ws.root);
    let state_dir = state_dir(&inner.data_dir, &ws.ws_id);
    let _ = std::fs::create_dir_all(state_dir.join("base"));
    // Every request the engine sends is counted here, across restarts.
    let usage = pace::Usage::at(&state_dir);
    let drive_dir = state_dir.join("drive");

    let (cmd_tx, cmd_rx) = mpsc::unbounded_channel::<EngineCmd>();
    let (watcher, fs_rx) = watch_folder(core, &root, "cloud");
    // One count for the workspace: the engine's requests and the Drive's.
    let remote = HttpRemote::new(&ws.endpoint, &ws.token, &inner.device.id, &core.client).counted(usage);

    let mut engine = Engine::new(
        EngineConfig {
            ws_id: ws.ws_id.clone(),
            name: ws.name.clone(),
            root: root.clone(),
            domain: ws.domain.clone(),
            endpoint: ws.endpoint.clone(),
            state_dir,
            data_dir: inner.data_dir.clone(),
            device_id: inner.device.id.clone(),
            device_name: inner.device.name.clone(),
            device_kind: core.device_kind.clone(),
            trash: Some({
                let host = core.host.clone();
                Arc::new(move |path: &Path| host.trash(path).is_ok()) as Trash
            }),
            moved: Some({
                let core = core.clone();
                Arc::new(move |from: &Path, to: Option<&Path>| {
                    core.version_bus.moved(from, to);
                }) as TellMoved
            }),
            on_spaces: Some({
                let (core, ws_id) = (core.clone(), ws.ws_id.clone());
                Box::new(move |changed| spaces_changed(&core, &ws_id, changed))
            }),
            sections: core.sections.clone(),
            quiet: inner.quiet.clone(),
            push: inner.push.clone(),
        },
        Arc::new(remote.clone()),
        core.sync_events(),
        inner.statuses.clone(),
    );
    // Listed here, before its task runs: `cloud_status` asked the moment the
    // app starts already names every workspace this device holds.
    engine.list();
    let stopped = engine.stopped();
    let engine_hand = engine.hand();
    let located = engine.located();
    // The Drive's client, beside the engine: it shares the request count and
    // the bulk lane, and has the engine ask the domain when an answer was
    // about this device. Its uploads go on from where they stopped.
    let drive = drive::Drive::new(remote, &ws.root, &ws.domain, drive_dir, engine.pacer(), core.events(), {
        let tx = cmd_tx.clone();
        Box::new(move || {
            let _ = tx.send(EngineCmd::Probe);
        })
    });
    core.runtime.spawn(drive.clone().run_uploads());
    let notices = Arc::new(engine.notices_list(Some(cmd_tx.clone())));
    let tags = Arc::new(engine.tag_desk(Some(cmd_tx.clone())));
    core.runtime.spawn(tags.clone().run());
    // The one way an engine ends by itself: the domain said this Mac's access
    // was taken away. The engine stops there and touches nothing; taking the
    // workspace off this Mac is the manager's, because the manager is what
    // holds everything that has to go with it.
    let (owned, entry) = (core.clone(), ws.clone());
    core.runtime.spawn(async move {
        if engine.run(cmd_rx, fs_rx).await == Exit::Removed {
            access_removed(owned, entry).await;
        }
    });

    core.edit_bus.register(root.clone(), cmd_tx.clone(), engine_hand);
    inner.engines.insert(ws.root.clone(), EngineHandle { tx: cmd_tx, root, stopped, located, drive, notices, tags, _watcher: watcher });
}

/// A section appeared on this Mac, moved or left it (`EngineConfig::
/// on_spaces`): what follows a section follows. One that left takes its
/// local version history with it — the history holds every file's content —
/// and the versioners are brought in line with the sections that are here.
fn spaces_changed(core: &Arc<Core>, ws_id: &str, changed: SpacesChanged) {
    let owned = core.clone();
    let keys: Vec<String> = changed.removed.iter().map(|id| crate::versions::store::section_key(ws_id, id)).collect();
    core.runtime.spawn(async move {
        for key in keys {
            crate::versions::forget_store(&owned, &key).await;
        }
        crate::versions::reconcile(&owned);
    });
}

/// Take a workspace off this Mac, because an owner took this Mac's access to
/// it away. What goes: the
/// folder — outright, not to the Trash — and everything Doklin kept for it
/// here: the credential, the sync state, the local version history. What is
/// touched in the cloud: nothing.
///
/// Reached only from an engine that heard `RemoteError::Removed`, which the
/// worker says of a credential it remembers an owner removing and of nothing
/// else — never of an outage, a wiped domain or a rotated secret.
async fn access_removed(core: Arc<Core>, entry: WorkspaceEntry) {
    let core = &core;
    // Forget it first, under the lock: no engine, no watcher, no credential.
    let forgotten = with_inner(core, |inner| {
        let mut file = read_cloud_file(&inner.data_dir, core.secrets());
        // Only if this is still the connection that engine was syncing. A
        // folder disconnected and connected again since holds a credential
        // of its own, and that one was not removed.
        if !file.by_root(&entry.root).is_some_and(|held| held.token == entry.token) {
            return Ok(false);
        }
        stop_engine(core, inner, &entry.root);
        file.remove_root(&entry.root);
        write_cloud_file(&inner.data_dir, &file, core.secrets())?;
        emit_statuses(core.events().as_ref(), &inner.statuses);
        Ok(true)
    });
    if !matches!(forgotten, Ok(true)) {
        return;
    }
    let deleted = delete_copy(core, &entry).await;

    // Said twice, on purpose: the event reaches the windows that are
    // listening now, and the list answers one that was not up yet — an
    // engine hears this on first contact, which can beat the first window.
    let removed = Removed { root: entry.root, name: entry.name, domain: entry.domain, deleted, at: scan::now_ms() };
    let _ = with_inner(core, |inner| {
        inner.removed.push(removed.clone());
        Ok(())
    });
    core.events().emit_json(EV_REMOVED, serde_json::to_value(&removed).unwrap_or_default());
}

/// Delete what this device kept of a workspace it has just forgotten: the
/// folder — outright, not to the trash — and with it the local version
/// history, its sections' too, and the sync state. True when no folder is
/// left. What is touched in the cloud: nothing.
async fn delete_copy(core: &Arc<Core>, entry: &WorkspaceEntry) -> bool {
    let data_dir = core.data_dir.clone();
    let root = PathBuf::from(&entry.root);
    // A folder that never moved into the Library layout has a store at its
    // root, keyed by its path: found while the folder still exists. Each
    // section's store is keyed by the workspace and the section.
    let own_store = crate::versions::store_for_root(&data_dir, &root).key;
    let prefix = format!("{}-", entry.ws_id);
    let sections: Vec<String> = crate::versions::stores::list(&data_dir)
        .into_iter()
        .map(|store| store.key)
        .filter(|key| key.starts_with(&prefix))
        .collect();
    let home = core.home.clone();
    let copy = entry.clone();
    let deleted = tokio::task::spawn_blocking(move || remove_copy(&copy, home.as_deref())).await.unwrap_or(false);
    crate::versions::forget_store(core, &own_store).await;
    for key in sections {
        crate::versions::forget_store(core, &key).await;
    }
    if let Ok(mut table) = core.sections.lock() {
        table.remove(&entry.root);
    }
    let _ = std::fs::remove_dir_all(state_dir(&data_dir, &entry.ws_id));
    deleted
}

/// Delete this Mac's copy of a workspace — the folder and everything in it,
/// outright. True when no folder is left at that path.
///
/// Deleting a tree is the one thing here that cannot be taken back, so the
/// folder has to say it is that workspace: it must carry the marker
/// `cloud_join` and `cloud_connect` wrote into it, naming this domain and
/// this workspace id. A folder that does not — replaced by something else
/// since, or stripped of its marker — is left alone, and so is any path wide
/// enough to hold the home folder.
fn remove_copy(entry: &WorkspaceEntry, home: Option<&Path>) -> bool {
    let root = Path::new(&entry.root);
    if !root.exists() {
        return true;
    }
    // The folder itself, wherever the path leads: a root reached through a
    // symlink is the directory behind it, and removing only the link would
    // leave every file where it was.
    let Ok(real) = std::fs::canonicalize(root) else { return false };
    let is_that_workspace =
        read_marker(&real).is_some_and(|marker| marker.ws_id == entry.ws_id && marker.domain == entry.domain);
    // Asked of the path as it was written and as it resolves, against the
    // home folder both ways: on macOS one of a pair is often spelled through
    // a symlink (`/var` for `/private/var`) and the other is not.
    let home_real = home.and_then(|home| std::fs::canonicalize(home).ok());
    let holds_home = |dir: &Path| {
        home.is_some_and(|home| home.starts_with(dir)) || home_real.as_deref().is_some_and(|home| home.starts_with(dir))
    };
    let too_wide = real.parent().is_none() || holds_home(root) || holds_home(&real);
    if !is_that_workspace || too_wide {
        return false;
    }
    if std::fs::remove_dir_all(&real).is_err() {
        return false;
    }
    // What is left at the path when it was a link: the link, now dangling.
    if root.is_symlink() {
        let _ = std::fs::remove_file(root);
    }
    !root.exists() && !root.is_symlink()
}

/// The folder a workspace called `name` downloads into under `parent`: its
/// own name — or, when a folder of that name is already there with something
/// in it, the name and the first number that is free ("Notes 2").
fn free_folder(parent: &Path, name: &str) -> PathBuf {
    let base = sanitize_folder_name(name);
    let free = |dir: &Path| !dir.exists() || std::fs::read_dir(dir).map(|mut d| d.next().is_none()).unwrap_or(false);
    let mut dest = parent.join(&base);
    let mut n = 2u32;
    while !free(&dest) {
        dest = parent.join(format!("{} {}", base, n));
        n += 1;
    }
    dest
}

/// Stop the engine for `root` (its presence beat clears on the way out) and
/// forget its status row. True when there was one.
fn stop_engine(core: &Core, inner: &mut ManagerInner, root: &str) -> bool {
    let Some(handle) = inner.engines.remove(root) else { return false };
    let _ = handle.tx.send(EngineCmd::Shutdown);
    handle.drive.stop();
    core.edit_bus.unregister(&handle.root);
    // A pass may still be running, and writes the row again as it ends
    // unless the engine is marked stopped under the same lock.
    if let Ok(mut table) = inner.statuses.lock() {
        handle.stopped.store(true, Ordering::SeqCst);
        table.remove(root);
    }
    handle.tags.stop();
    true
}

fn with_inner<T>(core: &Core, f: impl FnOnce(&mut ManagerInner) -> Result<T, String>) -> Result<T, String> {
    let mut guard = core.cloud.lock().map_err(|_| "cloud manager poisoned".to_string())?;
    let inner = guard.as_mut().ok_or_else(|| "the cloud engine isn't ready yet".to_string())?;
    f(inner)
}

/// The engine whose root contains `path`, with the path made relative.
fn route(inner: &ManagerInner, path: &str) -> Option<(mpsc::UnboundedSender<EngineCmd>, String)> {
    route_from(inner, path).map(|(_, tx, rel)| (tx, rel))
}

/// `route`, with the root (as cloud.json spells it) of the workspace too.
fn route_from(inner: &ManagerInner, path: &str) -> Option<(String, mpsc::UnboundedSender<EngineCmd>, String)> {
    let p = Path::new(path);
    let (root, handle) = inner
        .engines
        .iter()
        .filter(|(_, h)| p.starts_with(&h.root))
        .max_by_key(|(_, h)| h.root.as_os_str().len())?;
    let rel = rel_path(&handle.root, p)?;
    Some((root.clone(), handle.tx.clone(), rel))
}

/// Ask an engine something and wait for its answer.
async fn ask<T>(
    tx: mpsc::UnboundedSender<EngineCmd>,
    make: impl FnOnce(oneshot::Sender<Result<T, String>>) -> EngineCmd,
) -> Result<T, String> {
    let (reply_tx, reply_rx) = oneshot::channel();
    tx.send(make(reply_tx)).map_err(|_| "that workspace's engine has stopped".to_string())?;
    reply_rx.await.map_err(|_| "that workspace's engine has stopped".to_string())?
}

/// Refuse a root that is (or contains, or lies inside) a connected one.
fn check_root_free(core: &Core, inner: &ManagerInner, root: &Path) -> Result<(), String> {
    for h in inner.engines.values() {
        if h.root == root || root.starts_with(&h.root) || h.root.starts_with(root) {
            return Err("this folder (or one containing it) is already connected".into());
        }
    }
    let file = read_cloud_file(&inner.data_dir, core.secrets());
    if file.by_root(&root.to_string_lossy()).is_some() {
        return Err("this folder is already connected".into());
    }
    Ok(())
}

fn check_domain_free(core: &Core, inner: &ManagerInner, domain: &str, root: &Path) -> Result<(), String> {
    if let Some(w) = held_entry(core, inner, domain) {
        if Path::new(&w.root) != root {
            return Err(format!("{}, in \"{}\" — stop syncing it there first.", already_syncs(core, &w), w.root));
        }
    }
    Ok(())
}

/// The workspace this device already syncs from `domain`: one per domain.
fn held_entry(core: &Core, inner: &ManagerInner, domain: &str) -> Option<WorkspaceEntry> {
    read_cloud_file(&inner.data_dir, core.secrets()).workspaces.into_iter().find(|w| w.domain == domain)
}

/// Refuse to trade a code or a key (`what`) for a domain this device already
/// holds. Every step after the trade would refuse a second copy, so the
/// question is asked first, while what is traded still works.
fn refuse_held(core: &Core, inner: &ManagerInner, domain: &str, what: &str) -> Result<(), String> {
    match held_entry(core, inner, domain) {
        Some(w) => Err(format!(
            "{}. Stop syncing it here first — the {} hasn't been used, so it still works.",
            already_syncs(core, &w),
            what
        )),
        None => Ok(()),
    }
}

/// "This Mac already syncs Notes from notes.example.com": how every refusal
/// of a second copy of a workspace begins.
fn already_syncs(core: &Core, w: &WorkspaceEntry) -> String {
    format!("This {} already syncs {} from {}", core.device_kind, w.name, w.domain)
}

fn record_and_spawn(core: &Arc<Core>, entry: WorkspaceEntry) -> Result<(), String> {
    with_inner(core, |inner| {
        let mut file = read_cloud_file(&inner.data_dir, core.secrets());
        ensure_device(&inner.data_dir, &mut file, &core.device_name, core.secrets());
        file.upsert(entry.clone());
        write_cloud_file(&inner.data_dir, &file, core.secrets())?;
        stop_engine(core, inner, &entry.root);
        // A workspace that left this folder earlier in this run is not the
        // one arriving now: a window that asks what was removed must not be
        // told to let go of it (`cloud_removed`).
        inner.removed.retain(|gone| gone.root != entry.root);
        spawn_engine(core, inner, &entry);
        Ok(())
    })?;
    // What follows a connection is the app's: the Mac logs its terminal in.
    core.host.connected(&entry.root);
    Ok(())
}

/// What a command aimed at one connected workspace opens with: the credential
/// that workspace holds, already wrapped in a remote, beside the two things
/// every sentence about it needs — the domain's name and this Mac's identity.
pub(crate) struct WorkspaceCall {
    remote: HttpRemote,
    endpoint: String,
    domain: String,
    device: DeviceIdentity,
}

fn workspace_call(core: &Core, root: &str) -> Result<WorkspaceCall, String> {
    let (endpoint, token, domain, device) = with_inner(core, |inner| {
        let file = read_cloud_file(&inner.data_dir, core.secrets());
        let entry = file.by_root(root).ok_or_else(|| "that workspace isn't connected".to_string())?;
        Ok((entry.endpoint.clone(), entry.token.clone(), entry.domain.clone(), inner.device.clone()))
    })?;
    let remote = HttpRemote::new(&endpoint, &token, &device.id, &core.client);
    Ok(WorkspaceCall { remote, endpoint, domain, device })
}

/* ---------- The commands ---------- */

/// Every connected workspace's status — the frontend's whole model.
pub fn cloud_status(core: &Arc<Core>) -> Result<StatusList<CloudStatus>, String> {
    with_inner(core, |inner| Ok(list_of(&inner.statuses)))
}

/// 32 random bytes, hex: a fresh key for the domain, which the setup and
/// recovery prompts hand the agent and `cloud_recover` then trades.
pub fn cloud_mint_token() -> String {
    scan::random_token()
}

/// Split one paste into the two halves of an invite — the address and the
/// code — so the redeem screen fills both boxes from whatever arrived: the
/// line as it was sent, the whole chat message around it, or one half on its
/// own. Pure: it touches no domain and no file.
pub fn cloud_parse_invite(text: String) -> invite::Pasted {
    invite::parse_pasted(&text)
}

/// Trade a code for this Mac's own credential — an invite somebody sent, or
/// a device code from another device of this person's own. To the domain the
/// two are one thing, and so they are here.
///
/// The one command that runs before this Mac holds any credential at all,
/// which inverts the order every other entrance uses: redeem first, then
/// probe with what the redeem minted. A joining device cannot ask a domain
/// anything until it has a token, because `/api/meta` is inside the gate
/// and `POST /api/auth/join` is the only route above it.
///
/// It writes nothing and spawns nothing: `cloud_join` (a download) or
/// `cloud_resume` (the open folder is already that workspace) takes the
/// token this answers.
pub async fn cloud_redeem(core: &Arc<Core>, endpoint: String, code: String) -> Result<Redeemed, String> {
    let endpoint = normalize_endpoint(&endpoint)?;
    let domain = domain_of(&endpoint).unwrap_or_else(|| endpoint.clone());
    let device = with_inner(core, |inner| {
        refuse_held(core, inner, &domain, "code")?;
        Ok(inner.device.clone())
    })?;
    let Some(canonical) = invite::normalize_code(&code) else {
        return Err("that isn't a Doklin code — one looks like dkln-K7QM2-9XVR4-8TBHN-3WGYD".into());
    };
    // No token, on purpose: there is none yet, and the route that answers
    // this is the one above the worker's auth gate.
    let remote = HttpRemote::new(&endpoint, "", &device.id, &core.client);
    let redeemed = remote.redeem(&canonical, &device.name).await.map_err(|e| describe_redeem(&domain, e))?;
    Ok(Redeemed {
        endpoint,
        token: redeemed.token,
        member_id: redeemed.member.id,
        email: redeemed.member.email,
        name: redeemed.member.name,
    })
}

/// A failed redeem in words. `Unauthorized` is the one that carries weight:
/// the worker answers unknown and expired identically on purpose — a caller
/// learns whether a code works, never whether it once existed or whom it was
/// for — so this sentence has to cover both without guessing between them.
fn describe_redeem(domain: &str, e: remote::RemoteError) -> String {
    match e {
        remote::RemoteError::Unauthorized => {
            "that code doesn't work — it may have been used already, or run out. Get a fresh one.".into()
        }
        other => flows::describe(domain, other.into()),
    }
}

/// Trade the domain's key — the one an agent has just set on the worker with
/// the Cloudflare account — for this device's own sign-in as the superadmin:
/// `email`'s person, who becomes it. How a workspace gets its first device,
/// and the way back in after every device is lost. The key is spent here, so
/// the token comes back for `cloud_connect` (a fresh domain), `cloud_join` or
/// `cloud_resume` to use, and a step after this that fails is retried with
/// it — never with the key again.
pub async fn cloud_recover(
    core: &Arc<Core>,
    endpoint: String,
    key: String,
    email: String,
    name: Option<String>,
) -> Result<Redeemed, String> {
    let endpoint = normalize_endpoint(&endpoint)?;
    let domain = domain_of(&endpoint).unwrap_or_else(|| endpoint.clone());
    let device = with_inner(core, |inner| {
        refuse_held(core, inner, &domain, "key")?;
        Ok(inner.device.clone())
    })?;
    let remote = HttpRemote::new(&endpoint, key.trim(), &device.id, &core.client);
    let name = name.as_deref().map(str::trim).filter(|n| !n.is_empty());
    let traded = remote
        .recover(email.trim(), name, &device.name)
        .await
        .map_err(|e| describe_recover(&domain, e))?;
    Ok(Redeemed {
        endpoint,
        token: traded.token,
        member_id: traded.member.id,
        email: traded.member.email,
        name: traded.member.name,
    })
}

/// A failed trade in words. A key works once, and a wrong one is refused the
/// same way, so `Unauthorized` covers both without guessing between them.
fn describe_recover(domain: &str, e: remote::RemoteError) -> String {
    match e {
        remote::RemoteError::Unauthorized => format!(
            "{} didn't take that key — a key works once, so it may have been used already, or the agent's step didn't finish. Make a fresh one and run the prompt again.",
            domain
        ),
        other => flows::describe(domain, other.into()),
    }
}

/// Ask a domain what it is before touching anything: the worker's version
/// and whether it already holds a workspace.
pub async fn cloud_probe(core: &Arc<Core>, endpoint: String, token: String) -> Result<Probe, String> {
    let endpoint = normalize_endpoint(&endpoint)?;
    let domain = domain_of(&endpoint).unwrap_or_else(|| endpoint.clone());
    let device = with_inner(core, |inner| Ok(inner.device.clone()))?;
    let remote = HttpRemote::new(&endpoint, token.trim(), &device.id, &core.client);
    let meta = remote.meta().await.map_err(|e| flows::describe(&domain, e.into()))?;
    Ok(Probe {
        worker_version: meta.version,
        bundled_version: BUNDLED_WORKER_VERSION,
        workspace: meta.workspace,
    })
}

/// The copy of `endpoint`'s workspace this device already has, if any —
/// what the setup wizard asks before it trades a code or a key, which
/// `cloud_redeem` and `cloud_recover` would refuse to spend on it. None for
/// an address that doesn't parse: the trade says what is wrong with it.
pub fn cloud_held(core: &Arc<Core>, endpoint: String) -> Result<Option<HeldWorkspace>, String> {
    let Ok(endpoint) = normalize_endpoint(&endpoint) else { return Ok(None) };
    let domain = domain_of(&endpoint).unwrap_or(endpoint);
    with_inner(core, |inner| {
        let Some(w) = held_entry(core, inner, &domain) else { return Ok(None) };
        let revoked = inner
            .statuses
            .lock()
            .map(|table| table.get(&w.root).is_some_and(|s| s.phase == Phase::Revoked))
            .unwrap_or(false);
        let syncs = !revoked && Path::new(&w.root).is_dir();
        Ok(Some(HeldWorkspace { root: w.root, name: w.name, domain: w.domain, syncs }))
    })
}

/// The marker a folder carries, if any — what the setup wizard reads to
/// offer "resume syncing this folder" when a domain already holds the
/// workspace the folder is.
pub fn cloud_marker(root: String) -> Option<Marker> {
    read_marker(Path::new(&root))
}

/// A one-time code for another device of this person's own — a second Mac,
/// an iPhone. Minted and hashed here, as an invite's is: only its sha256
/// goes up, and the line comes back once, in the answer. Whoever pastes it
/// joins as this person, on a credential of its own that can be signed out
/// without touching this one.
pub async fn cloud_device_code(core: &Arc<Core>, root: String) -> Result<DeviceCode, String> {
    let call = workspace_call(core, &root)?;
    let canonical = invite::random_code();
    let code = invite::format_code(&canonical);
    let expires_at = invite::device_code_expires_at(scan::now_ms());
    call.remote
        .device_code(&invite::code_hash(&canonical), expires_at)
        .await
        .map_err(|e| describe_people(&call.domain, e))?;
    Ok(DeviceCode { blob: invite::blob(&call.endpoint, &code), code, expires_at })
}

/// Invite someone to this workspace by email (owner only): the code is
/// minted here, hashed here, and only its sha256 goes up — a worker log, a
/// database backup and the request body are all incapable of letting anyone
/// in. The code comes back once, in the answer, and nothing stores it.
///
/// Re-inviting an address reaches the same person: their row is found by
/// their email, and the invite they had stops working the moment this one is
/// made. That is what "they lost the code" costs — one call, same member.
pub async fn cloud_invite(
    core: &Arc<Core>,
    root: String,
    email: String,
    name: Option<String>,
    days: Option<u32>,
) -> Result<Invited, String> {
    let call = workspace_call(core, &root)?;
    let canonical = invite::random_code();
    let code = invite::format_code(&canonical);
    let record = call
        .remote
        .create_invite(
            email.trim(),
            name.as_deref().map(str::trim).filter(|n| !n.is_empty()),
            &invite::code_hash(&canonical),
            invite::expires_at(scan::now_ms(), days),
        )
        .await
        .map_err(|e| describe_people(&call.domain, e))?;

    Ok(Invited { blob: invite::blob(&call.endpoint, &code), code, invite: record })
}

/// Who is on this workspace, who this Mac is among them and what it may do
/// about it — the whole People view in one answer, so
/// the panel never draws half a roster.
pub async fn cloud_people(core: &Arc<Core>, root: String) -> Result<People, String> {
    let call = workspace_call(core, &root)?;
    let people = people_of(&call.remote, &call.device.id, &call.domain).await?;
    // The engine learned what this Mac may do when it last probed, and a role
    // can have changed since. Whoever opens this view is looking at the
    // answer; have the engine ask again, so the rest of the panel agrees.
    let _ = with_inner(core, |inner| {
        if let Some(handle) = inner.engines.get(&root) {
            let _ = handle.tx.send(EngineCmd::Probe);
        }
        Ok(())
    });
    Ok(people)
}

/// The workspaces taken off this Mac since the app started — what a window
/// asks once it is up, in case one left before it was listening
/// (`access_removed`). Never drained: every window asks for itself, and each
/// knows which of these it has already shown.
pub fn cloud_removed(core: &Arc<Core>) -> Result<Vec<Removed>, String> {
    with_inner(core, |inner| Ok(inner.removed.clone()))
}

/// Make someone an owner, or a member again (an owner's to do). Every Mac
/// they are signed in on carries the new role on its next request. The
/// domain refuses the caller's own row and the superadmin's, and its sentence
/// says which.
pub async fn cloud_set_role(
    core: &Arc<Core>,
    root: String,
    member_id: String,
    role: String,
) -> Result<remote::MemberRecord, String> {
    let call = workspace_call(core, &root)?;
    call.remote.set_member_role(&member_id, &role).await.map_err(|e| describe_people(&call.domain, e))
}

/// Take a person off this workspace: their row, the invite they had and every
/// Mac they signed in on, in one batch. Each of those Macs is refused on its
/// very next request — the bearer resolves through the table the batch
/// emptied, so there is no session left to expire — and, told why, deletes
/// its copy of the workspace (`access_removed`).
pub async fn cloud_revoke_person(core: &Arc<Core>, root: String, member_id: String) -> Result<(), String> {
    let call = workspace_call(core, &root)?;
    revoked(&call.domain, call.remote.delete_member(&member_id).await)
}

/// Sign one device out — one of this person's own, or as an owner anybody's
/// — leaving the person and their other devices alone; that device deletes
/// its copy when it hears. What is named here is not the credential — the
/// domain never had it in the clear — it is the row that resolves it.
pub async fn cloud_revoke_device(core: &Arc<Core>, root: String, token_id: String) -> Result<(), String> {
    let call = workspace_call(core, &root)?;
    revoked(&call.domain, call.remote.sign_out_device(&token_id).await)
}

/// Withdraw a code nobody has traded in yet. The person's row stays: they
/// were invited, not signed in, and inviting them again reaches it.
pub async fn cloud_withdraw_invite(core: &Arc<Core>, root: String, invite_id: String) -> Result<(), String> {
    let call = workspace_call(core, &root)?;
    revoked(&call.domain, call.remote.delete_invite(&invite_id).await)
}

/// The People view's whole answer: who this Mac is, then the lists its role
/// may read.
///
/// Generic over the remote so the in-memory worker can prove the part that
/// carries the design: what a Mac may do is asked of the domain every time
/// the view opens, never remembered. `cloud.json` holds a credential, not a
/// claim about one — a role is the person's, and an owner can change it while
/// this Mac is asleep. Each list is asked for only when `you.can` says it
/// will be answered, so a member's view costs no refusals.
async fn people_of<R: remote::Remote>(remote: &R, device_id: &str, domain: &str) -> Result<People, String> {
    let meta = remote.meta().await.map_err(|e| describe_people(domain, e))?;
    let you = meta.you.ok_or_else(|| format!("{} didn't say who this device is — try again in a moment.", domain))?;
    let may = |action: &str| you.can.iter().any(|held| held == action);
    let (members, invites, devices) = tokio::try_join!(
        async { if may("people.see") { remote.list_members().await } else { Ok(Vec::new()) } },
        async { if may("people.invite") { remote.list_invites().await } else { Ok(Vec::new()) } },
        async { if may("devices.own") { remote.list_devices().await } else { Ok(Vec::new()) } },
    )
    .map_err(|e| describe_people(domain, e))?;
    Ok(People {
        role: you.role,
        me: you.member_id,
        can: you.can,
        device_id: device_id.to_string(),
        token_id: you.token_id,
        members,
        invites,
        devices,
    })
}

/// A failed people call in words. `NotFound` is the row the call named
/// being gone — somebody removed it first — which `flows::describe` would
/// read as "that domain holds no workspace yet".
fn describe_people(domain: &str, e: remote::RemoteError) -> String {
    match e {
        remote::RemoteError::NotFound => {
            format!("That isn't on {} any more — somebody may have removed it already.", domain)
        }
        other => flows::describe(domain, other.into()),
    }
}

/// A revocation's answer, where `NotFound` is success: the row is gone, which
/// is what was asked for.
fn revoked(domain: &str, r: remote::RemoteResult<()>) -> Result<(), String> {
    match r {
        Ok(()) | Err(remote::RemoteError::NotFound) => Ok(()),
        Err(e) => Err(describe_people(domain, e)),
    }
}

/* ---------- Agents ---------- */

/// A fresh login code and the line that carries it. The code is minted and
/// hashed here, exactly as an invite's is: only its sha256 goes up, so a
/// worker log, a database backup and the request body are all incapable of
/// logging anything in.
fn mint_agent_login(endpoint: &str) -> (AgentLogin, String) {
    let canonical = invite::random_code();
    let code = invite::format_agent_code(&canonical);
    let login = AgentLogin {
        line: invite::agent_login_line(endpoint, &code),
        code,
        expires_at: invite::agent_code_expires_at(scan::now_ms()),
    };
    (login, invite::code_hash(&canonical))
}

/// A failed agent call in words. As with people, `NotFound` is the agent
/// the call named being gone.
fn describe_agents(domain: &str, e: remote::RemoteError) -> String {
    match e {
        remote::RemoteError::NotFound => {
            format!("That agent isn't on {} any more — somebody may have removed it already.", domain)
        }
        other => flows::describe(domain, other.into()),
    }
}

/// The permissions as the worker spells them, with nothing it would refuse.
fn clean_scopes(scopes: Vec<String>) -> Vec<String> {
    const KNOWN: [&str; 4] = ["read", "comment", "edit", "publish"];
    KNOWN.iter().filter(|k| **k == "read" || scopes.iter().any(|s| s == *k)).map(|k| k.to_string()).collect()
}

/// This person's agents — and, for an owner, everybody's and the workspace
/// agents: whose each is, what it may do, the machines it is logged in on,
/// and for one they may log in whether a login code is still waiting.
pub async fn cloud_agents(core: &Arc<Core>, root: String) -> Result<remote::AgentLists, String> {
    let call = workspace_call(core, &root)?;
    call.remote.list_agents().await.map_err(|e| describe_agents(&call.domain, e))
}

/// Add an agent of this person's own — or, with `workspace`, a workspace
/// agent, which only an owner makes — and mint the code its first machine
/// logs in with. The line comes back once, in the answer, and nothing stores
/// it.
pub async fn cloud_agent_add(
    core: &Arc<Core>,
    root: String,
    name: String,
    scopes: Vec<String>,
    workspace: bool,
) -> Result<AgentAdded, String> {
    let call = workspace_call(core, &root)?;
    let name = name.trim();
    if name.is_empty() {
        return Err("give the agent a name — it is what its comments and changes are signed with".into());
    }
    let (login, hash) = mint_agent_login(&call.endpoint);
    let agent = call
        .remote
        .create_agent(name, &clean_scopes(scopes), &hash, login.expires_at, workspace)
        .await
        .map_err(|e| describe_agents(&call.domain, e))?;
    Ok(AgentAdded { agent, login })
}

/// A new login code for one of this person's agents, or as an owner a
/// workspace agent — for another machine, or because the first one ran out.
/// Whatever code it had stops working.
pub async fn cloud_agent_code(core: &Arc<Core>, root: String, agent_id: String) -> Result<AgentLogin, String> {
    let call = workspace_call(core, &root)?;
    let (login, hash) = mint_agent_login(&call.endpoint);
    call.remote
        .new_agent_code(&agent_id, &hash, login.expires_at)
        .await
        .map_err(|e| describe_agents(&call.domain, e))?;
    Ok(login)
}

/// Rename one of this person's agents, or change what it may do. The agent
/// finds out on its next request: its permissions are read off its row
/// every time.
pub async fn cloud_agent_update(
    core: &Arc<Core>,
    root: String,
    agent_id: String,
    name: Option<String>,
    scopes: Option<Vec<String>>,
) -> Result<(), String> {
    let call = workspace_call(core, &root)?;
    let name = name.as_deref().map(str::trim).filter(|n| !n.is_empty());
    let scopes = scopes.map(clean_scopes);
    call.remote
        .update_agent(&agent_id, name, scopes.as_deref())
        .await
        .map_err(|e| describe_agents(&call.domain, e))
}

/// Remove an agent — one's own, or as an owner anybody's: its row, its
/// pending code and every machine it is logged in on. Each of them is
/// refused on its very next request.
pub async fn cloud_agent_remove(core: &Arc<Core>, root: String, agent_id: String) -> Result<(), String> {
    let call = workspace_call(core, &root)?;
    agent_gone(&call.domain, call.remote.delete_agent(&agent_id).await)
}

/// Log one machine out, leaving the agent and its other machines alone.
pub async fn cloud_agent_revoke_machine(
    core: &Arc<Core>,
    root: String,
    agent_id: String,
    token_id: String,
) -> Result<(), String> {
    let call = workspace_call(core, &root)?;
    agent_gone(&call.domain, call.remote.delete_agent_machine(&agent_id, &token_id).await)
}

/// A removal's answer, where `NotFound` is success — the row is gone, which
/// is what was asked for (see `revoked`).
fn agent_gone(domain: &str, r: remote::RemoteResult<()>) -> Result<(), String> {
    match r {
        Ok(()) | Err(remote::RemoteError::NotFound) => Ok(()),
        Err(e) => Err(describe_agents(domain, e)),
    }
}

/// The domain's worker: what it runs, whether it holds a Cloudflare token to
/// update itself with, the latest release, and its update (worker.rs).
pub async fn cloud_worker_status(core: &Arc<Core>, root: String) -> Result<remote::WorkerAnswer, String> {
    let call = workspace_call(core, &root)?;
    call.remote.worker_status().await.map_err(|e| worker::describe(&call.domain, e))
}

/// Give the domain's worker the Cloudflare token it updates itself with:
/// what the superadmin pasted, the token or Cloudflare's command that tests
/// it. The worker keeps it as its own secret; this device keeps nothing.
pub async fn cloud_worker_connect(core: &Arc<Core>, root: String, paste: String) -> Result<remote::WorkerAnswer, String> {
    let call = workspace_call(core, &root)?;
    call.remote.worker_connect(&paste).await.map_err(|e| worker::describe(&call.domain, e))
}

/// What the domain's Cloudflare account has used, as Cloudflare's analytics
/// count it, against its plan's allowances (cloud-worker/src/usage.ts): the
/// superadmin's and the owners' to see, asked only while they look.
pub async fn cloud_usage(core: &Arc<Core>, root: String) -> Result<remote::UsageAnswer, String> {
    let call = workspace_call(core, &root)?;
    call.remote.usage().await.map_err(|e| worker::describe_usage(&call.domain, e))
}

/// Update the domain's worker to the latest release, step by step, saying
/// how far it is in `cloud-progress` (worker.rs). Answers the worker's
/// status after; the engine then reads the new version off the domain.
pub async fn cloud_worker_update(core: &Arc<Core>, root: String) -> Result<remote::WorkerAnswer, String> {
    let call = workspace_call(core, &root)?;
    let events = core.events();
    let updated = worker::update(&call.remote, &root, events.as_ref(), worker::PATIENCE).await.map_err(|e| worker::describe(&call.domain, e));
    with_inner(core, |inner| {
        if let Some(h) = inner.engines.get(&root) {
            let _ = h.tx.send(EngineCmd::Probe);
        }
        Ok(())
    })?;
    updated
}

/// Connect a folder to a fresh domain: bind, upload everything, remember
/// the pair (cloud.json + the marker), start the engine. Answers the
/// workspace id.
pub async fn cloud_connect(
    core: &Arc<Core>,
    root: String,
    endpoint: String,
    token: String,
    name: String,
) -> Result<String, String> {
    let root_path = PathBuf::from(&root);
    if !root_path.is_dir() {
        return Err("that folder doesn't exist".into());
    }
    let endpoint = normalize_endpoint(&endpoint)?;
    let domain = domain_of(&endpoint).unwrap_or_else(|| endpoint.clone());
    let token = token.trim().to_string();
    let (data_dir, device) = with_inner(core, |inner| {
        check_root_free(core, inner, &root_path)?;
        check_domain_free(core, inner, &domain, &root_path)?;
        Ok((inner.data_dir.clone(), inner.device.clone()))
    })?;
    if let Some(marker) = read_marker(&root_path) {
        if marker.domain != domain {
            return Err(format!(
                "this folder already belongs to {} — resume it there, or disconnect it first",
                marker.domain
            ));
        }
    }
    // Asked before the domain is bound: a folder that could not move into the
    // Library layout (`layout::begin`) is not connected.
    if read_marker(&root_path).is_none_or(|marker| marker.layout.is_none()) && layout::holds_library(&root_path) {
        return Err(
            "This folder already holds something called “Library”, which is the folder Doklin keeps what everyone shares in. Rename it, then connect again."
                .to_string(),
        );
    }
    let folder_name = root_path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let name = clean_name(&name, if folder_name.is_empty() { "Notes" } else { &folder_name });

    let remote = Arc::new(HttpRemote::new(&endpoint, &token, &device.id, &core.client));
    // The upload is signed with the person this token signs in as.
    let meta = remote.meta().await.map_err(|e| flows::describe(&domain, e.into()))?;
    let me = meta
        .you
        .map(|you| you.member_id)
        .ok_or_else(|| format!("{} didn't say who this device signs in as — try again in a moment.", domain))?;
    let bound = flows::bind_domain(&remote, &name, &device.name)
        .await
        .map_err(|e| flows::describe(&domain, e))?;
    let ws_id = bound.workspace.id.clone();
    // The marker goes down the moment the domain is ours: a connect that
    // dies mid-upload leaves a folder that can be resumed, not a bound
    // domain nothing remembers. Then the folder's files move into Library,
    // and Library is what goes up: a connect that dies after the move leaves
    // a folder the next try takes as moved.
    // A folder that was connected before keeps how far it has moved: one
    // already in the Library layout must not move into it again.
    let layout = read_marker(&root_path).and_then(|marker| marker.layout);
    write_marker(&root_path, &Marker { domain: domain.clone(), ws_id: ws_id.clone(), layout })?;
    move_open_folder(core, &root).await?;

    let sdir = state_dir(&data_dir, &ws_id);
    let _ = std::fs::remove_dir_all(&sdir);
    let events = core.events();
    let library = space::top(&root_path, space::LIBRARY_DIR);
    let state = flows::seed_upload(&remote, &library, &sdir, &me, &events, &root)
        .await
        .map_err(|e| flows::describe(&domain, e))?;
    write_json(&sdir.join("state.json"), &state).map_err(|e| format!("save the sync state: {}", e))?;

    record_and_spawn(core, WorkspaceEntry { root, domain, endpoint, ws_id: ws_id.clone(), name, token })?;
    Ok(ws_id)
}

/// Download a domain's workspace into a folder of its own under
/// `Setup::join_dir` and start syncing it — how a device joins a workspace,
/// whether somebody invited it, it is another device of the person's, or the
/// superadmin is recovering it. No folder is asked for. Answers the new
/// folder's path.
pub async fn cloud_join(core: &Arc<Core>, endpoint: String, token: String) -> Result<String, String> {
    let endpoint = normalize_endpoint(&endpoint)?;
    let domain = domain_of(&endpoint).unwrap_or_else(|| endpoint.clone());
    let token = token.trim().to_string();
    let parent = core.join_dir.clone().ok_or_else(|| "couldn't find your home folder".to_string())?;
    let (data_dir, device) = with_inner(core, |inner| Ok((inner.data_dir.clone(), inner.device.clone())))?;

    let remote = Arc::new(HttpRemote::new(&endpoint, &token, &device.id, &core.client));
    let meta = remote.meta().await.map_err(|e| flows::describe(&domain, e.into()))?;
    let Some(workspace) = meta.workspace else {
        return Err(flows::describe(&domain, flows::FlowError::NotBound));
    };
    std::fs::create_dir_all(&parent).map_err(|e| format!("create {}: {}", parent.display(), e))?;
    let dest = free_folder(&parent, &workspace.name);
    let root = dest.to_string_lossy().to_string();
    with_inner(core, |inner| {
        check_root_free(core, inner, &dest)?;
        check_domain_free(core, inner, &domain, &dest)
    })?;

    let sdir = state_dir(&data_dir, &workspace.id);
    let _ = std::fs::remove_dir_all(&sdir);
    let events = core.events();
    let state = flows::seed_download(&remote, &dest.join(space::LIBRARY_DIR), &sdir, &events, &root)
        .await
        .map_err(|e| flows::describe(&domain, e))?;
    write_json(&sdir.join("state.json"), &state).map_err(|e| format!("save the sync state: {}", e))?;
    write_marker(
        &dest,
        &Marker { domain: domain.clone(), ws_id: workspace.id.clone(), layout: Some(layout::MY_FILES.to_string()) },
    )?;

    record_and_spawn(
        core,
        WorkspaceEntry {
            root: root.clone(),
            domain,
            endpoint,
            ws_id: workspace.id,
            name: workspace.name,
            token,
        },
    )?;
    Ok(root)
}

/// A folder carrying the marker of the workspace this domain holds — a
/// reinstall, a restore from a backup — adopts it in place: the engine
/// starts from empty state, and its first cycle reconciles file by file.
/// Answers the workspace id.
pub async fn cloud_resume(
    core: &Arc<Core>,
    root: String,
    endpoint: String,
    token: String,
) -> Result<String, String> {
    let root_path = PathBuf::from(&root);
    if !root_path.is_dir() {
        return Err("that folder doesn't exist".into());
    }
    let endpoint = normalize_endpoint(&endpoint)?;
    let domain = domain_of(&endpoint).unwrap_or_else(|| endpoint.clone());
    let token = token.trim().to_string();
    let (data_dir, device) = with_inner(core, |inner| {
        check_root_free(core, inner, &root_path)?;
        check_domain_free(core, inner, &domain, &root_path)?;
        Ok((inner.data_dir.clone(), inner.device.clone()))
    })?;
    let Some(marker) = read_marker(&root_path) else {
        return Err("this folder carries no cloud marker — download the workspace into a new folder instead".into());
    };
    if marker.domain != domain {
        return Err(format!("this folder belongs to {}, not {}", marker.domain, domain));
    }

    let remote = HttpRemote::new(&endpoint, &token, &device.id, &core.client);
    let meta = remote.meta().await.map_err(|e| flows::describe(&domain, e.into()))?;
    let Some(workspace) = meta.workspace else {
        return Err(flows::describe(&domain, flows::FlowError::NotBound));
    };
    if workspace.id != marker.ws_id {
        return Err(format!(
            "{} now holds a different workspace (\"{}\") than this folder came from",
            domain, workspace.name
        ));
    }

    // A folder disconnected before it moved into the Library layout moves
    // now, before its engine starts — and one left in the layout from before
    // sharing in place is brought to this one (ONE-TIME, layout.rs).
    move_open_folder(core, &root).await?;
    if layout::from_library(&root_path, &data_dir)? {
        with_inner(core, |inner| {
            inner.layout_moved.push(root.clone());
            Ok(())
        })?;
    }

    let sdir = state_dir(&data_dir, &workspace.id);
    let _ = std::fs::remove_dir_all(&sdir);
    let _ = std::fs::create_dir_all(sdir.join("base"));
    record_and_spawn(
        core,
        WorkspaceEntry { root, domain, endpoint, ws_id: workspace.id.clone(), name: workspace.name, token },
    )?;
    Ok(workspace.id)
}

/// The move into the Library layout (layout.rs) for a folder a window may
/// have open, which no engine syncs yet: once the move has begun nothing
/// versions the folder's root, so its versioner captures what it holds and
/// stops before any file moves, and Library's starts once they all have.
async fn move_open_folder(core: &Arc<Core>, root: &str) -> Result<(), String> {
    let path = PathBuf::from(root);
    if !layout::begin(&path)? {
        return Ok(());
    }
    crate::versions::release_root(core, root).await;
    let data_dir = core.data_dir.clone();
    tokio::task::spawn_blocking(move || layout::finish(&path, &data_dir))
        .await
        .map_err(|_| "Doklin couldn't move this folder's files into Library.".to_string())??;
    crate::versions::reconcile(core);
    Ok(())
}

/// Forget a workspace on this Mac: the engine stops, the entry and the
/// sync state go; the folder, its marker and the cloud stay.
pub async fn cloud_disconnect(core: &Arc<Core>, root: String) -> Result<(), String> {
    // The engine first, so nothing is mid-request with a credential that is
    // about to stop resolving.
    let held = with_inner(core, |inner| {
        stop_engine(core, inner, &root);
        let file = read_cloud_file(&inner.data_dir, core.secrets());
        Ok(file.by_root(&root).map(|w| (w.endpoint.clone(), w.token.clone(), inner.device.id.clone())))
    })?;
    // This Mac's sign-in ends with it: the token is about to be forgotten,
    // and a row nobody holds would sit among its person's devices for good.
    // Best effort and bounded — a Mac that cannot reach the domain
    // disconnects all the same, and the row is then theirs to sign out from
    // another device.
    if let Some((endpoint, token, device_id)) = held {
        let remote = HttpRemote::new(&endpoint, &token, &device_id, &core.client);
        let _ = tokio::time::timeout(END_SESSION_WAIT, remote.end_session()).await;
    }
    forget_workspace(core, &root)
}

/// Take a workspace off this device because its person said so: the sign-in
/// ends, as with Disconnect, and the copy goes, as when access is taken away
/// (`delete_copy`). For a device whose folders nobody reaches but through the
/// app — the iPhone — where a copy left behind is storage nobody can see or
/// clear. Whatever had not reached the domain yet goes with it. True when no
/// folder is left.
pub async fn cloud_leave(core: &Arc<Core>, root: String) -> Result<bool, String> {
    let entry = with_inner(core, |inner| Ok(read_cloud_file(&inner.data_dir, core.secrets()).by_root(&root).cloned()))?
        .ok_or_else(|| "that workspace isn't connected".to_string())?;
    cloud_disconnect(core, root).await?;
    Ok(delete_copy(core, &entry).await)
}

/// How long Disconnect waits on the domain to end this Mac's sign-in before
/// forgetting the workspace regardless.
const END_SESSION_WAIT: Duration = Duration::from_secs(5);

/// Drop a workspace's entry and sync state from this Mac, engine stopped.
/// The folder and its marker are not touched.
fn forget_workspace(core: &Arc<Core>, root: &str) -> Result<(), String> {
    with_inner(core, |inner| {
        stop_engine(core, inner, root);
        let mut file = read_cloud_file(&inner.data_dir, core.secrets());
        let ws_id = file.by_root(root).map(|w| w.ws_id.clone());
        file.remove_root(root);
        write_cloud_file(&inner.data_dir, &file, core.secrets())?;
        if let Some(ws_id) = ws_id {
            let _ = std::fs::remove_dir_all(state_dir(&inner.data_dir, &ws_id));
        }
        emit_statuses(core.events().as_ref(), &inner.statuses);
        Ok(())
    })
}

pub fn cloud_sync_now(core: &Arc<Core>, root: String) -> Result<(), String> {
    with_inner(core, |inner| {
        if let Some(h) = inner.engines.get(&root) {
            let _ = h.tx.send(EngineCmd::SyncNow);
        }
        Ok(())
    })
}

pub fn cloud_pause(core: &Arc<Core>, root: String, paused: bool) -> Result<(), String> {
    with_inner(core, |inner| {
        if let Some(h) = inner.engines.get(&root) {
            let _ = h.tx.send(EngineCmd::Pause(paused));
        }
        Ok(())
    })
}

/// The many-new-documents question, answered: `sync` true sends them (and
/// lifts this device's bulk wait for the day), false leaves them on this
/// device until more arrive or *Sync now*.
pub fn cloud_confirm_adds(core: &Arc<Core>, root: String, sync: bool) -> Result<(), String> {
    with_inner(core, |inner| {
        if let Some(h) = inner.engines.get(&root) {
            let _ = h.tx.send(EngineCmd::ConfirmAdds(sync));
        }
        Ok(())
    })
}

/// *Send them now*: this device's big changes go today after all, past its
/// own daily allowance. Never past its ceiling, nor everyone's limits.
pub fn cloud_lift_wait(core: &Arc<Core>, root: String) -> Result<(), String> {
    with_inner(core, |inner| {
        if let Some(h) = inner.engines.get(&root) {
            let _ = h.tx.send(EngineCmd::LiftWait);
        }
        Ok(())
    })
}

/// The Cloudflare plan the domain's account is on — `free` or `paid` — which
/// every limit is derived from. The superadmin's to say (`workspace.manage`).
pub async fn cloud_set_plan(core: &Arc<Core>, root: String, plan: String) -> Result<(), String> {
    if plan != "free" && plan != "paid" {
        return Err("A plan is Free or Workers Paid.".to_string());
    }
    let call = workspace_call(core, &root)?;
    call.remote.set_plan(&plan).await.map_err(|e| match e {
        remote::RemoteError::Forbidden => "Only the superadmin can change the Cloudflare plan.".to_string(),
        other => flows::describe(&call.domain, other.into()),
    })?;
    // The engine reads the new limits off the domain, as it reads them always.
    with_inner(core, |inner| {
        if let Some(h) = inner.engines.get(&root) {
            let _ = h.tx.send(EngineCmd::Probe);
        }
        Ok(())
    })
}

/// Whether the domain tells phones whose app is closed: on until the
/// superadmin says otherwise (`workspace.manage`). What a device signed up
/// with stays as it is either way, so turning it on again tells them at once.
pub async fn cloud_set_workspace_push(core: &Arc<Core>, root: String, on: bool) -> Result<(), String> {
    let call = workspace_call(core, &root)?;
    call.remote.set_workspace_push(on).await.map_err(|e| match e {
        remote::RemoteError::Forbidden => "Only the superadmin can change whether phones are notified.".to_string(),
        remote::RemoteError::NotFound => "This workspace's worker needs an update before it can notify phones.".to_string(),
        other => flows::describe(&call.domain, other.into()),
    })?;
    // The status says what the domain says: read it again.
    with_inner(core, |inner| {
        if let Some(h) = inner.engines.get(&root) {
            let _ = h.tx.send(EngineCmd::Probe);
        }
        Ok(())
    })
}

/// A window gained focus or lost it; `folder` is the folder it shows, if
/// any. Every engine then hears whether a focused window shows its
/// workspace — what its poll's cadence follows.
pub fn cloud_set_focus(core: &Arc<Core>, window: &str, folder: Option<String>, focused: bool) -> Result<(), String> {
    with_inner(core, |inner| {
        if focused {
            inner.focus.insert(window.to_string(), folder);
        } else {
            inner.focus.remove(window);
        }
        for h in inner.engines.values() {
            let seen = inner.focus.values().flatten().any(|f| Path::new(f).starts_with(&h.root));
            let _ = h.tx.send(EngineCmd::Focus(seen));
        }
        Ok(())
    })
}

/// The user confirmed a mass deletion was intentional — let it propagate.
pub fn cloud_confirm_deletes(core: &Arc<Core>, root: String) -> Result<(), String> {
    with_inner(core, |inner| {
        if let Some(h) = inner.engines.get(&root) {
            let _ = h.tx.send(EngineCmd::ConfirmDeletes);
        }
        Ok(())
    })
}

/// A window reports which document it is editing (or none). Every engine
/// then hears the freshest path any window is editing under its root — so
/// a second window switching to a draft doesn't clear the first one's
/// presence.
pub fn cloud_set_activity(core: &Arc<Core>, window: &str, path: Option<String>) -> Result<(), String> {
    with_inner(core, |inner| {
        inner.activity_seq += 1;
        let seq = inner.activity_seq;
        inner.activity.insert(window.to_string(), (path, seq));
        for h in inner.engines.values() {
            let freshest = inner
                .activity
                .values()
                .filter_map(|(p, seq)| p.as_ref().map(|p| (p, *seq)))
                .filter(|(p, _)| Path::new(p).starts_with(&h.root))
                .max_by_key(|(_, seq)| *seq)
                .map(|(p, _)| p.clone());
            let _ = h.tx.send(EngineCmd::SetActivity(freshest));
        }
        Ok(())
    })
}

/// *Take over* on a document another Mac holds: the
/// engine for `root` claims it on its next beat, from whoever has it. Advisory
/// like the lease itself — the Mac it is taken from goes view-only on its next
/// poll, and anything both typed in between merges as any overlap does.
pub fn cloud_take_over(core: &Arc<Core>, root: String, path: String) -> Result<(), String> {
    with_inner(core, |inner| {
        if let Some(h) = inner.engines.get(&root) {
            let _ = h.tx.send(EngineCmd::TakeOver(path));
        }
        Ok(())
    })
}

/// Publish a document. Answers the slug; the page is queued and rides the
/// next change the domain takes, so publishing works offline. A folder has no page.
pub async fn cloud_publish(
    core: &Arc<Core>,
    path: String,
    slug: Option<String>,
    title: Option<String>,
    desc: Option<String>,
) -> Result<String, String> {
    if Path::new(&path).is_dir() {
        return Err("Only a document has a page — publish the documents in this folder one at a time.".into());
    }
    let (tx, rel) = with_inner(core, |inner| {
        route(inner, &path).ok_or_else(|| "that path isn't in a connected workspace".to_string())
    })?;
    ask(tx, |reply| EngineCmd::Publish { req: PublishRequest { rel, slug, title, desc }, reply }).await
}

pub async fn cloud_unpublish(core: &Arc<Core>, root: String, slug: String) -> Result<(), String> {
    let tx = with_inner(core, |inner| {
        inner.engines.get(&root).map(|h| h.tx.clone()).ok_or_else(|| "that workspace isn't connected".to_string())
    })?;
    ask(tx, |reply| EngineCmd::Unpublish { slug, reply }).await
}

/// Make a published page the one at `/` (or, with no slug, have none).
pub async fn cloud_set_root(core: &Arc<Core>, root: String, slug: Option<String>) -> Result<(), String> {
    let tx = with_inner(core, |inner| {
        inner.engines.get(&root).map(|h| h.tx.clone()).ok_or_else(|| "that workspace isn't connected".to_string())
    })?;
    ask(tx, |reply| EngineCmd::SetRoot { slug, reply }).await
}

/* ---------- The tag list ---------- */

/// Put a tag in the workspace's list: the tag that was `at` — or a new one,
/// when none is called that — becomes `def`, in its place. Queued, and rides
/// the next change of the list the domain takes, so it works offline; a change of the same
/// tag on another device at once, and the later one wins. Renaming a tag or
/// a value here changes no note: the app rewrites the notes that have it.
pub async fn cloud_set_tag(core: &Arc<Core>, root: String, at: String, def: TagDef) -> Result<(), String> {
    let tx = with_inner(core, |inner| {
        inner.engines.get(&root).map(|h| h.tx.clone()).ok_or_else(|| "that workspace isn't connected".to_string())
    })?;
    ask(tx, |reply| EngineCmd::Tag { op: TagOp::Set { at, def }, reply }).await
}

/// Take a tag out of the workspace's list. The notes that have it keep their
/// line, which is then plain frontmatter.
pub async fn cloud_remove_tag(core: &Arc<Core>, root: String, name: String) -> Result<(), String> {
    let tx = with_inner(core, |inner| {
        inner.engines.get(&root).map(|h| h.tx.clone()).ok_or_else(|| "that workspace isn't connected".to_string())
    })?;
    ask(tx, |reply| EngineCmd::Tag { op: TagOp::Remove { name }, reply }).await
}

/* ---------- Links ---------- */

/// *Copy link* on the file at `path` (absolute): the link that opens it on
/// any device of anybody who can see it, and who that is. A folder has none.
pub async fn cloud_link(core: &Arc<Core>, path: String) -> Result<PageLinkCopy, String> {
    if Path::new(&path).is_dir() {
        return Err("only a file has a link, not a folder".into());
    }
    let (tx, rel, domain, ws_id) = with_inner(core, |inner| {
        let (root, tx, rel) = route_from(inner, &path)
            .ok_or_else(|| "that file isn't in a workspace that syncs, so it has no link".to_string())?;
        let file = read_cloud_file(&inner.data_dir, core.secrets());
        let entry = file.by_root(&root).ok_or_else(|| "that workspace isn't connected".to_string())?;
        Ok((tx, rel, entry.domain.clone(), entry.ws_id.clone()))
    })?;
    let linked = ask(tx, |reply| EngineCmd::LinkTo { rel, reply }).await?;
    let url = link::PageLink { domain, ws_id, space: linked.space, file: linked.file, version: None }.url();
    Ok(PageLinkCopy { url, who: linked.who })
}

/// A link followed — clicked anywhere, or handed to the app by the page it
/// goes through: the absolute path of the file it names on this device.
/// The refusal names why in words, and says the same of a page that was
/// deleted, one in a section this person is not in and one that never was.
///
/// A file this device holds is found at once, in what its engine last wrote
/// down (`located.rs`), whatever the engine is busy with. Only one that is
/// not here asks the engine, which asks the domain first: a page another
/// device wrote a moment ago reaches this one on a poll.
///
/// A Drive file's link is refused, in words: it opens in the Drive, which
/// the app goes to with what `cloud_link_target` says of it (`drive`).
pub async fn cloud_follow_link(core: &Arc<Core>, url: String) -> Result<String, String> {
    let link = page_link(&url)?;
    let (tx, root, held) = with_inner(core, |inner| {
        let file = read_cloud_file(&inner.data_dir, core.secrets());
        let entry = match file.workspaces.iter().find(|w| w.ws_id == link.ws_id) {
            Some(entry) => entry,
            None if file.workspaces.iter().any(|w| w.domain == link.domain) => {
                return Err(format!("that link is from before {} was set up again, and its page is gone", link.domain));
            }
            None => {
                return Err(format!(
                    "that page is in {}, which this {} isn't connected to",
                    link.domain, core.device_kind
                ))
            }
        };
        let handle = inner.engines.get(&entry.root).ok_or_else(|| "that workspace isn't syncing right now".to_string())?;
        Ok((handle.tx.clone(), entry.root.clone(), held_path(handle, &entry.root, &link)))
    })?;
    if let Some(path) = held {
        return Ok(path);
    }
    let rel = ask(tx, |reply| EngineCmd::Follow { space: link.space, file: link.file, reply }).await?;
    Ok(Path::new(&root).join(rel).to_string_lossy().to_string())
}

/// The link to a page in `url`: never a Drive file's, which opens in the
/// Drive and not as a page.
fn page_link(url: &str) -> Result<link::PageLink, String> {
    let link = link::PageLink::parse(url).ok_or_else(|| "that isn't a link to a page in Doklin".to_string())?;
    if link.is_drive() {
        return Err(DRIVE_LINK.to_string());
    }
    Ok(link)
}

/// What a Drive file's link followed as a page's is told.
pub const DRIVE_LINK: &str = "that link is to a file in the Drive, not a page: open it in the Drive";

/// How long a followed link's page that is not on this device yet is waited
/// for (`cloud_await_link`), and how long between asking for it.
const ARRIVAL_WAIT: Duration = Duration::from_secs(30);
const ARRIVAL_ASK: Duration = Duration::from_secs(4);

/// A followed link whose page is not on this device yet, in a workspace it
/// is connected to (`cloud_link_target` has a root and no path): waited for
/// (`await_arrival`) until it is here — the file's absolute path — or why it
/// never came. What waits shows it on its way meanwhile: the Mac's window,
/// the iPhone's arriving screen.
pub async fn cloud_await_link(core: &Arc<Core>, url: String) -> Result<String, String> {
    let link = page_link(&url)?;
    let changed = located_of(core, &link).map(|located| unit::lock(&located).changed());
    let look = || cloud_link_target(core, url.clone()).ok().and_then(|target| target.path);
    await_arrival(changed, || cloud_follow_link(core, url.clone()), look).await
}

/// A file on its way here: asked for now (`ask`, the engine, which asks its
/// domain for what it doesn't hold), again every `ARRIVAL_ASK`, and once
/// more when `ARRIVAL_WAIT` has gone by — whose words then say why it never
/// came. In between it is looked for (`look`) each time its engine writes
/// down what changed (`changed`), so it opens the moment sync brings it.
async fn await_arrival<Asked>(
    changed: Option<Arc<Notify>>,
    ask: impl Fn() -> Asked,
    look: impl Fn() -> Option<String>,
) -> Result<String, String>
where
    Asked: std::future::Future<Output = Result<String, String>>,
{
    let deadline = tokio::time::Instant::now() + ARRIVAL_WAIT;
    loop {
        // Told of every change from here on, so nothing sync brings while
        // the engine is asked goes unseen.
        let mut told = changed.as_ref().map(|changed| Box::pin(changed.notified()));
        let words = match ask().await {
            Ok(path) => return Ok(path),
            Err(words) => words,
        };
        let now = tokio::time::Instant::now();
        if now >= deadline {
            return Err(words);
        }
        let ask_again = (now + ARRIVAL_ASK).min(deadline);
        while let (Some(changed), Some(notified)) = (changed.as_ref(), told.as_mut()) {
            tokio::select! {
                _ = notified.as_mut() => {
                    notified.set(changed.notified());
                    if let Some(path) = look() {
                        return Ok(path);
                    }
                }
                _ = tokio::time::sleep_until(ask_again) => break,
            }
        }
        tokio::time::sleep_until(ask_again).await;
    }
}

/// Where the engine of the workspace `link` is in last wrote down each of
/// its files, when this device holds that workspace.
fn located_of(core: &Arc<Core>, link: &link::PageLink) -> Option<Arc<Mutex<located::Located>>> {
    with_inner(core, |inner| {
        let file = read_cloud_file(&inner.data_dir, core.secrets());
        let entry = file.workspaces.iter().find(|w| w.ws_id == link.ws_id);
        Ok(entry.and_then(|entry| inner.engines.get(&entry.root)).map(|handle| handle.located.clone()))
    })
    .ok()
    .flatten()
}

/// Which workspace a link to a page is in, that workspace's folder on this
/// device when it is connected, and the file's absolute path when it is
/// here. A Drive file's link names the file in `drive` and never a path:
/// the app opens it in the Drive. Reads the link, this device's list of workspaces and where its
/// engine last wrote down each file: nothing is asked of a domain, nor of
/// the engine's task.
pub fn cloud_link_target(core: &Arc<Core>, url: String) -> Result<LinkTarget, String> {
    let link = link::PageLink::parse(&url).ok_or_else(|| "that isn't a link to a page in Doklin".to_string())?;
    with_inner(core, |inner| {
        let file = read_cloud_file(&inner.data_dir, core.secrets());
        let root = file.workspaces.iter().find(|w| w.ws_id == link.ws_id).map(|w| w.root.clone());
        if link.is_drive() {
            let drive = DriveLinkTarget { space: link.space.clone().unwrap_or_default(), file: link.file.clone(), version: link.version };
            return Ok(LinkTarget { domain: link.domain.clone(), ws_id: link.ws_id.clone(), root, path: None, drive: Some(drive) });
        }
        let path = root.as_ref().and_then(|root| held_path(inner.engines.get(root)?, root, &link));
        Ok(LinkTarget { domain: link.domain.clone(), ws_id: link.ws_id.clone(), root, path, drive: None })
    })
}

/// The absolute path of the file `link` names, when the engine of the
/// workspace at `root` last wrote it down as on this device.
fn held_path(handle: &EngineHandle, root: &str, link: &link::PageLink) -> Option<String> {
    let rel = unit::lock(&handle.located).find(link.space.as_deref(), &link.file)?;
    Some(Path::new(root).join(rel).to_string_lossy().to_string())
}

/// What changed lately in the workspace at `root`: its documents by when
/// their content last changed, newest first, at most `limit` — read off the
/// lists this device last applied and its own folder, so it asks the
/// domain nothing.
pub async fn cloud_recent(core: &Arc<Core>, root: String, limit: Option<usize>) -> Result<RecentFiles, String> {
    let tx = engine_of(core, &root)?;
    let limit = limit.unwrap_or(200).clamp(1, 2000);
    ask(tx, |reply| EngineCmd::Recent { limit, reply }).await
}

/// When each document of the workspace at `root` on this device was made
/// and last changed, and by whom: its automatic tags (tags.rs, `facts_of`),
/// under the workspace-relative path of each of its files. Read off the
/// synced lists and the folders, so it works offline and asks the domain
/// nothing; what is not synced yet is this device's person's, at its time
/// on disk. Empty for a folder that doesn't sync.
pub async fn cloud_facts(core: &Arc<Core>, root: String) -> Result<BTreeMap<String, tags::DocFacts>, String> {
    let Ok(tx) = engine_of(core, &root) else { return Ok(BTreeMap::new()) };
    ask(tx, |reply| EngineCmd::Facts { reply }).await
}

/// Every document of the workspace at `root` on this device, in every
/// section, with its file id where a list carries one: what links to
/// documents are resolved against. Read off the synced state and the
/// folders, so it works offline and asks the domain nothing. None for a
/// folder that doesn't sync: the app lists its tree.
pub async fn cloud_documents(core: &Arc<Core>, root: String) -> Result<Option<Vec<WorkspaceDocument>>, String> {
    let Ok(tx) = engine_of(core, &root) else { return Ok(None) };
    ask(tx, |reply| EngineCmd::Documents { reply }).await.map(Some)
}

/// The documents that link to the one at `path` (absolute) in the folder
/// open at `root`, by their paths in it, in order: what a note's *Linked
/// from* lists. Read off the notes and sidecars on this device, in every
/// section, so it works offline and asks the domain nothing; what counts as
/// linking is `links.rs`'s. In a folder that doesn't sync every link goes
/// by its path. None links to a document in no section.
pub async fn cloud_linkers(core: &Arc<Core>, root: String, path: String) -> Result<Vec<String>, String> {
    let rel = rel_path(Path::new(&root), Path::new(&path))
        .filter(|rel| !rel.is_empty())
        .ok_or_else(|| "that document isn't in this folder".to_string())?;
    let engine = with_inner(core, |inner| Ok(inner.engines.get(&root).map(|h| h.tx.clone())))?;
    let asked = match engine {
        Some(tx) => match ask(tx, |reply| EngineCmd::Linkers { rel, reply }).await? {
            Some(asked) => asked,
            None => return Ok(Vec::new()),
        },
        None => crate::links::Ask::folder(Path::new(&root), rel),
    };
    let core = core.clone();
    tokio::task::spawn_blocking(move || crate::links::linkers(&core.links, &root, &asked))
        .await
        .map_err(|_| "reading the links of this folder's notes was stopped".to_string())
}

/// One thing the app moved: a file or a folder, from where to where
/// (absolute).
#[derive(Clone, Debug, serde::Deserialize)]
pub struct Moved {
    pub from: String,
    pub to: String,
}

/// The app moved documents or folders within the folder open at `root`
/// (`moves`, in the order it moved them: a document's html version is a
/// move of its own): write the links that the moves left stale, in the notes
/// that link to what moved and in the notes that moved, each as a save
/// writes it (`links/moved.rs`). Off the notes and sidecars on this device,
/// in every section, so it works offline and in a folder that doesn't
/// sync; the notes it writes sync and keep history as any edit does. It
/// answers the notes it wrote and the ones it could not write, by their
/// paths in the folder. A note somebody is editing on another device is
/// left as it is, and nothing is written while something shared is on the
/// move: links work by their records, and a save writes them.
pub async fn cloud_links_moved(core: &Arc<Core>, root: String, moves: Vec<Moved>) -> Result<crate::links::moved::Rewritten, String> {
    let within = |path: &str| rel_path(Path::new(&root), Path::new(path)).filter(|rel| !rel.is_empty());
    // What left the folder, or came into it, is no move within it.
    let moves: Vec<(String, String)> = moves.iter().filter_map(|m| Some((within(&m.from)?, within(&m.to)?))).collect();
    if moves.is_empty() {
        return Ok(Default::default());
    }
    let engine = with_inner(core, |inner| Ok(inner.engines.get(&root).map(|h| h.tx.clone())))?;
    let asked = match engine {
        Some(tx) => match ask(tx, |reply| EngineCmd::LinksMoved { moves, reply }).await? {
            Some(asked) => asked,
            None => return Ok(Default::default()),
        },
        None => crate::links::moved::MovedAsk::folder(Path::new(&root), moves),
    };
    let core = core.clone();
    tokio::task::spawn_blocking(move || {
        crate::links::moved::rewrite(&core.links, &root, &asked, &|path| core.rewrote(&path.to_string_lossy()))
    })
    .await
    .map_err(|_| "writing the links of this folder's notes was stopped".to_string())
}

/// The people and agents of the workspace at `root`, as its engine holds
/// them: whom a mention can mean. `fresh`: ask the domain again first when
/// that is old (`Engine::directory`).
pub async fn cloud_directory(core: &Arc<Core>, root: String, fresh: bool) -> Result<Vec<DirectoryPerson>, String> {
    let tx = engine_of(core, &root)?;
    ask(tx, |reply| EngineCmd::Directory { fresh, reply }).await
}

/* ---------- Notifications ---------- */

/// What this person was told in the workspace at `root`, newest first, a
/// page at a time: the newest, or — with `before`, a page's `next` — the one
/// after it. Something shared with them, a document they were mentioned in:
/// each named as this device has it, and only what they can open now.
///
/// Asked of the domain at once, whatever the workspace's engine is busy
/// with, and named from what it last wrote down (`notices.rs`): a list that
/// waited on the engine's task waited out a whole pass first.
pub async fn cloud_notifications(core: &Arc<Core>, root: String, before: Option<String>) -> Result<Notifications, String> {
    notices_of(core, &root)?.page(before.as_deref()).await
}

/// The newest page of the list this device last read, each row named as it
/// has things now, at once and asking the domain nothing: what the list
/// shows the moment it opens, while `cloud_notifications` reads the page
/// again. None before this device has read one.
pub fn cloud_notifications_held(core: &Arc<Core>, root: String) -> Result<Option<Notifications>, String> {
    Ok(notices_of(core, &root)?.held())
}

/// Mark notifications read, by their ids — or, with no `ids`, every one this
/// person is shown. Read is the person's: it holds on every device of
/// theirs. Answers how many are unread after, which the status says too.
/// Like the list, never waits on the engine's task.
pub async fn cloud_notifications_read(core: &Arc<Core>, root: String, ids: Option<Vec<String>>) -> Result<u32, String> {
    notices_of(core, &root)?.read(ids.as_deref()).await
}

/// The Notifications list of the workspace at `root`.
fn notices_of(core: &Arc<Core>, root: &str) -> Result<Arc<notices::List<HttpRemote>>, String> {
    with_inner(core, |inner| {
        inner.engines.get(root).map(|h| h.notices.clone()).ok_or_else(|| "that workspace isn't connected".to_string())
    })
}

/// Whether this device shows banners for what its person is told: a toast
/// while the workspace's window is in front, the device's own banner
/// otherwise (`cloud-notified`). They show until it is turned off.
pub fn cloud_banners(core: &Arc<Core>) -> Result<bool, String> {
    with_inner(core, |inner| Ok(!inner.quiet.load(Ordering::Relaxed)))
}

/// Show banners on this device, or stop: every workspace's, kept across
/// launches. While they are off nothing is kept to show later: what came
/// meanwhile is in the list.
pub fn cloud_set_banners(core: &Arc<Core>, on: bool) -> Result<(), String> {
    with_inner(core, |inner| {
        let mut file = read_cloud_file(&inner.data_dir, core.secrets());
        file.quiet = !on;
        write_cloud_file(&inner.data_dir, &file, core.secrets())?;
        inner.quiet.store(!on, Ordering::Relaxed);
        // A device that shows no banners is not told while it is closed
        // either: each domain hears so now.
        tell_engines(inner, || EngineCmd::Push);
        Ok(())
    })
}

/// Where Apple reaches this device while its app is closed — the `address`
/// Apple gave the app, which of Apple's two services gave it (`env`:
/// `production` or `sandbox`) and the device's `secret`, 32 bytes in base64 —
/// or, with no address, that it is not to be told: its person said no to
/// notifications. Every workspace's domain is then kept in step
/// (`Engine::keep_push`): signed up with, under a key made from the secret
/// for that domain alone, or signed off from.
///
/// The app says this each time it starts, once Apple has answered it; until
/// it has, nothing is asked of any domain. Only an iPhone or an iPad says it:
/// the one command with no Tauri wrapper. Nothing of it is written down — the
/// secret is the app's to keep.
pub fn cloud_set_push(
    core: &Arc<Core>,
    address: Option<String>,
    env: Option<String>,
    secret: Option<String>,
) -> Result<(), String> {
    let said = match address {
        None => Push::Off,
        Some(address) => Push::On(PushDevice::read(
            &address,
            env.as_deref().unwrap_or_default(),
            secret.as_deref().unwrap_or_default(),
        )?),
    };
    with_inner(core, |inner| {
        *unit::lock(&inner.push) = said;
        tell_engines(inner, || EngineCmd::Push);
        Ok(())
    })
}

/// Apple brought this device a notification about the workspace with the id
/// `ws` — or, when what came would not open, about one the app cannot tell —
/// and no banner said it, or its banner was just chosen; or it brought word
/// that this person read some of that workspace's somewhere else. Those
/// engines ask their domain now what is new and how many are unread, and
/// say what is new as they say anything new (`cloud-notified`). Only an
/// iPhone or an iPad says it.
pub fn cloud_pushed(core: &Arc<Core>, ws: Option<String>) -> Result<(), String> {
    with_inner(core, |inner| {
        tell_engines(inner, || EngineCmd::Pushed(ws.clone()));
        Ok(())
    })
}

/// The same command to every workspace's engine.
fn tell_engines(inner: &ManagerInner, cmd: impl Fn() -> EngineCmd) {
    for handle in inner.engines.values() {
        let _ = handle.tx.send(cmd());
    }
}

/* ---------- Sharing ---------- */

/// The engine of the workspace at `root`.
fn engine_of(core: &Arc<Core>, root: &str) -> Result<mpsc::UnboundedSender<EngineCmd>, String> {
    with_inner(core, |inner| {
        inner.engines.get(root).map(|h| h.tx.clone()).ok_or_else(|| "that workspace isn't connected".to_string())
    })
}

/// The domain and the workspace id a link to something of the workspace at
/// `root` names (cloud.json).
pub(crate) fn link_ids(core: &Arc<Core>, root: &str) -> Result<(String, String), String> {
    with_inner(core, |inner| {
        let file = read_cloud_file(&inner.data_dir, core.secrets());
        let entry = file.by_root(root).ok_or_else(|| "that workspace isn't connected".to_string())?;
        Ok((entry.domain.clone(), entry.ws_id.clone()))
    })
}

/// The Drive client of the workspace at `root`.
pub(crate) fn drive_of(core: &Arc<Core>, root: &str) -> Result<Arc<drive::Drive<HttpRemote>>, String> {
    with_inner(core, |inner| {
        inner.engines.get(root).map(|h| h.drive.clone()).ok_or_else(|| "that workspace isn't connected".to_string())
    })
}

/// Share the folder or the document at `path` (absolute) with `members`
/// (member ids — people already in the workspace). It stays where it is; the
/// people it is shared with find it under `Shared with me`. Something shared
/// already gets those people as well. Answers it as the status lists it.
pub async fn cloud_share(
    core: &Arc<Core>,
    root: String,
    path: String,
    members: Vec<String>,
) -> Result<SpaceStatus, String> {
    let tx = engine_of(core, &root)?;
    ask(tx, |reply| EngineCmd::Share { path, members, reply }).await
}

/// Share something with one more person (`add`), or stop. Anyone who can
/// open a share may do either, to anyone it is shared with — themselves
/// included, which is leaving it: its copy then leaves this device. Whoever
/// opens it through the folder it sits in cannot be taken off; the domain's
/// sentence says so.
pub async fn cloud_share_member(
    core: &Arc<Core>,
    root: String,
    id: String,
    member_id: String,
    add: bool,
) -> Result<(), String> {
    let tx = engine_of(core, &root)?;
    ask(tx, |reply| EngineCmd::ShareMember { id, member: member_id, add, reply }).await
}

/// Delete something shared, for everyone it is shared with — for whoever
/// can open the folder it sits in. It is kept thirty days, to be restored
/// (`cloud_share_restore`), and goes to this device's Trash.
pub async fn cloud_share_delete(core: &Arc<Core>, root: String, id: String) -> Result<(), String> {
    let tx = engine_of(core, &root)?;
    ask(tx, |reply| EngineCmd::DeleteShare { id, reply }).await
}

/// Bring a deleted share back, as it was: its files, its people, its
/// history, its pages.
pub async fn cloud_share_restore(core: &Arc<Core>, root: String, id: String) -> Result<(), String> {
    let tx = engine_of(core, &root)?;
    ask(tx, |reply| EngineCmd::RestoreShare { id, reply }).await
}

/// Make a private library called `name`, with this person and `members`
/// (member ids) in it: a section at the top of the workspace, beside
/// Library, that only its people can open. Answers it as the status lists
/// it. Its people, deleting it and bringing it back are the share commands',
/// which go by id.
pub async fn cloud_library_new(
    core: &Arc<Core>,
    root: String,
    name: String,
    members: Vec<String>,
) -> Result<SpaceStatus, String> {
    let tx = engine_of(core, &root)?;
    ask(tx, |reply| EngineCmd::NewLibrary { name, members, reply }).await
}

/// Rename a private library, for everyone in it.
pub async fn cloud_library_rename(core: &Arc<Core>, root: String, id: String, name: String) -> Result<(), String> {
    let tx = engine_of(core, &root)?;
    ask(tx, |reply| EngineCmd::RenameLibrary { id, name, reply }).await
}

/// The private libraries left with nobody — the last person of each was
/// removed from the workspace — oldest first: the superadmin's to see, and
/// refused in a sentence to anyone else. The domain keeps each thirty days.
pub async fn cloud_libraries_unowned(core: &Arc<Core>, root: String) -> Result<Vec<UnownedLibrary>, String> {
    let tx = engine_of(core, &root)?;
    ask(tx, |reply| EngineCmd::UnownedLibraries { reply }).await
}

/// Take over one of them: this person, the superadmin, becomes the one
/// person in it, and it is back with its history and what was shared from
/// inside it.
pub async fn cloud_library_adopt(core: &Arc<Core>, root: String, id: String) -> Result<(), String> {
    let tx = engine_of(core, &root)?;
    ask(tx, |reply| EngineCmd::AdoptLibrary { id, reply }).await
}

/* ---------- Every public address ---------- */

/// Every public address on the workspace's domain (an owner's to read),
/// including pages published from a section this Mac's person is not in —
/// of which it says only what the address itself says to anyone.
pub async fn cloud_pages(core: &Arc<Core>, root: String) -> Result<remote::EveryPages, String> {
    let call = workspace_call(core, &root)?;
    call.remote.list_every_page().await.map_err(|e| flows::describe(&call.domain, e.into()))
}

/// Take a page down, whoever published it (an owner's to do). Already gone
/// is done. The section that held it hears as it hears any other change —
/// this Mac's too, on the pass this asks for.
pub async fn cloud_page_take_down(core: &Arc<Core>, root: String, slug: String) -> Result<(), String> {
    let call = workspace_call(core, &root)?;
    match call.remote.take_down_page(slug.trim()).await {
        Ok(()) | Err(remote::RemoteError::NotFound) => {}
        Err(e) => return Err(flows::describe(&call.domain, e.into())),
    }
    if let Ok(tx) = engine_of(core, &root) {
        let _ = tx.send(EngineCmd::SyncNow);
    }
    Ok(())
}

/// The cloud version store's index for the workspace holding `path` — what
/// the history rail merges with this Mac's own snapshots. `Ok(None)` when
/// the bucket holds none for it yet.
pub(crate) async fn versions_index_for(
    core: &Arc<Core>,
    path: &str,
) -> Result<Option<crate::cloud::versions::VersionsIndex>, String> {
    let (tx, rel) = with_inner(core, |inner| {
        route(inner, path).ok_or_else(|| "that folder isn't a connected workspace".to_string())
    })?;
    ask(tx, |reply| EngineCmd::VersionsIndex { rel, reply }).await
}

/// How far back the bucket keeps for the folder at `root` — a workspace, or
/// one section of one, each with a store of its own. A CAS on the cloud
/// index, so it is one answer for every device rather than a per-Mac
/// setting. Errors when the folder isn't connected: there is no bucket to
/// set a horizon on.
pub(crate) async fn set_cloud_horizon(core: &Arc<Core>, root: &str, days: Option<u32>) -> Result<(), String> {
    let (tx, rel) =
        with_inner(core, |inner| route(inner, root).ok_or_else(|| "That folder isn't connected.".to_string()))?;
    ask(tx, |reply| EngineCmd::SetCloudHorizon { rel, days, reply }).await
}

/// One mirrored snapshot, downloaded and cached if this Mac hasn't seen it.
pub(crate) async fn version_snapshot(
    core: &Arc<Core>,
    path: &str,
    id: &str,
) -> Result<crate::versions::store::Snapshot, String> {
    let (tx, rel) = with_inner(core, |inner| {
        route(inner, path).ok_or_else(|| "that folder isn't a connected workspace".to_string())
    })?;
    let id = id.to_string();
    ask(tx, move |reply| EngineCmd::VersionSnapshot { rel, id, reply }).await
}

/// One mirrored version's content, for a document whose blob this Mac's
/// store no longer holds (or never did).
pub(crate) async fn version_blob(core: &Arc<Core>, path: &str, hash: &str) -> Result<Vec<u8>, String> {
    let (tx, rel) = with_inner(core, |inner| {
        route(inner, path).ok_or_else(|| "that folder isn't a connected workspace".to_string())
    })?;
    let hash = hash.to_string();
    ask(tx, move |reply| EngineCmd::VersionBlob { rel, hash, reply }).await
}

/// Erase everything on the workspace's domain (owner only) — the step that
/// frees the domain before the teardown prompt — then forget the workspace
/// on this Mac, marker included: no engine may re-upload into a domain the
/// user just emptied. Answers what went, and what a bucket lock kept.
pub async fn cloud_wipe(core: &Arc<Core>, root: String) -> Result<flows::Wiped, String> {
    let (entry, device) = with_inner(core, |inner| {
        let file = read_cloud_file(&inner.data_dir, core.secrets());
        let entry = file.by_root(&root).cloned().ok_or_else(|| "that workspace isn't connected".to_string())?;
        stop_engine(core, inner, &root);
        Ok((entry, inner.device.clone()))
    })?;
    let remote = Arc::new(HttpRemote::new(&entry.endpoint, &entry.token, &device.id, &core.client));
    let purged = flows::wipe_all(&remote).await.map_err(|e| flows::describe(&entry.domain, e));
    match purged {
        Ok(n) => {
            remove_marker(Path::new(&root));
            // The wipe emptied every sign-in with everything else: there is
            // none to end, only a workspace to forget.
            forget_workspace(core, &root)?;
            Ok(n)
        }
        Err(e) => {
            // The wipe didn't happen: bring the engine back.
            with_inner(core, |inner| {
                spawn_engine(core, inner, &entry);
                Ok(())
            })?;
            Err(e)
        }
    }
}
