// Mounts the REAL Drive view (src/DriveView.tsx) and its places
// (src/DriveSidebar.tsx) in the app's own frame, over a pretend workspace
// held in memory, to try it by hand and from drive-thedrive-view.mjs: a
// Library with folders and files of every kind, a private library, My files
// with a shared folder and a shared file, something shared with this
// person, three things deleted, and uploads that go on their own.
//
//   ?theme=dark
//   ?mac=1          the Mac's words (uploads carry on, Return renames)
//   ?old=1          a worker from before the Drive
//   ?uploads=0      no uploads under way
//
//   ?note=1         starts on Documents, where a note links to Drive files
//   ?search=1       the sidebar is the workspace's search (the Mac's way:
//                   the Drive's files asked beside the documents)
//   ?offline=1      the Drive's search is refused, as the Mac's is offline
//
// Files carry tags and descriptions (*Tags, descriptions and search*): the
// REAL tags row and New tag dialog, the filter bar over a pretend search
// that reads `where` as the worker does, and the workspace's search
// (src/WorkspaceSearch.tsx) with its Drive group (drive-thedrive-tags.mjs).
//
// Behind the Drive is a note (the REAL Editor) that links to Drive files, to
// try *Links* (drive-thedrive-links.mjs): the chips and their cards, a click
// into the viewer, a paste of a Copy link, and a file dragged from the Drive
// over the note's tab and into it.
//
// `window.__drive` lets a driver make what a person cannot from here: a
// drag from another app, and an upload stopped at each question.
import React, { useCallback, useEffect, useState } from "react";
import WorkspaceSearch from "../src/WorkspaceSearch";
import { NewTagDialog } from "../src/TagDialogs";
import { noteTagOf, type TagDef } from "../src/tags";
import type { DriveFound, DriveSearch, DriveTag } from "../src/drive";
import type { NewFileTag } from "../src/driveStore";
import ReactDOM from "react-dom/client";
import "../src/App.css";
import { installBackend, type Backend, type Drive as DriveBackend } from "../src/backend";
import {
  DriveRefused,
  type DriveCommitted,
  type DriveDrag,
  type DriveFile,
  type DriveFolder,
  type DriveShare,
  type DriveSource,
  type DriveUploaded,
  type DriveUploadJob,
  type DriveVersion,
} from "../src/drive";
import Drive from "../src/DriveView";
import Editor from "../src/Editor";
import { driveLinkUrl } from "../src/driveLink";
import { driveLinks } from "../src/driveLinks";
import { driveStore } from "../src/driveStore";
import type { DriveUse, LinksAnswer } from "../src/drive";
import DriveSidebar from "../src/DriveSidebar";
import { commentsStub } from "./drive-comments-stub";
import { DriveIcon } from "../src/DriveIcons";

const params = new URLSearchParams(location.search);
const MAC = params.get("mac") === "1";
document.documentElement.dataset.theme = params.get("theme") ?? "light";
const ROOT = "/Boat Builder";
const ME = "u-sherin";
const MAYA = "u-maya";
const ARJUN = "u-arjun";
const AGENT = "a-claude";
const MIN = 60_000;
const DAY = 86_400_000;
const now = Date.now();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ---------- Pictures ---------- */

