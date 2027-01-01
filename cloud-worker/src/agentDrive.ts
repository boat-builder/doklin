// The Drive for agents: the operations of drive.ts by path, under
// /api/agent/drive/. A path is literal and starts with its section, by the
// documents' rule (agentPlace.ts): `Library/Brand/logo.svg`, `My files/…`, a
// private library by its name. A section's own name is its Drive's top. An
// agent reaches what its person reaches; a workspace agent Library and the
// private libraries it is on. A Drive share (driveShares.ts) is reached at its
// place in the section it sits in, `My files/Work/Partner kit/…`, or when its
// person opens it through no section, `Shared with me/Partner kit/…`; a
// shared file's path is its file's. An agent changes what is in a shared
// folder as anywhere, and never the share itself: it makes, deletes, renames
// and moves none (`shared`).
//
//   read:
//   GET  ls?dir=[&deep=1][&deleted=1][&after=]   {dir, folders, files, shares, next?}: what is
//                                    directly in a folder, or with `deep` everything beneath it, by
//                                    path, the Drive shares sitting there never descended into; dir
//                                    "" is {dir, sections}; `Shared with me` its shares; `deleted` a
//                                    section's Recently deleted
//   GET  ls?dir=&where=…&kind=&type=&sort=[&deep=1][&after=]   {dir, where, folders?, files, next?}:
//                                    the files the Drive's search finds there (driveTags.ts), files only
//                                    but with `sort` alone; dir "" the whole Drive
//   GET  info?path=[&v=<n>][&after=<n>]   {file, versions (20, newest first), next?, usedIn,
//                                    usedInMore?, links, link}: `after` is the page before's `next`;
//                                    usedIn the documents its person can open that link to it, and
//                                    link its Copy link, pinned to version v with `v`
//   GET  get?path=[&v=<n>]           the bytes + x-doklin-path, -file, -version, -sha256, -size, -name
//   POST link                        {path, version?, hours?, dryRun?} → 201 {link}, with its
//                                    address: a download link; a dry run {dryRun, link: {version,
//                                    until, path}}
//   edit:
//   POST uploads                     {path, size, sha256?, ifRev?, force?, dryRun?} → 201 {upload} |
//                                    200 {unchanged: true, file, message} | {dryRun: true, path,
//                                    created, version}
//   GET|DELETE uploads/<id> · PUT uploads/<id>/parts/<n> · POST uploads/<id>/commit {sha256, ifRev?, force?}
//   POST folder                      {path, dryRun?} → 201 {folder}: every folder of the path that is missing
//   POST move                        {from, to, dryRun?} → {kind: "file"|"folder", from, to, id?,
//                                    links?, nowSeenBy?}; `to` ending in `/`, or a section's own
//                                    folder, = into; nowSeenBy when it went to another section; a
//                                    file's id, and links = the first round of a rename's links
//                                    (driveUsedIn.ts), which `POST links {file, from, to, after?}`
//                                    goes on with (agentLinks.ts)
//   DELETE item?path=[&dry=1]        {kind, path, files?}: a file, or a folder and all in it
//   POST restore                     {path} | {id}, dryRun? → {kind, path, renamedFrom?, rest?}
//   POST current                     {path, version, ifRev, dryRun?} → {file}; a dry run the file as
//                                    it would be
//   POST tag                         {path, set: {<tag>: value | null}, today?, dryRun?} → {path, tags,
//                                    set, removed, told?}: held to the list as a note's (driveTags.ts)
//   POST describe                    {path, description, dryRun?} → {path, description}
//   DELETE link?path=&id=[&dry=1]    {removed: id, path}: a download link revoked
//   read:
//   GET  comments?path=              {path, threads}: its comment threads, oldest first, each `by`
//                                    with `byName` (driveComments.ts)
//   comment:
//   POST comments                    {path, body, thread?, dryRun?} → 201 {thread, comment, version, path,
//                                    mentions?, newMentions?, notMentions?}: mentions by name alone; a dry
//                                    run {dryRun, path, thread?, version, mentions…}, nothing written
//   POST comments/resolve            {path, thread, resolved, dryRun?} → {thread, path}
//
// An agent has no *seen*: it replaces a file with `ifRev` or `force`, and
// is told why not in a sentence (driveUploads.ts). Every file and folder it
// is answered carries `path`, and the names of whoever its ids are.

import { cursorOf, type Call } from "./agentCall";
import type { Section } from "./agentPlace";
import type { Scope } from "./agents";
import { AGAIN_MS, sentAgain } from "./changes";
import { Refusal } from "./commit";
import { askedOf, countOf, refuse, sizeOf } from "./drive";
import { serveBytes } from "./driveBytes";
import { deleteFile, deleteFolder, filesWithin, findDeleted, holdsShare, listDeleted, restoreById, trailsOf } from "./driveDeleted";
import {
  ONE_FILE,
  fileById,
  fileByName,
  filesBeneath,
  folderById,
  folderByName,
  foldersBeneath,
  heldByAnother,
  holdsShared,
  listFolder,
  listVersions,
  makeCurrent,
  makeFolder,
  nameOf,
  namesFor,
  notFound,
  SOMEBODY,
  shareSpot,
  takenRefusal,
  toFile,
  toFolder,
  trailOf,
  versionOf,
  whereIs,
  type Crumb,
  type DriveCaller,
  type DriveSection,
  type FileRow,
  type FolderRow,
} from "./driveFiles";
import { DRIVE_LINK_ID_RE, listLinks, makeLink, revokeLink } from "./driveLinks";
import {
  askFor,
  asksSomething,
  describeFile,
  saidFilter,
  searchDrive,
  setTags,
  type DriveAsk,
  type DriveFoundFile,
  type DriveScope,
} from "./driveTags";
import { DRIVE_PAGE_ROWS } from "./limits";
import { readTagList } from "./tagList";
import type { TagDef } from "../../src/tags";
import { listThreads, peopleOf, resolveThread, writeComment } from "./driveComments";
import { moveFile, moveFolder } from "./driveMoves";
import { agentUsedIn, driveWords, usedInOf, wordsAfterRename } from "./driveUsedIn";
import { relinker } from "./agentLinks";
import { readWorkspace } from "./bucket";
import { sharesIn } from "./driveShares";
import { thumbOf } from "./driveThumbs";
import { commitUpload, dropUpload, pathIn, putPart, readUpload, sayTime, startUpload, unchangedSentence, uploadSpace, wouldUpload } from "./driveUploads";
import { json, readJsonObject } from "./http";
import { pushAfter } from "./push";
import { DRIVE_FILE_ID_RE, DRIVE_FOLDER_ID_RE, DRIVE_VERSION_ID_RE, LIBRARY_FOLDER, SHARED_FOLDER, SPACE_ID_RE, inDrive } from "./layout";
import { openSpace, sharedEnv } from "./spaces";
import type { DriveCommitted, DriveCurrent, DriveShare } from "./wire";
import { dbOf } from "./workspace";

const badBody = (): Refusal => new Refusal(400, "invalid json body");

/** How many versions `info` lists. */
const INFO_VERSIONS = 20;

/** The tag list a request's files are shown by, read once before its
 *  handler runs (`driveRoute`). */
const tagLists = new WeakMap<Call, readonly TagDef[]>();

const callerOf = (c: Call): DriveCaller => ({ id: c.who.id, person: null, tags: tagLists.get(c) ?? [] });

/** Whom `me` names for an agent: its person; a workspace agent's is nobody. */
const meOf = (c: Call): string | null => (c.auth.agent?.workspace ? null : c.auth.memberId);

/** A path as an agent typed it: its section's Drive, the names after it,
 *  and the section at its top, which says who sees what is there — null for
 *  a share in Shared with me. */
type Typed = { section: DriveSection; names: string[]; place: Section | null };

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** A Drive share's Drive as an agent names its paths: under `path`, its own
 *  path, which a shared file's one file goes by. */
