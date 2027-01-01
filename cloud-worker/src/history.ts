// A note's versions, as a person's app asks for them — a Mac, an iPhone, a
// browser (noteVersions.ts says what a version is).
//
//   GET /api/history?space=&file=        {space, file, versions}: newest first, what the note
//                                        says now at their head. 404 for a file that is no
//                                        note of a section the caller can open
//   PUT /api/history/name                {space, file, rev, name: string | null} → {named: true}:
//                                        call a version something, or nothing again. 404 when
//                                        it is no longer kept
//
// A section is named by its id, "" Library. A version's text is the stored
// copy its row names, read from the section it was kept in
// (`GET …/blobs/<file>/<hash>`). Putting one back is a change like any other:
// a device writes it to the file it has and syncs it, and the worker does it
// for a browser (`POST /api/web/restore`, webDocs.ts) and for an agent
// (agentVersions.ts).

import type { Auth } from "./auth";
import { Refusal } from "./commit";
import type { Env } from "./env";
import { FileList, readHead } from "./files";
import { json, readJsonObject } from "./http";
import { ID_RE } from "./layout";
import { VERSION_NAME_LEN, nameVersion, noteHistory } from "./noteVersions";
import { listOpenSpaces } from "./spaces";
import { refuse, sectionOf } from "./webCall";
import { dbOf } from "./workspace";
import type { NoteHistory } from "./wire";

/** The note `file` of the section `space`, and its versions in every section
 *  the caller can open. */
export async function historyFor(env: Env, auth: Auth, space: unknown, file: unknown): Promise<NoteHistory | Refusal> {
  if (typeof file !== "string" || !ID_RE.test(file)) return new Refusal(400, "say which file, by its id");
  const where = await sectionOf({ env, auth }, space);
  if (where instanceof Refusal) return where;
  const spaces = await listOpenSpaces(env, auth);
  if (spaces === null) return new Refusal(503, "the domain's database isn't answering — try again in a moment");
  const found = await noteHistory(await dbOf(env), ["", ...spaces.map((s) => s.id)], where.space, file);
  return found ?? new Refusal(404, "that note is gone, or it is no longer shared with you");
}

export async function handleHistory(request: Request, env: Env, url: URL, parts: readonly string[], auth: Auth): Promise<Response> {
  if (parts.length === 2) {
    if (request.method !== "GET") return json({ error: "method not allowed" }, 405);
    const found = await historyFor(env, auth, url.searchParams.get("space"), url.searchParams.get("file"));
    return found instanceof Refusal ? refuse(found) : json(found);
  }
  if (parts.length !== 3 || parts[2] !== "name") return json({ error: "not found" }, 404);
  if (request.method !== "PUT") return json({ error: "method not allowed" }, 405);
  const body = await readJsonObject(request);
  if (!body) return json({ error: "invalid json body" }, 400);
  const { file, rev } = body;
  if (typeof file !== "string" || !ID_RE.test(file) || typeof rev !== "number" || !Number.isSafeInteger(rev) || !(body.name === null || typeof body.name === "string")) {
    return json({ error: "name a version with {space, file, rev, name}: name null for none" }, 400);
  }
  const name = body.name === null ? null : body.name.trim().slice(0, VERSION_NAME_LEN).trim() || null;
  const where = await sectionOf({ env, auth }, body.space);
  if (where instanceof Refusal) return refuse(where);
  const db = await dbOf(env);
  const head = await readHead(db, where.space);
  const row = head && (await new FileList(db, head).row(file));
  const named = await nameVersion(db, where.space, row, file, rev, name, Date.now());
  return named ? json({ named: true }) : json({ error: "that version is no longer kept", code: "no_version" }, 404);
}
