// The document API — everything an agent says to the worker.
// An agent is a bot with no copy of the folder: it works with a
// workspace through these routes and through nothing else. What it may do
// here is what it was allowed, and where is what it can see: for a personal
// agent what its person can — every path starts with `Library/`, their
// `My files/`, a private library's name or `Shared with me/` — and for a
// workspace agent `Library/` and the private libraries it is on
// (agentPlace.ts). A route is answered in the section its path is in. A
// path that starts with none of them is refused.
//
// A route that reads section after section — a deep listing, a search, the
// pages, what links to a document — opens as many as a request can and
// answers `next` when there are more: the caller asks again with `after` set
// to it (`cursorOf`, agentCall.ts).
//
//   POST   /api/agent/login       NO BEARER — {code, host?} → 201 {token, agent: {id, name, kind},
//                                 scopes, workspace, version, limits}; 401 when the code is
//                                 unknown, used or expired. One of the two routes above the
//                                 gate (api.ts).
//   DELETE /api/agent/login       this token revokes itself (204)
//   GET    /api/agent/me          {agent: {id, name, kind}, person: {id, name} | null, scopes,
//                                 sections: [folder], workspace, version, limits}
//
// `kind` is "personal" or "workspace"; a workspace agent's `person` is null.
//
// `limits` (limits.ts) is what the CLI keeps its daily allowance by.
//
//   *      /api/agent/drive/…     the Drive, for files that are not documents: by path too, with
//                                 the same scopes (agentDrive.ts lists its routes)
//
//   read       GET    /api/agent/tree?dir=&deep=1[&where=][&after=]
//              GET    /api/agent/doc?path=&v=[&clean=1][&info=1]
//              GET    /api/agent/view?path=         a note's custom view
//              POST   /api/agent/view?path=&action=inspect|scaffold|validate[&proposed=1]   read-only
//              GET    /api/agent/comments?path=
//              GET    /api/agent/search?q=&dir=&limit=[&where=][&after=]
//              GET    /api/agent/find?workspace=&space=&file=[&v=]   a Drive file (`d-`) too: agentDrive.ts
//              GET    /api/agent/links?path=[&from=1][&to=1][&after=]
//              GET    /api/agent/pages[?after=]
//              GET    /api/agent/tags
//              GET    /api/agent/versions?path=[&rev=][&clean=1]  a note's versions, or what one said
//   edit       PUT    /api/agent/doc?path=&v=[&force=1][&dry=1]      if-rev: <n> | *
//              DELETE /api/agent/doc?path=&v=[&dry=1]
//              PUT    /api/agent/view?path=[&force=1][&dry=1]     if-rev: <n> | *
//              DELETE /api/agent/view?path=[&dry=1]
//              POST   /api/agent/move               {from, to, dryRun?, wait?}: with `wait`, 202 while the
//                                                   index of links is read up first, nothing moved (linkRewrite.ts)
//              POST   /api/agent/links              {from, to, kind, after?}: the links around a move
//                                                   that was made, from where its answer left off
//              POST   /api/agent/versions           {path, to, dryRun?}: put a version back   if-rev: <n>
//              POST   /api/agent/tag                {path, set: {<tag>: value | null}, dryRun?}
//              POST   /api/agent/tags               {name, values, dryRun?}: a tag, or values, added
//   comment    POST   /api/agent/comments           {path, on, body, v?, dryRun?} | {path, thread, body, dryRun?}
//              DELETE /api/agent/comments?path=&thread=[&dry=1]
//   publish    PUT    /api/agent/pages              {path, slug?, title?, desc?, dryRun?}
//              DELETE /api/agent/pages?path= | ?slug=  [&dry=1]
//
// And a person's side of it, beside the people routes. A personal agent is
// its person's: only they add it, change it or log it in. An owner sees
// everybody's and may remove any — the agent, or one machine. A workspace
// agent is nobody's, and an owner's to do all of that to. To anyone else an
// agent they may not see does not exist (404).
//
//   POST   /api/auth/agents                    {name, scopes, codeHash, expiresAt, workspace?} → 201
//                                              {agent}: an agent of the caller's own, or with
//                                              `workspace` a workspace agent — an owner's (403)
//   GET    /api/auth/agents                    {agents, workspaceAgents?} — the caller's personal
//                                              agents, for an owner everyone's, and for an owner
//                                              alone the workspace agents; each with whose
//                                              it is (`memberId`, null for a workspace agent;
//                                              `mine`), its machines and, when the caller may log
//                                              it in, its pending code
//   POST   /api/auth/agents/<id>               {name?, scopes?} — its person only (403); a
//                                              workspace agent, an owner
//   POST   /api/auth/agents/<id>/code          {codeHash, expiresAt} → 201 {code}; replaces a pending
//                                              one — its person only (403); a workspace agent, an
//                                              owner
//   DELETE /api/auth/agents/<id>               the agent and every token it holds (204)
//   DELETE /api/auth/agents/<id>/tokens/<tid>  one machine (204)
//
// The answers are JSON, except a document's content. A refusal is a sentence
// in `error` that says what to do next, because the reader is as likely to be
// a model as a person.

