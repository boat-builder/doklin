// The frontend's half of the versioning contract: a document's history, and
// the types the versioner's status event and commands carry. The asks
// themselves are `History` and `Versions` in src/backend.ts; how a history
// reads is src/historyWords.ts. Mirrored by engine/src/versions/status.rs
// and the iPhone's Payloads.swift — change all three.

export type VersionsPhase = "idle" | "capturing" | "too-large" | "disabled" | "error";

/** Why a snapshot was taken. `pre-restore` is the state a restore left,
 *  `restore` the state it made. */
export type VersionReason = "interval" | "closing" | "seed" | "pre-restore" | "restore" | "manual";

/** How much of a store is on disk, compressed. */
export type VersionsBytes = { blobs: number; snapshots: number };

/** The whole model for one folder's version store. */
export type VersionsStatus = {
  /** The display root. */
  root: string;
  key: string;
  phase: VersionsPhase;
  error: string | null;
  snapshots: number;
  oldestMs: number | null;
  newestMs: number | null;
  lastCaptureMs: number | null;
  bytes: VersionsBytes;
  /** How far back this store keeps versions; null = forever. */
  horizonDays: number | null;
};

/** Where the domain keeps one version. Handed back as it came. Mirrored by
 *  `Kept` in engine/src/cloud/kept.rs and the iPhone's Payloads.swift —
 *  change all three. */
export type Kept = {
  space: string;
  file: string;
  rev: number;
  /** The hashes of the note's sidecar and its view then, where it had them. */
  meta: string | null;
  view: string | null;
};

/** A version as it is named back to whoever listed it: a row of the list,
 *  or what a restore answered to undo it with (`VersionAt`,
 *  engine/src/versions/history.rs — change both). */
export type VersionAt = {
  ts: number;
  hash: string;
  /** The path as of that version — different from today's after a rename. */
  path: string;
  kept: Kept | null;
};

/** One version of one document, as its history lists it. Mirrored by
 *  engine/src/versions/history.rs and the iPhone's Payloads.swift — change
 *  all three. */
export type FileVersion = VersionAt & {
  size: number;
  /** Who made it, as the domain says: a person's or an agent's id. */
  by: string | null;
  /** For a snapshot, which says no more: the device that took it. */
  device: string | null;
  /** What somebody called it. A named version is never thinned out. */
  label: string | null;
  pinned: boolean;
  /** When the version it was restored from was made. */
  restoredFrom: number | null;
  /** Where it is: a snapshot on this Mac, one another device mirrored, or
   *  the domain's own (`kept`). */
  source: "local" | "cloud" | "domain";
  /** The document as it is now: the first of the list, and no other. */
  current: boolean;
};

/** A document's history, newest first. */
export type FileHistory = {
  /** What every other ask about these versions is keyed by: the version
   *  store's folder on a Mac, the workspace in a browser. */
  root: string;
  versions: FileVersion[];
  /** The domain did not answer: versions made by other people and on other
   *  devices may be missing. */
  partial: boolean;
};

/** One file a retained snapshot and the folder disagree about. Mirrored by
 *  engine/src/versions/workspace.rs and the iPhone's Payloads.swift — change
 *  all three. */
export type ChangedFile = {
  path: string;
  /** The content the snapshot holds — what a restore would write. */
  thenHash: string;
  /** The content on disk now. */
  nowHash: string;
};

/** The whole of what restoring one snapshot would do, before anything
 *  happens. A file the snapshot and the folder agree on is in none of the
 *  three lists. */
export type SnapshotDiff = {
  changed: ChangedFile[];
  /** On disk now and not in the snapshot: a restore moves these to the Trash. */
  added: string[];
  /** In the snapshot and not on disk: a restore brings these back. */
  missing: string[];
};

/** One file that was here and is not — a row of *Recently deleted*. */
export type DeletedFile = {
  /** Workspace-relative: where it was last, which is where a restore
   *  brings it back — renamed or moved since that snapshot, its new name. */
  path: string;
  /** The newest snapshot that still had it. */
  lastSeenMs: number;
  /** Its content then, for the preview and the restore. */
  hash: string;
  size: number;
};

/** What a workspace restore did. *Undo* is a restore of `preRestoreTs` with
 *  the same paths. */
export type RestoreReport = {
  written: number;
  trashed: number;
  preRestoreTs: number | null;
};

/** One version store on this Mac, whether or not its folder is open — a row
 *  of *Other folders* in the Versions settings. Mirrored by
 *  engine/src/versions/stores.rs — change both. */
export type StoreInfo = {
  /** The store directory's name: `r-<16 hex>`. */
  key: string;
  /** The folder it versions, as the store recorded it. */
  root: string;
  /** Is that folder still on this Mac? A store whose root is gone is what
   *  *Forget* is for. */
  exists: boolean;
  /** Everything under the store directory, compressed as it sits. */
  bytes: number;
  snapshots: number;
  newestMs: number | null;
};

/** What an export wrote. */
export type ExportReport = { bytes: number; files: number };

/** A restore landed on disk — the same shape as `cloud-applied`. */
export type VersionsAppliedEvent = { root: string; paths: string[] };

/** An export, file by file. */
export type VersionsProgressEvent = { root: string; done: number; total: number };

/** What one snapshot changed against the one before it — the "+2 −1 ~5" a
 *  row of the workspace timeline wears. */
export type SnapshotDelta = { added: number; removed: number; changed: number };

/** One retained snapshot, as the history surfaces list it. */
export type SnapshotMeta = {
  ts: number;
  reason: VersionReason;
  files: number;
  bytes: number;
  /** Pinned versions are never thinned by the retention ladder. */
  pinned: boolean;
  label: string | null;
  /** For a `restore`: the ts of the snapshot its content came from. */
  restoredFrom: number | null;
  /** Only `snapshots` fills this in — it reads both file maps to
   *  work it out. Null for the oldest row and for a capture's answer. */
  delta: SnapshotDelta | null;
};

/* ---------- Derivations ---------- */

/** The store for the workspace opened at `root`, if it has one. */
export function versionsForWorkspace(statuses: VersionsStatus[], root: string | null): VersionsStatus | null {
  if (!root) return null;
  return statuses.find((s) => s.root === root) ?? null;
}

/** Whether this store is keeping history right now. */
export const versionsRunning = (s: VersionsStatus | null): boolean =>
  s != null && s.phase !== "disabled" && s.phase !== "too-large" && s.phase !== "error";

/** The small word a snapshot wears, so a list of times reads as a list of
 *  moments. The iPhone says the same (`HistoryWords.reason`) — change both. */
export function snapshotReasonWord(reason: VersionReason): string {
  switch (reason) {
    case "interval":
      return "while editing";
    case "closing":
      return "end of session";
    case "seed":
      return "first seen";
    case "pre-restore":
      return "before a restore";
    case "restore":
      return "restored";
    case "manual":
      return "marked";
  }
}
