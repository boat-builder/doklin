//! The cloud commands the frontend calls (from src/mac/backend.ts, answering
//! `Cloud` in src/backend.ts; what they carry is mirrored in src/cloud.ts). Each is
//! the engine's command of the same name (engine/src/cloud/mod.rs, where what
//! it does is written down) with this app's running engine handed in.

use std::collections::BTreeMap;

use doklin_engine::cloud;
use doklin_engine::cloud::config::Marker;
use doklin_engine::cloud::drive::{
    DriveCommented, DriveCopyLink, DriveDeleted, DriveFileAnswer, DriveFileInfo, DriveFolderAnswer, DriveFolderDeleted,
    DriveFolders, DriveLinkAnswer, DriveListing, DriveOpened, DrivePerson, DriveSearchAnswer, DriveState, DriveStorage,
    DriveTagSet, DriveTagged, DriveThreadAnswer, DriveThreadRemoved, DriveThreads, DriveVersions, LinksAnswer, Told,
};
use doklin_engine::cloud::drive_cache::CacheUsage;
use doklin_engine::cloud::drive_uploads::UploadJob;
use doklin_engine::cloud::invite::Pasted;
use doklin_engine::cloud::pace::DriveLimits;
use doklin_engine::cloud::remote::{
    AgentLists, AgentTag, Connection, EveryPages, IntegrationChange, IntegrationWebhook, Integrations, MemberRecord,
    OutsideFolder, UnownedLibrary,
};
use doklin_engine::cloud::status::{
    AgentAdded, AgentLogin, CloudStatus, DeviceCode, DirectoryPerson, HeldWorkspace, Invited, Notifications,
    PageLinkCopy, People, Probe, RecentFiles, Redeemed, Removed, SpaceStatus, StatusList, WorkspaceDocument,
};
use doklin_engine::cloud::tags::{DocFacts, TagDef};
use doklin_engine::cloud::{AgentFolder, WebhookAsk};
use doklin_engine::links::Rewritten;
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::engine::{core, try_core};
use crate::WindowRegistry;

#[tauri::command]
pub(crate) fn cloud_status(app: AppHandle) -> Result<StatusList<CloudStatus>, String> {
    cloud::cloud_status(&core(&app)?)
}

#[tauri::command]
pub(crate) fn cloud_mint_token() -> String {
    cloud::cloud_mint_token()
}

#[tauri::command]
pub(crate) fn cloud_parse_invite(text: String) -> Pasted {
    cloud::cloud_parse_invite(text)
}

#[tauri::command]
pub(crate) async fn cloud_redeem(app: AppHandle, endpoint: String, code: String) -> Result<Redeemed, String> {
    cloud::cloud_redeem(&core(&app)?, endpoint, code).await
}

#[tauri::command]
pub(crate) async fn cloud_probe(app: AppHandle, endpoint: String, token: String) -> Result<Probe, String> {
    cloud::cloud_probe(&core(&app)?, endpoint, token).await
}

#[tauri::command]
pub(crate) fn cloud_marker(root: String) -> Option<Marker> {
    cloud::cloud_marker(root)
}

#[tauri::command]
pub(crate) fn cloud_held(app: AppHandle, endpoint: String) -> Result<Option<HeldWorkspace>, String> {
    cloud::cloud_held(&core(&app)?, endpoint)
}

#[tauri::command]
pub(crate) async fn cloud_device_code(app: AppHandle, root: String) -> Result<DeviceCode, String> {
    cloud::cloud_device_code(&core(&app)?, root).await
}

#[tauri::command]
pub(crate) async fn cloud_invite(
    app: AppHandle,
    root: String,
    email: String,
    name: Option<String>,
    days: Option<u32>,
) -> Result<Invited, String> {
    cloud::cloud_invite(&core(&app)?, root, email, name, days).await
}

#[tauri::command]
pub(crate) async fn cloud_people(app: AppHandle, root: String) -> Result<People, String> {
    cloud::cloud_people(&core(&app)?, root).await
}

#[tauri::command]
pub(crate) async fn cloud_recover(
    app: AppHandle,
    endpoint: String,
    key: String,
    email: String,
    name: Option<String>,
) -> Result<Redeemed, String> {
    cloud::cloud_recover(&core(&app)?, endpoint, key, email, name).await
}

#[tauri::command]
pub(crate) fn cloud_removed(app: AppHandle) -> Result<Vec<Removed>, String> {
    cloud::cloud_removed(&core(&app)?)
}

#[tauri::command]
pub(crate) async fn cloud_set_role(
    app: AppHandle,
    root: String,
    member_id: String,
    role: String,
) -> Result<MemberRecord, String> {
    cloud::cloud_set_role(&core(&app)?, root, member_id, role).await
}

#[tauri::command]
pub(crate) async fn cloud_revoke_person(app: AppHandle, root: String, member_id: String) -> Result<(), String> {
    cloud::cloud_revoke_person(&core(&app)?, root, member_id).await
}

#[tauri::command]
pub(crate) async fn cloud_revoke_device(app: AppHandle, root: String, token_id: String) -> Result<(), String> {
    cloud::cloud_revoke_device(&core(&app)?, root, token_id).await
}

#[tauri::command]
pub(crate) async fn cloud_withdraw_invite(app: AppHandle, root: String, invite_id: String) -> Result<(), String> {
    cloud::cloud_withdraw_invite(&core(&app)?, root, invite_id).await
}

