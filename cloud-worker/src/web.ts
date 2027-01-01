// The browser version — what a browser says to the worker.
//
// A browser is a device of its person's that holds no copy of the workspace.
// It reads what a Mac reads — the poll, the file lists, the stored copies —
// and it sends no change set: what it changes, the worker writes for it
// (commit.ts), the way it writes an agent's changes, so a Mac cannot tell
// either from another Mac's.
//
// These routes are a person's. They are not the document API (agentApi.ts)
// with its limits taken off, and nothing here is routed to that: an agent has
// scopes, is told things in sentences written for a model, may try a change
// dry, and may never move a comment thread by writing content; a person has
// the run of what they can see, and a thread is theirs to move or remove.
// What the two share is beneath both — the commit, what a removal or a move
// does to a file list (changes.ts), publishing's rules (publishing.ts), the
// search (search.ts).
//
// A section is named by its id — "" the shared workspace, a space's id
// otherwise — and a path is as that section stores it: the browser holds
// each section's file list and speaks in its terms. No folder name stands for
// a section here, as `My files/` does for an agent.
//
//   POST   /api/web/session            NO CREDENTIAL — {code, deviceId?, deviceName?} → 201
//                                      {tokenId, member} and the cookie that is the sign-in.
//                                      The token itself is in no body: script never holds it.
//                                      401 when the code is unknown or expired. Answered only
//                                      to the app's own script (auth.ts, `ownScript`)
//
//   PUT    /api/web/doc?space=&path=   {md?: {text, ifRev}, meta?: {text, ifRev}, mentions?} →
//                                      {md?, meta?, seq}: a note and its comments in ONE
//                                      write. `ifRev` is the revision that was read, or null for
//                                      a file that must not exist yet. 409 {part, rev} when
//                                      either moved on — and then nothing was written. `md` and
//                                      `meta` are each {fid, …the file's row in the list}.
//                                      `mentions`: the member ids of the people the save newly
//                                      mentions, who are told once it has landed
//                                      (notifications.ts, `tellMentioned`)
//   POST   /api/web/restore            {space, path, version: {space, rev}, ifRev} → {md, meta?,
//                                      view?, seq}: put a version of a note back (noteVersions.ts),
//                                      over the revision that was read, with the comments and links
//                                      its text had, and its view. What the note said is a version
//                                      from then on. 404 {code: "no_version"} when it is no longer
//                                      kept; 409 {part, rev} as a save's
//   DELETE /api/web/doc?space=&path=[&v=md|html]   the document, or one version of two
//   DELETE /api/web/view?space=&path=              a note's custom view (docs/views.md): its
//                                      file goes, the note stays. 404 when it has none
//   DELETE /api/web/folder?space=&path=            everything under a folder
//   POST   /api/web/move               {from: {space, path}, to: {space, path}, kind: "document" |
//                                      "folder", wait?}: to exactly `to`, in the same section or
//                                      another; a folder never onto another in its section (409).
//                                      A folder of more than 16 files goes to another section in
//                                      parts: the answer says `remaining` (files still where they
//                                      were) and the same request is made again until it does not.
//                                      `to.path` "" is the top of another section, for a folder:
//                                      what was in it becomes what is in the section.
//                                      With `wait`, 202 {indexing, pending}: nothing has moved,
//                                      the index of links is being read up first (linkRewrite.ts)
//                                      — asked again, or without `wait` when `pending` stops
//                                      going down.
//                                      The answer's `links` is {rewritten, left, next?, skipped?}:
//                                      the notes whose links to what moved were written where it
//                                      is now, and how many are yet to be looked at. `left` null:
//                                      nobody can say, and `POST links` is asked
//   POST   /api/web/links              the move's body, and `after` (the last `links.next`): go
//                                      on writing the links around a move that was made. Answers
//                                      what `links` is above, asked again while `left` is not 0;
//                                      202 {indexing, pending} while the index catches up
//   POST   /api/web/copy               the same body: the document or the folder again, at `to`,
//                                      every file of it a new one. 16 files at most
//   PUT    /api/web/mount?space=&id=   {dir, was?} → {seq}: where the share `id` sits in
//                                      the section `space` it is in (the list's `mounts`):
//                                      the folder its item is in, "" the top
//   PUT    /api/web/board?space=&path= {text, ifRev} → {file, seq}: the folder `path`
//                                      shown as a board — its `boards.json` (webBoards.ts), over
//                                      the revision that was read, null when there is none yet.
//                                      409 {rev} when it moved on, and nothing was written. `file`
//                                      is {fid, …its row in the list}. `path` "" only in a
//                                      shared folder, whose top is a folder where it sits
//   DELETE /api/web/board?space=&path= → {tombstone, seq}: shown as a folder again — the
//                                      file goes; `tombstone` is {fid, …its gone row in the
//                                      list}
//   GET    /api/web/search?q=&limit=&tag=&after=   every section the person can open
//                                      (search.ts), as many as a request opens: `next` is where
//                                      the next request starts (`after`). 202 {indexing, pending}
//                                      while the mirror catches up. `tag` (repeatable) is
//                                      name:value, or a name for any value; q may then be empty,
//                                      and every such note is listed
//   GET    /api/web/links?space=&path=&after=      {to: [{space, fid}]}: the notes that link to
//                                      the document, in every section the person can open, from
//                                      the `links` index (search.ts); `next` and the 202 are a
//                                      search's
//   PUT    /api/web/pages              {space, path, kind, slug?, title?, desc?} → {slug, url, …}
//   DELETE /api/web/pages?slug=        stop a page, in whichever section of theirs holds it
//   PUT    /api/web/home               {slug: string | null}: the page at `/`, or none
//   GET    /api/web/tags?space=&dir=   {notes: {<fid>: [{name, value}]}}: every note directly in
//                                      the folder, with its pairs for the listed tags, in one
//                                      request. 202 {indexing, pending} while the index catches up
//   PUT    /api/web/tags               {at, tag: {name, values, desc?}} → {tags, seq}: the tag
//                                      that was `at`, or a new one, is now `tag` (webTags.ts)
//   DELETE /api/web/tags?name=         the tag leaves the list → {tags, seq}
//
// A change to documents answers `seq` beside what it did: the number the
// section's list has once the change was made (files.ts). A browser that
// held the number before it, `seq` − 1, holds the list still with this one
// change in it, and asks for nothing; one that held another asks for what
// changed since. (A move between sections is more than one change and
// answers none.)
//
// A page's own people publish and stop it here. An owner's list of every
// page on the domain, and taking one down whoever published it, are the
// routes a Mac's owner uses (`/api/pages`, everyPage.ts), which `ALSO` lets
// a browser reach.
//
// A browser's sign-in is answered here and on the routes `ALSO` lists, and on
// nothing else — and that is a property of the sign-in, not of the cookie: a
// browser's token is refused as a bearer (auth.ts). What is left out is what
// a browser has no use for, so a page that somehow ran script on this domain
// could not reach it either: sending a change set or a stored copy, the version
// store, binding and erasing the domain, its plan.
//
// People, devices, agents and integrations are NOT left out: somebody with no Mac has only
// a browser to add a device or an agent from, and an owner among them only a
// browser to invite from. So a browser makes codes, and a code is a way in
// that outlasts the browser that made it — a device code is a Mac's sign-in
// to whoever redeems it. Signing a browser out therefore ends that browser
// and nothing it started: what it started is a row under Devices or Agents,
// to be signed out there, exactly as with a code a Mac made.
//
// Nor is sharing: sharing a folder or a document, who it is shared with,
// renaming, moving, deleting and restoring it. Each is the route a Mac
// calls, answered to the people who can open the share and to nobody else
// (spaces.ts). What a Mac then does by syncing — the item's files leave the
// section it sits in for the share's own, and that section's list says
// where the share sits — a browser asks for: `/api/web/mount` says where,
// then `/api/web/move` carries the files to the top of the share it just
// made. Stopped halfway, the files not yet carried are still where only the
// people of that section see them.

