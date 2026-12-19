// The Drive's routes for a person's device and a browser's sign-in: the
// store for files that are not documents, beside the file lists and never in
// them. `D` is `/api/drive` for Library's Drive, which everyone here can
// open, and `/api/spaces/<id>/drive` for a private library's, a My files' or
// a Drive share's (driveShares.ts), behind the documents' gate (api.ts). A
// shared file's holds its one file and nothing else. An agent's bearer never reaches these;
// its own routes are agentDrive.ts. A browser is answered on every one of
// them (`ALSO`, web.ts), so no GET here changes anything: *seen* is a POST
// of its own.
//
//   GET    D/folders                 {folders}: every live folder of the section
//   POST   D/folders                 {parent, name} → 201 {folder}; 409 {code: "exists"}
//   PATCH  D/folders/<id>            {name?, parent?} → {folder}: rename, or move inside the section
//   DELETE D/folders/<id>            {deleted: {folders, files}}: it and everything in it
//   POST   D/folders/<id>/restore    {folder, restored: {folders, files}, rest?}
//   POST   D/folders/<id>/move       {to: {space, folder}} → {folder}: to another section
//   GET    D/list?folder=<id>[&after=]   {folder: {id, name, trail}, folders, files, shares, next?}:
//                                    what is directly in it ("" the top), files by name, a page at
//                                    a time; the folders and the Drive shares sitting there
//                                    (driveShares.ts) on the first page. A deleted folder's: what
//                                    its delete took
//   GET    D/deleted[?after=]        {folders, files, trails, shares?, next?}: Recently deleted, newest
//                                    first; the Drive shares deleted there on the first page
//   GET    D/files/<id>              {file, trail, usedIn, usedInMore?, links}: usedIn = the documents
//                                    the caller can open that link to it (driveUsedIn.ts)
//   PATCH  D/files/<id>              {name?, folder?, description?} → {file, links?}: rename, or move
//                                    inside the section; links = the first round of a rename's links
//                                    (driveUsedIn.ts); description its new one (driveTags.ts)
//   POST   D/files/<id>/tags         {set: [{name, value | null, person?}], today?} → {file, told?}: its
//                                    tags set or removed, whom it newly put in a person tag told (driveTags.ts)
//   DELETE D/files/<id>              {file}, in Recently deleted
//   POST   D/files/<id>/restore      {file, rest?}
//   POST   D/files/<id>/move         {to: {space, folder}} → {file}: to another section
//   GET    D/files/<id>/versions[?after=]   {versions, next?}: newest first
//   GET    D/files/<id>/bytes[?v=<n>]       the bytes, with ranges (driveBytes.ts)
//   POST   D/files/<id>/current      {version, ifRev} → {file}: an older version made the newest
//   POST   D/files/<id>/links        {kind: "download" | "view", version?, hours?} → 201 {link},
//                                    with its address, told this once (driveLinks.ts)
//   DELETE D/links/<id>              204: revoked
//   GET    D/files/<id>/comments     {threads}: its comment threads, oldest first (driveComments.ts)
//   POST   D/files/<id>/comments     {body, thread?, people?: [{name, id}]} → 201 {thread, comment, version,
//                                    mentions?, newMentions?, notMentions?}
//   POST   D/comments/<thread>       {resolved: boolean} → {thread}
//   DELETE D/comments/<thread>       {removed: <thread>}: the thread, every comment of it
//   POST   D/links/words             {file, from, to, after?} → {rewritten, left, next?, skipped?}: the
//                                    next round of a rename's links (driveUsedIn.ts)
//   POST   D/seen                    {file, version} → 204: the caller opened that version
//   POST   D/uploads                 {file} | {folder, name, id?}, size, sha256?, ifRev?, keepBoth?,
//                                    restore? → 201 {upload} | 200 {unchanged: true, file}
//   GET    D/uploads/<id>            {upload}: `received` is what a resume skips
//   PUT    D/uploads/<id>/parts/<n>  bytes, Content-Length → {n, received}
//   POST   D/uploads/<id>/commit     {sha256, file? | folder?, name?, ifRev?, keepBoth?, restore?} →
//                                    201 | 200 {file, version, created, …}
//   DELETE D/uploads/<id>            204: dropped, its parts with it
//
// A section the caller cannot open, a file that is not there and an id that
// never was are one `404 {"error":"not found"}`. Every refusal to replace a
// file is a 409 with a `code`, a sentence and the version that is current
// (driveUploads.ts).