#[tauri::command]
pub(crate) async fn cloud_agents(app: AppHandle, root: String) -> Result<AgentLists, String> {
    cloud::cloud_agents(&core(&app)?, root).await
}

#[tauri::command]
pub(crate) async fn cloud_agent_add(
    app: AppHandle,
    root: String,
    name: String,
    scopes: Vec<String>,
    workspace: bool,
) -> Result<AgentAdded, String> {
    cloud::cloud_agent_add(&core(&app)?, root, name, scopes, workspace).await
}

#[tauri::command]
pub(crate) async fn cloud_agent_code(app: AppHandle, root: String, agent_id: String) -> Result<AgentLogin, String> {
    cloud::cloud_agent_code(&core(&app)?, root, agent_id).await
}

#[tauri::command]
pub(crate) async fn cloud_agent_update(
    app: AppHandle,
    root: String,
    agent_id: String,
    name: Option<String>,
    scopes: Option<Vec<String>>,
) -> Result<(), String> {
    cloud::cloud_agent_update(&core(&app)?, root, agent_id, name, scopes).await
}

#[tauri::command]
pub(crate) async fn cloud_agent_remove(app: AppHandle, root: String, agent_id: String) -> Result<(), String> {
    cloud::cloud_agent_remove(&core(&app)?, root, agent_id).await
}

#[tauri::command]
pub(crate) async fn cloud_agent_revoke_machine(
    app: AppHandle,
    root: String,
    agent_id: String,
    token_id: String,
) -> Result<(), String> {
    cloud::cloud_agent_revoke_machine(&core(&app)?, root, agent_id, token_id).await
}

#[tauri::command]
pub(crate) async fn cloud_webhook(app: AppHandle, root: String, agent: String, ask: WebhookAsk) -> Result<Value, String> {
    cloud::cloud_webhook(&core(&app)?, root, agent, ask).await
}

#[tauri::command]
pub(crate) async fn cloud_webhook_added(app: AppHandle, root: String, agent: String, folder: AgentFolder) -> Result<u32, String> {
    cloud::cloud_webhook_added(&core(&app)?, root, agent, folder).await
}

#[tauri::command]
pub(crate) async fn cloud_agent_login(app: AppHandle, root: String, agent: String) -> Result<String, String> {
    cloud::cloud_agent_login(&core(&app)?, root, agent).await
}

#[tauri::command]
pub(crate) fn cloud_agent_tag(app: AppHandle, path: String, agent: String, thread: String, comment: u64) -> Result<Vec<AgentTag>, String> {
    cloud::cloud_agent_tag(&core(&app)?, path, agent, thread, comment)
}

#[tauri::command]
pub(crate) async fn cloud_agent_tags(app: AppHandle, path: String) -> Result<Vec<AgentTag>, String> {
    cloud::cloud_agent_tags(&core(&app)?, path).await
}

#[tauri::command]
pub(crate) async fn cloud_integrations(app: AppHandle, root: String) -> Result<Integrations, String> {
    cloud::cloud_integrations(&core(&app)?, root).await
}

#[tauri::command]
pub(crate) async fn cloud_integration_key(app: AppHandle, root: String, service: String, key: String) -> Result<Connection, String> {
    cloud::cloud_integration_key(&core(&app)?, root, service, key).await
}

#[tauri::command]
pub(crate) async fn cloud_integration_sign_in(app: AppHandle, root: String, service: String) -> Result<String, String> {
    cloud::cloud_integration_sign_in(&core(&app)?, root, service).await
}

#[tauri::command]
pub(crate) async fn cloud_integration_folders(app: AppHandle, root: String, service: String) -> Result<Vec<OutsideFolder>, String> {
    cloud::cloud_integration_folders(&core(&app)?, root, service).await
}

#[tauri::command]
pub(crate) async fn cloud_integration_change(
    app: AppHandle,
    root: String,
    service: String,
    change: IntegrationChange,
) -> Result<Connection, String> {
    cloud::cloud_integration_change(&core(&app)?, root, service, change).await
}

#[tauri::command]
pub(crate) async fn cloud_integration_webhook(app: AppHandle, root: String, service: String) -> Result<IntegrationWebhook, String> {
    cloud::cloud_integration_webhook(&core(&app)?, root, service).await
}

#[tauri::command]
pub(crate) async fn cloud_integration_catch_up(app: AppHandle, root: String, service: String) -> Result<Connection, String> {
    cloud::cloud_integration_catch_up(&core(&app)?, root, service).await
}

#[tauri::command]
pub(crate) async fn cloud_integration_remove(
    app: AppHandle,
    root: String,
    service: String,
    member_id: Option<String>,
) -> Result<(), String> {
    cloud::cloud_integration_remove(&core(&app)?, root, service, member_id).await
}

#[tauri::command]
pub(crate) async fn cloud_worker_status(app: AppHandle, root: String) -> Result<cloud::remote::WorkerAnswer, String> {
    cloud::cloud_worker_status(&core(&app)?, root).await
}

#[tauri::command]
pub(crate) async fn cloud_worker_connect(
    app: AppHandle,
    root: String,
    paste: String,
) -> Result<cloud::remote::WorkerAnswer, String> {
    cloud::cloud_worker_connect(&core(&app)?, root, paste).await
}

#[tauri::command]
pub(crate) async fn cloud_usage(app: AppHandle, root: String) -> Result<cloud::remote::UsageAnswer, String> {
    cloud::cloud_usage(&core(&app)?, root).await
}

