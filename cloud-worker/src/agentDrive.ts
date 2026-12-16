// The Drive for agents: the operations of drive.ts by path, under
// /api/agent/drive/. A path is literal and starts with its section, by the
// documents' rule (agentPlace.ts): `Library/Brand/logo.svg`, `My files/…`, a
// private library by its name. A section's own name is its Drive's top. An
// agent reaches what its person reaches; a workspace agent Library and the
// private libraries it is on.
//
//   read:
//   GET  ls?dir=[&deep=1][&deleted=1][&after=]   {dir, folders, files, next?}: what is directly in
//                                    a folder, or with `deep` everything beneath it, by path; dir ""
//                                    is {dir, sections}; `deleted` a section's Recently deleted
//   GET  info?path=                  {file, versions (newest 20), usedIn, links}
//   GET  get?path=[&v=<n>]           the bytes + x-doklin-path, -file, -version, -sha256, -size, -name
//   POST link                        {path, version?, hours?} → 201 {link}, with its address: a
//                                    download link
//   edit:
//   POST uploads                     {path, size, sha256?, ifRev?, force?, dryRun?} → 201 {upload} |
//                                    200 {unchanged: true, file, message} | {dryRun: true, path,
//                                    created, version}
//   GET|DELETE uploads/<id> · PUT uploads/<id>/parts/<n> · POST uploads/<id>/commit {sha256, ifRev?, force?}
//   POST folder                      {path, dryRun?} → 201 {folder}: every folder of the path that is missing
//   POST move                        {from, to, dryRun?} → {kind: "file"|"folder", from, to,
//                                    nowSeenBy?}; `to` ending in `/`, or a section's own folder, =
//                                    into; nowSeenBy when it went to another section
//   DELETE item?path=[&dry=1]        {kind, path, files?}: a file, or a folder and all in it
//   POST restore                     {path} | {id}, dryRun? → {kind, path, renamedFrom?, rest?}
//   POST current                     {path, version, ifRev} → {file}
//   DELETE link?path=&id=[&dry=1]    {removed: id, path}: a download link revoked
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
import { deleteFile, deleteFolder, filesWithin, findDeleted, listDeleted, restoreById, trailsOf } from "./driveDeleted";
import {
  fileById,
  fileByName,
  filesBeneath,
  folderById,
  folderByName,
  foldersBeneath,
  listFolder,
  listVersions,
  makeCurrent,
  makeFolder,
  nameOf,
  namesFor,
  notFound,
  takenRefusal,
  toFile,
  toFolder,
  versionOf,
  whereIs,
  type Crumb,
  type DriveCaller,
  type DriveSection,
  type FileRow,
  type FolderRow,
} from "./driveFiles";
import { DRIVE_LINK_ID_RE, listLinks, makeLink, revokeLink } from "./driveLinks";
import { moveFile, moveFolder } from "./driveMoves";
import { commitUpload, dropUpload, pathIn, putPart, readUpload, startUpload, unchangedSentence, uploadSpace, wouldUpload } from "./driveUploads";
import { json, readJsonObject } from "./http";
import { DRIVE_FILE_ID_RE, DRIVE_FOLDER_ID_RE, DRIVE_VERSION_ID_RE, LIBRARY_FOLDER } from "./layout";
import type { DriveCommitted } from "./wire";
import { dbOf } from "./workspace";

const badBody = (): Refusal => new Refusal(400, "invalid json body");

/** How many versions `info` lists. */
const INFO_VERSIONS = 20;

const callerOf = (c: Call): DriveCaller => ({ id: c.who.id, person: null });

/** A path as an agent typed it: its section's Drive, the names after it,
 *  and the section itself, which says who sees what is there. */
type Typed = { section: DriveSection; names: string[]; place: Section };

/** A section's Drive, as an agent names its paths: under the folder the
 *  section is at. */
const driveOf = (place: Section): DriveSection => ({ space: place.space, name: place.mount });

