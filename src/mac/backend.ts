// The Mac's answer to src/backend.ts: each operation is one or more of the
// Rust commands in src-tauri/src/, and each event one the Rust side emits.
// The only file under src/ that imports `@tauri-apps/*`.
//
// Here a document is files on a disk: `notes.md`, the `notes.html` rendition
// beside it and the `notes.meta.jsonl` sidecar (src/metaFile.ts). What it
// was read at is the file's modified time and size, and a deleted one is in
// the Trash.

import { getVersion } from "@tauri-apps/api/app";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { relaunch } from "@tauri-apps/plugin-process";
import { check } from "@tauri-apps/plugin-updater";
import {
  SaveConflict,
  type Backend,
  type Boards,
  type BroughtIn,
  type CardPair,
  type Cloud,
  type CloudAccess,
  type CloudIntegrations,
  type CloudShares,
  type CloudDomain,
  type CloudSetup,
  type CloudUsage,
  type CloudWebhooks,
  type CloudWorker,
  type CloudSync,
  type DocumentChange,
  type DocumentPart,
  type Documents,
  type Drive,
  type EntryKind,
  type FileClipboard,
  type FileClipboardPayload,
  type FileMatches,
  type History,
  type Versions,
  type LeftBehind,
  type LocalFiles,
  type Rev,
  type TreeNode,
  type Unsubscribe,
  type UntitledNotes,
  type Updater,
  type Show,
  type Shows,
  type WindowInit,
  type Windows,
} from "../backend";
import { BOARDS_FILE } from "../boards";
import type { CloudProgressEvent, CloudRemovedEvent, CloudStatus } from "../cloud";
import {
  DriveRefused,
  type DriveAt,
  type DriveCommented,
  type DriveCounts,
  type DriveDeletedPage,
  type DriveFileAnswer,
  type DriveFileInfo,
  type DriveFolder,
  type DriveFolderAnswer,
  type DriveListing,
  type DriveLoading,
  type DrivePlaces,
  type DriveSearchAnswer,
  type DriveSource,
  type DriveLimits,
  type DriveState,
  type DriveStorage,
  type DriveTagged,
  type DriveThread,
  type DriveUploaded,
  type DriveUploadJob,
  type DriveVersionsPage,
  type LinksAnswer,
  withinOf,
  zoneHere,
} from "../drive";
import { isoDay, todayHere } from "../docDates";
import { changeOf, filesOfDocument } from "../docFiles";
import { documentsOf, type WorkspaceDocument } from "../docLinks";
import {
  HTML_EXT_RE,
  MD_EXT_RE,
  htmlSiblingOf,
  mdSiblingOf,
  metaFileOf,
  parseEntityMeta,
  serializeEntityMeta,
  sidecarWhileWriting,
  viewFileOf,
} from "../metaFile";
import type { DocFacts } from "../tags";
import type { DeletedFile, FileHistory, SnapshotMeta, StoreInfo, VersionAt, VersionsStatus } from "../versions";

/** Hear one of the Rust side's events until the answer is called. */
function on<T>(event: string, cb: (payload: T) => void): Unsubscribe {
  const un = listen<T>(event, (e) => cb(e.payload));
  return () => {
    void un.then((f) => f()).catch(() => {});
  };
}

/** A harness that answers nothing gives null where a list was asked for. */
const listOf = <T>(r: unknown): T[] => (Array.isArray(r) ? (r as T[]) : []);

/** A whole status list as the engine numbered it when it took it
 *  (`StatusList`, engine/src/cloud/status.rs; Payloads.swift — change all
 *  three). The event and the command's answer arrive in no promised order:
 *  one older than the newest heard is dropped, and the command answers with
 *  the newest instead. Something with no number is no list. */
function statusLists<T>() {
  let newest = { seq: 0, all: [] as T[] };
  const hear = (r: unknown): boolean => {
    const list = r as { seq?: unknown; all?: unknown } | null;
    if (typeof list?.seq !== "number" || list.seq < newest.seq) return false;
    newest = { seq: list.seq, all: listOf<T>(list.all) };
    return true;
  };
  return {
    answer: (r: unknown): T[] => {
      hear(r);
      return newest.all;
    },
    event: (r: unknown, cb: (all: T[]) => void) => {
      if (hear(r)) cb(newest.all);
    },
  };
}

/* ---------- Documents ---------- */

// `FileSnapshot`, `ReadFileResult` and `WriteError` in src-tauri/src/lib.rs.
type FileSnapshot = { mtime_ms: number; size: number };
type ReadFileResult = { contents: string; snapshot: FileSnapshot };
type WriteError = { kind: "io"; message: string } | { kind: "conflict"; current: FileSnapshot };

const revOf = (s: FileSnapshot) => s as unknown as Rev;

const isWriteError = (e: unknown): e is WriteError =>
  typeof e === "object" &&
  e !== null &&
  "kind" in e &&
  ((e as { kind: unknown }).kind === "io" || (e as { kind: unknown }).kind === "conflict");

const exists = (path: string) => invoke<boolean>("path_exists", { path });
const present = (path: string) => exists(path).catch(() => false);

async function read(path: string) {
  const r = await invoke<ReadFileResult>("read_file", { path });
  return { text: r.contents, rev: revOf(r.snapshot) };
}

/** A file beside a document, or null when it is not there to read. */
const readBeside = (file: string): Promise<string | null> =>
  invoke<ReadFileResult>("read_file", { path: file }).then(
    (r) => r.contents,
    () => null,
  );
const readMeta = (path: string) => readBeside(metaFileOf(path));
const readView = (path: string) => readBeside(viewFileOf(path));

async function write(path: string, contents: string, over: Rev | null): Promise<Rev> {
  try {
    return revOf(await invoke<FileSnapshot>("write_file", { path, contents, expected: over }));
  } catch (e) {
    if (!isWriteError(e)) throw e;
    if (e.kind === "conflict") throw new SaveConflict(revOf(e.current));
    throw new Error(e.message);
  }
}