import type { Auth } from "./auth";
import { sentAgain } from "./changes";
import { Refusal } from "./commit";
import { serveBytes } from "./driveBytes";
import { deleteFile, deleteFolder, listDeleted, restoreFile, restoreFolder, trailsOf } from "./driveDeleted";
import {
  fileById,
  listFolder,
  listFolders,
  listVersions,
  makeCurrent,
  makeFolder,
  markSeen,
  nameOf,
  notFound,
  placeFile,
  placeFolder,
  toFile,
  toFolder,
  versionOf,
  whereIs,
  type DriveCaller,
  type DriveSection,
} from "./driveFiles";
import { DRIVE_LINK_ID_RE, listLinks, makeLink, revokeLink } from "./driveLinks";
import { listThreads, pickedOf, removeThread, resolveThread, writeComment } from "./driveComments";
import { moveFile, moveFolder } from "./driveMoves";
import { describeFile, descriptionOf, setOf, setTags } from "./driveTags";
import { driveWords, personSections, usedInOf, wordsAfterRename } from "./driveUsedIn";
import { sharesIn } from "./driveShares";
import { servePreview } from "./driveThumbs";
import { commitUpload, dropUpload, putPart, readUpload, startUpload, type Asked, type Claim } from "./driveUploads";
import type { Env } from "./env";
import type { Relinker } from "./linkRewrite";
import { json, readJsonObject } from "./http";
import { DRIVE_FILE_ID_RE, DRIVE_FOLDER_ID_RE, DRIVE_VERSION_ID_RE } from "./layout";
import { HASH_RE } from "./members";
import { pushAfter } from "./push";
import { readTagList } from "./tagList";
import { dbOf } from "./workspace";

/** A person, as who has the words of links written: their own device's
 *  hold on a note does not leave it alone. */
const relinkerOf = (auth: Auth): Relinker => ({ by: auth.memberId, member: auth.memberId, device: auth.deviceId });

export const refuse = (r: Refusal): Response => json({ error: r.error, ...r.extra }, r.status);
const methodNotAllowed = (): Response => json({ error: "method not allowed" }, 405);
const badBody = (): Refusal => new Refusal(400, "invalid json body");

/** A whole number from 1 up, as a body or a query says one; null when it is not. */
export function countOf(raw: unknown): number | null {
  const n = typeof raw === "string" && /^\d{1,15}$/.test(raw) ? Number(raw) : raw;
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 1 ? n : null;
}

/** A folder as a request names one: its id, or "" for the section's top. */
function folderOf(raw: unknown): string | Refusal {
  if (raw === "" || raw === undefined || raw === null) return "";
  if (typeof raw !== "string") return new Refusal(400, 'A folder is named by its id, or "" for the top.');
  return DRIVE_FOLDER_ID_RE.test(raw) ? raw : notFound();
}

/** What an uploader says beside its upload. `agent`: only an agent forces,
 *  and it is never asked the questions `keepBoth` and `restore` answer. */
export function askedOf(body: Record<string, unknown>, agent: boolean): Asked | Refusal {
  let sha256: string | undefined;
  if (body.sha256 !== undefined) {
    if (typeof body.sha256 !== "string" || !HASH_RE.test(body.sha256)) return new Refusal(400, "sha256 is the file's SHA-256, in lower-case hex.");
    sha256 = body.sha256;
  }
  let ifRev: number | undefined;
  if (body.ifRev !== undefined) {
    const n = countOf(body.ifRev);
    if (n === null) return new Refusal(400, "ifRev is the number of the version to replace.");
    ifRev = n;
  }
  return {
    ...(sha256 === undefined ? {} : { sha256 }),
    ...(ifRev === undefined ? {} : { ifRev }),
    force: agent && body.force === true,
    keepBoth: !agent && body.keepBoth === true,
    restore: !agent && body.restore === true,
  };
}

/** An upload's size, as its start says it. */
export function sizeOf(raw: unknown): number | Refusal {
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 ? raw : new Refusal(400, "size is the file's length in bytes.");
}

/** What a body aims an upload at: `{file}`, or `{folder, name}`. Null when
 *  it names neither. */