#[tauri::command]
pub(crate) async fn cloud_worker_update(app: AppHandle, root: String) -> Result<cloud::remote::WorkerAnswer, String> {
    cloud::cloud_worker_update(&core(&app)?, root).await
}

#[tauri::command]
pub(crate) async fn cloud_connect(
    app: AppHandle,
    root: String,
    endpoint: String,
    token: String,
    name: String,
) -> Result<String, String> {
    cloud::cloud_connect(&core(&app)?, root, endpoint, token, name).await
}

#[tauri::command]
pub(crate) async fn cloud_join(app: AppHandle, endpoint: String, token: String) -> Result<String, String> {
    cloud::cloud_join(&core(&app)?, endpoint, token).await
}

#[tauri::command]
pub(crate) async fn cloud_resume(
    app: AppHandle,
    root: String,
    endpoint: String,
    token: String,
) -> Result<String, String> {
    cloud::cloud_resume(&core(&app)?, root, endpoint, token).await
}

#[tauri::command]
pub(crate) async fn cloud_disconnect(app: AppHandle, root: String) -> Result<(), String> {
    cloud::cloud_disconnect(&core(&app)?, root).await
}

#[tauri::command]
pub(crate) fn cloud_sync_now(app: AppHandle, root: String) -> Result<(), String> {
    cloud::cloud_sync_now(&core(&app)?, root)
}

#[tauri::command]
pub(crate) fn cloud_pause(app: AppHandle, root: String, paused: bool) -> Result<(), String> {
    cloud::cloud_pause(&core(&app)?, root, paused)
}

#[tauri::command]
pub(crate) fn cloud_confirm_deletes(app: AppHandle, root: String) -> Result<(), String> {
    cloud::cloud_confirm_deletes(&core(&app)?, root)
}

#[tauri::command]
pub(crate) fn cloud_confirm_adds(app: AppHandle, root: String, sync: bool) -> Result<(), String> {
    cloud::cloud_confirm_adds(&core(&app)?, root, sync)
}

#[tauri::command]
pub(crate) fn cloud_lift_wait(app: AppHandle, root: String) -> Result<(), String> {
    cloud::cloud_lift_wait(&core(&app)?, root)
}

#[tauri::command]
pub(crate) async fn cloud_set_plan(app: AppHandle, root: String, plan: String) -> Result<(), String> {
    cloud::cloud_set_plan(&core(&app)?, root, plan).await
}

#[tauri::command]
pub(crate) async fn cloud_set_workspace_push(app: AppHandle, root: String, on: bool) -> Result<(), String> {
    cloud::cloud_set_workspace_push(&core(&app)?, root, on).await
}

/// A window gained focus or lost it — not a command: the window's own event
/// calls this (lib.rs), and the registry says which folder it shows. What a
/// workspace's engine polls by.
pub(crate) fn window_focus(app: &AppHandle, label: &str, focused: bool) {
    let folder = app
        .state::<WindowRegistry>()
        .0
        .lock()
        .ok()
        .and_then(|map| map.get(label).and_then(|content| content.folder.clone()));
    if let Some(core) = try_core(app) {
        let _ = cloud::cloud_set_focus(&core, label, folder, focused);
    }
}

#[tauri::command]
pub(crate) fn cloud_set_activity(app: AppHandle, window: tauri::Window, path: Option<String>) -> Result<(), String> {
    cloud::cloud_set_activity(&core(&app)?, window.label(), path)
}

#[tauri::command]
pub(crate) fn cloud_take_over(app: AppHandle, root: String, path: String) -> Result<(), String> {
    cloud::cloud_take_over(&core(&app)?, root, path)
}

#[tauri::command]
pub(crate) async fn cloud_publish(
    app: AppHandle,
    path: String,
    slug: Option<String>,
    title: Option<String>,
    desc: Option<String>,
) -> Result<String, String> {
    cloud::cloud_publish(&core(&app)?, path, slug, title, desc).await
}

#[tauri::command]
pub(crate) async fn cloud_unpublish(app: AppHandle, root: String, slug: String) -> Result<(), String> {
    cloud::cloud_unpublish(&core(&app)?, root, slug).await
}

#[tauri::command]
pub(crate) async fn cloud_set_root(app: AppHandle, root: String, slug: Option<String>) -> Result<(), String> {
    cloud::cloud_set_root(&core(&app)?, root, slug).await
}

#[tauri::command]
pub(crate) async fn cloud_set_tag(app: AppHandle, root: String, at: String, def: TagDef) -> Result<(), String> {
    cloud::cloud_set_tag(&core(&app)?, root, at, def).await
}

#[tauri::command]
pub(crate) async fn cloud_remove_tag(app: AppHandle, root: String, name: String) -> Result<(), String> {
    cloud::cloud_remove_tag(&core(&app)?, root, name).await
}

#[tauri::command]
pub(crate) fn cloud_layout_moved(app: AppHandle) -> Result<Vec<String>, String> {
    cloud::cloud_layout_moved(&core(&app)?)
}

#[tauri::command]
pub(crate) async fn cloud_share(
    app: AppHandle,
    root: String,
    path: String,
    members: Vec<String>,
) -> Result<SpaceStatus, String> {
    cloud::cloud_share(&core(&app)?, root, path, members).await
}