/** Take a document's other files through what just happened to it: the
 *  rendition, the sidecar and the view beside a markdown file, the sidecar
 *  and the view alone beside an html file that is a document of its own. A
 *  rendition of a pair leaves them with its markdown. Best-effort: the
 *  document itself has already gone through. */
async function carryParts(
  from: string,
  to: string,
  kind: EntryKind,
  carry: (from: string, to: string) => Promise<unknown>,
): Promise<LeftBehind[]> {
  const left: LeftBehind[] = [];
  const part = async (pFrom: string, pTo: string, which: DocumentPart) => {
    if (!(await present(pFrom))) return;
    try {
      await carry(pFrom, pTo);
    } catch (e) {
      left.push({ part: which, error: String(e) });
    }
  };
  if (kind !== "file") return left;
  if (MD_EXT_RE.test(from) && MD_EXT_RE.test(to)) {
    await part(htmlSiblingOf(from), htmlSiblingOf(to), "rendition");
    await part(metaFileOf(from), metaFileOf(to), "meta");
    await part(viewFileOf(from), viewFileOf(to), "view");
  } else if (HTML_EXT_RE.test(from) && HTML_EXT_RE.test(to) && !(await present(mdSiblingOf(from)))) {
    await part(metaFileOf(from), metaFileOf(to), "meta");
    await part(viewFileOf(from), viewFileOf(to), "view");
  }
  return left;
}

const trash = (path: string) => invoke<string>("trash_file", { path });

/* ---------- Boards ---------- */

// src-tauri/src/boards.rs.
const boards: Boards = {
  read: async (dir) => {
    const r = await invoke<ReadFileResult | null>("board_read", { dir });
    return r ? { text: r.contents, rev: revOf(r.snapshot) } : null;
  },
  write: async (dir, text, base) => {
    const r = await invoke<ReadFileResult>("board_write", { dir, text, base: base?.text ?? null, over: base?.rev ?? null });
    return { text: r.contents, rev: revOf(r.snapshot) };
  },
  remove: async (dir) => {
    const found = await invoke<ReadFileResult | null>("board_read", { dir });
    if (found) await trash(`${dir}/${BOARDS_FILE}`);
  },
  folders: async (root) => listOf<string>(await invoke<unknown>("board_folders", { root })),
  cards: async (dir) => (await invoke<Record<string, CardPair[]> | null>("board_cards", { dir })) ?? {},
};

// What `watch` was last told is on screen: an event names a file, and this is
// how it becomes a document and a part of it.
let watched: string[] = [];

/** What `file` changing is to each document on screen: `present` when it is
 *  there now, as opposed to gone. */
const changesAt = (file: string, present: boolean): DocumentChange[] =>
  watched.flatMap((path) => changeOf(path, file, present) ?? []);

/** Who is told that a document on screen changed (`Documents.onChange`). */
const changed = new Set<(change: DocumentChange) => void>();

/** Who is told that a note's links were written here (`Documents.onLinksSaved`). */
const linksSaved = new Set<(path: string) => void>();
/** A note's text or its sidecar is on disk, where `cloud_linkers` reads its
 *  links, its comments' among them. A check here costs no request, so every
 *  write of a note says so, whatever it changed. */
const wrote = (path: string) => {
  if (MD_EXT_RE.test(path)) for (const cb of linksSaved) cb(path);
};

