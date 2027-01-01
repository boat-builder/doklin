// A note's history in a browser (`History`, src/backend.ts): the domain's
// versions of it, read and named through the worker
// (cloud-worker/src/history.ts), and put back through what sends this
// page's changes (`Saving.restore`). A Mac merges its own snapshots in
// (engine/src/versions/one_list.rs); a browser has none.

import type { NoteHistory, NoteVersion } from "../../cloud-worker/src/wire";
import type { History } from "../backend";
import { MD_EXT_RE } from "../metaFile";
import type { FileVersion, Kept, VersionAt } from "../versions";
import { ask, askJson } from "./http";
import type { Saving } from "./saving";
import type { Workspace } from "./workspace";

const versionOf = (file: string, path: string, v: NoteVersion): FileVersion => ({
  ts: v.at,
  hash: v.hash,
  path,
  kept: { space: v.space, file, rev: v.rev, meta: v.meta ?? null, view: v.view ?? null },
  size: v.size,
  by: v.by,
  device: null,
  label: v.name ?? null,
  pinned: v.name !== undefined,
  restoredFrom: v.from?.at ?? null,
  source: "domain",
  current: v.now === true,
});

/** Where the domain keeps a version: every one a browser was listed is one. */
function keptOf(version: VersionAt): Kept {
  if (!version.kept) throw new Error("The workspace's domain doesn't keep that version.");
  return version.kept;
}

export function historyOf(ws: Workspace, saving: Saving): History {
  return {
    keeps: (path) => MD_EXT_RE.test(path),
    async list(path) {
      // What was typed here a moment ago is a version too, once it is sent.
      await saving.flush(path);
      const at = ws.stored(path);
      if (!at) return { root: ws.root, versions: [], partial: false };
      const url = `/api/history?space=${encodeURIComponent(at.space)}&file=${encodeURIComponent(at.fid)}`;
      const { file, versions } = await askJson<NoteHistory>("GET", url);
      return { root: ws.root, versions: versions.map((v) => versionOf(file, at.file.path, v)), partial: false };
    },
    async read(_root, version) {
      const { space, file } = keptOf(version);
      return ws.textOf({ space, fid: file, hash: version.hash });
    },
    async name(_root, version, _current, name) {
      const { space, file, rev } = keptOf(version);
      await ask("PUT", "/api/history/name", { body: { space, file, rev, name }, again: true });
    },
    restore: (_root, path, version) => saving.restore(path, keptOf(version)),
  };
}