const shareDrive = (share: Pick<DriveShare, "id" | "kind" | "file">, path: string): DriveSection => ({
  space: share.id,
  name: path,
  shared: true,
  ...(share.kind === "file" && share.file ? { file: share.file.id } : {}),
});

/** What an agent is told of changing a share itself. */
const sharedRefusal = (path: string): Refusal =>
  new Refusal(
    409,
    `${path} is shared. An agent does not make, delete, rename or move what is shared, or change who it is shared with: its people do, in the app.`,
    { code: "shared" },
  );

/**
 * Into the Drive shares a path passes through: from `section`, each name a
 * folder of it until one is a share sitting there, whose Drive the rest of
 * the path is then in, and so on. One read of a section's shares, and its
 * folders by name only while it has any.
 */
async function intoShares(db: D1Database, section: DriveSection, names: string[], caller: DriveCaller): Promise<{ section: DriveSection; names: string[] }> {
  let at = section;
  let left = names;
  for (let hops = 0; hops < 32 && at.file === undefined && left.length > 0; hops += 1) {
    const shares = await sharesIn(db, at, caller, null);
    if (shares.length === 0) break;
    let folder = "";
    const trail: string[] = [];
    let crossed = false;
    for (const [i, name] of left.entries()) {
      const share = shares.find((s) => s.folder === folder && same(s.name, name));
      if (share) {
        at = shareDrive(share, [at.name, ...trail, share.name].join("/"));
        left = left.slice(i + 1);
        crossed = true;
        break;
      }
      const next = await folderByName(db, at, folder, name);
      if (!next) break;
      folder = next.id;
      trail.push(next.name);
    }
    if (!crossed) break;
  }
  return { section: at, names: left };
}

/** A section's Drive, as an agent names its paths: under the folder the
 *  section is at. */
const driveOf = (place: Section): DriveSection => ({ space: place.space, name: place.mount });

/** A path of the Drive as an agent types it, `drive:` before it or not
 *  (*Copy path* puts it there), without the slashes around it. */
const plain = (raw: string): string => {
  const path = raw.replace(/^\/+|\/+$/g, "");
  return inDrive(path) ?? path;
};

/** The section a path starts with, and what follows. */
async function typed(c: Call, raw: unknown): Promise<Typed | Refusal> {
  const path = typeof raw === "string" ? plain(raw) : "";
  if (path === "") return new Refusal(400, `Name a file or a folder of the Drive, starting with its section: ${LIBRARY_FOLDER}/…`);
  const [top, ...rest] = path.split("/");
  const names: string[] = [];
  for (const seg of rest) {
    const name = nameOf(seg);
    if (name instanceof Refusal) return name;
    names.push(name);
  }
  const db = await dbOf(c.env);
  // What others shared with the agent's person, by the names it goes by there.
  if (same(top, SHARED_FOLDER)) {
    if (names.length === 0) return new Refusal(400, `${SHARED_FOLDER} holds what others shared. Name something in it: ${SHARED_FOLDER}/…`);
    const one = (await c.places.driveShared()).find((s) => same(s.shown, names[0]));
    if (!one) {
      return new Refusal(404, `Nothing called "${names[0]}" is shared with this agent's person. See what is with doklin drive ls "${SHARED_FOLDER}".`);
    }
    const into = await intoShares(db, shareDrive(one.share, `${SHARED_FOLDER}/${one.shown}`), names.slice(1), callerOf(c));
    return { ...into, place: null };
  }
  // The documents' rule says which section a first name is, and what to say of one that is none.
  const place = await c.places.driveAt(top);
  if (place instanceof Refusal) return place;
  if (place === "none") return notFound();
  return { ...(await intoShares(db, driveOf(place), names, callerOf(c))), place };
}

/** The Drive of a section the agent can open, by the section's id: for what
 *  is named by an id, which says nothing of where it is. A Drive share's is
 *  named by its path: in Shared with me, or at its place in the section it
 *  sits in. */
async function sectionOf(c: Call, space: string, hops = 0): Promise<DriveSection | null> {
  const place = (await c.places.drives())?.find((s) => s.space === space);
  if (place) return driveOf(place);
  const top = (await c.places.driveShared()).find((s) => s.share.id === space);
  if (top) return shareDrive(top.share, `${SHARED_FOLDER}/${top.shown}`);
  if (hops >= 32 || !SPACE_ID_RE.test(space)) return null;
  const db = await dbOf(c.env);
  const spot = await shareSpot(db, space);
  const parent = spot ? await sectionOf(c, spot.section.space, hops + 1) : null;
  if (!spot || !parent || parent.file !== undefined) return null;
  const share = await sharesIn(db, parent, callerOf(c), spot.folder);
  const one = share.find((s) => s.id === space);
  const trail = one ? await trailOf(db, parent, spot.folder) : null;
  return one && trail ? shareDrive(one, [parent.name, ...trail.map((t) => t.name), one.name].join("/")) : null;
}

/** The folders of a path that are there, from the section's top, and the
 *  names after the last of them. */
async function walk(db: D1Database, section: DriveSection, names: readonly string[]): Promise<{ trail: Crumb[]; rest: string[] }> {
  const trail: Crumb[] = [];
  for (const [i, name] of names.entries()) {
    const folder = await folderByName(db, section, trail.at(-1)?.id ?? "", name);
    if (!folder) return { trail, rest: names.slice(i) };
    trail.push({ id: folder.id, name: folder.name });
  }
  return { trail, rest: [] };
}

const notThere = (section: DriveSection, names: readonly string[]): Refusal =>
  new Refusal(404, `${[section.name, ...names].join("/")} is not there. See what is with doklin drive ls, and the documents with doklin ls.`);

/** What is at a path beneath a section's top: a file or a folder, and the
 *  folders it is in. */
type Found = { kind: "file"; file: FileRow; trail: Crumb[] } | { kind: "folder"; folder: FolderRow; trail: Crumb[] };

const isSection = (section: DriveSection, then: string): Refusal => new Refusal(400, `${section.name} is a section. ${then}`);

async function find(db: D1Database, at: Typed, caller: DriveCaller): Promise<Found | Refusal> {
  // A shared file's path is its one file's.
  if (at.section.file !== undefined) {
    const file = at.names.length === 0 ? await fileById(db, at.section, caller, at.section.file) : null;
    return file && file.deleted_at === null ? { kind: "file", file, trail: [] } : notThere(at.section, at.names);
  }
  if (at.names.length === 0) return isSection(at.section, `Name something in it: ${at.section.name}/…`);
  const { trail, rest } = await walk(db, at.section, at.names.slice(0, -1));
  if (rest.length > 0) return notThere(at.section, at.names);
  const [parent, name] = [trail.at(-1)?.id ?? "", at.names[at.names.length - 1]];
  const file = await fileByName(db, at.section, caller, parent, name);
  if (file) return { kind: "file", file, trail };
  const folder = await folderByName(db, at.section, parent, name);
  return folder ? { kind: "folder", folder, trail } : notThere(at.section, at.names);
}

/** A file at a path, or the refusal that says what is there instead. */
async function findFile(db: D1Database, at: Typed, caller: DriveCaller): Promise<{ file: FileRow; trail: Crumb[] } | Refusal> {
  const found = await find(db, at, caller);
  if (found instanceof Refusal) return found;
  return found.kind === "file" ? found : new Refusal(400, `${[at.section.name, ...at.names].join("/")} is a folder. Name a file.`);
}

/* ---------- What an agent is answered ---------- */

const named = (names: ReadonlyMap<string, string>, key: string, id: string): Record<string, string> => {
  const name = names.get(id);
  return name === undefined ? {} : { [key]: name };
};

const fileAnswer = (file: FileRow, path: string, names: ReadonlyMap<string, string>, caller: DriveCaller): Record<string, unknown> => ({
  ...toFile(file, caller),
  path,
  ...named(names, "byName", file.by_id),
  ...named(names, "createdByName", file.created_by),
});