#[tauri::command]
pub(crate) async fn cloud_share_member(
    app: AppHandle,
    root: String,
    id: String,
    member_id: String,
    add: bool,
) -> Result<(), String> {
    cloud::cloud_share_member(&core(&app)?, root, id, member_id, add).await
}

#[tauri::command]
pub(crate) async fn cloud_share_delete(app: AppHandle, root: String, id: String) -> Result<(), String> {
    cloud::cloud_share_delete(&core(&app)?, root, id).await
}

#[tauri::command]
pub(crate) async fn cloud_share_restore(app: AppHandle, root: String, id: String) -> Result<(), String> {
    cloud::cloud_share_restore(&core(&app)?, root, id).await
}

#[tauri::command]
pub(crate) async fn cloud_library_new(
    app: AppHandle,
    root: String,
    name: String,
    members: Vec<String>,
) -> Result<SpaceStatus, String> {
    cloud::cloud_library_new(&core(&app)?, root, name, members).await
}

#[tauri::command]
pub(crate) async fn cloud_library_rename(app: AppHandle, root: String, id: String, name: String) -> Result<(), String> {
    cloud::cloud_library_rename(&core(&app)?, root, id, name).await
}

#[tauri::command]
pub(crate) async fn cloud_libraries_unowned(app: AppHandle, root: String) -> Result<Vec<UnownedLibrary>, String> {
    cloud::cloud_libraries_unowned(&core(&app)?, root).await
}

#[tauri::command]
pub(crate) async fn cloud_library_adopt(app: AppHandle, root: String, id: String) -> Result<(), String> {
    cloud::cloud_library_adopt(&core(&app)?, root, id).await
}

#[tauri::command]
pub(crate) async fn cloud_pages(app: AppHandle, root: String) -> Result<EveryPages, String> {
    cloud::cloud_pages(&core(&app)?, root).await
}

#[tauri::command]
pub(crate) async fn cloud_page_take_down(app: AppHandle, root: String, slug: String) -> Result<(), String> {
    cloud::cloud_page_take_down(&core(&app)?, root, slug).await
}

#[tauri::command]
pub(crate) async fn cloud_wipe(app: AppHandle, root: String) -> Result<cloud::Wiped, String> {
    cloud::cloud_wipe(&core(&app)?, root).await
}

/// What changed lately in a workspace: its documents by when they last
/// changed, newest first (what the iPhone's Home lists).
#[tauri::command]
pub(crate) async fn cloud_recent(app: AppHandle, root: String, limit: Option<usize>) -> Result<RecentFiles, String> {
    cloud::cloud_recent(&core(&app)?, root, limit).await
}

/// Each document's automatic tags in a workspace, by the workspace-relative
/// path of each of its files: what a note's Info says, and its tags row.
#[tauri::command]
pub(crate) async fn cloud_facts(app: AppHandle, root: String) -> Result<BTreeMap<String, DocFacts>, String> {
    cloud::cloud_facts(&core(&app)?, root).await
}

/// The people and agents of a workspace, for a mention; `fresh` asks the
/// domain again first when what the engine holds is old.
#[tauri::command]
pub(crate) async fn cloud_directory(app: AppHandle, root: String, fresh: bool) -> Result<Vec<DirectoryPerson>, String> {
    cloud::cloud_directory(&core(&app)?, root, fresh).await
}

/// Every document of a workspace on this Mac, in every section, with its
/// file id; None for a folder that doesn't sync (the app lists its tree).
#[tauri::command]
pub(crate) async fn cloud_documents(app: AppHandle, root: String) -> Result<Option<Vec<WorkspaceDocument>>, String> {
    cloud::cloud_documents(&core(&app)?, root).await
}

/// The documents that link to the one at `path`, in the folder open at
/// `root`, whether or not it syncs: a note's *Linked from*.
#[tauri::command]
pub(crate) async fn cloud_linkers(app: AppHandle, root: String, path: String) -> Result<Vec<String>, String> {
    cloud::cloud_linkers(&core(&app)?, root, path).await
}

/// The app moved documents or folders within the folder open at `root`:
/// write the links the moves left stale, in the notes this Mac holds. It
/// answers the notes written and the ones that could not be.
#[tauri::command]
pub(crate) async fn cloud_links_moved(app: AppHandle, root: String, moves: Vec<cloud::Moved>) -> Result<Rewritten, String> {
    cloud::cloud_links_moved(&core(&app)?, root, moves).await
}

/// One page of what this person was told, newest first.
#[tauri::command]
pub(crate) async fn cloud_notifications(
    app: AppHandle,
    root: String,
    before: Option<String>,
) -> Result<Notifications, String> {
    cloud::cloud_notifications(&core(&app)?, root, before).await
}

/// The newest page this Mac last read, at once: what the list shows while
/// it reads the page again.
#[tauri::command]
pub(crate) async fn cloud_notifications_held(app: AppHandle, root: String) -> Result<Option<Notifications>, String> {
    cloud::cloud_notifications_held(&core(&app)?, root)
}

/// Mark notifications read: the ones named, or every one shown.
#[tauri::command]
pub(crate) async fn cloud_notifications_read(
    app: AppHandle,
    root: String,
    ids: Option<Vec<String>>,
) -> Result<u32, String> {
    cloud::cloud_notifications_read(&core(&app)?, root, ids).await
}

/// Whether this Mac shows banners for what is new.
#[tauri::command]
pub(crate) fn cloud_banners(app: AppHandle) -> Result<bool, String> {
    cloud::cloud_banners(&core(&app)?)
}