function claimOf(body: Record<string, unknown>): Claim | Refusal | null {
  if (body.file !== undefined) return typeof body.file === "string" && DRIVE_FILE_ID_RE.test(body.file) ? { file: body.file } : notFound();
  if (body.name === undefined && body.folder === undefined) return null;
  const folder = folderOf(body.folder);
  if (folder instanceof Refusal) return folder;
  const name = nameOf(body.name);
  return name instanceof Refusal ? name : { folder, name };
}

/** Another section's Drive, when the caller can open it: where a move to
 *  another section goes. Null for one they cannot, as for one that is not. */
export type OpenSection = (space: string) => Promise<DriveSection | null>;

/** Where a move to another section goes, as its body says: `{to: {space,
 *  folder}}`, `space` "" for Library and `folder` "" for the top. */
async function destinationOf(body: Record<string, unknown>, open: OpenSection): Promise<{ section: DriveSection; folder: string } | Refusal> {
  const to = body.to;
  if (to === null || typeof to !== "object" || typeof (to as { space?: unknown }).space !== "string") {
    return new Refusal(400, 'Say where it goes: {to: {space, folder}}, space "" for Library and folder "" for the top.');
  }
  const folder = folderOf((to as { folder?: unknown }).folder);
  if (folder instanceof Refusal) return folder;
  const section = await open((to as { space: string }).space);
  return section ? { section, folder } : notFound();
}

export async function handleDrive(
  request: Request,
  env: Env,
  ctx: ExecutionContext | undefined,
  url: URL,
  rest: readonly string[],
  auth: Auth,
  section: DriveSection,
  open: OpenSection,
): Promise<Response> {
  // The tag list a file's tags are shown by: read for whatever may answer a file.
  const bare = (rest[0] === "files" && (rest[2] === "bytes" || rest[2] === "preview")) || (rest[0] === "uploads" && rest[2] === "parts") || rest[0] === "seen";
  const tags = bare ? [] : await readTagList(env);
  const answer = await route(request, env, ctx, url, rest, { id: auth.memberId, person: auth.memberId, tags }, section, open, auth);
  return answer instanceof Refusal ? refuse(answer) : answer;
}