const folderAnswer = (folder: FolderRow, path: string, names: ReadonlyMap<string, string>): Record<string, unknown> => ({
  ...toFolder(folder),
  path,
  ...named(names, "byName", folder.by_id),
});

/** A Drive share as an agent is answered it: at its path, a shared file's
 *  row at its file's. */
const shareAnswer = (share: DriveShare & { folder?: string }, path: string): Record<string, unknown> => {
  const { folder: _, ...rest } = share;
  return { ...rest, path, ...(rest.file ? { file: { ...rest.file, path } } : {}) };
};

/** One file as an agent is answered it, where it is now. */
async function oneFile(db: D1Database, section: DriveSection, file: FileRow, caller: DriveCaller, trail?: readonly Crumb[]): Promise<Record<string, unknown>> {
  const folders = trail ?? (await whereIs(db, section, file.folder))?.trail ?? [];
  return fileAnswer(file, pathIn(section, folders, file.name), await namesFor(db, [file.by_id, file.created_by]), caller);
}

/* ---------- Links to a Drive file ---------- */

/**
 * A Drive file's *Copy link*, as the apps copy it (src/pageLink.ts ⇄
 * engine/src/cloud/link.rs ⇄ cli/src/link.rs: change all): the domain this
 * worker answers on, the workspace, the file's section (none for Library)
 * and its id, and `v` when it pins a version. Null while the domain holds no
 * workspace.
 */
async function copyLink(c: Call, file: FileRow, version: number | null): Promise<string | null> {
  const workspace = await readWorkspace(sharedEnv(c.env));
  if (!workspace) return null;
  const params = new URLSearchParams({ d: c.url.host.toLowerCase(), w: workspace.id });
  if (file.space_id !== "") params.set("s", file.space_id);
  params.set("f", file.id);
  if (version !== null) params.set("v", String(version));
  return `https://doklin.cc/open#${params}`;
}

/** A Drive file by its id, where the agent can open it, with its path; a
 *  deleted one too. Null for one it cannot open, one purged and one that
 *  never was, alike. */
export async function driveFileFor(c: Call, id: string): Promise<{ file: FileRow; section: DriveSection; path: string } | null> {
  if (!DRIVE_FILE_ID_RE.test(id)) return null;
  const db = await dbOf(c.env);
  const space = await db.prepare("SELECT space_id FROM drive_files WHERE id = ?1").bind(id).first<string>("space_id");
  const section = space === null ? null : await sectionOf(c, space);
  if (!section) return null;
  const file = await fileById(db, section, callerOf(c), id);
  if (!file) return null;
  const at = await whereIs(db, section, file.folder);
  return { file, section, path: pathIn(section, at?.trail ?? [], file.name) };
}

/**
 * `GET find?…&file=d-…[&v=]` (agentDocs.ts): where a Drive file's link
 * leads, `{path, drive: true, version?, deletedAt?}` — in Recently deleted
 * it says so, with when. Null for everything else the agent cannot open: a
 * section it is not in, a file purged, a version the file never had, and
 * one that never was, which the caller answers alike.
 */
export async function findDrive(c: Call, id: string, v: string | null): Promise<Record<string, unknown> | null> {
  const found = await driveFileFor(c, id);
  if (!found) return null;
  const version = v === null ? null : countOf(v);
  if (v !== null && (version === null || !(await versionOf(await dbOf(c.env), found.section, id, version)))) return null;
  return {
    path: found.path,
    drive: true,
    ...(version === null ? {} : { version }),
    ...(found.file.deleted_at === null ? {} : { deletedAt: found.file.deleted_at }),
  };
}

/** `POST links {file: "d-…", from, to, after?}` (agentLinks.ts): the next
 *  round of the words of the links around a Drive file's rename, as `move`
 *  answered it. */
export async function postDriveWords(c: Call, body: Record<string, unknown>): Promise<Response | Refusal> {
  const { file, from, to, after } = body;
  if (typeof file !== "string" || typeof from !== "string" || typeof to !== "string" || (after !== undefined && typeof after !== "string")) {
    return new Refusal(400, "Say which file was renamed, as move answered it: {file, from, to, after?}.");
  }
  const found = await driveFileFor(c, file);
  if (!found || found.file.deleted_at !== null) return new Refusal(404, "There is no such file in the Drive that this agent can open.");
  const sections = await c.places.all();
  if (sections === null) return new Refusal(503, "this domain's database is not answering — try again in a moment");
  const round = await driveWords(relinker(c), sections, file, found.file.space_id, nameOfPath(from), nameOfPath(to), { after });
  return round instanceof Refusal ? round : json(round);
}

/** A name, or the last name of a path. */
const nameOfPath = (path: string): string => path.replace(/\/+$/, "").split("/").pop() ?? path;

/* ---------- Reading ---------- */

async function getLs(c: Call): Promise<Response | Refusal> {
  const dir = plain(c.url.searchParams.get("dir") ?? "");
  const q = c.url.searchParams;
  if (["where", "kind", "type", "sort"].some((k) => q.has(k)) && q.get("deleted") !== "1") return filteredLs(c, dir);
  // The workspace itself: the sections that have a Drive, as the documents'
  // tree names them, and Shared with me while it holds a Drive share.
  if (dir === "") {
    const sections = await c.places.sections(false);
    const shared = (await c.places.driveShared()).length > 0 ? [{ path: SHARED_FOLDER, kind: "shared" }] : [];
    return json({ dir, sections: [...(sections ?? []).filter((s) => s.kind !== "shared").map(({ path, kind }) => ({ path, kind })), ...shared] });
  }
  if (same(dir, SHARED_FOLDER)) {
    const shared = await c.places.driveShared();
    return json({ dir: SHARED_FOLDER, folders: [], files: [], shares: shared.map((s) => shareAnswer(s.share, `${SHARED_FOLDER}/${s.shown}`)) });
  }
  const at = await typed(c, dir);
  if (at instanceof Refusal) return at;
  const db = await dbOf(c.env);
  const caller = callerOf(c);

  if (c.url.searchParams.get("deleted") === "1") {
    if (at.names.length > 0) {
      return new Refusal(400, `Recently deleted is a section's: doklin drive ls --deleted ${at.section.name.includes(" ") ? `"${at.section.name}"` : at.section.name}`);
    }
    const listing = await listDeleted(db, at.section, caller, c.url.searchParams.get("after"));
    if (listing instanceof Refusal) return listing;
    // Where each was: the folders above it, deleted or not.
    const trails = await trailsOf(db, at.section, [...listing.folders.map((f) => f.parent), ...listing.files.map((f) => f.folder)]);
    const names = await namesFor(db, [
      ...listing.folders.flatMap((f) => [f.by_id, f.deleted_by ?? ""]),
      ...listing.files.flatMap((f) => [f.by_id, f.created_by, f.deleted_by ?? ""]),
    ]);
    const deletedBy = (id: string | null): Record<string, string> => (id === null ? {} : named(names, "deletedByName", id));
    return json({
      dir: at.section.name,
      folders: listing.folders.map((f) => ({ ...folderAnswer(f, pathIn(at.section, trails.get(f.parent) ?? [], f.name), names), ...deletedBy(f.deleted_by) })),
      files: listing.files.map((f) => ({ ...fileAnswer(f, pathIn(at.section, trails.get(f.folder) ?? [], f.name), names, caller), ...deletedBy(f.deleted_by) })),
      ...(listing.next === undefined ? {} : { next: listing.next }),
    });
  }
  const { trail, rest } = await walk(db, at.section, at.names);
  if (rest.length > 0) return notThere(at.section, at.names);
  const [folder, base] = [trail.at(-1)?.id ?? "", pathIn(at.section, trail, "")];
  const after = c.url.searchParams.get("after");

  if (c.url.searchParams.get("deep") === "1") {
    const offset = cursorOf(c.url);
    const [folders, page] = await Promise.all([offset === 0 ? foldersBeneath(db, at.section, folder) : null, filesBeneath(db, at.section, folder, offset)]);
    const names = await namesFor(db, [...(folders ?? []).map((f) => f.by_id), ...page.files.flatMap((f) => [f.by_id, f.created_by])]);
    // The shares beneath ride the first page, by path, as its folders do.
    const under = new Map([[folder, ""], ...(folders ?? []).map((f): [string, string] => [f.id, `${f.path}/`])]);
    const shares = folders ? (await sharesIn(db, at.section, caller, null)).filter((s) => under.has(s.folder)) : null;
    return json({
      dir: base.slice(0, -1),
      ...(folders ? { folders: folders.map((f) => folderAnswer(f, `${base}${f.path}`, names)) } : {}),
      files: page.files.map((f) => fileAnswer(f, `${base}${f.under}${f.name}`, names, caller)),
      ...(shares ? { shares: shares.map((s) => shareAnswer(s, `${base}${under.get(s.folder)}${s.name}`)) } : {}),
      ...(page.next === undefined ? {} : { next: page.next }),
    });
  }

  const listing = await listFolder(db, at.section, caller, folder, after);
  if (listing instanceof Refusal) return listing;
  const names = await namesFor(db, [...(listing.folders ?? []).map((f) => f.by_id), ...listing.files.flatMap((f) => [f.by_id, f.created_by])]);
  const shares = listing.folders ? await sharesIn(db, at.section, caller, folder) : null;
  return json({
    dir: base.slice(0, -1),
    ...(listing.folders ? { folders: listing.folders.map((f) => folderAnswer(f, `${base}${f.name}`, names)) } : {}),
    files: listing.files.map((f) => fileAnswer(f, `${base}${f.name}`, names, caller)),
    ...(shares ? { shares: shares.map((s) => shareAnswer(s, `${base}${s.name}`)) } : {}),
    ...(listing.next === undefined ? {} : { next: listing.next }),
  });
}