import { inSection, refuse, type AgentCaller, type Call } from "./agentCall";
import { deleteComment, getComments, postComment } from "./agentComments";
import { deleteDoc, deleteView, getDoc, getFind, getSearch, getTree, getView, previewView, postMove, putDoc, putView } from "./agentDocs";
import { getLinks, postLinks } from "./agentLinks";
import { deletePage, getPages, putPage } from "./agentPages";
import { getTags, postTag, postTags } from "./agentTags";
import { Places } from "./agentPlace";
import { getVersions, postVersions } from "./agentVersions";
import {
  AGENT_TOKEN_ID_RE,
  MAX_AGENT_CODE_TTL_MS,
  agentOwner,
  createAgent,
  deleteAgent,
  deleteAgentToken,
  deleteOwnToken,
  listAgents,
  normalizeAgentCode,
  parseScopes,
  putAgentCode,
  redeemAgentCode,
  updateAgent,
  type Scope,
} from "./agents";
import { driveRoute } from "./agentDrive";
import type { Auth } from "./auth";
import { readWorkspace } from "./bucket";
import { Refusal } from "./commit";
import { sha256Hex } from "./crypto";
import type { Env } from "./env";
import { json, readJsonObject } from "./http";
import { AGENT_ID_RE, validName } from "./layout";
import { readLimits } from "./limits";
import { HASH_RE } from "./members";
import { can } from "./roles";
import { WORKER_VERSION } from "./version";
import { handleCalls, webhooksOf } from "./webhooks";

const methodNotAllowed = (): Response => json({ error: "method not allowed" }, 405);
const noDatabase = (): Response => json({ error: "the domain's database isn't answering — try again in a moment" }, 503);

/** What the worker is, for a client deciding which commands it can offer. */
const about = async (env: Env): Promise<Record<string, unknown>> => {
  const workspace = await readWorkspace(env);
  return {
    workspace: workspace ? { id: workspace.id, name: workspace.name } : null,
    version: WORKER_VERSION,
  };
};

/* ---------- Logging in ---------- */

/**
 * Trade a login code for this machine's own token — unauthenticated, for the
 * reason `POST /api/auth/join` is: answering it is how a bot gets a bearer.
 *
 * Unknown, used and expired answer identically. The code arrives in the
 * clear here and nowhere else; what the database holds is its sha256, so
 * nothing stored is itself redeemable.
 */
export async function agentLogin(request: Request, env: Env): Promise<Response> {
  const body = await readJsonObject(request);
  if (!body) return json({ error: "invalid json body" }, 400);
  const code = normalizeAgentCode(body.code);
  if (!code) return json({ error: "that is not a Doklin login code — one looks like dkla-7QK2M-9XVR4-8TBHN-3WGYD" }, 400);
  const host = typeof body.host === "string" ? body.host : null;

  const result = await redeemAgentCode(env, await sha256Hex(code), host);
  if (result === null) return noDatabase();
  if (result === "unknown" || result === "expired") {
    return json({ error: "that login code is not valid — it has been used already, or it ran out. Ask for a new one." }, 401);
  }
  const { id, name, scopes } = result.agent;
  const [rest, limits] = await Promise.all([about(env), readLimits(env)]);
  return json({ token: result.token, agent: { id, name, kind: kindOf(result.workspace) }, scopes, ...rest, limits }, 201);
}

/** What `agent.kind` says of an agent. */
const kindOf = (workspace: boolean): "personal" | "workspace" => (workspace ? "workspace" : "personal");

/* ---------- The routes an agent's token is answered on ---------- */

const MAY: Record<Scope, string> = {
  read: "read this workspace",
  comment: "comment",
  edit: "change documents",
  publish: "publish or stop publishing",
};

type Handler = (c: Call) => Promise<Response>;

/** Where a route's path is — which is what says the section it is answered
 *  in. "self": the handler works that out, because its path is a folder that
 *  may be the workspace itself, or there are two of them, or none. */
type PathIn = "query" | "body" | "self";