/// Show banners on this Mac, or stop.
#[tauri::command]
pub(crate) fn cloud_set_banners(app: AppHandle, on: bool) -> Result<(), String> {
    cloud::cloud_set_banners(&core(&app)?, on)
}

/// *Copy link*.
#[tauri::command]
pub(crate) async fn cloud_link(app: AppHandle, path: String) -> Result<PageLinkCopy, String> {
    cloud::cloud_link(&core(&app)?, path).await
}

/// Where a link to a page leads on this Mac, for a click in a note, which
/// the note's own tab follows: the file's absolute path, or None for an
/// address that is no such link. A link that reaches the Mac from outside
/// is links.rs's, which opens it in its workspace's window.
#[tauri::command]
pub(crate) async fn cloud_follow_link(app: AppHandle, url: String) -> Result<Option<String>, String> {
    if !crate::links::is_page_link(&url) {
        return Ok(None);
    }
    cloud::cloud_follow_link(&core(&app)?, url).await.map(Some).map_err(|words| crate::links::sentence(&words))
}

/// A followed link whose page isn't on this Mac yet (links.rs), waited for
/// as sync brings it: the file's absolute path once it is here, or why it
/// never came.
#[tauri::command]
pub(crate) async fn cloud_await_link(app: AppHandle, url: String) -> Result<String, String> {
    cloud::cloud_await_link(&core(&app)?, url).await.map_err(|words| crate::links::sentence(&words))
}

/* ---------- The Drive ---------- */

// The engine's Drive commands (engine/src/cloud/drive.rs, where each is
// written down): `src/mac/backend.ts` calls them for `src/drive.ts`.

#[tauri::command]
pub(crate) fn cloud_drive_state(
    app: AppHandle,
    root: String,
) -> Result<DriveState, String> {
    cloud::cloud_drive_state(&core(&app)?, root)
}