const documents: Documents = {
  async open(path) {
    const doc = await read(path);
    const sibling = MD_EXT_RE.test(path) ? htmlSiblingOf(path) : HTML_EXT_RE.test(path) ? mdSiblingOf(path) : null;
    const paired = sibling !== null && (await present(sibling));
    return {
      ...doc,
      meta: await readMeta(path),
      view: await readView(path),
      rendition: paired && MD_EXT_RE.test(path) ? sibling : null,
      note: paired && HTML_EXT_RE.test(path) ? sibling : null,
    };
  },
  read,
  meta: readMeta,
  view: readView,
  async removeView(path) {
    const file = viewFileOf(path);
    if (await present(file)) await trash(file);
  },

  // The sidecar first, then the text, and a save fails whole: a sidecar
  // that can't be written leaves the text unwritten too. While the text is
  // written the sidecar holds the records of both the text on disk and the
  // new one (`sidecarWhileWriting`), so a failure or a stop between the two
  // writes never leaves a text without its records; the records it drops go
  // once the text is down.
  async save(path, parts, over) {
    const { text, meta } = parts;
    if (meta === undefined) {
      if (text === undefined) return { rev: null };
      const rev = await write(path, text, over);
      wrote(path);
      return { rev };
    }
    const sidecar = metaFileOf(path);
    if (text === undefined) {
      await write(sidecar, meta, null);
      wrote(path);
      return { rev: null };
    }
    const meanwhile = sidecarWhileWriting(await readMeta(path), meta);
    await write(sidecar, meanwhile, null);
    const rev = await write(path, text, over);
    if (meanwhile !== meta) {
      // Only drops are left: failing them leaves records nothing uses.
      await write(sidecar, meta, null).catch((e) => console.error("sidecar tidy failed", e));
    }
    wrote(path);
    return { rev };
  },

  exists,
  tree: (root, all) => invoke<TreeNode>("list_md_tree", { path: root, all }),
  async documents(root) {
    const synced = await invoke<WorkspaceDocument[] | null>("cloud_documents", { root });
    if (synced) return synced;
    // A folder that doesn't sync: its tree, which lists documents only.
    const found: WorkspaceDocument[] = [];
    const walk = (node: TreeNode) => {
      if (node.kind === "dir") node.children.forEach(walk);
      else found.push({ path: node.path.slice(root.length + 1), fileId: null, section: null });
    };
    walk(await invoke<TreeNode>("list_md_tree", { path: root, all: false }));
    return documentsOf(found);
  },
  linkers: async (root, path) => listOf<string>(await invoke("cloud_linkers", { root, path })),
  onLinksSaved(cb) {
    linksSaved.add(cb);
    return () => {
      linksSaved.delete(cb);
    };
  },
  create: (path, kind) => invoke<void>(kind === "file" ? "create_file" : "create_dir", { path }),

  async move(from, to, kind) {
    await invoke("move_path", { from, to });
    return carryParts(from, to, kind, (a, b) => invoke("move_path", { from: a, to: b }));
  },

  async relink(root, from, to, kind) {
    const moves = [{ from, to }];
    // A note's html version went with it (`carryParts`): a move of its own.
    if (kind === "file" && MD_EXT_RE.test(from) && MD_EXT_RE.test(to)) {
      const [was, is] = [htmlSiblingOf(from), htmlSiblingOf(to)];
      const sameFile = is.toLowerCase() === was.toLowerCase();
      if (is !== was && (await present(is)) && (sameFile || !(await present(was)))) moves.push({ from: was, to: is });
    }
    const did = await invoke<{ written: string[]; failed: string[] } | null>("cloud_links_moved", { root, moves });
    // The watcher may not have been looking at a note yet when it was
    // written: what is on screen hears of it here, and a second time is the
    // same read.
    for (const rel of did?.written ?? []) {
      const path = `${root}/${rel}`;
      for (const file of [path, metaFileOf(path)]) {
        for (const change of changesAt(file, true)) for (const cb of changed) cb(change);
      }
      wrote(path);
    }
    return (did?.failed ?? []).map((rel) => `${root}/${rel}`);
  },

  async copy(from, to, kind) {
    await invoke("copy_path", { from, to });
    return carryParts(from, to, kind, (a, b) => invoke("copy_path", { from: a, to: b }));
  },

  removeUndoes: true,
  async remove(path, kind) {
    const files = [{ path, trashPath: await trash(path) }];
    const left: LeftBehind[] = [];
    const part = async (p: string, which: DocumentPart) => {
      if (!(await present(p))) return;
      try {
        files.push({ path: p, trashPath: await trash(p) });
      } catch (e) {
        left.push({ part: which, error: String(e) });
      }
    };
    if (kind === "file" && MD_EXT_RE.test(path)) {
      await part(htmlSiblingOf(path), "rendition");
      await part(metaFileOf(path), "meta");
      await part(viewFileOf(path), "view");
    } else if (kind === "file" && HTML_EXT_RE.test(path)) {
      // An html document of its own owns the sidecar and the view; a
      // rendition of a pair does not: only its own threads go with it, and
      // the markdown's stay.
      if (!(await present(mdSiblingOf(path)))) {
        await part(metaFileOf(path), "meta");
        await part(viewFileOf(path), "view");
      } else {
        try {
          const r = await invoke<ReadFileResult>("read_file", { path: metaFileOf(path) });
          const meta = parseEntityMeta(r.contents);
          if (meta.hthreads.length > 0) {
            await invoke("write_file", {
              path: metaFileOf(path),
              contents: serializeEntityMeta({ ...meta, hthreads: [] }),
              expected: r.snapshot,
            });
          }
        } catch {
          // no sidecar, or it moved underneath: nothing to take out
        }
      }
    }
    return {
      left,
      // Straight back out of the Trash, to where each file was.
      undo: async () => {
        const failed: { path: string; error: string }[] = [];
        let restored = false;
        for (const f of files) {
          try {
            await invoke("restore_trashed", { trashPath: f.trashPath, originalPath: f.path });
            restored = true;
          } catch (e) {
            failed.push({ path: f.path, error: String(e) });
          }
        }
        return { restored, failed };
      },
    };
  },

  // One watcher holds every file of every document on screen, those a
  // document can come to have among them: it watches the folders they are in,
  // and says of a file that went that its snapshot is null.
  async watch(paths) {
    watched = paths;
    await invoke("watch_files", { paths: [...new Set(paths.flatMap(filesOfDocument))] });
  },
  onChange: (cb) => {
    changed.add(cb);
    const un = on<{ path: string; snapshot: unknown }>("file-externally-changed", (e) => {
      for (const change of changesAt(e.path, e.snapshot !== null)) cb(change);
    });
    return () => {
      changed.delete(cb);
      un();
    };
  },

  // What the search lists is capped far past what a screen holds
  // (`MAX_SEARCH_FILES`, lib.rs), and it does not count what it left out.
  search: async (root, query, caseSensitive, tags) => ({
    files: await invoke<FileMatches[]>("search_workspace", { root, query, caseSensitive, tags }),
    more: 0,
  }),
  searchByCase: true,
  facts: (root, path) => invoke<DocFacts | null>("cloud_facts_of", { root, path }),
  writtenAt: (rev) => (rev as unknown as FileSnapshot).mtime_ms,
};

/* ---------- The file clipboard (`FileClipboard` in lib.rs) ---------- */

const fileClipboard: FileClipboard = {
  get: async () => (await invoke<FileClipboardPayload | null>("clipboard_get_files")) ?? null,
  set: (items, cut) => invoke<void>("clipboard_set_files", { items, cut }),
  clear: () => invoke<void>("clipboard_clear_files"),
  onChange: (cb) => on<FileClipboardPayload | null>("file-clipboard-changed", (clip) => cb(clip ?? null)),
};

/* ---------- The cloud (src-tauri/src/cloud.rs) ---------- */

const cloudStatuses = statusLists<CloudStatus>();