import { ownScript, sessionCookie, type Auth } from "./auth";
import { sha256Hex } from "./crypto";
import type { Env } from "./env";
import { json, readJsonObject } from "./http";
import { ID_RE, normalizeCode } from "./layout";
import { redeemInvite } from "./members";
import type { WebCall } from "./webCall";
import { deleteBoard, getTags, putBoard } from "./webBoards";
import { deleteDoc, deleteFolder, deleteView, getLinks, getSearch, postCopy, postLinks, postMove, postRestore, putDoc, putMount } from "./webDocs";
import { deletePage, putHome, putPage } from "./webPages";
import { deleteTags, putTags } from "./webTags";

/* ---------- Signing in ---------- */

/**
 * Trade a code for this browser's sign-in. The code is the one a Mac's join
 * takes (`POST /api/auth/join`): an invite, or a code for another device of
 * one's own. The row it makes is a device's like any other, listed and signed
 * out with the rest — and what comes back is the cookie, never the token.
 */
export async function signIn(request: Request, env: Env): Promise<Response> {
  // Only the app's own page signs a browser in: another site, or a form on a
  // public page, could otherwise sign somebody in to an account of its choosing.
  if (!ownScript(request)) return json({ error: "sign in from the workspace's own page, at /app" }, 403);
  const body = await readJsonObject(request);
  if (!body) return json({ error: "invalid json body" }, 400);
  const code = normalizeCode(body.code);
  if (!code) return json({ error: "that is not a Doklin invite code" }, 400);
  const id = typeof body.deviceId === "string" && ID_RE.test(body.deviceId) ? body.deviceId : null;
  const name = typeof body.deviceName === "string" ? body.deviceName : null;

  const redeemed = await redeemInvite(env, await sha256Hex(code), { id, name, browser: true });
  if (redeemed === null) {
    return json({ error: env.DB ? "the domain's database isn't answering — try again in a moment" : "this domain's worker has no database bound to it" }, 503);
  }
  if (redeemed === "unknown" || redeemed === "expired") return json({ error: "that code is not valid" }, 401);
  return json({ tokenId: redeemed.tokenId, member: redeemed.member }, 201, { "set-cookie": sessionCookie(redeemed.token) });
}