#[tauri::command]
pub(crate) async fn cloud_drive_places(
    app: AppHandle,
    root: String,
) -> Result<Told<Value>, String> {
    cloud::cloud_drive_places(&core(&app)?, root).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_folders(
    app: AppHandle,
    root: String,
    space: String,
) -> Result<Told<DriveFolders>, String> {
    cloud::cloud_drive_folders(&core(&app)?, root, space).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_list(
    app: AppHandle,
    root: String,
    space: String,
    folder: String,
    after: Option<Value>,
) -> Result<Told<DriveListing>, String> {
    cloud::cloud_drive_list(&core(&app)?, root, space, folder, after).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_deleted(
    app: AppHandle,
    root: String,
    space: String,
    after: Option<Value>,
) -> Result<Told<DriveDeleted>, String> {
    cloud::cloud_drive_deleted(&core(&app)?, root, space, after).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_file(
    app: AppHandle,
    root: String,
    space: String,
    id: String,
) -> Result<Told<DriveFileInfo>, String> {
    cloud::cloud_drive_file(&core(&app)?, root, space, id).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_versions(
    app: AppHandle,
    root: String,
    space: String,
    id: String,
    after: Option<Value>,
) -> Result<Told<DriveVersions>, String> {
    cloud::cloud_drive_versions(&core(&app)?, root, space, id, after).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_folder_new(
    app: AppHandle,
    root: String,
    space: String,
    parent: String,
    name: String,
) -> Result<Told<DriveFolderAnswer>, String> {
    cloud::cloud_drive_folder_new(&core(&app)?, root, space, parent, name).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_folder_change(
    app: AppHandle,
    root: String,
    space: String,
    id: String,
    name: Option<String>,
    parent: Option<String>,
) -> Result<Told<DriveFolderAnswer>, String> {
    cloud::cloud_drive_folder_change(&core(&app)?, root, space, id, name, parent).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_folder_delete(
    app: AppHandle,
    root: String,
    space: String,
    id: String,
) -> Result<Told<DriveFolderDeleted>, String> {
    cloud::cloud_drive_folder_delete(&core(&app)?, root, space, id).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_folder_restore(
    app: AppHandle,
    root: String,
    space: String,
    id: String,
) -> Result<Told<DriveFolderAnswer>, String> {
    cloud::cloud_drive_folder_restore(&core(&app)?, root, space, id).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_folder_move(
    app: AppHandle,
    root: String,
    space: String,
    id: String,
    to_space: String,
    to_folder: String,
) -> Result<Told<DriveFolderAnswer>, String> {
    cloud::cloud_drive_folder_move(&core(&app)?, root, space, id, to_space, to_folder).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_file_change(
    app: AppHandle,
    root: String,
    space: String,
    id: String,
    name: Option<String>,
    folder: Option<String>,
    description: Option<String>,
) -> Result<Told<DriveFileAnswer>, String> {
    cloud::cloud_drive_file_change(&core(&app)?, root, space, id, name, folder, description).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_tags(
    app: AppHandle,
    root: String,
    space: String,
    id: String,
    set: Vec<DriveTagSet>,
    today: Option<String>,
) -> Result<Told<DriveTagged>, String> {
    cloud::cloud_drive_tags(&core(&app)?, root, space, id, set, today).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn cloud_drive_search(
    app: AppHandle,
    root: String,
    q: Option<String>,
    r#where: Option<Vec<String>>,
    kind: Option<String>,
    r#type: Option<String>,
    within: Option<String>,
    sort: Option<String>,
    limit: Option<u64>,
    after: Option<Value>,
    today: Option<String>,
    zone: Option<String>,
) -> Result<Told<DriveSearchAnswer>, String> {
    cloud::cloud_drive_search(&core(&app)?, root, q, r#where, kind, r#type, within, sort, limit, after, today, zone).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_rename_tag(
    app: AppHandle,
    root: String,
    from: String,
    to: String,
    value: Option<String>,
    to_value: Option<String>,
) -> Result<Told<()>, String> {
    cloud::cloud_drive_rename_tag(&core(&app)?, root, from, to, value, to_value).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_file_delete(
    app: AppHandle,
    root: String,
    space: String,
    id: String,
) -> Result<Told<DriveFileAnswer>, String> {
    cloud::cloud_drive_file_delete(&core(&app)?, root, space, id).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_file_restore(
    app: AppHandle,
    root: String,
    space: String,
    id: String,
) -> Result<Told<DriveFileAnswer>, String> {
    cloud::cloud_drive_file_restore(&core(&app)?, root, space, id).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_file_move(
    app: AppHandle,
    root: String,
    space: String,
    id: String,
    to_space: String,
    to_folder: String,
) -> Result<Told<DriveFileAnswer>, String> {
    cloud::cloud_drive_file_move(&core(&app)?, root, space, id, to_space, to_folder).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_make_current(
    app: AppHandle,
    root: String,
    space: String,
    id: String,
    version: u64,
    if_rev: u64,
) -> Result<Told<DriveFileAnswer>, String> {
    cloud::cloud_drive_make_current(&core(&app)?, root, space, id, version, if_rev).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_seen(
    app: AppHandle,
    root: String,
    space: String,
    file: String,
    version: u64,
) -> Result<Told<()>, String> {
    cloud::cloud_drive_seen(&core(&app)?, root, space, file, version).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_link_new(
    app: AppHandle,
    root: String,
    space: String,
    id: String,
    kind: String,
    version: Option<u64>,
    hours: Option<u64>,
) -> Result<Told<DriveLinkAnswer>, String> {
    cloud::cloud_drive_link_new(&core(&app)?, root, space, id, kind, version, hours).await
}

#[tauri::command]
pub(crate) fn cloud_drive_copy_link(
    app: AppHandle,
    root: String,
    space: String,
    id: String,
    version: Option<u64>,
) -> Result<Told<DriveCopyLink>, String> {
    cloud::cloud_drive_copy_link(&core(&app)?, root, space, id, version)
}

#[tauri::command]
pub(crate) async fn cloud_drive_links_words(
    app: AppHandle,
    root: String,
    space: String,
    file: String,
    from: String,
    to: String,
    after: Option<String>,
) -> Result<Told<LinksAnswer>, String> {
    cloud::cloud_drive_links_words(&core(&app)?, root, space, file, from, to, after).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_link_revoke(
    app: AppHandle,
    root: String,
    space: String,
    id: String,
) -> Result<Told<()>, String> {
    cloud::cloud_drive_link_revoke(&core(&app)?, root, space, id).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_comments(
    app: AppHandle,
    root: String,
    space: String,
    file: String,
) -> Result<Told<DriveThreads>, String> {
    cloud::cloud_drive_comments(&core(&app)?, root, space, file).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_comment(
    app: AppHandle,
    root: String,
    space: String,
    file: String,
    body: String,
    thread: Option<String>,
    people: Option<Vec<DrivePerson>>,
) -> Result<Told<DriveCommented>, String> {
    cloud::cloud_drive_comment(&core(&app)?, root, space, file, body, thread, people).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_resolve(
    app: AppHandle,
    root: String,
    space: String,
    thread: String,
    resolved: bool,
) -> Result<Told<DriveThreadAnswer>, String> {
    cloud::cloud_drive_resolve(&core(&app)?, root, space, thread, resolved).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_remove_thread(
    app: AppHandle,
    root: String,
    space: String,
    thread: String,
) -> Result<Told<DriveThreadRemoved>, String> {
    cloud::cloud_drive_remove_thread(&core(&app)?, root, space, thread).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_storage(
    app: AppHandle,
    root: String,
) -> Result<Told<DriveStorage>, String> {
    cloud::cloud_drive_storage(&core(&app)?, root).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_set_limits(
    app: AppHandle,
    root: String,
    max_file_bytes: Option<u64>,
    cap_bytes: Option<u64>,
) -> Result<Told<DriveLimits>, String> {
    cloud::cloud_drive_set_limits(&core(&app)?, root, max_file_bytes, cap_bytes).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_share(
    app: AppHandle,
    root: String,
    parent: String,
    folder: Option<String>,
    file: Option<String>,
    members: Vec<String>,
) -> Result<Told<Value>, String> {
    cloud::cloud_drive_share(&core(&app)?, root, parent, folder, file, members).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_share_member(
    app: AppHandle,
    root: String,
    id: String,
    member_id: String,
    add: bool,
) -> Result<Told<Value>, String> {
    cloud::cloud_drive_share_member(&core(&app)?, root, id, member_id, add).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_share_rename(
    app: AppHandle,
    root: String,
    id: String,
    name: String,
) -> Result<Told<Value>, String> {
    cloud::cloud_drive_share_rename(&core(&app)?, root, id, name).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_share_place(
    app: AppHandle,
    root: String,
    id: String,
    folder: String,
    parent: Option<String>,
) -> Result<Told<Value>, String> {
    cloud::cloud_drive_share_place(&core(&app)?, root, id, folder, parent).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_share_delete(
    app: AppHandle,
    root: String,
    id: String,
) -> Result<Told<Value>, String> {
    cloud::cloud_drive_share_delete(&core(&app)?, root, id).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_share_restore(
    app: AppHandle,
    root: String,
    id: String,
) -> Result<Told<Value>, String> {
    cloud::cloud_drive_share_restore(&core(&app)?, root, id).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn cloud_drive_upload(
    app: AppHandle,
    root: String,
    space: String,
    path: String,
    file: Option<String>,
    folder: Option<String>,
    name: Option<String>,
    if_rev: Option<u64>,
    keep_both: Option<bool>,
    restore: Option<bool>,
    reserve: Option<bool>,
) -> Result<Told<UploadJob>, String> {
    cloud::cloud_drive_upload(&core(&app)?, root, space, path, file, folder, name, if_rev, keep_both, restore, reserve).await
}

#[tauri::command]
pub(crate) fn cloud_drive_uploads(
    app: AppHandle,
    root: String,
) -> Result<Vec<UploadJob>, String> {
    cloud::cloud_drive_uploads(&core(&app)?, root)
}

#[tauri::command]
pub(crate) fn cloud_drive_upload_pause(
    app: AppHandle,
    root: String,
    id: String,
    paused: bool,
) -> Result<(), String> {
    cloud::cloud_drive_upload_pause(&core(&app)?, root, id, paused)
}

#[tauri::command]
pub(crate) async fn cloud_drive_upload_cancel(
    app: AppHandle,
    root: String,
    id: String,
) -> Result<(), String> {
    cloud::cloud_drive_upload_cancel(&core(&app)?, root, id).await
}

#[tauri::command]
pub(crate) fn cloud_drive_upload_answer(
    app: AppHandle,
    root: String,
    id: String,
    file: Option<String>,
    if_rev: Option<u64>,
    keep_both: Option<bool>,
    restore: Option<bool>,
) -> Result<(), String> {
    cloud::cloud_drive_upload_answer(&core(&app)?, root, id, file, if_rev, keep_both, restore)
}

#[tauri::command]
pub(crate) async fn cloud_drive_open(
    app: AppHandle,
    root: String,
    space: String,
    id: String,
    version: Option<u64>,
    name: Option<String>,
) -> Result<Told<DriveOpened>, String> {
    cloud::cloud_drive_open(&core(&app)?, root, space, id, version, name).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_preview(
    app: AppHandle,
    root: String,
    space: String,
    id: String,
    version: u64,
) -> Result<Option<String>, String> {
    cloud::cloud_drive_preview(&core(&app)?, root, space, id, version).await
}

#[tauri::command]
pub(crate) async fn cloud_drive_save(
    app: AppHandle,
    root: String,
    space: String,
    id: String,
    version: Option<u64>,
    name: Option<String>,
    dest: String,
) -> Result<Told<DriveOpened>, String> {
    cloud::cloud_drive_save(&core(&app)?, root, space, id, version, name, dest).await
}

#[tauri::command]
pub(crate) fn cloud_drive_cache(
    app: AppHandle,
    root: String,
) -> Result<CacheUsage, String> {
    cloud::cloud_drive_cache(&core(&app)?, root)
}

#[tauri::command]
pub(crate) fn cloud_drive_cache_clear(
    app: AppHandle,
    root: String,
) -> Result<CacheUsage, String> {
    cloud::cloud_drive_cache_clear(&core(&app)?, root)
}

/// Bytes `start` to `end` of a version, raw: what the PDF reader reads a
/// Drive file by (`cloud_drive_read`, engine/src/cloud/drive.rs). A refusal
/// comes back as its JSON, as every Drive command's does, in the error.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn cloud_drive_read(
    app: AppHandle,
    root: String,
    space: String,
    id: String,
    version: u64,
    name: String,
    start: u64,
    end: u64,
) -> Result<tauri::ipc::Response, String> {
    match cloud::cloud_drive_read(&core(&app)?, root, space, id, version, name, start, end).await? {
        Told::Done(bytes) => Ok(tauri::ipc::Response::new(bytes)),
        refused => Err(serde_json::to_string(&refused).unwrap_or_default()),
    }
}

/// *Open*: a version handed to the app this Mac opens its type with, from
/// its cached copy (read-only, so another app saves a change elsewhere).
/// macOS-only.
#[tauri::command]
pub(crate) async fn cloud_drive_open_in_app(
    app: AppHandle,
    root: String,
    space: String,
    id: String,
    version: Option<u64>,
    name: Option<String>,
) -> Result<Told<DriveOpened>, String> {
    let told = cloud::cloud_drive_open(&core(&app)?, root, space, id, version, name).await?;
    if let Told::Done(opened) = &told {
        #[cfg(target_os = "macos")]
        std::process::Command::new("open")
            .arg(&opened.path)
            .spawn()
            .map_err(|e| format!("This Mac couldn't open the file: {}.", e))?;
        #[cfg(not(target_os = "macos"))]
        let _ = opened;
    }
    Ok(told)
}

/// Keep a file the page was handed (one pasted into a note, a screenshot
/// among them) for its upload: the bytes are the request's own body, the
/// workspace and the file's name its `root` and `name` headers, each
/// percent-encoded. Answers the path `cloud_drive_upload` takes.
#[tauri::command]
pub(crate) fn cloud_drive_hold(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("That file came without its bytes, so it can't be uploaded.".to_string());
    };
    let header = |key: &str| -> Result<String, String> {
        let raw = request.headers().get(key).and_then(|v| v.to_str().ok()).unwrap_or("");
        url::form_urlencoded::parse(format!("v={}", raw.replace('+', "%2B")).as_bytes())
            .next()
            .map(|(_, v)| v.into_owned())
            .ok_or_else(|| "That file came without its name, so it can't be uploaded.".to_string())
    };
    cloud::cloud_drive_hold(&core(&app)?, header("root")?, header("name")?, bytes)
}

/// The scheme a Drive page is served on (src/mac/backend.ts: change both).
pub(crate) const DRIVE_PAGE_SCHEME: &str = "drive-page";

/// What a Drive page is sandboxed by, as its frame is (`DRIVE_PAGE_SANDBOX`,
/// src/drivePage.ts: change all).
const DRIVE_PAGE_SANDBOX: &str = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox";

/// An HTML file's page in the Drive's viewer (docs/drive.md, *The viewer*):
/// the version's copy in the engine's cache, asked for by the viewer's frame
/// as `drive-page://localhost/<its path>` (src/mac/backend.ts, `page`) and
/// served as the page it is: UTF-8, under the sandbox its frame has too.
/// The asset protocol would serve the same copy with no charset and no
/// policy. Only an HTML file that protocol may show (tauri.conf.json: the
/// Drive's cache) is answered; anything else is a 404.
pub(crate) fn drive_page(
    ctx: tauri::UriSchemeContext<'_, tauri::Wry>,
    request: tauri::http::Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    let app = ctx.app_handle().clone();
    let asked = request.uri().path().to_string();
    tauri::async_runtime::spawn_blocking(move || responder.respond(drive_page_answer(&app, &asked)));
}

/// The file a Drive page's address names: its path, percent-encoded whole
/// after the first slash (`convertFileSrc`). None for anything that is not
/// an HTML file's path, or that has a way up out of where it says.
fn drive_page_path(asked: &str) -> Option<std::path::PathBuf> {
    let path = percent_encoding::percent_decode_str(asked.strip_prefix('/').unwrap_or(asked)).decode_utf8().ok()?;
    let path = std::path::PathBuf::from(path.as_ref());
    if !path.is_absolute() || tauri::path::SafePathBuf::new(path.clone()).is_err() {
        return None;
    }
    let ext = path.extension()?.to_str()?;
    (ext.eq_ignore_ascii_case("html") || ext.eq_ignore_ascii_case("htm")).then_some(path)
}

fn drive_page_answer(app: &AppHandle, asked: &str) -> tauri::http::Response<Vec<u8>> {
    let none = || tauri::http::Response::builder().status(404).body(Vec::new()).expect("a bare 404");
    let Some(path) = drive_page_path(asked) else { return none() };
    if !app.asset_protocol_scope().is_allowed(&path) {
        return none();
    }
    let Ok(bytes) = std::fs::read(&path) else { return none() };
    tauri::http::Response::builder()
        .header("content-type", "text/html; charset=utf-8")
        .header("content-security-policy", format!("sandbox {DRIVE_PAGE_SANDBOX}"))
        .header("cache-control", "no-store")
        .body(bytes)
        .unwrap_or_else(|_| none())
}

/// The file an upload on this device is sending, let into the web view's
/// asset protocol (that file alone) so the question that shows "yours"
/// beside theirs can draw it: its path, or none when there is no such
/// upload.
#[tauri::command]
pub(crate) fn cloud_drive_upload_picture(app: AppHandle, root: String, id: String) -> Result<Option<String>, String> {
    let jobs = cloud::cloud_drive_uploads(&core(&app)?, root)?;
    let Some(job) = jobs.into_iter().find(|job| job.id == id) else { return Ok(None) };
    app.asset_protocol_scope().allow_file(&job.path).map_err(|e| e.to_string())?;
    Ok(Some(job.path))
}

#[cfg(test)]
mod tests {
    use super::drive_page_path;
    use std::path::PathBuf;

    /// The address `convertFileSrc` makes of a path: all of it encoded after one slash.
    fn asked(path: &str) -> String {
        format!("/{}", percent_encoding::utf8_percent_encode(path, percent_encoding::NON_ALPHANUMERIC))
    }

    #[test]
    fn a_drive_page_is_the_whole_path_of_an_html_file_and_nothing_else() {
        let cache = "/Users/me/Library/Application Support/com.sherin.doklin/cloud/ws/drive/cache/v-0123456789abcdef";
        for name in ["Launch tracker “final”.html", "old.HTM"] {
            let path = format!("{cache}/{name}");
            assert_eq!(drive_page_path(&asked(&path)), Some(PathBuf::from(&path)), "{name}");
        }
        assert_eq!(drive_page_path(&asked(&format!("{cache}/logo.svg"))), None, "not a page");
        assert_eq!(drive_page_path(&asked(&format!("{cache}/page"))), None, "no extension");
        assert_eq!(drive_page_path(&asked(&format!("{cache}/../v-1111111111111111/page.html"))), None, "a way up");
        assert_eq!(drive_page_path(&asked("page.html")), None, "not a whole path");
        // What a page's own relative link asks for.
        assert_eq!(drive_page_path("/style.css"), None);
        assert_eq!(drive_page_path("/other.html"), None);
    }
}