const cloud: Cloud = {
  status: async () => cloudStatuses.answer(await invoke<unknown>("cloud_status")),
  onStatus: (cb) => on<unknown>("cloud-status", (list) => cloudStatuses.event(list, cb)),
  onApplied: (cb) => on("cloud-applied", cb),
  onConflict: (cb) => on("cloud-conflict", cb),
  onSpaceLeft: (cb) => on("cloud-space-left", cb),
  onSpaceMoved: (cb) => on("cloud-space-moved", cb),

  setActivity: (path) => invoke("cloud_set_activity", { path }),
  takeOver: (root, path) => invoke("cloud_take_over", { root, path }),
  link: (path) => invoke("cloud_link", { path }),
  follow: (url) => invoke<string | null>("cloud_follow_link", { url }),
  awaitPage: (url) => invoke<string>("cloud_await_link", { url }),

  publish: (path, opts = {}) =>
    invoke("cloud_publish", {
      path,
      slug: opts.slug ?? null,
      title: opts.title ?? null,
      desc: opts.desc ?? null,
    }),
  unpublish: (root, slug) => invoke("cloud_unpublish", { root, slug }),
  setRoot: (root, slug) => invoke("cloud_set_root", { root, slug }),
  pages: (root) => invoke("cloud_pages", { root }),
  pageTakeDown: (root, slug) => invoke("cloud_page_take_down", { root, slug }),
  setTag: (root, at, def) => invoke("cloud_set_tag", { root, at, def }),
  removeTag: (root, name) => invoke("cloud_remove_tag", { root, name }),

  notifications: (root, before = null) => invoke("cloud_notifications", { root, before }),
  notificationsHeld: (root) => invoke("cloud_notifications_held", { root }),
  notificationsRead: (root, ids) => invoke("cloud_notifications_read", { root, ids }),
  onNotified: (cb) => on("cloud-notified", cb),
  // A harness that answers nothing leaves them showing, as a new Mac does.
  directory: (root, fresh) => invoke("cloud_directory", { root, fresh }),
  banners: async () => (await invoke<boolean | null>("cloud_banners")) !== false,
  setBanners: (on) => invoke("cloud_set_banners", { on }),
};

const setup: CloudSetup = {
  mintToken: () => invoke("cloud_mint_token"),
  probe: (endpoint, token) => invoke("cloud_probe", { endpoint, token }),
  marker: (root) => invoke("cloud_marker", { root }),
  held: (endpoint) => invoke("cloud_held", { endpoint }),
  parseInvite: (text) => invoke("cloud_parse_invite", { text }),
  redeem: (endpoint, code) => invoke("cloud_redeem", { endpoint, code }),
  recover: (endpoint, key, email, name) => invoke("cloud_recover", { endpoint, key, email, name }),
  connect: (root, endpoint, token, name) => invoke("cloud_connect", { root, endpoint, token, name }),
  join: (endpoint, token) => invoke("cloud_join", { endpoint, token }),
  resume: (root, endpoint, token) => invoke("cloud_resume", { root, endpoint, token }),
  onProgress: (cb) => on("cloud-progress", cb),
};

const sync: CloudSync = {
  syncNow: (root) => invoke("cloud_sync_now", { root }),
  pause: (root, paused) => invoke("cloud_pause", { root, paused }),
  disconnect: (root) => invoke("cloud_disconnect", { root }),
  confirmDeletes: (root) => invoke("cloud_confirm_deletes", { root }),
  confirmAdds: (root, sync) => invoke("cloud_confirm_adds", { root, sync }),
  liftWait: (root) => invoke("cloud_lift_wait", { root }),
  onPendingDeletes: (cb) => on("cloud-pending-deletes", cb),
  onPendingAdds: (cb) => on("cloud-pending-adds", cb),
  onAddressTaken: (cb) => on("cloud-address-taken", cb),
  removed: async () => listOf<CloudRemovedEvent>(await invoke<unknown>("cloud_removed")),
  onRemoved: (cb) => on("cloud-removed", cb),
  layoutMoved: () => invoke<string[]>("cloud_layout_moved"),
  recent: (root, limit = null) => invoke("cloud_recent", { root, limit }),
};

const domain: CloudDomain = {
  setPlan: (root, plan) => invoke("cloud_set_plan", { root, plan }),
  setWorkspacePush: (root, on) => invoke("cloud_set_workspace_push", { root, on }),
  wipe: (root) => invoke("cloud_wipe", { root }),
};

const worker: CloudWorker = {
  status: (root) => invoke("cloud_worker_status", { root }),
  connect: (root, paste) => invoke("cloud_worker_connect", { root, paste }),
  async update(root, onProgress) {
    const stop = on<CloudProgressEvent>("cloud-progress", (e) => {
      if (e.root === root && e.kind === "worker") onProgress({ step: e.step, done: e.done, total: e.total });
    });
    try {
      return await invoke("cloud_worker_update", { root });
    } finally {
      stop();
    }
  },
};

const usage: CloudUsage = {
  read: (root) => invoke("cloud_usage", { root }),
};

const access: CloudAccess = {
  people: (root) => invoke("cloud_people", { root }),
  invite: (root, email, name, days) => invoke("cloud_invite", { root, email, name, days }),
  withdrawInvite: (root, inviteId) => invoke("cloud_withdraw_invite", { root, inviteId }),
  setRole: (root, memberId, role) => invoke("cloud_set_role", { root, memberId, role }),
  revokePerson: (root, memberId) => invoke("cloud_revoke_person", { root, memberId }),
  deviceCode: (root) => invoke("cloud_device_code", { root }),
  revokeDevice: (root, tokenId) => invoke("cloud_revoke_device", { root, tokenId }),

  agents: (root) => invoke("cloud_agents", { root }),
  agentAdd: (root, name, scopes, workspace) => invoke("cloud_agent_add", { root, name, scopes, workspace }),
  agentCode: (root, agentId) => invoke("cloud_agent_code", { root, agentId }),
  agentUpdate: (root, agentId, name, scopes) => invoke("cloud_agent_update", { root, agentId, name, scopes }),
  agentRemove: (root, agentId) => invoke("cloud_agent_remove", { root, agentId }),
  agentRevokeMachine: (root, agentId, tokenId) =>
    invoke("cloud_agent_revoke_machine", { root, agentId, tokenId }),
};