/* ---------- What else a browser's sign-in is answered on ---------- */

/** Outside /api/web: the reads a client with no copy of the workspace is
 *  built from, the beat that says where it is, its person's own My files
 *  and what is shared from it or with them, what its person is told
 *  (notifications.ts; not `mentions`, which a browser's save says), an
 *  owner's view of every public page, its own sign-out — and people,
 *  devices, agents and integrations, the worker's update and the account's
 *  usage, which each route gates by role as it does for a Mac (roles.ts).
 *  By method and by the path after `/api/`. */
const ALSO: readonly (readonly [method: string, path: RegExp])[] = [
  ["GET", /^meta$/],
  ["GET", /^poll$/],
  ["POST", /^poll$/],
  ["GET", /^files$/],
  ["GET", /^blobs\/[^/]+\/[^/]+$/],
  ["PUT", /^spaces\/private$/],
  ["GET", /^spaces\/unowned$/],
  ["POST", /^spaces\/[^/]+\/adopt$/],
  ["GET", /^spaces\/[^/]+\/files$/],
  ["GET", /^spaces\/[^/]+\/blobs\/[^/]+\/[^/]+$/],
  ["POST", /^spaces$/],
  ["PATCH", /^spaces\/[^/]+$/],
  ["DELETE", /^spaces\/[^/]+$/],
  ["POST", /^spaces\/[^/]+\/restore$/],
  ["PUT", /^spaces\/[^/]+\/members\/[^/]+$/],
  ["DELETE", /^spaces\/[^/]+\/members\/[^/]+$/],
  ["GET", /^notifications$/],
  ["POST", /^notifications\/read$/],
  ["GET", /^history$/],
  ["PUT", /^history\/name$/],
  ["GET", /^pages$/],
  ["DELETE", /^pages\/[^/]+$/],
  ["DELETE", /^auth\/session$/],

  ["GET", /^auth\/members$/],
  ["PATCH", /^auth\/members\/[^/]+$/],
  ["DELETE", /^auth\/members\/[^/]+$/],
  ["GET", /^auth\/invites$/],
  ["POST", /^auth\/invites$/],
  ["DELETE", /^auth\/invites\/[^/]+$/],

  ["GET", /^auth\/devices$/],
  ["POST", /^auth\/devices\/code$/],
  ["DELETE", /^auth\/devices\/[^/]+$/],

  ["GET", /^auth\/agents$/],
  ["POST", /^auth\/agents$/],
  ["POST", /^auth\/agents\/[^/]+$/],
  ["DELETE", /^auth\/agents\/[^/]+$/],
  ["POST", /^auth\/agents\/[^/]+\/code$/],
  ["DELETE", /^auth\/agents\/[^/]+\/tokens\/[^/]+$/],
  ["GET", /^auth\/agents\/tags$/],
  ["POST", /^auth\/agents\/[^/]+\/(?:tags|logins)$/],
  ["GET", /^auth\/agents\/[^/]+\/webhook(?:\/folder)?$/],
  ["PUT", /^auth\/agents\/[^/]+\/webhook(?:\/folders)?$/],
  ["POST", /^auth\/agents\/[^/]+\/webhook(?:\/test|\/resume)?$/],
  ["DELETE", /^auth\/agents\/[^/]+\/webhook(?:\/folders)?$/],

  ["GET", /^integrations$/],
  ["PATCH", /^integrations\/[^/]+$/],
  ["DELETE", /^integrations\/[^/]+(?:\/[^/]+)?$/],
  ["PUT", /^integrations\/[^/]+\/key$/],
  ["GET", /^integrations\/[^/]+\/webhook$/],
  ["POST", /^integrations\/[^/]+\/(?:catch-up|sign-in|folders)$/],

  ["GET", /^worker$/],
  ["PUT", /^worker\/cloudflare$/],
  ["POST", /^worker\/update(?:\/file|\/stage|\/switch)?$/],

  ["GET", /^usage$/],

  // The Drive (drive.ts), whole, in Library and in every space that has
  // one: a browser shows it as a Mac does. Its GETs change nothing: what a
  // person has seen of a file is a POST of its own. And its limits, the
  // superadmin's to set in the Cloud window's Drive storage.
  ["GET", /^(?:spaces\/[^/]+\/)?drive\/.+$/],
  ["POST", /^(?:spaces\/[^/]+\/)?drive\/.+$/],
  ["PUT", /^(?:spaces\/[^/]+\/)?drive\/.+$/],
  ["PATCH", /^(?:spaces\/[^/]+\/)?drive\/.+$/],
  ["DELETE", /^(?:spaces\/[^/]+\/)?drive\/.+$/],
  ["PUT", /^settings\/drive$/],
];