/** Where an agent's search of the Drive looks: `dir` "" every section
 *  with a Drive it opens, `Shared with me` what is shared with its person,
 *  else the folder `dir` names (`deep`: and everything beneath it). Null
 *  for a path that is no folder of the Drive. */
async function scopeOf(c: Call, dir: string, deep: boolean): Promise<{ scope: DriveScope; at: Typed | null; base: string } | Refusal | null> {
  if (dir === "" || same(dir, SHARED_FOLDER)) {
    const shared = (await c.places.driveShared()).map((s) => s.share.id);
    const drives = dir === "" ? await c.places.drives() : [];
    if (drives === null) return new Refusal(503, "this domain's database is not answering — try again in a moment");
    return { scope: { roots: [...drives.map((d) => d.space), ...shared], member: "" }, at: null, base: dir };
  }
  const at = await typed(c, dir);
  if (at instanceof Refusal) return at.status === 404 ? null : at;
  const db = await dbOf(c.env);
  const { trail, rest } = await walk(db, at.section, at.names);
  if (rest.length > 0) return null;
  return { scope: { space: at.section.space, folder: trail.at(-1)?.id ?? "", deep }, at, base: pathIn(at.section, trail, "").replace(/\/$/, "") };
}

export const noDriveFolder = (dir: string): Refusal => new Refusal(404, `${dir} is no folder of the Drive. See what is with doklin drive ls.`);

/** Whether `dir` is somewhere in the Drive an agent can look. */
export async function driveFolder(c: Call, dir: string): Promise<boolean> {
  const at = await scopeOf(c, dir, true);
  return at !== null && !(at instanceof Refusal);
}

/** The files a search found, as an agent is answered them: each at its
 *  path, the section it is in named as the agent names it, with the names
 *  of who made it and who changed it last. */
async function foundAnswers(c: Call, db: D1Database, found: readonly DriveFoundFile[], near: DriveSection | null): Promise<Record<string, unknown>[]> {
  const caller = callerOf(c);
  const sections = new Map<string, DriveSection | null>(near ? [[near.space, near]] : []);
  for (const f of found) if (!sections.has(f.row.space_id)) sections.set(f.row.space_id, await sectionOf(c, f.row.space_id));
  const names = await namesFor(db, found.flatMap((f) => [f.row.by_id, f.row.created_by]));
  return found.flatMap((f) => {
    const section = sections.get(f.row.space_id);
    if (!section) return [];
    return [
      {
        ...fileAnswer(f.row, pathIn(section, f.trail, f.row.name), names, caller),
        ...(f.inName ? { inName: true } : {}),
        ...(f.line !== null ? { line: f.line } : {}),
      },
    ];
  });
}

/** `ls` with `where`, `kind`, `type` or `sort`: the files of `dir` the
 *  Drive's search finds, `DRIVE_PAGE_ROWS` a page; with `sort` alone the
 *  folders too, on the first page. */
async function filteredLs(c: Call, dir: string): Promise<Response | Refusal> {
  const q = c.url.searchParams;
  const deep = q.get("deep") === "1";
  const asked = await askFor(c.env, c.auth, q, "where", callerOf(c).tags);
  if (asked instanceof Refusal) return asked;
  const after = cursorOf(c.url);
  const ask = { ...asked, limit: DRIVE_PAGE_ROWS, after };
  const at = await scopeOf(c, dir, deep);
  if (at instanceof Refusal) return at;
  if (at === null) return noDriveFolder(dir);
  const db = await dbOf(c.env);
  const page = await searchDrive(db, at.scope, ask, "");
  const files = await foundAnswers(c, db, page.found, at.at?.section ?? null);
  // With `sort` alone it is a listing, in an order: its folders too.
  const sortOnly = !asksSomething(ask);
  let folders: Record<string, unknown>[] | null = null;
  if (sortOnly && after === 0 && at.at && "space" in at.scope) {
    const section = at.at.section;
    const folder = at.scope.folder;
    const rows = deep
      ? (await foldersBeneath(db, section, folder)).map((f) => ({ row: f as FolderRow, path: `${at.base}/${f.path}` }))
      : ((await listFolder(db, section, callerOf(c), folder, null)) as { folders?: FolderRow[] }).folders?.map((f) => ({ row: f, path: `${at.base}/${f.name}` })) ?? [];
    const names = await namesFor(db, rows.map((r) => r.row.by_id));
    folders = rows.map((r) => folderAnswer(r.row, r.path, names));
  }
  return json({
    dir: at.base,
    where: ask.filters.map(saidFilter),
    ...(folders ? { folders } : {}),
    files,
    ...(page.more > 0 ? { next: after + page.found.length } : {}),
  });
}

/**
 * The Drive's part of the documents' `GET search` (agentDocs.ts): what the
 * Drive's search finds in `dir` and beneath it, as an agent is answered
 * it, and how many more there are. A `dir` that is no folder of the Drive
 * finds nothing.
 */
export async function searchForAgent(c: Call, dir: string, ask: DriveAsk): Promise<{ drive: Record<string, unknown>[]; driveMore: number } | Refusal> {
  tagLists.set(c, await readTagList(c.env));
  const at = await scopeOf(c, dir, true);
  if (at instanceof Refusal) return at;
  if (at === null) return { drive: [], driveMore: 0 };
  const db = await dbOf(c.env);
  const page = await searchDrive(db, at.scope, ask, "");
  return { drive: await foundAnswers(c, db, page.found, at.at?.section ?? null), driveMore: page.more };
}

/* ---------- Tags and a description (driveTags.ts) ---------- */