const integrations: CloudIntegrations = {
  list: (root) => invoke("cloud_integrations", { root }),
  key: (root, service, key) => invoke("cloud_integration_key", { root, service, key }),
  async signIn(root, service) {
    const url = await invoke<string>("cloud_integration_sign_in", { root, service });
    await invoke<void>("open_external", { url });
  },
  change: (root, service, change) => invoke("cloud_integration_change", { root, service, change }),
  folders: (root, service) => invoke("cloud_integration_folders", { root, service }),
  webhook: (root, service) => invoke("cloud_integration_webhook", { root, service }),
  catchUp: (root, service) => invoke("cloud_integration_catch_up", { root, service }),
  disconnect: (root, service, memberId) => invoke("cloud_integration_remove", { root, service, memberId }),
};

const webhooks: CloudWebhooks = {
  webhook: (root, agent, ask) => invoke("cloud_webhook", { root, agent, ask }),
  added: (root, agent, folder) => invoke("cloud_webhook_added", { root, agent, folder }),
  login: (root, agent) => invoke("cloud_agent_login", { root, agent }),
  tag: (path, agent, thread, comment) => invoke("cloud_agent_tag", { path, agent, thread, comment }),
  tags: (path) => invoke("cloud_agent_tags", { path }),
  onTags: (cb) => on("cloud-agent-tags", cb),
};

const shares: CloudShares = {
  share: (root, path, members) => invoke("cloud_share", { root, path, members }),
  shareMember: (root, id, memberId, add) => invoke("cloud_share_member", { root, id, memberId, add }),
  shareDelete: (root, id) => invoke("cloud_share_delete", { root, id }),
  shareRestore: (root, id) => invoke("cloud_share_restore", { root, id }),
  libraryNew: (root, name, members) => invoke("cloud_library_new", { root, name, members }),
  libraryRename: (root, id, name) => invoke("cloud_library_rename", { root, id, name }),
  librariesUnowned: (root) => invoke("cloud_libraries_unowned", { root }),
  libraryAdopt: (root, id) => invoke("cloud_library_adopt", { root, id }),
};

/* ---------- Version history (src-tauri/src/versions.rs) ---------- */

/** A version as the engine takes one back (`VersionAt`): the rest of its row
 *  stays here. */
const versionAt = ({ ts, hash, path, kept }: VersionAt): VersionAt => ({ ts, hash, path, kept });

const history: History = {
  keeps: () => true,
  list: (path) => invoke<FileHistory>("versions_history", { path, here: false }),
  here: (path) => invoke<FileHistory>("versions_history", { path, here: true }),
  read: (root, version) => invoke("versions_read", { root, version: versionAt(version) }),
  name: (root, version, current, name) => invoke("versions_name", { root, version: versionAt(version), current, name }),
  restore: async (root, path, version) =>
    (await invoke<{ replaced: VersionAt | null }>("versions_restore_file", { root, path, version: versionAt(version) })).replaced,
};

const versionsStatuses = statusLists<VersionsStatus>();

const versions: Versions = {
  status: async () => versionsStatuses.answer(await invoke<unknown>("versions_status")),
  onStatus: (cb) => on<unknown>("versions-status", (list) => versionsStatuses.event(list, cb)),
  onApplied: (cb) => on("versions-applied", cb),
  onProgress: (cb) => on("versions-progress", cb),
  snapshots: async (root) => listOf<SnapshotMeta>(await invoke<unknown>("versions_snapshots", { root })),
  setEnabled: (enabled) => invoke("versions_set_enabled", { enabled }),
  snapshotDiff: (root, ts) => invoke("versions_snapshot_diff", { root, ts }),
  deleted: async (root) => listOf<DeletedFile>(await invoke<unknown>("versions_deleted", { root })),
  restoreSnapshot: (root, ts, paths) => invoke("versions_restore_snapshot", { root, ts, paths: paths ?? null }),
  setHorizon: (root, days) => invoke("versions_set_horizon", { root, days }),
  setCloudHorizon: (root, days) => invoke("versions_set_cloud_horizon", { root, days }),
  stores: async () => listOf<StoreInfo>(await invoke<unknown>("versions_stores")),
  forget: (key) => invoke("versions_forget", { key }),
  export: (root, dest) => invoke("versions_export", { root, dest }),
};

/* ---------- Opens from outside (src-tauri/src/external_open.rs) ---------- */

const shows: Shows = {
  take: () => invoke<Show[]>("take_window_shows"),
  // `SHOWS_EVENT` in external_open.rs — change both.
  onArrive: (cb) => on("window-shows", cb),
};

/* ---------- Windows ---------- */

/** A menu item chosen with this window in front: every window hears it, and
 *  which one was (`tell_front` in lib.rs). */
const chosenHere = (event: string, cb: () => void) =>
  on<string>(event, (label) => {
    if (label === getCurrentWindow().label) cb();
  });

const windows: Windows = {
  init: () => invoke<WindowInit>("take_window_init"),
  pendingFolder: () => invoke<string | null>("take_pending_folder"),
  report: (content) => void invoke("register_window_content", content),
  openInNew: (target) =>
    invoke("open_in_window", {
      folder: "folder" in target ? target.folder : null,
      file: "file" in target ? target.file : null,
    }),
  focusNext: (backward) => void invoke("focus_next_window", { backward }),
  setTheme: (theme) => void getCurrentWindow().setTheme(theme).catch(() => {}),
  onCloseRequested: (cb) => {
    const un = getCurrentWindow().onCloseRequested(cb);
    return () => {
      void un.then((f) => f());
    };
  },
  close: () => void getCurrentWindow().close(),
  destroy: () => void getCurrentWindow().destroy(),
  // ⌘Q closes no window, so the backend asks each one to flush and waits,
  // about a second, for every ack (`begin_quit_flush` in lib.rs).
  onQuit: (flush) =>
    on("quit-flush-requested", async () => {
      try {
        await flush();
      } finally {
        void invoke("quit_flush_ack");
      }
    }),
  onAddTag: (cb) => chosenHere("menu-add-tag", cb),
  onCopyAsMarkdown: (cb) => chosenHere("menu-copy-markdown", cb),
  onNewLibrary: (cb) => chosenHere("menu-new-library", cb),
  onVersionHistory: (cb) => chosenHere("menu-version-history", cb),
  startDragging: () => void getCurrentWindow().startDragging(),
  toggleMaximize: () => void getCurrentWindow().toggleMaximize(),
};