/** Route → method → what it needs, what answers it, and where its path is. */
const ROUTES: Record<string, Partial<Record<string, [Scope, Handler, PathIn]>>> = {
  tree: { GET: ["read", getTree, "self"] },
  find: { GET: ["read", getFind, "self"] },
  doc: { GET: ["read", getDoc, "query"], PUT: ["edit", putDoc, "query"], DELETE: ["edit", deleteDoc, "query"] },
  view: { GET: ["read", getView, "query"], POST: ["read", previewView, "query"], PUT: ["edit", putView, "query"], DELETE: ["edit", deleteView, "query"] },
  move: { POST: ["edit", postMove, "self"] },
  comments: {
    GET: ["read", getComments, "query"],
    POST: ["comment", postComment, "body"],
    DELETE: ["comment", deleteComment, "query"],
  },
  search: { GET: ["read", getSearch, "self"] },
  links: { GET: ["read", getLinks, "query"], POST: ["edit", postLinks, "self"] },
  pages: { GET: ["read", getPages, "self"], PUT: ["publish", putPage, "body"], DELETE: ["publish", deletePage, "self"] },
  tags: { GET: ["read", getTags, "self"], POST: ["edit", postTags, "self"] },
  tag: { POST: ["edit", postTag, "body"] },
  versions: { GET: ["read", getVersions, "query"], POST: ["edit", postVersions, "body"] },
  calls: { GET: ["read", handleCalls, "self"], PUT: ["read", handleCalls, "self"], DELETE: ["read", handleCalls, "self"] },
};

export async function handleAgent(
  request: Request,
  env: Env,
  url: URL,
  ctx: ExecutionContext | undefined,
  parts: string[],
  auth: Auth & { agent: NonNullable<Auth["agent"]> },
): Promise<Response> {
  const who: AgentCaller = { id: auth.agent.id, name: auth.name, tokenId: auth.tokenId, scopes: auth.agent.scopes };
  const route = parts[2];
  const method = request.method;
  const places = new Places(env, auth);
  /** What an agent without a route's scope is told. */
  const lacks = (scope: Scope): Response =>
    json(
      {
        error: `this agent may not ${MAY[scope]} — ${auth.agent.workspace ? "an owner" : "its person"} can allow it in Doklin, under Agents`,
        need: scope,
        scopes: who.scopes,
      },
      403,
    );

  // The Drive's routes are paths of their own (agentDrive.ts).
  if (route === "drive") {
    const found = driveRoute(method, parts.slice(3));
    if (found === 404) return json({ error: "not found" }, 404);
    if (found === 405) return methodNotAllowed();
    const [scope, handler] = found;
    return who.scopes.includes(scope) ? handler({ request, env, mount: "", url, ctx, who, auth, places }) : lacks(scope);
  }
  if (parts.length !== 3) return json({ error: "not found" }, 404);

  if (route === "login") {
    // POST never reaches here — it is answered above the gate.
    if (method !== "DELETE") return methodNotAllowed();
    const gone = await deleteOwnToken(env, who.tokenId);
    return gone === null ? noDatabase() : new Response(null, { status: 204 });
  }
  if (route === "me") {
    if (method !== "GET") return methodNotAllowed();
    const [person, sections, rest, limits] = await Promise.all([places.who(), places.headings(), about(env), readLimits(env)]);
    return json({
      agent: { id: who.id, name: who.name, kind: kindOf(auth.agent.workspace) },
      person,
      scopes: who.scopes,
      // Where it can work, as the folders a path starts with: Library first.
      sections: sections ?? [],
      ...rest,
      limits,
    });
  }

  const methods = ROUTES[route];
  if (!methods) return json({ error: "not found" }, 404);
  const found = methods[method];
  if (!found) return methodNotAllowed();
  const [scope, handler, pathIn] = found;
  if (!who.scopes.includes(scope)) return lacks(scope);
  const call: Call = { request, env, mount: "", url, ctx, who, auth, places };
  if (pathIn === "self") return handler(call);
  // The handler reads the request itself: a body is looked at in a copy.
  const typed = pathIn === "query" ? url.searchParams.get("path") : (await readJsonObject(request.clone()))?.path;
  // A trailing slash names a folder, which a shared document is not.
  const section = await places.of(typeof typed === "string" ? typed : "", typeof typed === "string" && typed.endsWith("/"));
  if (section instanceof Refusal) return refuse(section);
  return handler(inSection(call, section));
}

/* ---------- A person's side: /api/auth/agents… ---------- */

/** `expiresAt` from a request body, or null when it is not a time a login
 *  code may run to. */
function codeExpiry(raw: unknown): number | null {
  const now = Date.now();
  const at = typeof raw === "number" && Number.isFinite(raw) ? Math.floor(raw) : 0;
  return at > now && at <= now + MAX_AGENT_CODE_TTL_MS ? at : null;
}

const badExpiry = (): Response =>
  json({ error: `expiresAt must be a time within the next ${MAX_AGENT_CODE_TTL_MS / 3_600_000} hours` }, 400);
const badHash = (): Response => json({ error: "codeHash must be the sha256 of the code, in hex" }, 400);
const codeHashOf = (raw: unknown): string | null => {
  const hash = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return HASH_RE.test(hash) ? hash : null;
};