async function postTag(c: Call): Promise<Response | Refusal> {
  const body = await readJsonObject(c.request);
  if (!body) return badBody();
  const raw = body.set;
  const asked = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? Object.entries(raw as Record<string, unknown>) : [];
  if (asked.length === 0 || asked.some(([, v]) => v !== null && typeof v !== "string")) {
    return new Refusal(400, "set is {<tag>: value} — a value from the list, or null to remove the tag");
  }
  const at = await typed(c, body.path);
  if (at instanceof Refusal) return at;
  const db = await dbOf(c.env);
  const caller = callerOf(c);
  const found = await findFile(db, at, caller);
  if (found instanceof Refusal) return found;
  const dry = body.dryRun === true;
  const set = asked.map(([name, value]) => ({ name, value: value as string | null }));
  const done = await setTags(c.env, db, at.section, caller, found.file.id, set, { today: body.today, me: meOf(c), dry });
  if (done instanceof Refusal) return done;
  if (done.toldIds.length > 0) await pushAfter(c, { actor: caller.id, ids: done.toldIds });
  const names = done.told.length > 0 ? await namesFor(db, done.told) : new Map<string, string>();
  return json({
    path: pathIn(at.section, found.trail, found.file.name),
    tags: toFile(done.file, caller).tags,
    set: done.set,
    removed: done.removed,
    ...(done.told.length > 0 ? { told: done.told.map((id) => names.get(id) ?? SOMEBODY) } : {}),
    ...(dry ? { dryRun: true } : {}),
  });
}

async function postDescribe(c: Call): Promise<Response | Refusal> {
  const body = await readJsonObject(c.request);
  if (!body) return badBody();
  if (typeof body.description !== "string") return new Refusal(400, 'Say what the file is: {path, description}, "" to clear it.');
  const at = await typed(c, body.path);
  if (at instanceof Refusal) return at;
  const db = await dbOf(c.env);
  const caller = callerOf(c);
  const found = await findFile(db, at, caller);
  if (found instanceof Refusal) return found;
  const dry = body.dryRun === true;
  const done = await describeFile(db, at.section, caller, found.file.id, body.description, dry);
  if (done instanceof Refusal) return done;
  return json({ path: pathIn(at.section, found.trail, found.file.name), description: done.description, ...(dry ? { dryRun: true } : {}) });
}

async function getInfo(c: Call): Promise<Response | Refusal> {
  const at = await typed(c, c.url.searchParams.get("path"));
  if (at instanceof Refusal) return at;
  const db = await dbOf(c.env);
  const caller = callerOf(c);
  const found = await findFile(db, at, caller);
  if (found instanceof Refusal) return found;
  const after = c.url.searchParams.get("after");
  if (after !== null && countOf(after) === null) return new Refusal(400, "after is the next of the page before.");
  // `v` pins the link to a version the file has.
  const pinned = c.url.searchParams.get("v");
  const pin = pinned === null ? null : countOf(pinned);
  if (pinned !== null && (pin === null || !(await versionOf(db, at.section, found.file.id, pin)))) {
    return new Refusal(404, `${pathIn(at.section, found.trail, found.file.name)} has no version ${pinned}. Its newest is version ${found.file.n}.`);
  }
  const sections = await c.places.all();
  const used = sections === null ? null : await usedInOf(c.env, sections, found.file.id, found.file.space_id);
  const link = await copyLink(c, found.file, pin);
  const { versions, next } = await listVersions(db, at.section, found.file, after === null ? null : countOf(after), INFO_VERSIONS);
  const links = await listLinks(db, at.section, found.file.id);
  const names = await namesFor(db, [found.file.by_id, found.file.created_by, ...versions.map((v) => v.by), ...links.map((l) => l.by)]);
  const small = thumbOf(found.file.ext, found.file.size, found.file).small;
  return json({
    file: fileAnswer(found.file, pathIn(at.section, found.trail, found.file.name), names, caller),
    versions: versions.map((v) => ({ ...v, ...named(names, "byName", v.by) })),
    ...(next === undefined ? {} : { next }),
    usedIn: used ? agentUsedIn(used) : [],
    ...(used?.more ? { usedInMore: true } : {}),
    links: links.map((l) => ({ ...l, ...named(names, "byName", l.by) })),
    ...(link === null ? {} : { link }),
    // What the file looks like, for an agent that reads pictures.
    ...(small === undefined ? {} : { thumbnail: `data:image/webp;base64,${small}` }),
  });
}

async function getBytes(c: Call): Promise<Response | Refusal> {
  const at = await typed(c, c.url.searchParams.get("path"));
  if (at instanceof Refusal) return at;
  const db = await dbOf(c.env);
  const found = await findFile(db, at, callerOf(c));
  if (found instanceof Refusal) return found;
  const asked = c.url.searchParams.get("v");
  const path = pathIn(at.section, found.trail, found.file.name);
  const n = asked === null ? found.file.n : countOf(asked);
  const version = n === null ? null : await versionOf(db, at.section, found.file.id, n);
  if (!version) return new Refusal(404, `${path} has no version ${asked}. Its newest is version ${found.file.n}.`);
  return serveBytes(c.env, c.request, found.file, version, asked !== null, {
    // A header value that survives the wire: names are not always ASCII.
    "x-doklin-path": encodeURIComponent(path),
    "x-doklin-file": found.file.id,
    "x-doklin-size": String(version.size),
    "x-doklin-name": encodeURIComponent(found.file.name),
  });
}

/* ---------- Uploading ---------- */

/** A commit's answer as an agent reads it: the file with its path and names,
 *  and the sentence for bytes that were there already. */
async function committed(c: Call, db: D1Database, section: DriveSection, caller: DriveCaller, body: DriveCommitted): Promise<Record<string, unknown>> {
  // Where the file is now: a commit asked again answers what it stored.
  const row = await fileById(db, section, caller, body.file.id);
  // The documents that show the new version at once: by the index as it is.
  const sections = await c.places.all();
  const used = sections === null ? null : await usedInOf(c.env, sections, body.file.id, body.file.space, { catchUp: false });
  return {
    ...body,
    usedIn: used ? agentUsedIn(used) : body.usedIn,
    file: row ? await oneFile(db, section, row, caller) : body.file,
    ...(body.unchanged && row ? { message: await unchangedSentence(db, section, row) } : {}),
  };
}

async function postUploads(c: Call): Promise<Response | Refusal> {
  const body = await readJsonObject(c.request);
  if (!body) return badBody();
  const at = await typed(c, body.path);
  if (at instanceof Refusal) return at;
  if (at.names.length === 0 && at.section.file === undefined) return isSection(at.section, `Name the file to put in it: ${at.section.name}/…`);
  if (at.names.length > 0 && at.section.file !== undefined) return notThere(at.section, at.names);
  const size = sizeOf(body.size);
  if (size instanceof Refusal) return size;
  const asked = askedOf(body, true);
  if (asked instanceof Refusal) return asked;
  const db = await dbOf(c.env);
  const caller = callerOf(c);
  const { trail, rest } = await walk(db, at.section, at.names.slice(0, -1));
  if (rest.length > 0) {
    return new Refusal(404, `There is no folder ${pathIn(at.section, trail, rest[0])}. Make it with doklin drive mkdir.`);
  }
  // A shared file's path is its one file: an upload there is a new version of it.
  const claim = at.section.file !== undefined ? { file: at.section.file } : { folder: trail.at(-1)?.id ?? "", name: at.names[at.names.length - 1] };
  const unchanged = async (file: FileRow): Promise<Response> =>
    json({ unchanged: true, file: await oneFile(db, at.section, file, caller), message: await unchangedSentence(db, at.section, file) });

  if (body.dryRun === true) {
    const would = await wouldUpload(c.env, db, at.section, caller, claim, size, asked);
    if (would instanceof Refusal) return would;
    return "unchanged" in would ? unchanged(would.unchanged) : json({ dryRun: true, ...would });
  }
  const started = await startUpload(c.env, db, at.section, caller, claim, size, asked);
  if (started instanceof Refusal) return started;
  return "upload" in started ? json(started, 201) : unchanged(started.unchanged);
}

/** An agent's own upload, by its id: in the section it made it in, while it
 *  can still open that. */