function thumb(bg: string, ink: string, path: string): string {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 192;
  const c = canvas.getContext("2d")!;
  c.fillStyle = bg;
  c.fillRect(0, 0, 256, 192);
  c.scale(4, 4);
  c.fillStyle = ink;
  c.fill(new Path2D(path), "evenodd");
  return canvas.toDataURL("image/webp", 0.8).split(",")[1];
}
const LOGO = "M32 8a16 16 0 100 32 16 16 0 000-32z M32 16l9 16H23z";
const svgUrl = (ink: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 48"><rect width="64" height="48" fill="#e9f0fb"/><path d="${LOGO}" fill="${ink}" fill-rule="evenodd"/></svg>`)}`;

/* ---------- The workspace ---------- */

type Row = DriveFile & { versions: DriveVersion[]; deletedWith?: string };
let seq = 0;
const id = (p: string) => `${p}-${(++seq).toString(16).padStart(4, "0")}`;

const folders = new Map<string, DriveFolder & { space: string; deletedWith?: string }>();
const files = new Map<string, Row>();
const shares = new Map<string, DriveShare & { parent: string; folder: string; withMe?: boolean }>();

function folder(space: string, parent: string, name: string): string {
  const f = { id: id("d"), space, parent, name, by: ME, at: now - 40 * DAY };
  folders.set(f.id, f);
  return f.id;
}

function file(space: string, inFolder: string, name: string, kind: DriveFile["kind"], view: DriveFile["view"], size: number, version: number, by: string, at: number, more: Partial<DriveFile> = {}): Row {
  const type = name.slice(name.lastIndexOf(".") + 1);
  const versions: DriveVersion[] = Array.from({ length: version }, (_, i) => {
    const n = version - i;
    return { id: id("v"), version: n, size: Math.round(size * (1 - i * 0.04)), sha256: `${n}f2c77aa0b${n}e41ab`.padEnd(64, "0"), by: i === 0 ? by : i % 2 ? ME : MAYA, at: at - i * 2 * DAY, thumb: more.thumb ?? { state: "none" } };
  });
  const row: Row = {
    id: `d-${(++seq).toString(16).padStart(12, "0")}`, space, folder: inFolder, name, size, type, kind, view, version, sha256: versions[0].sha256, by, at,
    createdBy: ME, createdAt: at - version * 2 * DAY, description: "", tags: [], thumb: { state: "none" }, seen: version, ...more, versions,
  };
  files.set(row.id, row);
  return row;
}

const GROWTH = "t-growth00";
const MINE = "p-sherin00";
const brand = folder("", "", "Brand");
folder("", "", "Campaigns");
folder("", "", "Product shots");
const y2026 = folder("", brand, "2026");
folder("", brand, "Logos");
folder("", brand, "Social");
folder("", y2026, "Q1");
folder(GROWTH, "", "Reports");

// The workspace's tags, which a file takes as a note does.
let tagList: TagDef[] = [
  { name: "Status", values: ["Draft", "In review", "Final"] },
  { name: "Due", values: [], kind: "date" },
  { name: "Owner", values: [], kind: "person" },
  { name: "Edited", values: [], kind: "edited" },
];
const isoIn = (days: number) => {
  const d = new Date(now + days * DAY);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const logo = file("", brand, "logo.svg", "vector", "svg", 24_000, 5, MAYA, now - 12 * MIN, {
  thumb: { state: "self" }, seen: 4,
  description: "The mark, in one colour. Use the PNG below 24 px.",
  tags: [{ name: "Status", value: "Final", known: true }, { name: "Owner", value: "Maya", known: true, person: MAYA }],
});
const guidelines = file("", brand, "brand-guidelines.pdf", "pdf", "pdf", 8_100_000, 2, ME, now - DAY - 3600_000, {
  description: "How the logo, colour and type are used. The print rules start on page 12.",
  tags: [{ name: "Status", value: "In review", known: true }, { name: "Due", value: isoIn(3), known: true }],
});
file("", brand, "hero-loop.mp4", "video", "video", 48_000_000, 3, MAYA, now - 3 * DAY, { thumb: { state: "made", small: thumb("#2b2a28", "#ffffff", "M26 14v20l16-10z") } });
const banner = file("", brand, "launch-banner.png", "image", "image", 1_200_000, 1, AGENT, now - 14 * DAY, { thumb: { state: "made", small: thumb("#fbe9df", "#eb6834", "M0 36l16-14 12 10 14-18 22 20v14H0z") }, seen: null });
const palette = file("", brand, "palette.webp", "image", "image", 310_000, 4, ME, now - 19 * DAY, { thumb: { state: "made", small: thumb("#e3f3ec", "#1baf7a", "M6 8h11v32H6z M20 8h11v32H20z M34 8h11v32H34z M48 8h10v32H48z") } });
file("", brand, "icon-set.fig", "design", "none", 12_000_000, 7, MAYA, now - 26 * DAY);
file("", brand, "press-kit.zip", "archive", "none", 96_000_000, 1, ME, now - 30 * DAY);
file("", brand, "jingle.mp3", "audio", "none", 3_400_000, 2, MAYA, now - 400 * DAY);
const pitch = file(MINE, "", "pitch-deck.key", "slides", "none", 86_000_000, 9, ME, now - 4 * DAY, {
  description: "The deck for the launch, with the logo on every slide.",
  tags: [{ name: "Status", value: "Draft", known: true }],
});
file(GROWTH, "", "q3-numbers.xlsx", "sheet", "none", 420_000, 3, ARJUN, now - 2 * DAY, { seen: 2 });

// Shared by this person, where they keep them: a folder and one file.
const kit = "s-partner0";
shares.set(kit, { id: kit, kind: "folder", name: "Partner kit", by: ME, owner: ME, people: [MAYA, ARJUN], parent: MINE, folder: "" });
file(kit, "", "one-pager.pdf", "pdf", "pdf", 640_000, 2, ME, now - 6 * DAY);
// A share inside a folder of a share.
const print = folder(kit, "", "Print");
const posters = "s-posters0";
shares.set(posters, { id: posters, kind: "folder", name: "Posters", by: ME, owner: ME, people: [MAYA], parent: kit, folder: print });
file(posters, "", "spring.pdf", "pdf", "pdf", 900_000, 1, ME, now - 3 * DAY);
const pricingShare = "s-pricing0";
const pricing = file(pricingShare, "", "pricing.pdf", "pdf", "pdf", 640_000, 3, ME, now - 5 * 3600_000);
shares.set(pricingShare, { id: pricingShare, kind: "file", name: "pricing.pdf", by: ME, owner: ME, people: [MAYA], parent: MINE, folder: "" });
// Shared with this person.
const board = "s-board000";
shares.set(board, { id: board, kind: "folder", name: "Board pack", by: MAYA, owner: MAYA, people: [ME], parent: "p-maya0000", folder: "", withMe: true });
file(board, "", "agenda.pdf", "pdf", "pdf", 88_000, 1, MAYA, now - DAY);
const q3Share = "s-q3report";
const q3 = file(q3Share, "", "q3-report.pdf", "pdf", "pdf", 2_400_000, 3, ARJUN, now - 2 * DAY, { seen: 3 });
shares.set(q3Share, { id: q3Share, kind: "file", name: "q3-report.pdf", by: ARJUN, owner: ARJUN, people: [ME], parent: "p-arjun000", folder: "", withMe: true });

// Deleted: a file, a folder with what it took, and one about to leave.
const old = file("", brand, "old-logo.png", "image", "image", 300_000, 2, MAYA, now - 50 * DAY);
old.deletedAt = now - 5 * MIN;
old.deletedBy = MAYA;
const q2 = folder("", [...folders.values()].find((f) => f.name === "Campaigns")!.id, "Q2 campaign");
Object.assign(folders.get(q2)!, { deletedAt: now - 12 * DAY, deletedBy: ME });
for (const n of ["teaser-cut.mp4", "brief.pdf"]) {
  const f = file("", q2, n, n.endsWith("pdf") ? "pdf" : "video", "none", 2_000_000, 1, ME, now - 20 * DAY);
  Object.assign(f, { deletedAt: now - 12 * DAY, deletedBy: ME, deletedWith: q2 });
}
const teaser = file(MINE, "", "teaser.mp4", "video", "video", 22_000_000, 1, ME, now - 40 * DAY);
teaser.deletedAt = now - 28 * DAY;
teaser.deletedBy = ME;

/* ---------- Links ---------- */

const DOMAIN = "boat.example.com";
const WORKSPACE = "ws-boat01";
const linkTo = (fileId: string, version: number | null = null) =>
  driveLinkUrl({ domain: DOMAIN, workspace: WORKSPACE, space: files.get(fileId)?.space ?? "", file: fileId, version });

// The documents that link to a file (*Used in*).
const uses = new Map<string, DriveUse[]>([
  [
    guidelines.id,
    [
      { space: "", file: "f-launch", path: "Library/GTM/Launch plan.md" },
      { space: "", file: "f-brief", path: "Library/Brand/Brand brief.md" },
      { space: GROWTH, file: "f-q3", path: "Growth team/Q3 review.md" },
      { space: MINE, file: "f-notes", path: "My files/Notes.md" },
    ],
  ],
  [banner.id, [{ space: "", file: "f-launch", path: "Library/GTM/Launch plan.md" }]],
]);
// What a rename's rounds over the links were asked, and what was opened.
const rounds: { file: string; from: string; to: string; after?: string }[] = [];
const openedUses: { path: string; newTab: boolean }[] = [];
const copied: string[] = [];

/* ---------- The Drive, in memory ---------- */

const plain = ({ versions: _v, deletedWith: _w, ...f }: Row): DriveFile => ({ ...f, thumb: f.thumb });
// The worker's one 404, as both backends hand it over.
const gone = () => new DriveRefused(404, "gone", "That isn't in the Drive any more: it was moved or deleted, or you can no longer open it.", {});
const liveFolder = (f: { deletedAt?: number }) => f.deletedAt === undefined;
const trailOf = (folderId: string) => {
  const trail: { id: string; name: string }[] = [];
  for (let at = folders.get(folderId); at; at = folders.get(at.parent)) trail.unshift({ id: at.id, name: at.name });
  return trail;
};
/** `?paths=0`: a worker from before the places said their paths. */
const pathed = <T extends { path?: string }>(place: T): T => (params.get("paths") === "0" ? { ...place, path: undefined } : place);
const shareOut = ({ parent: _p, folder: _f, withMe: _m, ...s }: DriveShare & { parent: string; folder: string; withMe?: boolean }): DriveShare => {
  const f = s.kind === "file" ? [...files.values()].find((r) => r.space === s.id) : undefined;
  return { ...s, file: f ? plain(f) : undefined };
};
const sectionName = (space: string) => (space === "" ? "Library" : space === GROWTH ? "Growth team" : space === MINE ? "My files" : (shares.get(space)?.name ?? ""));
const nameTaken = (space: string, inFolder: string, name: string, but?: string) =>
  [...files.values()].some((f) => f.space === space && f.folder === inFolder && f.name === name && f.deletedAt === undefined && f.id !== but) ||
  [...folders.values()].some((f) => f.space === space && f.parent === inFolder && f.name === name && liveFolder(f) && f.id !== but);
const exists = (name: string, where: string) => new DriveRefused(409, "exists", `A file named ${name} is already in ${where}.`, {});

let jobs: DriveUploadJob[] = [];
const sources = new Map<string, DriveSource>();
const uploadsHeard = new Set<(root: string, list: DriveUploadJob[]) => void>();
const landedHeard = new Set<(e: DriveUploaded) => void>();
const dragHeard = new Set<(d: DriveDrag) => void>();
const tell = () => uploadsHeard.forEach((cb) => cb(ROOT, jobs.map((j) => ({ ...j }))));

function commit(job: DriveUploadJob): DriveCommitted {
  const target = job.file ? files.get(job.file) : undefined;
  if (target && !job.keepBoth) {
    const version: DriveVersion = { id: id("v"), version: target.version + 1, size: job.size, sha256: `${seq}c0ffee`.padEnd(64, "a"), by: ME, at: Date.now(), thumb: target.thumb };
    target.versions.unshift(version);
    Object.assign(target, { version: version.version, size: job.size, by: ME, at: version.at, sha256: version.sha256, seen: version.version, deletedAt: undefined, deletedBy: undefined });
    return { file: plain(target), version, created: false, usedIn: [] };
  }
  let name = job.name;
  const inFolder = target ? target.folder : (job.folder ?? "");
  if (job.keepBoth) {
    const dot = name.lastIndexOf(".");
    name = `${name.slice(0, dot)} 2${name.slice(dot)}`;
  }
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  const kind: DriveFile["kind"] = ["png", "jpg", "webp"].includes(ext) ? "image" : ext === "pdf" ? "pdf" : ["mov", "mp4"].includes(ext) ? "video" : "file";
  const made = file(job.space, inFolder, name, kind, "none", job.size, 1, ME, Date.now());
  return { file: plain(made), version: made.versions[0], created: true, keptBoth: job.keepBoth || undefined, usedIn: [] };
}

// Bytes go on their own. Each upload meets its checks when it is added
// (*Replacing a file*); a large one then waits its turn behind another.
const checked = new Set<string>();
const LARGE = 500_000_000;
function check(job: DriveUploadJob): void {
  const target = job.file ? files.get(job.file) : [...files.values()].find((f) => f.space === job.space && f.folder === (job.folder ?? "") && f.name === job.name && f.deletedAt === undefined);
  const ask = (code: string, error: string, body: Record<string, unknown> = {}) => {
    job.state = "asking";
    job.question = { status: 409, code, error, body };
  };
  if (job.name.startsWith("huge")) ask("too_large", `${job.name} is 12.4 GB. The largest file this workspace’s Drive takes is 10 GB; its superadmin, Sherin, can change that.`);
  else if (job.name.startsWith("full")) ask("full", "It holds 99.2 GB of 100 GB. Its superadmin, Sherin, can raise the limit, and files in Recently deleted still count.");
  else if (target && !job.file && !job.keepBoth) ask("exists", `A file named ${job.name} is already here.`, { file: plain(target) });
  else if (target && job.file && target.deletedAt !== undefined && !job.restore) ask("deleted", `Maya deleted ${target.name}.`, { file: plain(target) });
  else if (target && job.file && !job.keepBoth && (target.seen ?? 0) < target.version && job.ifRev !== target.version)
    ask("unseen", `Maya uploaded a newer ${target.name}.`, { file: plain(target), current: { version: target.version, by: target.by, byName: "Maya", at: target.at, size: target.size } });
  else checked.add(job.id);
}
setInterval(() => {
  if (jobs.length === 0) return;
  for (const job of [...jobs]) {
    if (job.state === "waiting" && !checked.has(job.id)) check(job);
    if (job.state === "waiting" && checked.has(job.id) && (job.size < LARGE || !jobs.some((j) => j.state === "uploading" && j.size >= LARGE))) job.state = "uploading";
    if (job.state !== "uploading" || job.stalled) continue;
    job.sent = Math.min(job.size, job.sent + Math.max(40_000, job.size / (job.size >= LARGE ? 400 : 4)));
    if (job.sent >= job.size) {
      jobs = jobs.filter((j) => j !== job);
      const committed = commit(job);
      landedHeard.forEach((cb) => cb({ root: ROOT, job, committed }));
    }
  }
  tell();
}, 300);

/* ---------- Comments ---------- */

// logo.svg has two threads open, the first from version 3 with a reply and
// a mention of Sherin, and one resolved; the others have none.
const comments = commentsStub({
  me: ME,
  seed: {
    [logo.id]: [
      {
        id: "c-000000000001",
        version: 3,
        comments: [
          { id: "c-000000000001", by: MAYA, at: now - 3 * DAY, body: "@Sherin is the stroke too thin at small sizes?", people: [{ name: "sherin", id: ME }] },
          { id: "c-000000000002", by: ME, at: now - 3 * DAY + 3600_000, body: "A little. Version 4 makes it thicker." },
        ],
      },
      { id: "c-000000000003", version: 4, resolved: { by: MAYA, at: now - DAY }, comments: [{ id: "c-000000000003", by: ARJUN, at: now - 2 * DAY, body: "The colour is off in dark mode." }] },
      { id: "c-000000000004", version: 5, comments: [{ id: "c-000000000004", by: AGENT, at: now - 20 * MIN, body: "Exported a 512 px PNG of this version for the store." }] },
    ],
  },
  current: (fileId) => {
    const f = files.get(fileId);
    return f && f.deletedAt === undefined ? f.version : null;
  },
  counted: (fileId, open) => {
    const f = files.get(fileId);
    if (f) f.threads = open || undefined;
  },
});
logo.threads = 2;

/* ---------- Tags and search ---------- */

const tagCalls: { file: string; set: unknown }[] = [];
const searches: DriveSearch[] = [];
const renames: { from: string; to: string; value?: [string, string] }[] = [];
const sameWord = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const beneath = (folderId: string, top: string): boolean => {
  for (let at: string | undefined = folderId; at !== undefined && at !== ""; at = folders.get(at)?.parent) if (at === top) return true;
  return top === "";
};
/** One `where` held against a file, as the worker reads it (driveTags.ts). */
function holds(f: Row, where: string): boolean {
  const colon = where.indexOf(":");
  const name = colon < 0 ? where : where.slice(0, colon);
  const rest = colon < 0 ? null : where.slice(colon + 1);
  const op = rest?.startsWith("<=") ? "<=" : rest?.startsWith(">=") ? ">=" : "";
  const value = rest === null ? null : rest.slice(op.length);
  const day = (ms: number) => isoIn((ms - now) / DAY);
  if (sameWord(name, "Edited by")) return value === null || f.by === (value === "me" ? ME : value) || people.some((p) => p.id === f.by && sameWord(p.name, value));
  if (sameWord(name, "Edited")) return value === null || (op === ">=" ? day(f.at) >= value : op === "<=" ? day(f.at) <= value : day(f.at) === value);
  const tag = f.tags.find((t) => sameWord(t.name, name));
  if (!tag) return false;
  if (value === null) return true;
  if (op) return op === "<=" ? tag.value <= value : tag.value >= value;
  if (tag.person !== undefined) return tag.person === (value === "me" ? ME : value) || sameWord(tag.value, value);
  return sameWord(tag.value, value);
}

const drive: DriveBackend = {
  tags: async (_r, _space, fileId, set) => {
    tagCalls.push({ file: fileId, set });
    const f = files.get(fileId);
    if (!f) throw gone();
    const told: string[] = [];
    for (const one of set) {
      const def = tagList.find((d) => sameWord(d.name, one.name));
      if (!def) throw new DriveRefused(400, "bad_request", `${one.name} isn't one of this workspace's tags.`, {});
      const rest = f.tags.filter((t) => !sameWord(t.name, def.name));
      if (one.value === null) f.tags = rest;
      else {
        const made = noteTagOf(def, one.value);
        if (!made) continue;
        const tag: DriveTag = { ...made, ...(one.person ? { person: one.person } : {}) };
        if (one.person && one.person !== ME) told.push(one.person);
        // In the list's order.
        f.tags = [...rest, tag].sort((a, b) => tagList.findIndex((d) => d.name === a.name) - tagList.findIndex((d) => d.name === b.name));
      }
    }
    return { file: plain(f), told: told.length > 0 ? told : undefined };
  },
  search: async (_r, ask) => {
    searches.push(ask);
    await wait(40);
    if (params.get("offline") === "1") throw new Error("Drive files can't be searched offline.");
    const q = (ask.q ?? "").toLowerCase();
    const found: DriveFound[] = [];
    for (const f of files.values()) {
      if (f.deletedAt !== undefined || (!shares.has(f.space) && !["", MINE, GROWTH].includes(f.space))) continue;
      if (ask.within && (f.space !== ask.within.space || !beneath(f.folder, ask.within.folder))) continue;
      if (ask.kind && f.kind !== ask.kind) continue;
      if (!(ask.where ?? []).every((w) => holds(f, w))) continue;
      const inName = q !== "" && f.name.toLowerCase().includes(q);
      const inWords = q !== "" && f.description.toLowerCase().includes(q);
      if (q !== "" && !inName && !inWords) continue;
      found.push({ ...plain(f), trail: [...trailOf(f.folder)], ...(inName ? { inName: true as const } : {}), ...(inWords ? { line: f.description } : {}) });
    }
    found.sort((a, b) => Number(b.inName ?? false) - Number(a.inName ?? false) || a.name.localeCompare(b.name));
    const limit = ask.limit ?? 50;
    return { files: found.slice(0, limit), more: Math.max(0, found.length - limit), where: [] };
  },
  renameTag: async (_r, from, to, value) => {
    renames.push({ from, to, value });
    for (const f of files.values())
      f.tags = f.tags.map((t) => (!sameWord(t.name, from) ? t : value ? (sameWord(t.value, value[0]) ? { ...t, value: value[1] } : t) : { ...t, name: to }));
  },
  comments: comments.comments,
  comment: comments.comment,
  resolveThread: comments.resolveThread,
  removeThread: comments.removeThread,
  state: async () => (params.get("old") === "1" ? { state: "needs-worker" } : { state: "ready", limits: { maxFileBytes: 10e9, capBytes: 100e9, partBytes: 50e6 } }),
  // A second library of one name has a number in its path, as the worker gives it.
  places: async () => ({
    sections: [
      { space: "", kind: "library" as const, name: "Library", people: [], path: "drive:Library" },
      { space: MINE, kind: "private" as const, name: "My files", people: [ME], path: "drive:My files" },
      { space: GROWTH, kind: "team" as const, name: "Growth team", people: [ME, MAYA, ARJUN], path: "drive:Growth team 2" },
    ].map(pathed),
    shared: [...shares.values()].filter((s) => s.withMe).map((s) => pathed({ ...shareOut(s), path: `drive:Shared with me/${s.name}` })),
  }),
  folders: async (_r, space) => [...folders.values()].filter((f) => f.space === space && liveFolder(f)).map(({ space: _s, deletedWith: _w, ...f }) => f),
  list: async (_r, space, inFolder, after) => {
    await wait(60);
    const at = inFolder ? folders.get(inFolder) : null;
    if (inFolder && !at) throw gone();
    const deleted = at?.deletedAt !== undefined;
    const all = [...files.values()].filter((f) => f.space === space && f.folder === inFolder && (deleted ? f.deletedWith !== undefined : f.deletedAt === undefined)).sort((a, b) => a.name.localeCompare(b.name));
    const from = typeof after === "number" ? after : 0;
    const page = all.slice(from, from + 100);
    return {
      folder: { id: inFolder, name: at?.name ?? sectionName(space), trail: at ? trailOf(at.parent) : [] },
      folders: from ? [] : [...folders.values()].filter((f) => f.space === space && f.parent === inFolder && (deleted ? f.deletedWith !== undefined : liveFolder(f))).map(({ space: _s, deletedWith: _w, ...f }) => f),
      files: page.map(plain),
      shares: from ? [] : [...shares.values()].filter((s) => s.parent === space && s.folder === inFolder && !s.withMe).map(shareOut),
      next: from + 100 < all.length ? from + 100 : undefined,
    };
  },
  deleted: async (_r, space) => {
    const goneFolders = [...folders.values()].filter((f) => f.space === space && f.deletedAt !== undefined && !f.deletedWith);
    const goneFiles = [...files.values()].filter((f) => f.space === space && f.deletedAt !== undefined && !f.deletedWith);
    const where = [...new Set([...goneFolders.map((f) => f.parent), ...goneFiles.map((f) => f.folder)])];
    // The Drive shares deleted from it: restored whole.
    const goneShares = [...shares.values()].filter((s) => s.parent === `gone:${space}`);
    return {
      folders: goneFolders.map(({ space: _s, deletedWith: _w, ...f }) => f),
      files: goneFiles.map(plain),
      trails: Object.fromEntries([...where, ...goneShares.map((s) => s.folder)].map((w) => [w, trailOf(w)])),
      ...(goneShares.length > 0 ? { shares: goneShares.map((s) => ({ ...shareOut(s), folder: s.folder, deletedAt: Date.now() - 3_600_000 })) } : {}),
    };
  },
  file: async (_r, _space, fileId) => {
    const f = files.get(fileId);
    if (!f) throw gone();
    return { file: plain(f), trail: trailOf(f.folder), usedIn: uses.get(f.id) ?? [], links: [] };
  },
  versions: async (_r, _space, fileId) => {
    await wait(80);
    return { versions: files.get(fileId)?.versions ?? [] };
  },
  folderNew: async (_r, space, parent, name) => {
    if (nameTaken(space, parent, name)) throw exists(name, sectionName(space));
    return folders.get(folder(space, parent, name))!;
  },
  folderChange: async (_r, space, folderId, change) => {
    const f = folders.get(folderId)!;
    if (nameTaken(space, change.parent ?? f.parent, change.name ?? f.name, folderId)) throw exists(change.name ?? f.name, sectionName(space));
    Object.assign(f, change);
    return f;
  },
  folderDelete: async (_r, _space, folderId) => {
    const f = folders.get(folderId)!;
    if ([...shares.values()].some((s) => s.folder === folderId)) throw new DriveRefused(409, "shared", `${f.name} holds something shared. Stop sharing it or move it out first.`, {});
    Object.assign(f, { deletedAt: Date.now(), deletedBy: ME });
    let n = 0;
    for (const inside of files.values()) if (inside.folder === folderId && inside.deletedAt === undefined) Object.assign(inside, { deletedAt: Date.now(), deletedBy: ME, deletedWith: folderId }), (n += 1);
    return { folders: 1, files: n };
  },
  folderRestore: async (_r, _space, folderId) => {
    const f = folders.get(folderId)!;
    Object.assign(f, { deletedAt: undefined, deletedBy: undefined, deletedWith: undefined });
    let n = 0;
    for (const inside of files.values()) if (inside.deletedWith === folderId) Object.assign(inside, { deletedAt: undefined, deletedBy: undefined, deletedWith: undefined }), (n += 1);
    return { folder: f, restored: { folders: 1, files: n } };
  },
  folderMove: async (_r, _space, folderId, to) => {
    const f = folders.get(folderId)!;
    Object.assign(f, { space: to.space, parent: to.folder });
    for (const inside of files.values()) if (inside.folder === folderId) inside.space = to.space;
    return f;
  },
  fileChange: async (_r, space, fileId, change) => {
    const f = files.get(fileId)!;
    if (nameTaken(space, change.folder ?? f.folder, change.name ?? f.name, fileId)) throw exists(change.name ?? f.name, change.folder ? (folders.get(change.folder)?.name ?? "") : sectionName(space));
    Object.assign(f, change);
    if (change.name) f.type = change.name.slice(change.name.lastIndexOf(".") + 1);
    // A rename's first round of its links' words; a file documents use has more.
    const links: LinksAnswer | undefined = change.name ? (uses.has(fileId) ? { rewritten: 2, left: 2, next: "r1" } : { rewritten: 0, left: 0 }) : undefined;
    return { file: plain(f), links };
  },
  linksWords: async (_r, _space, fileId, from, to, after) => {
    rounds.push({ file: fileId, from, to, after });
    return after === "r1" ? { rewritten: 1, left: 1, next: "r2" } : { rewritten: 1, left: 0 };
  },
  copyLink: async (_r, _space, fileId, version) => {
    const url = linkTo(fileId, version ?? null);
    copied.push(url);
    return url;
  },
  fileDelete: async (_r, _space, fileId) => {
    const f = files.get(fileId)!;
    Object.assign(f, { deletedAt: Date.now(), deletedBy: ME });
    return plain(f);
  },
  fileRestore: async (_r, _space, fileId) => {
    const f = files.get(fileId)!;
    const took = f.deletedWith;
    Object.assign(f, { deletedAt: undefined, deletedBy: undefined, deletedWith: undefined });
    if (took) {
      // The folder above it is remade, live, under the name it had.
      const was = folders.get(took)!;
      f.folder = folder(f.space, was.parent, was.name);
      return { file: plain(f), rest: { folder: took, files: [...files.values()].filter((x) => x.deletedWith === took).length } };
    }
    return { file: plain(f) };
  },
  fileMove: async (_r, _space, fileId, to) => {
    const f = files.get(fileId)!;
    Object.assign(f, { space: to.space, folder: to.folder });
    return plain(f);
  },
  makeCurrent: async (_r, _space, fileId, version, ifRev) => {
    const f = files.get(fileId)!;
    if (f.version !== ifRev) throw new DriveRefused(409, "moved_on", `${f.name} moved on: Maya uploaded version ${f.version}.`, {});
    const from = f.versions.find((v) => v.version === version)!;
    const made: DriveVersion = { ...from, id: id("v"), version: f.version + 1, by: ME, at: Date.now(), madeFrom: version };
    f.versions.unshift(made);
    Object.assign(f, { version: made.version, size: made.size, by: ME, at: made.at, sha256: made.sha256, seen: made.version });
    return plain(f);
  },
  seen: async (_r, _space, fileId, version) => {
    const f = files.get(fileId);
    if (f) f.seen = Math.max(f.seen ?? 0, version);
  },
  share: async (_r, parent, item, members) => {
    const sid = id("s");
    if ("file" in item) {
      const f = files.get(item.file)!;
      shares.set(sid, { id: sid, kind: "file", name: f.name, by: ME, owner: parent === MINE ? ME : "", people: members, parent, folder: f.folder });
      Object.assign(f, { space: sid, folder: "" });
    } else {
      const f = folders.get(item.folder)!;
      shares.set(sid, { id: sid, kind: "folder", name: f.name, by: ME, owner: parent === MINE ? ME : "", people: members, parent, folder: f.parent });
      for (const inside of files.values()) if (inside.folder === f.id) Object.assign(inside, { space: sid, folder: "" });
      folders.delete(f.id);
    }
  },
  shareMember: async (_r, shareId, member, add) => {
    const s = shares.get(shareId)!;
    s.people = add ? [...new Set([...s.people, member])] : s.people.filter((p) => p !== member);
  },
  shareRename: async (_r, shareId, name) => {
    shares.get(shareId)!.name = name;
  },
  sharePlace: async (_r, shareId, to) => {
    Object.assign(shares.get(shareId)!, { parent: to.space, folder: to.folder });
  },
  shareDelete: async (_r, shareId) => {
    const s = shares.get(shareId)!;
    (s as { deleted?: boolean }).deleted = true;
    s.parent = `gone:${s.parent}`;
  },
  shareRestore: async (_r, shareId) => {
    const s = shares.get(shareId)!;
    delete (s as { deleted?: boolean }).deleted;
    s.parent = s.parent.replace(/^gone:/, "");
  },
  uploads: async () => jobs.map((j) => ({ ...j })),
  onUploads: (cb) => {
    uploadsHeard.add(cb);
    return () => uploadsHeard.delete(cb);
  },
  onUploaded: (cb) => {
    landedHeard.add(cb);
    return () => landedHeard.delete(cb);
  },
  upload: async (_r, source, aim) => {
    const job: DriveUploadJob = {
      id: id("u"), space: aim.space, file: aim.file, folder: aim.folder, name: aim.name ?? source.name, size: source.size ?? 1_000_000,
      ifRev: aim.ifRev, keepBoth: aim.keepBoth ?? false, restore: aim.restore ?? false, state: "waiting", sent: 0,
    };
    sources.set(job.id, source);
    jobs = [...jobs, job];
    tell();
    return job;
  },
  pause: async (_r, jobId, paused) => {
    const job = jobs.find((j) => j.id === jobId);
    if (job) job.state = paused ? "paused" : "waiting";
    if (job && !paused && job.sent > 0) job.state = "uploading";
    tell();
  },
  cancel: async (_r, jobId) => {
    jobs = jobs.filter((j) => j.id !== jobId);
    tell();
  },
  answer: async (_r, jobId, answer) => {
    const job = jobs.find((j) => j.id === jobId);
    if (!job) return;
    checked.delete(job.id);
    Object.assign(job, { state: "waiting", question: undefined, error: undefined, file: answer.file ?? job.file, ifRev: answer.ifRev ?? job.ifRev, keepBoth: answer.keepBoth ?? job.keepBoth, restore: answer.restore ?? job.restore });
    if (job.name.startsWith("fails")) job.name = job.name.replace("fails", "fine");
    tell();
  },
  uploadPicture: async (_r, jobId) => (jobs.find((j) => j.id === jobId)?.name.endsWith(".svg") ? svgUrl("#1f1e1d") : null),
  pickFiles: async () => (window as unknown as { __pick?: DriveSource[] }).__pick ?? null,
  onDrag: (cb) => {
    dragHeard.add(cb);
    return () => dragHeard.delete(cb);
  },
  held: async (_root, f) => ({ name: f.name, size: f.size, handle: f }),
  show: async (_r, at) => {
    await wait(120);
    return { url: svgUrl(at.version === logo.version ? "#256abf" : "#1f1e1d"), size: 24_000 };
  },
  read: async () => new Uint8Array(),
  preview: async () => null,
  onLoading: () => () => {},
  download: async () => true,
  openInApp: MAC ? async () => {} : undefined,
};

const people = [
  { id: ME, name: "Sherin", person: null, workspaceAgent: false, integration: false, gone: false },
  { id: MAYA, name: "Maya", person: null, workspaceAgent: false, integration: false, gone: false },
  { id: ARJUN, name: "Arjun", person: null, workspaceAgent: false, integration: false, gone: false },
  { id: "u-lea", name: "Lea", person: null, workspaceAgent: false, integration: false, gone: false },
  { id: AGENT, name: "Claude", person: MAYA, workspaceAgent: false, integration: false, gone: false },
];

// The documents the workspace's search finds: one note, by its words.
const documents = {
  searchByCase: MAC,
  searchesDrive: false,
  search: async (_r: string, query: string) => {
    await wait(40);
    const hit = query !== "" && NOTE_WORDS.toLowerCase().includes(query.toLowerCase());
    return {
      files: hit ? [{ path: `${ROOT}/Library/GTM/Launch plan.md`, name: "Launch plan.md", named: false, matches: [{ line: 3, preview: NOTE_WORDS }], facts: { created: now - 9 * DAY, createdBy: ME, edited: now - DAY, editedBy: MAYA } }] : [],
      more: 0,
    };
  },
};
const NOTE_WORDS = "The rules are in brand-guidelines.pdf and the header carries the logo.";

installBackend({ device: MAC ? "Mac" : "browser", drive, documents, cloud: { directory: async () => people } } as unknown as Backend);

/* ---------- What a driver reaches for ---------- */

const src = (name: string, size: number): DriveSource => ({ name, size, handle: name });
Object.assign(window, {
  __drive: {
    src,
    /** Where a Drive share sits now, by its name. */
    shareParent: (name: string) => [...shares.values()].find((s) => s.name === name)?.parent,
    /** Files dragged from another app: over a point, then dropped there. */
    over: (x: number, y: number) => dragHeard.forEach((cb) => cb({ type: "over", x, y })),
    drop: (x: number, y: number, list: DriveSource[], dropped = 0) => dragHeard.forEach((cb) => cb({ type: "drop", x, y, sources: list, folders: dropped })),
    leave: () => dragHeard.forEach((cb) => cb({ type: "leave" })),
    /** An upload of a new version of logo.svg, which Maya's unseen version stops. */
    newLogo: () => drive.upload(ROOT, src("logo.svg", 26_000), { space: "", file: logo.id }),
    /** An upload that fails, with a sentence. */
    fail: () => {
      jobs = [...jobs, { id: id("u"), space: "", folder: brand, name: "fails.mov", size: 9e6, keepBoth: false, restore: false, state: "failed", sent: 2e6, error: "The upload was cut off. What it sent is kept." }];
      tell();
    },
    stall: () => {
      const job = jobs.find((j) => j.state === "uploading");
      if (job) job.stalled = "offline";
      tell();
    },
    ids: { brand, logo: logo.id, pricing: pricing.id, q3: q3.id, guidelines: guidelines.id, banner: banner.id, palette: palette.id, old: old.id, pitch: pitch.id, MINE, GROWTH },
    linkTo,
    rounds,
    openedUses,
    copied,
    jobs: () => jobs,
    /** The comments' calls and threads, and a refusal for the next one. */
    comments,
    /** A mention's row chosen in the Notifications list, as the app opens
     *  it (src/App.tsx `openNotification`): the Drive, the file's viewer,
     *  its Comments. */
    openMention: (file: string, space = "") => driveStore.openTold(space, file, "comments"),
    /** A *tagged* row chosen there: the file's viewer, its panel open. */
    openTagged: (file: string, space = "") => driveStore.openTold(space, file, "details"),
    /** What the tags' and the search's calls were asked. */
    tagCalls,
    searches,
    renames,
    editedTags: [] as string[],
  },
});

if (params.get("uploads") !== "0") {
  jobs = [
    { id: id("u"), space: "", folder: brand, name: "intro.mov", size: 1.4e9, keepBoth: false, restore: false, state: "uploading", sent: 0.86e9 },
    { id: id("u"), space: "", folder: brand, name: "outro.mov", size: 0.9e9, keepBoth: false, restore: false, state: "waiting", sent: 0 },
    { id: id("u"), space: "", folder: brand, name: "b-roll.mov", size: 2.1e9, keepBoth: false, restore: false, state: "waiting", sent: 0 },
  ];
}

/* ---------- The app's frame ---------- */

// A note that links to Drive files: one as it is, one pinned to a version
// its file has moved on from, one in Recently deleted, and one that is not
// there for this person.
const NOTE = `# Launch plan

The rules are in [brand-guidelines.pdf](${linkTo(guidelines.id)}) and the header is [launch-banner.png](${linkTo(banner.id)}).

We signed off on [palette.webp](${linkTo(palette.id, 2)}), and the mark we retired was [old-logo.png](${linkTo(old.id)}).

Somebody else's draft: [secret-plan.pdf](${linkTo("d-00000000beef")}).

A page on the web stays a link: [example](https://example.com/docs).

Drop a file here:

`;
Object.assign(window, { __followed: [], __md: NOTE });
driveLinks.setHome({ root: ROOT, domain: DOMAIN, workspace: WORKSPACE, me: ME });

function Frame() {
  const [mode, setMode] = useState<"documents" | "drive">(params.get("note") === "1" ? "documents" : "drive");
  const inDrive = mode === "drive";
  // As the app does: the tags, *New tag…* from a file's panel, and the
  // workspace's search in the sidebar's place, a found file opened in the
  // Drive whose viewer goes back to the search.
  const [tags, setTags] = useState(tagList);
  const [newTag, setNewTag] = useState<NewFileTag | null>(null);
  const [searching, setSearching] = useState(params.get("search") === "1");
  const [query, setQuery] = useState("");
  const [focusToken, setFocusToken] = useState(0);
  const [foundFrom, setFoundFrom] = useState<"documents" | "drive" | null>(null);
  // As the app does (src/App.tsx): a Drive link followed shows the Drive.
  useEffect(() => {
    driveLinks.setShower((target, how) => {
      setMode("drive");
      driveStore.openLink(target, how);
    });
    return () => driveLinks.setShower(null);
  }, []);
  const onOpenLink = useCallback((href: string) => {
    const target = driveLinks.ours(href);
    if (target) driveLinks.show(target, "viewer");
    else (window as unknown as { __followed: string[] }).__followed.push(href);
  }, []);
  const onChange = useCallback((md: string) => {
    (window as unknown as { __md: string }).__md = md;
  }, []);
  return (
    <div className="app with-sidebar" style={{ "--sidebar-w": "232px" } as React.CSSProperties}>
      <div className="tab-bar">
        <div className="tab is-active" data-tab-id="t-launch">
          <button type="button" role="tab" className="tab-main" data-testid="note-tab">
            <span className="tab-label">Launch plan</span>
          </button>
        </div>
      </div>
      {!searching && (
      <aside className="sidebar" aria-label="File browser">
        <div className="sidebar-head" style={{ padding: "0 16px 10px", fontWeight: 600 }}>
          Boat Builder
        </div>
        <div className="drive-seg sidebar-switch" role="group" aria-label="Documents or Drive">
          <button type="button" className={inDrive ? "" : "is-on"} onClick={() => setMode("documents")}>
            <DriveIcon name="file" />
            Documents
          </button>
          <button type="button" className={inDrive ? "is-on" : ""} onClick={() => setMode("drive")}>
            <DriveIcon name="drive" />
            Drive
          </button>
        </div>
        <button type="button" className="drive-btn is-ghost" style={{ margin: "0 12px 8px" }} data-testid="frame-search" onClick={() => setSearching(true)}>
          <DriveIcon name="search" />
          Search
        </button>
        {inDrive && <DriveSidebar />}
      </aside>
      )}
      {searching && (
        <WorkspaceSearch
          root={ROOT}
          query={query}
          onQueryChange={setQuery}
          caseSensitive={false}
          onToggleCase={() => {}}
          onOpenResult={(path) => openedUses.push({ path, newTab: false })}
          onBackToFiles={() => setSearching(false)}
          focusToken={focusToken}
          tagList={tags}
          people={people.filter((p) => p.person === null).map((p) => ({ id: p.id, name: p.name, gone: false }))}
          bots={[{ id: AGENT, name: "Claude", gone: false }]}
          me={{ id: ME, name: "Sherin", gone: false }}
          drive={{
            side: mode,
            workspace: "Boat Builder",
            onOpen: (found) => {
              setFoundFrom(mode);
              setMode("drive");
              driveStore.openFound(found.space, found.id);
            },
          }}
        />
      )}
      {newTag && (
        <NewTagDialog
          list={tags}
          forNote
          forFile
          people={newTag.people}
          onSubmit={async (def, value, person) => {
            tagList = [...tagList, def];
            setTags(tagList);
            const failed = value !== null ? await newTag.give(def, value, person) : null;
            if (!failed) setNewTag(null);
            return failed;
          }}
          onClose={() => setNewTag(null)}
        />
      )}
      {inDrive && (
        <Drive
          root={ROOT}
          meId={ME}
          workspace="Boat Builder"
          onOpenDocument={(use, newTab) => openedUses.push({ path: use.path, newTab })}
          documentPath={(use) => use.path}
          onShowDocuments={() => setMode("documents")}
          tagList={tags}
          onNewTag={setNewTag}
          onEditTag={(name) => (window as unknown as { __drive: { editedTags: string[] } }).__drive.editedTags.push(name)}
          onBackToSearch={() => {
            if (foundFrom) setMode(foundFrom);
            setFoundFrom(null);
            setSearching(true);
            setFocusToken((t) => t + 1);
          }}
        />
      )}
      <main className={`editor-area${inDrive ? " is-behind-drive" : ""}`}>
        <div className="editor-wrap" style={{ height: "100%" }}>
          <Editor initialMarkdown={NOTE} onChange={onChange} onOpenLink={onOpenLink} />
        </div>
      </main>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Frame />
  </React.StrictMode>,
);