/** Everything under /api/auth/agents, for anyone who may have agents of
 *  their own — which the caller has checked (roles.ts). Workspace agents are
 *  answered to whoever may manage agents, and to nobody else. */
export async function handleAgentAdmin(request: Request, env: Env, parts: string[], auth: Auth): Promise<Response> {
  const method = request.method;
  const id = parts[3];
  const sub = parts[4];
  const subId = parts[5];
  const everyone = can(auth.role, "agents.manage");

  if (id === undefined) {
    if (method === "GET") {
      const lists = await listAgents(env, auth.memberId, everyone);
      if (lists === null) return noDatabase();
      const webhooks = await webhooksOf(env, auth.memberId);
      return json({ ...lists, agents: lists.agents.map((a) => ({ ...a, webhook: webhooks.get(a.id) ?? null })) });
    }
    if (method !== "POST") return methodNotAllowed();
    const body = await readJsonObject(request);
    if (!body) return json({ error: "invalid json body" }, 400);
    const name = validName(body.name, "");
    if (!name) return json({ error: "an agent needs a name" }, 400);
    const scopes = parseScopes(body.scopes);
    if (!scopes) return json({ error: "scopes is a list drawn from: read, comment, edit, publish" }, 400);
    const codeHash = codeHashOf(body.codeHash);
    if (!codeHash) return badHash();
    const expiresAt = codeExpiry(body.expiresAt);
    if (expiresAt === null) return badExpiry();
    const workspace = body.workspace === true;
    if (workspace && !everyone) return json({ error: "only an owner of this workspace makes a workspace agent" }, 403);
    const agent = await createAgent(env, workspace ? null : auth.memberId, name, scopes, codeHash, expiresAt);
    return agent === null ? noDatabase() : json({ agent }, 201);
  }

  if (!AGENT_ID_RE.test(id)) return json({ error: "invalid agent id" }, 400);
  const noAgent = (): Response => json({ error: "no such agent" }, 404);
  // Whose it is decides everything below. Somebody else's is an owner's to
  // remove and nobody's to change: a new name or permission is its person's
  // to give, and a login code is a way in as that person. A workspace agent
  // is an owner's to do anything to, and to nobody else there.
  const whose = await agentOwner(env, auth.memberId, id);
  if (whose === null) return noDatabase();
  if (whose === "none" || ((whose === "theirs" || whose === "workspace") && !everyone)) return noAgent();
  const theirs = (): Response =>
    json({ error: "that agent is somebody else's — only they change it or log it in. An owner can remove it." }, 403);

  if (sub === undefined) {
    if (method === "DELETE") {
      const gone = await deleteAgent(env, id);
      if (gone === null) return noDatabase();
      return gone ? new Response(null, { status: 204 }) : noAgent();
    }
    if (method !== "POST") return methodNotAllowed();
    if (whose === "theirs") return theirs();
    const body = await readJsonObject(request);
    if (!body) return json({ error: "invalid json body" }, 400);
    const change: { name?: string; scopes?: Scope[] } = {};
    if (body.name !== undefined) {
      const name = validName(body.name, "");
      if (!name) return json({ error: "an agent needs a name" }, 400);
      change.name = name;
    }
    if (body.scopes !== undefined) {
      const scopes = parseScopes(body.scopes);
      if (!scopes) return json({ error: "scopes is a list drawn from: read, comment, edit, publish" }, 400);
      change.scopes = scopes;
    }
    const updated = await updateAgent(env, id, change);
    if (updated === null) return noDatabase();
    return updated ? json({ updated: true }) : noAgent();
  }

  if (sub === "code" && subId === undefined) {
    if (method !== "POST") return methodNotAllowed();
    if (whose === "theirs") return theirs();
    const body = await readJsonObject(request);
    if (!body) return json({ error: "invalid json body" }, 400);
    const codeHash = codeHashOf(body.codeHash);
    if (!codeHash) return badHash();
    const expiresAt = codeExpiry(body.expiresAt);
    if (expiresAt === null) return badExpiry();
    const code = await putAgentCode(env, id, codeHash, expiresAt);
    if (code === null) return noDatabase();
    return code ? json({ code }, 201) : noAgent();
  }

  if (sub === "tokens" && subId !== undefined && parts.length === 6) {
    if (method !== "DELETE") return methodNotAllowed();
    if (!AGENT_TOKEN_ID_RE.test(subId)) return json({ error: "invalid token id" }, 400);
    const gone = await deleteAgentToken(env, id, subId);
    if (gone === null) return noDatabase();
    return gone ? new Response(null, { status: 204 }) : json({ error: "no such machine" }, 404);
  }

  return json({ error: "not found" }, 404);
}