/* ---------- Untitled notes (src-tauri/src/untitled.rs) ---------- */

const untitled: UntitledNotes = {
  dir: () => invoke<string>("untitled_dir"),
  discard: (path) => invoke<void>("discard_untitled", { path }),
  orphans: (open) => invoke<string[]>("orphaned_untitled", { open }),
};

/* ---------- This Mac's files ---------- */

const picked = (chosen: string | string[] | null): string | null => (typeof chosen === "string" ? chosen : null);

const localFiles: LocalFiles = {
  pickFolder: async () => picked(await openDialog({ directory: true, multiple: false })),
  pickDocument: async () =>
    picked(
      await openDialog({
        multiple: false,
        filters: [{ name: "Documents", extensions: ["md", "markdown", "mdown", "mkd", "html"] }],
      }),
    ),
  pickSaveAs: (defaultPath) =>
    saveDialog({
      title: "Save note",
      defaultPath,
      filters: [{ name: "Markdown", extensions: ["md", "markdown"] }],
    }),
  reveal: (path) => invoke<void>("reveal_in_finder", { path }),
  bringFolder: (from, to) => invoke<BroughtIn>("bring_folder", { from, to }),
  onFileDrag(cb) {
    // wry hands a Mac's drag point over in the window's points, under the
    // name of physical pixels: they are the page's own pixels as they come.
    const un = getCurrentWebview().onDragDropEvent(({ payload: drag }) => {
      if (drag.type === "leave") return cb({ type: "leave" });
      const { x, y } = drag.position;
      if (drag.type !== "drop") return cb({ type: "over", x, y });
      // A drop that can't be read still ends the drag, bringing nothing.
      void invoke<FileClipboardPayload["items"]>("file_entries", { paths: drag.paths })
        .catch(() => [])
        .then((items) => cb({ type: "drop", x, y, items: listOf(items) }));
    });
    return () => void un.then((f) => f()).catch(() => {});
  },
};

/* ---------- The Drive (engine/src/cloud/drive.rs, `cloud_drive_*`) ----------
   Every call and every byte goes through the engine. Each command answers
   `{done}` or `{refused: {status, code, error, body}}`; a refusal is thrown
   as `DriveRefused`, told by its code. A version is shown from the engine's
   cache through the asset protocol, which reaches that cache alone
   (tauri.conf.json); an HTML file's page through the app's own scheme,
   which reaches what that protocol does, and pages alone. */

type Told<T> = { done: T } | { refused: { status: number; code: string; error: string; body: Record<string, unknown> } };

/** The scheme a Drive page is served on (src-tauri/src/lib.rs, which
 *  registers it: change both). */
const DRIVE_PAGE_SCHEME = "drive-page";

const refusedOf = (r: { status: number; code: string; error: string; body: Record<string, unknown> }) =>
  new DriveRefused(r.status, r.code, r.error, r.body ?? {});

/** A Drive command's answer, or its refusal thrown. A failure that is no
 *  refusal is the engine's sentence. */