async function upload(c: Call, rest: readonly string[]): Promise<Response | Refusal> {
  const [, id, sub, n] = rest;
  const method = c.request.method;
  const caller = callerOf(c);
  const dropping = method === "DELETE" && rest.length === 2;
  const gone = (): Response | Refusal =>
    dropping ? new Response(null, { status: 204 }) : new Refusal(404, "That upload is gone. Start it again.", { code: "upload_gone" });
  if (!DRIVE_VERSION_ID_RE.test(id)) return gone();
  const db = await dbOf(c.env);
  const space = await uploadSpace(db, caller, id);
  const section = space === null ? null : await sectionOf(c, space);
  if (!section) return gone();
  if (rest.length === 2) {
    if (method === "DELETE") {
      await dropUpload(c.env, db, section, caller, id);
      return new Response(null, { status: 204 });
    }
    const read = await readUpload(db, section, caller, id);
    return read instanceof Refusal ? read : json({ upload: read });
  }
  if (sub === "parts") {
    const part = await putPart(c.env, db, section, caller, id, countOf(n) ?? 0, c.request);
    return part instanceof Refusal ? part : json(part);
  }
  const body = await readJsonObject(c.request);
  if (!body) return badBody();
  const asked = askedOf(body, true);
  if (asked instanceof Refusal) return asked;
  const done = await commitUpload(c, db, section, caller, id, null, asked);
  return done instanceof Refusal ? done : json(await committed(c, db, section, caller, done.body), done.status);
}

/* ---------- Changing ---------- */

async function postFolder(c: Call): Promise<Response | Refusal> {
  const body = await readJsonObject(c.request);
  if (!body) return badBody();
  const at = await typed(c, body.path);
  if (at instanceof Refusal) return at;
  if (at.section.file !== undefined) return new Refusal(400, ONE_FILE);
  if (at.names.length === 0) return new Refusal(409, `${at.section.name} is a section: it is there already.`, { code: "exists" });
  const db = await dbOf(c.env);
  const caller = callerOf(c);
  const { trail, rest } = await walk(db, at.section, at.names);
  const again = sentAgain(c.request);
  if (rest.length === 0) {
    // All of it is there. Sent again, the last folder is the one this
    // caller made a moment ago.
    const last = await folderByName(db, at.section, trail.at(-2)?.id ?? "", at.names[at.names.length - 1]);
    if (again && last && last.by_id === caller.id && last.at >= Date.now() - AGAIN_MS) {
      return json({ folder: folderAnswer(last, pathIn(at.section, trail.slice(0, -1), last.name), await namesFor(db, [last.by_id])) }, 201);
    }
    return takenRefusal(db, at.section, trail.at(-2)?.id ?? "", at.names[at.names.length - 1], trail.at(-2)?.name ?? at.section.name);
  }
  if (body.dryRun === true) {
    const parent = trail.at(-1)?.id ?? "";
    if (await heldByAnother(db, at.section, parent, rest[0], "")) {
      return takenRefusal(db, at.section, parent, rest[0], trail.at(-1)?.name ?? at.section.name);
    }
    return json({ dryRun: true, path: pathIn(at.section, trail, rest.join("/")) });
  }
  const folders: FolderRow[] = [];
  for (const name of rest) {
    const folder = await makeFolder(db, at.section, caller, trail.at(-1)?.id ?? "", name, again);
    if (folder instanceof Refusal) return folder;
    folders.push(folder);
    trail.push({ id: folder.id, name: folder.name });
  }
  const made = folders[folders.length - 1];
  return json({ folder: folderAnswer(made, pathIn(at.section, trail.slice(0, -1), made.name), await namesFor(db, [made.by_id])) }, 201);
}

async function postMove(c: Call): Promise<Response | Refusal> {
  const body = await readJsonObject(c.request);
  if (!body) return badBody();
  const dry = body.dryRun === true;
  const from = await typed(c, body.from);
  if (from instanceof Refusal) return from;
  if (from.names.length === 0) return from.section.shared ? sharedRefusal(from.section.name) : isSection(from.section, "It is not moved or renamed.");
  const to = await typed(c, body.to);
  if (to instanceof Refusal) return to;
  if (to.section.file !== undefined) return new Refusal(400, ONE_FILE);
  const db = await dbOf(c.env);
  const caller = callerOf(c);

  // Where it goes: into a folder (`to` ends in a slash, or is a section's
  // own), or to a name in one.
  const into = (typeof body.to === "string" && body.to.endsWith("/")) || to.names.length === 0;
  const dest = await walk(db, to.section, into ? to.names : to.names.slice(0, -1));
  if (dest.rest.length > 0) return new Refusal(404, `There is no folder ${pathIn(to.section, dest.trail, dest.rest[0])}. Make it with doklin drive mkdir.`);
  const parent = dest.trail.at(-1)?.id ?? "";
  const name = into ? from.names[from.names.length - 1] : to.names[to.names.length - 1];

  // To another section: who sees it there, as the apps' question says.
  const seen = from.section.space === to.section.space ? {} : { nowSeenBy: await seenBy(c, db, to) };

  const found = await find(db, from, caller);
  if (found instanceof Refusal) {
    // Sent again: nothing at `from`, and what is at `to` this caller placed
    // there a moment ago.
    if (!dry && sentAgain(c.request)) {
      const file = await fileByName(db, to.section, caller, parent, name);
      const there = file ?? (await folderByName(db, to.section, parent, name));
      if (there && there.placed_by === caller.id && there.placed_at >= Date.now() - AGAIN_MS) {
        return json({
          kind: file ? "file" : "folder",
          from: pathIn(from.section, [], from.names.join("/")),
          to: pathIn(to.section, dest.trail, there.name),
          ...seen,
        });
      }
    }
    return found;
  }

  const was = pathIn(from.section, found.trail, found.kind === "file" ? found.file.name : found.folder.name);
  if (found.kind === "file") {
    const placed = await moveFile(db, from.section, to.section, caller, found.file.id, { name, folder: parent }, dry);
    if (placed instanceof Refusal) return placed;
    // A rename's first round of the words of the links around it; a move changes no link.
    const renamed = placed.name !== found.file.name;
    const links = renamed
      ? await wordsAfterRename(relinker(c), await c.places.all(), found.file.id, placed.space_id, found.file.name, placed.name, dry)
      : null;
    return json({
      kind: "file",
      from: was,
      to: pathIn(to.section, dest.trail, placed.name),
      ...seen,
      // The file's id goes with its links, for `POST links` to go on with.
      ...(links ? { id: found.file.id, links } : {}),
      ...(dry ? { dryRun: true } : {}),
    });
  }
  const id = found.folder.id;
  // A folder never goes onto another: that would be a merge.
  const onto = into ? null : await folderByName(db, to.section, parent, name);
  if (onto && onto.id !== id) {
    return new Refusal(409, `${pathIn(to.section, dest.trail, onto.name)} is a folder already. To move into it, end the path with a slash.`, {
      code: "exists",
    });
  }
  const placed = await moveFolder(db, from.section, to.section, caller, id, { name, parent }, dry);
  if (placed instanceof Refusal) return placed;
  return json({ kind: "folder", from: was, to: pathIn(to.section, dest.trail, placed.name), ...seen, ...(dry ? { dryRun: true } : {}) });
}

/** Who sees what is in a section: everyone for Library, a private library's
 *  people by name, for a My files its person, and for a Drive share its
 *  people and those of the section it sits in. */
async function seenBy(c: Call, db: D1Database, at: Typed): Promise<"everyone" | string[]> {
  if (at.section.space === "") return "everyone";
  const share = at.section.shared ? await openSpace(c.env, c.places.auth, at.section.space) : null;
  const ids =
    share && share !== "none"
      ? [...new Set([...share.members, ...share.above])]
      : at.place?.kind === "team"
        ? (at.place.people ?? [])
        : [c.auth.memberId];
  const names = await namesFor(db, ids);
  return ids.flatMap((id) => names.get(id) ?? []).sort((a, b) => a.localeCompare(b));
}

/* ---------- Deleting and restoring ---------- */