async function route(
  request: Request,
  env: Env,
  ctx: ExecutionContext | undefined,
  url: URL,
  rest: readonly string[],
  caller: DriveCaller,
  section: DriveSection,
  open: OpenSection,
  auth: Auth,
): Promise<Response | Refusal> {
  const method = request.method;
  const [what, id, sub, n] = rest;
  const db = await dbOf(env);
  const again = sentAgain(request);

  if (what === "folders" && rest.length === 1) {
    if (method === "GET") return json({ folders: await listFolders(db, section) });
    if (method !== "POST") return methodNotAllowed();
    const body = await readJsonObject(request);
    if (!body) return badBody();
    const parent = folderOf(body.parent);
    if (parent instanceof Refusal) return parent;
    const made = await makeFolder(db, section, caller, parent, body.name, again);
    return made instanceof Refusal ? made : json({ folder: toFolder(made) }, 201);
  }

  if (what === "folders" && rest.length === 3) {
    if (method !== "POST") return methodNotAllowed();
    if (!DRIVE_FOLDER_ID_RE.test(id)) return notFound();
    if (sub === "restore") {
      const back = await restoreFolder(db, section, caller, id);
      if (back instanceof Refusal) return back;
      return json({ folder: toFolder(back.folder), restored: back.restored, ...(back.rest ? { rest: back.rest } : {}) });
    }
    if (sub !== "move") return notFound();
    const body = await readJsonObject(request);
    if (!body) return badBody();
    const to = await destinationOf(body, open);
    if (to instanceof Refusal) return to;
    const moved = await moveFolder(db, section, to.section, caller, id, { parent: to.folder });
    return moved instanceof Refusal ? moved : json({ folder: toFolder(moved) });
  }

  if (what === "folders" && rest.length === 2) {
    if (!DRIVE_FOLDER_ID_RE.test(id)) return notFound();
    if (method === "DELETE") {
      const gone = await deleteFolder(db, section, caller, id, again);
      return gone instanceof Refusal ? gone : json({ deleted: { folders: gone.folders, files: gone.files } });
    }
    if (method !== "PATCH") return methodNotAllowed();
    const body = await readJsonObject(request);
    if (!body) return badBody();
    const parent = body.parent === undefined ? undefined : folderOf(body.parent);
    if (parent instanceof Refusal) return parent;
    const placed = await placeFolder(db, section, caller, id, { name: body.name, parent });
    return placed instanceof Refusal ? placed : json({ folder: toFolder(placed) });
  }

  if (what === "list" && rest.length === 1) {
    if (method !== "GET") return methodNotAllowed();
    const folder = folderOf(url.searchParams.get("folder"));
    if (folder instanceof Refusal) return folder;
    const listing = await listFolder(db, section, caller, folder, url.searchParams.get("after"));
    if (listing instanceof Refusal) return listing;
    // The Drive shares sitting in it ride the first page, as its folders do.
    const shares = listing.folders ? (await sharesIn(db, section, caller, folder)).map(({ folder: _, ...share }) => share) : null;
    return json({
      folder: listing.folder,
      ...(listing.folders ? { folders: listing.folders.map(toFolder) } : {}),
      files: listing.files.map((f) => toFile(f, caller)),
      ...(shares ? { shares } : {}),
      ...(listing.next === undefined ? {} : { next: listing.next }),
    });
  }

  if (what === "deleted" && rest.length === 1) {
    if (method !== "GET") return methodNotAllowed();
    const after = url.searchParams.get("after");
    const listing = await listDeleted(db, section, caller, after);
    if (listing instanceof Refusal) return listing;
    // The Drive shares deleted from here, which no other list names: restored whole.
    const shares = after === null ? await sharesIn(db, section, caller, null, true) : [];
    // Where each was: the folders above it, deleted or not, by the folder it sat in.
    const where = [...listing.folders.map((f) => f.parent), ...listing.files.map((f) => f.folder), ...shares.map((s) => s.folder)];
    const trails = await trailsOf(db, section, where);
    return json({
      folders: listing.folders.map(toFolder),
      files: listing.files.map((f) => toFile(f, caller)),
      trails: Object.fromEntries(where.map((id) => [id, trails.get(id) ?? []])),
      ...(shares.length > 0 ? { shares } : {}),
      ...(listing.next === undefined ? {} : { next: listing.next }),
    });
  }

  if (what === "links" && id === "words" && rest.length === 2) {
    if (method !== "POST") return methodNotAllowed();
    const body = await readJsonObject(request);
    if (!body) return badBody();
    const { file, from, to, after } = body;
    if (typeof file !== "string" || typeof from !== "string" || typeof to !== "string" || (after !== undefined && typeof after !== "string")) {
      return new Refusal(400, "Say which file was renamed, as the rename answered it: {file, from, to, after?}.");
    }
    if (!DRIVE_FILE_ID_RE.test(file) || !(await fileById(db, section, caller, file))) return notFound();
    const sections = await personSections(env, auth);
    if (sections === null) return new Refusal(503, "this needs the domain's database, which isn't answering — try again in a moment");
    const round = await driveWords(relinkerOf(auth), sections, file, section.space, from, to, { after });
    return round instanceof Refusal ? round : json(round);
  }

  if (what === "comments" && rest.length === 2) {
    if (method === "DELETE") {
      const gone = await removeThread(db, section, caller, id);
      return gone instanceof Refusal ? gone : json(gone);
    }
    if (method !== "POST") return methodNotAllowed();
    const body = await readJsonObject(request);
    if (!body) return badBody();
    if (typeof body.resolved !== "boolean") return new Refusal(400, "Say {resolved: true} to mark the thread done, or {resolved: false} to open it again.");
    const done = await resolveThread(db, section, caller, id, body.resolved);
    return done instanceof Refusal ? done : json({ thread: done.thread });
  }

  if (what === "links" && rest.length === 2) {
    if (method !== "DELETE") return methodNotAllowed();
    if (!DRIVE_LINK_ID_RE.test(id)) return notFound();
    return (await revokeLink(db, section, id)) ? new Response(null, { status: 204 }) : notFound();
  }

  if (what === "files" && rest.length >= 2 && rest.length <= 3) {
    if (!DRIVE_FILE_ID_RE.test(id)) return notFound();

    if (sub === undefined) {
      if (method === "DELETE") {
        const gone = await deleteFile(db, section, caller, id, again);
        return gone instanceof Refusal ? gone : json({ file: toFile(gone, caller) });
      }
      if (method === "PATCH") {
        const body = await readJsonObject(request);
        if (!body) return badBody();
        const folder = body.folder === undefined ? undefined : folderOf(body.folder);
        if (folder instanceof Refusal) return folder;
        // A description alone, or with a rename: said wrong, nothing is changed.
        const described = body.description === undefined ? undefined : descriptionOf(body.description);
        if (described instanceof Refusal) return described;
        if (described !== undefined && body.name === undefined && folder === undefined) {
          const done = await describeFile(db, section, caller, id, described);
          return done instanceof Refusal ? done : json({ file: toFile(done, caller) });
        }
        const before = body.name === undefined ? null : await fileById(db, section, caller, id);
        let placed = await placeFile(db, section, caller, id, { name: body.name, folder });
        if (placed instanceof Refusal) return placed;
        if (described !== undefined) {
          const done = await describeFile(db, section, caller, id, described);
          if (done instanceof Refusal) return done;
          placed = done;
        }
        // A rename's first round of the words of the links around it.
        if (!before || before.name === placed.name) return json({ file: toFile(placed, caller) });
        const links = await wordsAfterRename(relinkerOf(auth), await personSections(env, auth), id, section.space, before.name, placed.name);
        return json({ file: toFile(placed, caller), links });
      }
      if (method !== "GET") return methodNotAllowed();
      const file = await fileById(db, section, caller, id);
      if (!file) return notFound();
      const at = await whereIs(db, section, file.folder);
      const sections = await personSections(env, auth);
      const used = sections === null ? null : await usedInOf(env, sections, id, section.space);
      return json({
        file: toFile(file, caller),
        trail: at?.trail ?? [],
        usedIn: (used?.usedIn ?? []).map(({ space, file, path }) => ({ space, file, path })),
        ...(used?.more ? { usedInMore: true } : {}),
        links: await listLinks(db, section, id),
      });
    }

    if (sub === "tags") {
      if (method !== "POST") return methodNotAllowed();
      const body = await readJsonObject(request);
      if (!body) return badBody();
      const set = setOf(body.set);
      if (set instanceof Refusal) return set;
      const done = await setTags(env, db, section, caller, id, set, { today: body.today, me: auth.memberId });
      if (done instanceof Refusal) return done;
      if (done.toldIds.length > 0) await pushAfter({ env, ctx }, { actor: caller.id, ids: done.toldIds });
      return json({ file: toFile(done.file, caller), ...(done.told.length > 0 ? { told: done.told } : {}) });
    }

    if (sub === "restore") {
      if (method !== "POST") return methodNotAllowed();
      const back = await restoreFile(db, section, caller, id);
      return back instanceof Refusal ? back : json({ file: toFile(back.file, caller), ...(back.rest ? { rest: back.rest } : {}) });
    }

    if (sub === "move") {
      if (method !== "POST") return methodNotAllowed();
      const body = await readJsonObject(request);
      if (!body) return badBody();
      const to = await destinationOf(body, open);
      if (to instanceof Refusal) return to;
      const moved = await moveFile(db, section, to.section, caller, id, { folder: to.folder });
      return moved instanceof Refusal ? moved : json({ file: toFile(moved, caller) });
    }

    if (sub === "comments") {
      if (method === "GET") {
        const read = await listThreads(db, section, caller, id);
        return read instanceof Refusal ? read : json({ threads: read.threads });
      }
      if (method !== "POST") return methodNotAllowed();
      const body = await readJsonObject(request);
      if (!body) return badBody();
      const written = await writeComment(env, db, section, caller, id, { body: body.body, thread: body.thread, people: pickedOf(body.people) }, { again });
      if (written instanceof Refusal) return written;
      if ("dry" in written) return json(written.answer);
      if (written.told) await pushAfter({ env, ctx }, written.told);
      return json(written.answer, 201);
    }

    if (sub === "links") {
      if (method !== "POST") return methodNotAllowed();
      const body = await readJsonObject(request);
      if (!body) return badBody();
      const link = await makeLink(db, section, caller, url.origin, id, { kind: body.kind, version: body.version, hours: body.hours }, again);
      return link instanceof Refusal ? link : json({ link }, 201);
    }

    if (sub === "versions") {
      if (method !== "GET") return methodNotAllowed();
      const after = url.searchParams.get("after");
      if (after !== null && countOf(after) === null) return new Refusal(400, "after is the last version number of the page before.");
      const file = await fileById(db, section, caller, id);
      if (!file) return notFound();
      return json(await listVersions(db, section, file, after === null ? null : countOf(after)));
    }

    if (sub === "bytes") {
      if (method !== "GET") return methodNotAllowed();
      const asked = url.searchParams.get("v");
      if (asked !== null && countOf(asked) === null) return notFound();
      const file = await fileById(db, section, caller, id);
      if (!file) return notFound();
      const version = await versionOf(db, section, id, countOf(asked) ?? file.n);
      return version ? serveBytes(env, request, file, version, asked !== null) : notFound();
    }

    if (sub === "preview") {
      if (method !== "GET") return methodNotAllowed();
      const asked = url.searchParams.get("v");
      if (asked !== null && countOf(asked) === null) return notFound();
      const file = await fileById(db, section, caller, id);
      if (!file) return notFound();
      const version = await versionOf(db, section, id, countOf(asked) ?? file.n);
      return version ? servePreview(env, file, version, asked !== null) : notFound();
    }

    if (sub === "current") {
      if (method !== "POST") return methodNotAllowed();
      const body = await readJsonObject(request);
      if (!body) return badBody();
      const version = countOf(body.version);
      const ifRev = countOf(body.ifRev);
      if (version === null || ifRev === null) {
        return new Refusal(400, "Say which version to make current, and ifRev, the number of the version that is current now.");
      }
      const made = await makeCurrent(db, section, caller, id, version, ifRev, again);
      return made instanceof Refusal ? made : json({ file: toFile(made, caller) });
    }
    return notFound();
  }

  if (what === "seen" && rest.length === 1) {
    if (method !== "POST") return methodNotAllowed();
    const body = await readJsonObject(request);
    if (!body) return badBody();
    const version = countOf(body.version);
    if (typeof body.file !== "string" || !DRIVE_FILE_ID_RE.test(body.file) || version === null) return notFound();
    return (await markSeen(db, section, caller.id, body.file, version)) ?? new Response(null, { status: 204 });
  }

  if (what === "uploads") {
    if (rest.length === 1) {
      if (method !== "POST") return methodNotAllowed();
      const body = await readJsonObject(request);
      if (!body) return badBody();
      const claim = claimOf(body);
      if (claim instanceof Refusal) return claim;
      if (claim === null) return new Refusal(400, "Say what the upload is: {file}, a new version of that file, or {folder, name}.");
      const size = sizeOf(body.size);
      if (size instanceof Refusal) return size;
      const asked = askedOf(body, false);
      if (asked instanceof Refusal) return asked;
      // The id an earlier start of the same upload was answered (*Files in
      // notes*): a note links to it already.
      if (body.id !== undefined && ("file" in claim || typeof body.id !== "string" || !DRIVE_FILE_ID_RE.test(body.id))) {
        return new Refusal(400, "id is the file id an earlier start of this upload was answered, for a new file.");
      }
      const started = await startUpload(env, db, section, caller, claim, size, asked, Date.now(), body.id as string | undefined);
      if (started instanceof Refusal) return started;
      return "upload" in started ? json(started, 201) : json({ unchanged: true, file: toFile(started.unchanged, caller) });
    }
    // An upload nobody made and an id that never was are one answer.
    if (!DRIVE_VERSION_ID_RE.test(id)) {
      return method === "DELETE" && rest.length === 2
        ? new Response(null, { status: 204 })
        : new Refusal(404, "That upload is gone. Start it again.", { code: "upload_gone" });
    }

    if (rest.length === 2) {
      if (method === "DELETE") {
        await dropUpload(env, db, section, caller, id);
        return new Response(null, { status: 204 });
      }
      if (method !== "GET") return methodNotAllowed();
      const upload = await readUpload(db, section, caller, id);
      return upload instanceof Refusal ? upload : json({ upload });
    }

    if (rest.length === 4 && sub === "parts") {
      if (method !== "PUT") return methodNotAllowed();
      const part = await putPart(env, db, section, caller, id, countOf(n) ?? 0, request);
      return part instanceof Refusal ? part : json(part);
    }

    if (rest.length === 3 && sub === "commit") {
      if (method !== "POST") return methodNotAllowed();
      const body = await readJsonObject(request);
      if (!body) return badBody();
      const claim = claimOf(body);
      if (claim instanceof Refusal) return claim;
      const asked = askedOf(body, false);
      if (asked instanceof Refusal) return asked;
      const done = await commitUpload({ env, ctx }, db, section, caller, id, claim, asked);
      return done instanceof Refusal ? done : json(done.body, done.status);
    }
  }

  return notFound();
}