async function told<T>(command: string, args: Record<string, unknown>): Promise<T> {
  let answer: Told<T>;
  try {
    answer = await invoke<Told<T>>(command, args);
  } catch (e) {
    throw new Error(typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
  }
  if (answer && typeof answer === "object" && "refused" in answer) throw refusedOf(answer.refused);
  return (answer as { done: T }).done;
}

/** Where a version is on this Mac: the engine's cached copy, downloaded
 *  first when it holds none (`cloud-drive-loading` says how far). */
const cachedAt = async (root: string, at: DriveAt): Promise<string> =>
  (
    await told<{ path: string; version: number }>("cloud_drive_open", {
      root,
      space: at.space,
      id: at.file,
      version: at.version,
      name: at.name,
    })
  ).path;

/** Where a picked or dropped file is on this Mac: its path. The engine reads
 *  its size when the upload is added, so it is not read here. */
const sourceAt = (path: string): DriveSource => ({
  name: path.split("/").pop() ?? path,
  size: null,
  handle: path,
});

const pathOf = (source: DriveSource): string => {
  if (typeof source.handle !== "string") throw new Error("That file isn't on this Mac.");
  return source.handle;
};

const drive: Drive = {
  state: (root) => invoke<DriveState>("cloud_drive_state", { root }),
  places: (root) => told<DrivePlaces>("cloud_drive_places", { root }),
  folders: async (root, space) =>
    (await told<{ folders: DriveFolder[] }>("cloud_drive_folders", { root, space })).folders,
  list: async (root, space, folder, after) => {
    const page = await told<DriveListing>("cloud_drive_list", { root, space, folder, after: after ?? null });
    return { ...page, shares: listOf(page.shares) };
  },
  deleted: (root, space, after) => told<DriveDeletedPage>("cloud_drive_deleted", { root, space, after: after ?? null }),
  file: (root, space, id) => told<DriveFileInfo>("cloud_drive_file", { root, space, id }),
  versions: (root, space, id, after) =>
    told<DriveVersionsPage>("cloud_drive_versions", { root, space, id, after: after ?? null }),
  folderNew: async (root, space, parent, name) =>
    (await told<{ folder: DriveFolder }>("cloud_drive_folder_new", { root, space, parent, name })).folder,
  folderChange: async (root, space, id, change) =>
    (
      await told<{ folder: DriveFolder }>("cloud_drive_folder_change", {
        root,
        space,
        id,
        name: change.name ?? null,
        parent: change.parent ?? null,
      })
    ).folder,
  folderDelete: async (root, space, id) =>
    (await told<{ deleted: DriveCounts }>("cloud_drive_folder_delete", { root, space, id })).deleted,
  folderRestore: (root, space, id) => told<DriveFolderAnswer>("cloud_drive_folder_restore", { root, space, id }),
  folderMove: async (root, space, id, to) =>
    (
      await told<{ folder: DriveFolder }>("cloud_drive_folder_move", {
        root,
        space,
        id,
        toSpace: to.space,
        toFolder: to.folder,
      })
    ).folder,
  fileChange: (root, space, id, change) =>
    told<DriveFileAnswer>("cloud_drive_file_change", {
      root,
      space,
      id,
      name: change.name ?? null,
      folder: change.folder ?? null,
      description: change.description ?? null,
    }),
  tags: (root, space, id, set) => told<DriveTagged>("cloud_drive_tags", { root, space, id, set, today: isoDay(todayHere()) }),
  search: (root, ask) =>
    told<DriveSearchAnswer>("cloud_drive_search", {
      root,
      q: ask.q ?? null,
      where: ask.where ?? null,
      kind: ask.kind ?? null,
      type: ask.type ?? null,
      within: ask.within ? withinOf(ask.within) : null,
      sort: ask.sort ?? null,
      limit: ask.limit ?? null,
      after: ask.after ?? null,
      today: isoDay(todayHere()),
      zone: zoneHere(),
    }),
  renameTag: async (root, from, to, value) => {
    await told<unknown>("cloud_drive_rename_tag", { root, from, to, value: value?.[0] ?? null, toValue: value?.[1] ?? null });
  },
  linksWords: (root, space, file, from, to, after) =>
    told<LinksAnswer>("cloud_drive_links_words", { root, space, file, from, to, after: after ?? null }),
  copyLink: async (root, space, id, version) =>
    (await told<{ url: string }>("cloud_drive_copy_link", { root, space, id, version: version ?? null })).url,
  fileDelete: async (root, space, id) => (await told<DriveFileAnswer>("cloud_drive_file_delete", { root, space, id })).file,
  fileRestore: (root, space, id) => told<DriveFileAnswer>("cloud_drive_file_restore", { root, space, id }),
  fileMove: async (root, space, id, to) =>
    (
      await told<DriveFileAnswer>("cloud_drive_file_move", { root, space, id, toSpace: to.space, toFolder: to.folder })
    ).file,
  makeCurrent: async (root, space, id, version, ifRev) =>
    (await told<DriveFileAnswer>("cloud_drive_make_current", { root, space, id, version, ifRev })).file,
  seen: async (root, space, file, version) => {
    await told<unknown>("cloud_drive_seen", { root, space, file, version });
  },
  comments: async (root, space, file) =>
    (await told<{ threads: DriveThread[] }>("cloud_drive_comments", { root, space, file })).threads,
  comment: (root, space, file, body, opts) =>
    told<DriveCommented>("cloud_drive_comment", {
      root,
      space,
      file,
      body,
      thread: opts?.thread ?? null,
      people: opts?.people?.length ? opts.people : null,
    }),
  resolveThread: async (root, space, thread, resolved) =>
    (await told<{ thread: DriveThread }>("cloud_drive_resolve", { root, space, thread, resolved })).thread,
  removeThread: async (root, space, thread) => {
    await told<unknown>("cloud_drive_remove_thread", { root, space, thread });
  },
  storage: (root) => told<DriveStorage>("cloud_drive_storage", { root }),
  setLimits: (root, limits) =>
    told<DriveLimits>("cloud_drive_set_limits", {
      root,
      maxFileBytes: limits.maxFileBytes ?? null,
      capBytes: limits.capBytes ?? null,
    }),

  share: async (root, parent, item, members) => {
    await told<unknown>("cloud_drive_share", {
      root,
      parent,
      folder: "folder" in item ? item.folder : null,
      file: "file" in item ? item.file : null,
      members,
    });
  },
  shareMember: async (root, id, memberId, add) => {
    await told<unknown>("cloud_drive_share_member", { root, id, memberId, add });
  },
  shareRename: async (root, id, name) => {
    await told<unknown>("cloud_drive_share_rename", { root, id, name });
  },
  sharePlace: async (root, id, to) => {
    await told<unknown>("cloud_drive_share_place", { root, id, folder: to.folder, parent: to.space });
  },
  shareDelete: async (root, id) => {
    await told<unknown>("cloud_drive_share_delete", { root, id });
  },
  shareRestore: async (root, id) => {
    await told<unknown>("cloud_drive_share_restore", { root, id });
  },

  uploads: async (root) => listOf<DriveUploadJob>(await invoke<unknown>("cloud_drive_uploads", { root })),
  // `EV_DRIVE_UPLOADS` and `EV_DRIVE_UPLOADED`, engine/src/cloud/status.rs.
  onUploads: (cb) =>
    on<{ root: string; uploads: DriveUploadJob[] }>("cloud-drive-uploads", (e) => cb(e.root, listOf(e.uploads))),
  onUploaded: (cb) => on<DriveUploaded>("cloud-drive-uploaded", cb),
  upload: (root, source, aim, reserve) =>
    told<DriveUploadJob>("cloud_drive_upload", {
      root,
      space: aim.space,
      path: pathOf(source),
      file: aim.file ?? null,
      folder: aim.file === undefined ? (aim.folder ?? "") : null,
      name: aim.name ?? null,
      ifRev: aim.ifRev ?? null,
      keepBoth: aim.keepBoth ?? null,
      restore: aim.restore ?? null,
      reserve: reserve ?? null,
    }),
  pause: (root, id, paused) => invoke<void>("cloud_drive_upload_pause", { root, id, paused }),
  cancel: (root, id) => invoke<void>("cloud_drive_upload_cancel", { root, id }),
  answer: (root, id, answer) =>
    invoke<void>("cloud_drive_upload_answer", {
      root,
      id,
      file: answer.file ?? null,
      ifRev: answer.ifRev ?? null,
      keepBoth: answer.keepBoth ?? null,
      restore: answer.restore ?? null,
    }),
  uploadPicture: async (root, id) => {
    const path = await invoke<string | null>("cloud_drive_upload_picture", { root, id });
    return path ? convertFileSrc(path) : null;
  },
  pickFiles: async () => {
    const chosen = await openDialog({ multiple: true, directory: false });
    const paths = Array.isArray(chosen) ? chosen : typeof chosen === "string" ? [chosen] : [];
    if (paths.length === 0) return null;
    const items = listOf<{ path: string; kind: string }>(await invoke<unknown>("file_entries", { paths }).catch(() => []));
    return items.filter((item) => item.kind === "file").map((item) => sourceAt(item.path));
  },
  // `cloud_drive_hold` (src-tauri/src/cloud.rs): the bytes, as the
  // request's own body, kept as a file of the app's own until the upload
  // they are for has ended; it answers the file's path.
  held: async (root, file) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    try {
      const headers = { root: encodeURIComponent(root), name: encodeURIComponent(file.name) };
      return sourceAt(await invoke<string>("cloud_drive_hold", bytes, { headers }));
    } catch (e) {
      throw new Error(typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
    }
  },
  onDrag(cb) {
    // As `localFiles.onFileDrag`: the window's points are the page's pixels.
    const un = getCurrentWebview().onDragDropEvent(({ payload: drag }) => {
      if (drag.type === "leave") return cb({ type: "leave" });
      const { x, y } = drag.position;
      if (drag.type !== "drop") return cb({ type: "over", x, y });
      void invoke<unknown>("file_entries", { paths: drag.paths })
        .catch(() => [])
        .then((r) => {
          const items = listOf<{ path: string; kind: string }>(r);
          const files = items.filter((item) => item.kind === "file");
          cb({
            type: "drop",
            x,
            y,
            sources: files.map((item) => sourceAt(item.path)),
            folders: items.length - files.length,
          });
        });
    });
    return () => void un.then((f) => f()).catch(() => {});
  },

  show: async (root, at) => ({ url: convertFileSrc(await cachedAt(root, at)), size: 0 }),
  // The cached copy through the app's own scheme (src-tauri/src/cloud.rs,
  // `drive_page`), which serves it as a page under its sandbox: the asset
  // protocol would say no charset and no policy.
  page: async (root, at) => convertFileSrc(await cachedAt(root, at), DRIVE_PAGE_SCHEME),
  read: async (root, at, start, end) => {
    try {
      const bytes = await invoke<ArrayBuffer>("cloud_drive_read", {
        root,
        space: at.space,
        id: at.file,
        version: at.version,
        name: at.name,
        start,
        end,
      });
      return new Uint8Array(bytes);
    } catch (e) {
      // A refusal comes back as its JSON (`cloud_drive_read`, src-tauri/src/cloud.rs).
      const said = typeof e === "string" ? e : String(e);
      try {
        const answer = JSON.parse(said) as Told<unknown>;
        if (answer && typeof answer === "object" && "refused" in answer) throw refusedOf(answer.refused);
      } catch (thrown) {
        if (thrown instanceof DriveRefused) throw thrown;
      }
      throw new Error(said);
    }
  },
  preview: async (root, space, id, version) => {
    const path = await invoke<string | null>("cloud_drive_preview", { root, space, id, version });
    return path ? convertFileSrc(path) : null;
  },
  // `EV_DRIVE_LOADING`, engine/src/cloud/status.rs.
  onLoading: (cb) => on<DriveLoading>("cloud-drive-loading", cb),
  download: async (root, at) => {
    const dest = await saveDialog({ title: "Download", defaultPath: at.name });
    if (!dest) return false;
    await told<unknown>("cloud_drive_save", {
      root,
      space: at.space,
      id: at.file,
      version: at.version,
      name: at.name,
      dest,
    });
    return true;
  },
  openInApp: async (root, at) => {
    await told<unknown>("cloud_drive_open_in_app", {
      root,
      space: at.space,
      id: at.file,
      version: at.version,
      name: at.name,
    });
  },
};

/* ---------- Updates ----------
   Tauri's updater plugin fetches the release manifest (endpoint and public
   key in tauri.conf.json), downloads the signed bundle, verifies it and swaps
   it in place; the process plugin restarts into it. */

const updater: Updater = {
  version: getVersion,
  async check() {
    const found = await check();
    if (!found) return null;
    return {
      version: found.version,
      notes: found.body ?? "",
      async install(onProgress) {
        let total = 0;
        let done = 0;
        await found.downloadAndInstall((ev) => {
          if (ev.event === "Started") {
            total = ev.data.contentLength ?? 0;
            done = 0;
          } else if (ev.event === "Progress") {
            done += ev.data.chunkLength;
            onProgress({ phase: "downloading", fraction: total ? done / total : 0 });
          } else if (ev.event === "Finished") {
            onProgress({ phase: "installing" });
          }
        });
        await relaunch();
      },
    };
  },
};

export const macBackend: Backend = {
  documents,
  boards,
  cloud,
  fileClipboard,
  openExternal: (url) => invoke<void>("open_external", { url }),
  // `device_name` in lib.rs: the Mac's own name.
  authorName: () => invoke<string>("device_name"),
  setTitle: (title) => void getCurrentWindow().setTitle(title),
  device: "Mac",
  // public/island.html, in the window's own files.
  islandPage: "/island.html",
  // `paste_at_selection` in lib.rs: the web view's own Paste.
  paste: () => invoke<void>("paste_at_selection"),
  setup,
  sync,
  domain,
  worker,
  usage,
  access,
  integrations,
  webhooks,
  shares,
  history,
  versions,
  shows,
  windows,
  untitled,
  localFiles,
  updater,
  drive,
};