async function deleteItem(c: Call): Promise<Response | Refusal> {
  const at = await typed(c, c.url.searchParams.get("path"));
  if (at instanceof Refusal) return at;
  if (at.section.shared && (at.names.length === 0 || at.section.file !== undefined)) return sharedRefusal(at.section.name);
  if (at.names.length === 0) return isSection(at.section, "It is not removed.");
  const dry = c.url.searchParams.get("dry") === "1";
  const db = await dbOf(c.env);
  const caller = callerOf(c);
  const again = !dry && sentAgain(c.request);
  const path = (trail: readonly Crumb[], name: string): string => pathIn(at.section, trail, name);
  const found = await find(db, at, caller);
  if (found instanceof Refusal) {
    // Sent again: nothing at the path, and this caller deleted what had it a moment ago.
    const gone = again ? await findDeleted(db, at.section, caller, at.names) : null;
    if (gone?.kind === "file") {
      const file = await deleteFile(db, at.section, caller, gone.file.id, true);
      if (!(file instanceof Refusal)) return json({ kind: "file", path: pathIn(at.section, [], at.names.join("/")) });
    }
    if (gone?.kind === "folder") {
      const folder = await deleteFolder(db, at.section, caller, gone.folder.id, true);
      if (!(folder instanceof Refusal)) return json({ kind: "folder", path: pathIn(at.section, [], at.names.join("/")), files: folder.files });
    }
    return found;
  }
  if (found.kind === "file") {
    // The documents whose links now say it was deleted: by the index as it is.
    const sections = await c.places.all();
    const used = sections === null ? null : await usedInOf(c.env, sections, found.file.id, found.file.space_id, { catchUp: false });
    const usedIn = used && used.usedIn.length > 0 ? { usedIn: agentUsedIn(used) } : {};
    if (dry) return json({ kind: "file", path: path(found.trail, found.file.name), ...usedIn, dryRun: true });
    const gone = await deleteFile(db, at.section, caller, found.file.id, again);
    return gone instanceof Refusal ? gone : json({ kind: "file", path: path(found.trail, gone.name), ...usedIn });
  }
  if (dry) {
    if (await holdsShare(db, at.section, found.folder.id)) return holdsShared(found.folder.name);
    return json({ kind: "folder", path: path(found.trail, found.folder.name), files: await filesWithin(db, at.section, found.folder.id), dryRun: true });
  }
  const gone = await deleteFolder(db, at.section, caller, found.folder.id, again);
  return gone instanceof Refusal ? gone : json({ kind: "folder", path: path(found.trail, gone.folder.name), files: gone.files });
}

/** What an id names that the agent can open: a file's is the workspace's,
 *  a folder's is looked for in each of its sections. */
async function byId(c: Call, db: D1Database, id: string): Promise<DriveSection | null> {
  if (DRIVE_FILE_ID_RE.test(id)) {
    const space = await db.prepare("SELECT space_id FROM drive_files WHERE id = ?1").bind(id).first<string>("space_id");
    return space === null ? null : sectionOf(c, space);
  }
  if (!DRIVE_FOLDER_ID_RE.test(id)) return null;
  // A folder's id is its section's: each the agent reaches is asked, the
  // shared folders sitting in one among them, a few at most.
  const queue: DriveSection[] = [
    ...((await c.places.drives()) ?? []).map(driveOf),
    ...(await c.places.driveShared()).map((s) => shareDrive(s.share, `${SHARED_FOLDER}/${s.shown}`)),
  ];
  for (let i = 0; i < queue.length && i < BY_ID_SECTIONS; i += 1) {
    const at = queue[i];
    if (await folderById(db, at, id)) return at.name === "" ? sectionOf(c, at.space) : at;
    for (const share of await sharesIn(db, at, callerOf(c), null)) {
      if (share.kind === "folder") queue.push({ space: share.id, name: "", shared: true });
    }
  }
  return null;
}

/** How many sections a restore by a folder's id looks in. */
const BY_ID_SECTIONS = 16;

async function postRestore(c: Call): Promise<Response | Refusal> {
  const body = await readJsonObject(c.request);
  if (!body) return badBody();
  const dry = body.dryRun === true;
  const db = await dbOf(c.env);
  const caller = callerOf(c);
  let section: DriveSection;
  let id: string;
  if (typeof body.id === "string") {
    const where = await byId(c, db, body.id);
    if (!where) return new Refusal(404, `Nothing in the Drive has the id ${body.id}. doklin drive ls --deleted <section> lists what can be restored.`);
    [section, id] = [where, body.id];
  } else {
    const at = await typed(c, body.path);
    if (at instanceof Refusal) return at;
    if (at.names.length === 0) return isSection(at.section, `Name what to restore: ${at.section.name}/…`);
    const gone = await findDeleted(db, at.section, caller, at.names);
    if (!gone) {
      // What is there and not deleted is answered as it is.
      const found = await find(db, at, caller);
      if (!(found instanceof Refusal)) {
        return json({ kind: found.kind, path: pathIn(at.section, found.trail, found.kind === "file" ? found.file.name : found.folder.name) });
      }
      const name = at.section.name.includes(" ") ? `"${at.section.name}"` : at.section.name;
      return new Refusal(404, `${[at.section.name, ...at.names].join("/")} is not in Recently deleted. See what is with doklin drive ls --deleted ${name}.`);
    }
    [section, id] = [at.section, gone.kind === "file" ? gone.file.id : gone.folder.id];
  }
  const back = await restoreById(db, section, caller, id, dry);
  if (back instanceof Refusal) return back;
  return json({
    kind: back.kind,
    path: pathIn(section, back.trail, back.kind === "file" ? back.file.name : back.folder.name),
    ...(back.renamedFrom === undefined ? {} : { renamedFrom: back.renamedFrom }),
    ...(back.rest ? { rest: back.rest } : {}),
    ...(dry ? { dryRun: true } : {}),
  });
}

/* ---------- Links for other tools ---------- */

async function postLink(c: Call): Promise<Response | Refusal> {
  const body = await readJsonObject(c.request);
  if (!body) return badBody();
  const at = await typed(c, body.path);
  if (at instanceof Refusal) return at;
  const db = await dbOf(c.env);
  const caller = callerOf(c);
  const found = await findFile(db, at, caller);
  if (found instanceof Refusal) return found;
  const path = pathIn(at.section, found.trail, found.file.name);
  if (body.version !== undefined && (countOf(body.version) === null || !(await versionOf(db, at.section, found.file.id, countOf(body.version) ?? 0)))) {
    return new Refusal(404, `${path} has no version ${String(body.version)}. Its newest is version ${found.file.n}.`);
  }
  // An agent makes download links only: a `view` link is an app's own player's.
  const dry = body.dryRun === true;
  const link = await makeLink(
    db,
    at.section,
    caller,
    c.url.origin,
    found.file.id,
    { kind: "download", version: body.version === undefined ? undefined : countOf(body.version), hours: body.hours },
    !dry && sentAgain(c.request),
    Date.now(),
    dry,
  );
  if (link instanceof Refusal) return link;
  if (dry) return json({ dryRun: true, link: { version: link.version, until: link.until, path } });
  return json({ link: { ...link, path, ...named(await namesFor(db, [link.by]), "byName", link.by) } }, 201);
}

async function deleteLink(c: Call): Promise<Response | Refusal> {
  const at = await typed(c, c.url.searchParams.get("path"));
  if (at instanceof Refusal) return at;
  const id = c.url.searchParams.get("id") ?? "";
  const dry = c.url.searchParams.get("dry") === "1";
  const db = await dbOf(c.env);
  const found = await findFile(db, at, callerOf(c));
  if (found instanceof Refusal) return found;
  const path = pathIn(at.section, found.trail, found.file.name);
  if (!DRIVE_LINK_ID_RE.test(id) || !(await revokeLink(db, at.section, id, found.file.id, dry))) {
    return new Refusal(404, `${path} has no download link ${id} that still works. doklin drive info lists the ones it has.`);
  }
  return json({ removed: id, path, ...(dry ? { dryRun: true } : {}) });
}