/** The section a path starts with, and what follows. */
async function typed(c: Call, raw: unknown): Promise<Typed | Refusal> {
  const path = typeof raw === "string" ? raw.replace(/^\/+|\/+$/g, "") : "";
  if (path === "") return new Refusal(400, `Name a file or a folder of the Drive, starting with its section: ${LIBRARY_FOLDER}/…`);
  const [top, ...rest] = path.split("/");
  // The documents' rule says which section a first name is, and what to say of one that is none.
  const place = await c.places.driveAt(top);
  if (place instanceof Refusal) return place;
  if (place === "none") return notFound();
  const names: string[] = [];
  for (const seg of rest) {
    const name = nameOf(seg);
    if (name instanceof Refusal) return name;
    names.push(name);
  }
  return { section: driveOf(place), names, place };
}

/** The Drive of a section the agent can open, by the section's id: for what
 *  is named by an id, which says nothing of where it is. */
async function sectionOf(c: Call, space: string): Promise<DriveSection | null> {
  const place = (await c.places.drives())?.find((s) => s.space === space);
  return place ? driveOf(place) : null;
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
  new Refusal(404, `${[section.name, ...names].join("/")} is not there. See what is with doklin drive ls.`);

/** What is at a path beneath a section's top: a file or a folder, and the
 *  folders it is in. */
type Found = { kind: "file"; file: FileRow; trail: Crumb[] } | { kind: "folder"; folder: FolderRow; trail: Crumb[] };

const isSection = (section: DriveSection, then: string): Refusal => new Refusal(400, `${section.name} is a section. ${then}`);

async function find(db: D1Database, at: Typed, caller: DriveCaller): Promise<Found | Refusal> {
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

/** One file as an agent is answered it, where it is now. */
async function oneFile(db: D1Database, section: DriveSection, file: FileRow, caller: DriveCaller, trail?: readonly Crumb[]): Promise<Record<string, unknown>> {
  const folders = trail ?? (await whereIs(db, section, file.folder))?.trail ?? [];
  return fileAnswer(file, pathIn(section, folders, file.name), await namesFor(db, [file.by_id, file.created_by]), caller);
}

/* ---------- Reading ---------- */

async function getLs(c: Call): Promise<Response | Refusal> {
  const dir = (c.url.searchParams.get("dir") ?? "").replace(/^\/+|\/+$/g, "");
  // The workspace itself: the sections that have a Drive, as the documents' tree names them.
  if (dir === "") {
    const sections = await c.places.sections(false);
    return json({ dir, sections: (sections ?? []).filter((s) => s.kind !== "shared").map(({ path, kind }) => ({ path, kind })) });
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
    return json({
      dir: base.slice(0, -1),
      ...(folders ? { folders: folders.map((f) => folderAnswer(f, `${base}${f.path}`, names)) } : {}),
      files: page.files.map((f) => fileAnswer(f, `${base}${f.under}${f.name}`, names, caller)),
      ...(page.next === undefined ? {} : { next: page.next }),
    });
  }

  const listing = await listFolder(db, at.section, caller, folder, after);
  if (listing instanceof Refusal) return listing;
  const names = await namesFor(db, [...(listing.folders ?? []).map((f) => f.by_id), ...listing.files.flatMap((f) => [f.by_id, f.created_by])]);
  return json({
    dir: base.slice(0, -1),
    ...(listing.folders ? { folders: listing.folders.map((f) => folderAnswer(f, `${base}${f.name}`, names)) } : {}),
    files: listing.files.map((f) => fileAnswer(f, `${base}${f.name}`, names, caller)),
    ...(listing.next === undefined ? {} : { next: listing.next }),
  });
}

async function getInfo(c: Call): Promise<Response | Refusal> {
  const at = await typed(c, c.url.searchParams.get("path"));
  if (at instanceof Refusal) return at;
  const db = await dbOf(c.env);
  const caller = callerOf(c);
  const found = await findFile(db, at, caller);
  if (found instanceof Refusal) return found;
  const { versions } = await listVersions(db, at.section, found.file.id, null, INFO_VERSIONS);
  const names = await namesFor(db, [found.file.by_id, found.file.created_by, ...versions.map((v) => v.by)]);
  return json({
    file: fileAnswer(found.file, pathIn(at.section, found.trail, found.file.name), names, caller),
    versions: versions.map((v) => ({ ...v, ...named(names, "byName", v.by) })),
    usedIn: [],
    links: await listLinks(db, at.section, found.file.id),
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
async function committed(db: D1Database, section: DriveSection, caller: DriveCaller, body: DriveCommitted): Promise<Record<string, unknown>> {
  // Where the file is now: a commit asked again answers what it stored.
  const row = await fileById(db, section, caller, body.file.id);
  return {
    ...body,
    file: row ? await oneFile(db, section, row, caller) : body.file,
    ...(body.unchanged && row ? { message: await unchangedSentence(db, section, row) } : {}),
  };
}

async function postUploads(c: Call): Promise<Response | Refusal> {
  const body = await readJsonObject(c.request);
  if (!body) return badBody();
  const at = await typed(c, body.path);
  if (at instanceof Refusal) return at;
  if (at.names.length === 0) return isSection(at.section, `Name the file to put in it: ${at.section.name}/…`);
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
  const claim = { folder: trail.at(-1)?.id ?? "", name: at.names[at.names.length - 1] };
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
  const done = await commitUpload(c.env, db, section, caller, id, null, asked);
  return done instanceof Refusal ? done : json(await committed(db, section, caller, done.body), done.status);
}

/* ---------- Changing ---------- */

async function postFolder(c: Call): Promise<Response | Refusal> {
  const body = await readJsonObject(c.request);
  if (!body) return badBody();
  const at = await typed(c, body.path);
  if (at instanceof Refusal) return at;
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
    if (await fileByName(db, at.section, caller, parent, rest[0])) {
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
  const to = await typed(c, body.to);
  if (to instanceof Refusal) return to;
  if (from.names.length === 0) return isSection(from.section, "It is not moved or renamed.");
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
    return json({ kind: "file", from: was, to: pathIn(to.section, dest.trail, placed.name), ...seen, ...(dry ? { dryRun: true } : {}) });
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
 *  people by name, and for a My files its person. */
async function seenBy(c: Call, db: D1Database, at: Typed): Promise<"everyone" | string[]> {
  if (at.section.space === "") return "everyone";
  const ids = at.place.kind === "team" ? (at.place.people ?? []) : [c.auth.memberId];
  const names = await namesFor(db, ids);
  return ids.flatMap((id) => names.get(id) ?? []).sort((a, b) => a.localeCompare(b));
}

/* ---------- Deleting and restoring ---------- */

async function deleteItem(c: Call): Promise<Response | Refusal> {
  const at = await typed(c, c.url.searchParams.get("path"));
  if (at instanceof Refusal) return at;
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
    if (dry) return json({ kind: "file", path: path(found.trail, found.file.name), dryRun: true });
    const gone = await deleteFile(db, at.section, caller, found.file.id, again);
    return gone instanceof Refusal ? gone : json({ kind: "file", path: path(found.trail, gone.name) });
  }
  if (dry) return json({ kind: "folder", path: path(found.trail, found.folder.name), files: await filesWithin(db, at.section, found.folder.id), dryRun: true });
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
  for (const place of (await c.places.drives()) ?? []) {
    if (await folderById(db, driveOf(place), id)) return driveOf(place);
  }
  return null;
}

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
  const link = await makeLink(
    db,
    at.section,
    caller,
    c.url.origin,
    found.file.id,
    { kind: "download", version: body.version === undefined ? undefined : countOf(body.version), hours: body.hours },
    sentAgain(c.request),
  );
  return link instanceof Refusal ? link : json({ link: { ...link, path, ...named(await namesFor(db, [link.by]), "byName", link.by) } }, 201);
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
  const made = await makeCurrent(db, at.section, caller, found.file.id, version, ifRev, sentAgain(c.request));
  return made instanceof Refusal ? made : json({ file: await oneFile(db, at.section, made, caller, found.trail) });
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
};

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
  const methods = rest[0] === "uploads" ? uploadRoute(rest) : rest.length === 1 ? ROUTES[rest[0]] : undefined;
  if (!methods) return 404;
  const found = methods[method];
  if (!found) return 405;
  const [scope, handler] = found;
  return [
    scope,
    async (c) => {
      const answer = await handler(c, rest);
      return answer instanceof Refusal ? refuse(answer) : answer;
    },
  ];
}