/** Whether a browser's sign-in is answered on a route outside /api/web. */
export function browserMay(method: string, parts: readonly string[]): boolean {
  const path = parts.slice(1).join("/");
  return ALSO.some(([m, re]) => m === method && re.test(path));
}

/* ---------- The routes ---------- */

type Handler = (c: WebCall) => Promise<Response>;

const ROUTES: Record<string, Partial<Record<string, Handler>>> = {
  doc: { PUT: putDoc, DELETE: deleteDoc },
  view: { DELETE: deleteView },
  folder: { DELETE: deleteFolder },
  move: { POST: postMove },
  copy: { POST: postCopy },
  restore: { POST: postRestore },
  mount: { PUT: putMount },
  board: { PUT: putBoard, DELETE: deleteBoard },
  search: { GET: getSearch },
  links: { GET: getLinks, POST: postLinks },
  pages: { PUT: putPage, DELETE: deletePage },
  home: { PUT: putHome },
  tags: { GET: getTags, PUT: putTags, DELETE: deleteTags },
  // POST is answered above the gate (api.ts); nothing else is asked of it.
  session: {},
};

export async function handleWeb(
  request: Request,
  env: Env,
  url: URL,
  ctx: ExecutionContext | undefined,
  parts: readonly string[],
  auth: Auth,
): Promise<Response> {
  const methods = parts.length === 3 ? ROUTES[parts[2]] : undefined;
  if (!methods) return json({ error: "not found" }, 404);
  const handler = methods[request.method];
  if (!handler) return json({ error: "method not allowed" }, 405);
  return handler({ request, env, url, ctx, auth });
}