async function postCurrent(c: Call): Promise<Response | Refusal> {
  const body = await readJsonObject(c.request);
  if (!body) return badBody();
  const at = await typed(c, body.path);
  if (at instanceof Refusal) return at;
  const version = countOf(body.version);
  const ifRev = countOf(body.ifRev);
  if (version === null || ifRev === null) {
    return new Refusal(400, "Say which version to make current, and ifRev, the number of the version that is current now.");
  }
  const db = await dbOf(c.env);
  const caller = callerOf(c);
  const found = await findFile(db, at, caller);
  if (found instanceof Refusal) return found;
  const path = pathIn(at.section, found.trail, found.file.name);
  if (!(await versionOf(db, at.section, found.file.id, version))) {
    return new Refusal(404, `${path} has no version ${version}. Its newest is version ${found.file.n}.`);
  }
  const dry = body.dryRun === true;
  const made = await makeCurrent(db, at.section, caller, found.file.id, version, ifRev, !dry && sentAgain(c.request), Date.now(), dry);
  if (made instanceof Refusal) {
    const told = made.extra.current as DriveCurrent | undefined;
    if (made.extra.code !== "moved_on" || !told) return made;
    const when = sayTime(told.at, Date.now());
    return new Refusal(
      409,
      `${path} moved on: ${told.byName} uploaded version ${told.version} ${when.today ? "" : `on ${when.day} `}at ${when.clock}. Look at it (doklin drive versions), then revert with --if-rev ${told.version}.`,
      made.extra,
    );
  }
  return json({ file: await oneFile(db, at.section, made, caller, found.trail), ...(dry ? { dryRun: true } : {}) });
}

/* ---------- Comments (driveComments.ts) ---------- */

/** A thread's id as an agent may write it: with a `#` in front. */
const threadOf = (raw: unknown): unknown => (typeof raw === "string" ? raw.trim().replace(/^#/, "") : raw);

const noThread = (path: string, thread: unknown): Refusal =>
  new Refusal(404, `${path} has no thread ${String(thread)}. See its threads with doklin drive comments.`);

async function getComments(c: Call): Promise<Response | Refusal> {
  const at = await typed(c, c.url.searchParams.get("path"));
  if (at instanceof Refusal) return at;
  const db = await dbOf(c.env);
  const caller = callerOf(c);
  const found = await findFile(db, at, caller);
  if (found instanceof Refusal) return found;
  const read = await listThreads(db, at.section, caller, found.file.id);
  if (read instanceof Refusal) return read;
  const names = await namesFor(db, peopleOf(read.threads));
  return json({
    path: pathIn(at.section, found.trail, found.file.name),
    threads: read.threads.map((t) => ({
      ...t,
      ...(t.resolved ? { resolved: { ...t.resolved, ...named(names, "byName", t.resolved.by) } } : {}),
      comments: t.comments.map((cm) => ({ ...cm, ...named(names, "byName", cm.by) })),
    })),
  });
}

async function postComment(c: Call): Promise<Response | Refusal> {
  const body = await readJsonObject(c.request);
  if (!body) return badBody();
  const at = await typed(c, body.path);
  if (at instanceof Refusal) return at;
  const db = await dbOf(c.env);
  const caller = callerOf(c);
  const found = await findFile(db, at, caller);
  if (found instanceof Refusal) return found;
  const path = pathIn(at.section, found.trail, found.file.name);
  const dry = body.dryRun === true;
  const thread = threadOf(body.thread);
  // An agent mentions by name alone: it never picks from a list.
  const written = await writeComment(c.env, db, at.section, caller, found.file.id, { body: body.body, thread, people: [] }, { again: !dry && sentAgain(c.request), dry });
  if (written instanceof Refusal) return written.status === 404 && thread !== undefined ? noThread(path, thread) : written;
  if ("dry" in written) return json({ dryRun: true, path, ...written.answer });
  if (written.told) await pushAfter(c, written.told);
  return json({ ...written.answer, path }, 201);
}

async function postResolve(c: Call): Promise<Response | Refusal> {
  const body = await readJsonObject(c.request);
  if (!body) return badBody();
  if (typeof body.resolved !== "boolean") return new Refusal(400, "Say resolved: true to mark the thread done, or false to open it again.");
  const at = await typed(c, body.path);
  if (at instanceof Refusal) return at;
  const db = await dbOf(c.env);
  const caller = callerOf(c);
  const found = await findFile(db, at, caller);
  if (found instanceof Refusal) return found;
  const path = pathIn(at.section, found.trail, found.file.name);
  const thread = threadOf(body.thread);
  if (typeof thread !== "string") return new Refusal(400, `Say which thread of ${path}: its id, as doklin drive comments shows it.`);
  const dry = body.dryRun === true;
  const done = await resolveThread(db, at.section, caller, thread, body.resolved, { dry, onFile: found.file.id });
  if (done instanceof Refusal) return done.status === 404 ? noThread(path, thread) : done;
  return json({ thread: done.thread, path, ...(dry ? { dryRun: true } : {}) });
}

/* ---------- The routes ---------- */

type Handler = (c: Call, rest: readonly string[]) => Promise<Response | Refusal>;

/** Route → method → the scope it needs and what answers it. */
const ROUTES: Record<string, Partial<Record<string, [Scope, Handler]>>> = {
  ls: { GET: ["read", getLs] },
  info: { GET: ["read", getInfo] },
  get: { GET: ["read", getBytes] },
  // Making one needs `read`: it hands bytes outside, and an agent that reads
  // could do the same. Revoking one is a change.
  link: { POST: ["read", postLink], DELETE: ["edit", deleteLink] },
  folder: { POST: ["edit", postFolder] },
  move: { POST: ["edit", postMove] },
  item: { DELETE: ["edit", deleteItem] },
  restore: { POST: ["edit", postRestore] },
  current: { POST: ["edit", postCurrent] },
  // Tagging and describing a file is no edit of it, but a change all the same.
  tag: { POST: ["edit", postTag] },
  describe: { POST: ["edit", postDescribe] },
  // Reading comments needs `read`; writing and resolving them, `comment`.
  comments: { GET: ["read", getComments], POST: ["comment", postComment] },
};

/** `comments/resolve`. */
const RESOLVE: Partial<Record<string, [Scope, Handler]>> = { POST: ["comment", postResolve] };

/** An upload's routes, by what follows `uploads`. */
function uploadRoute(rest: readonly string[]): Partial<Record<string, [Scope, Handler]>> | undefined {
  if (rest.length === 1) return { POST: ["edit", postUploads] };
  if (rest.length === 2) return { GET: ["edit", upload], DELETE: ["edit", upload] };
  if (rest.length === 4 && rest[2] === "parts") return { PUT: ["edit", upload] };
  if (rest.length === 3 && rest[2] === "commit") return { POST: ["edit", upload] };
  return undefined;
}

/**
 * What answers a request under /api/agent/drive/, and the scope it needs:
 * `rest` is the path after `drive`. 404 for no such route, 405 for a method
 * it does not take.
 */
export function driveRoute(method: string, rest: readonly string[]): [Scope, (c: Call) => Promise<Response>] | 404 | 405 {
  const methods =
    rest[0] === "uploads"
      ? uploadRoute(rest)
      : rest.length === 2 && rest[0] === "comments" && rest[1] === "resolve"
        ? RESOLVE
        : rest.length === 1
          ? ROUTES[rest[0]]
          : undefined;
  if (!methods) return 404;
  const found = methods[method];
  if (!found) return 405;
  const [scope, handler] = found;
  return [
    scope,
    async (c) => {
      // The list a file's tags are shown by, for whatever may answer a file.
      if (rest[0] !== "get" && !(rest[0] === "uploads" && rest[2] === "parts")) tagLists.set(c, await readTagList(c.env));
      const answer = await handler(c, rest);
      return answer instanceof Refusal ? refuse(answer) : answer;
    },
  ];
}
