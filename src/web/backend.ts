// The browser's answer to src/backend.ts: the worker, through the picture of
// the workspace this page holds (workspace.ts). No Tauri, and no group for
// what a browser has none of: a copy of the workspace to sync, set up or
// disconnect, the domain's upkeep (but the worker's update, worker.ts),
// windows of its own, files on this computer, untitled notes, a store of
// versions, an updater. What it has that a Mac has not is a sign-in to end
// (`session`).
//
// Here a document is stored copies named by a file list: the note, the html
// rendition beside it and its sidecar are three files of one section. What
// the worker holds is workspace.ts's; what this page has yet to send it, and
// what it changes, is saving.ts's.

import { SEARCH_LIMIT_MAX } from "../../cloud-worker/src/layout";
import type {
  AgentLogin,
  Connection,
  IntegrationFolders,
  IntegrationSignIn,
  IntegrationWebhook,
  IntegrationsAnswer,
  LinkersAnswer,
  SearchAnswer,
  SearchIndexing,
  UsageAnswer,
  WebhookAnswer,
  WorkerAnswer,
} from "../../cloud-worker/src/wire";
import type {
  Backend,
  Cloud,
  CloudAccess,
  CloudIntegrations,
  CloudShares,
  CloudWebhooks,
  Documents,
  FileClipboard,
  FileClipboardPayload,
  Leaving,
  SearchResults,
  Session,
  Show,
  Shows,
} from "../backend";
import type {
  AgentScope,
  CloudAgent,
  CloudDevice,
  CloudInvite,
  CloudMember,
  CloudRole,
  EveryPage,
} from "../cloud";
import { unreadLabel } from "../cloud";
import { AgentTags } from "./agentTags";
import { bannerAsk, showBanners } from "./banners";
import { followLink, linkTo, ownLink, takeLink } from "./address";
import { boardsOf } from "./boards";
import { driveOf } from "./drive";
import { historyOf } from "./history";
import { browserHistory } from "./steps";
import { mintAgentLogin, mintDeviceCode, mintInvite } from "./codes";
import { Refused, ask, askJson, deviceId } from "./http";
import type { TagFilter } from "../tags";
import type { Saving } from "./saving";
import { updateWorker } from "./worker";
import type { Workspace } from "./workspace";

/** How often a search is asked again while the worker's mirror of the
 *  workspace catches up, and how long between: it reads some forty
 *  documents a request (`CATCH_UP_READS`, cloud-worker/src/search.ts). */
const SEARCH_TRIES = 6;
const SEARCH_AGAIN_MS = 1200;

/** How many requests one search makes for a workspace of more sections than
 *  a request opens (`next`, cloud-worker/src/webDocs.ts): what is shared is a
 *  section each. Past it, the answer says there is more. */
const SEARCH_PAGES = 6;

/** One request's worth of what the worker answers from its mirror of the
 *  workspace — a search, who links to a document: the sections from `after`
 *  on. Asked again while the mirror catches up. */
async function mirrored<T>(at: string, still: string): Promise<T> {
  for (let tries = 1; ; tries += 1) {
    const res = await ask("GET", at);
    if (res.status !== 202) return (await res.json()) as T;
    const { pending } = (await res.json()) as SearchIndexing;
    if (tries === SEARCH_TRIES) {
      throw new Error(
        `${still}: ${pending.toLocaleString()} ${pending === 1 ? "document" : "documents"} to go. Try again in a moment.`,
      );
    }
    await new Promise((done) => setTimeout(done, SEARCH_AGAIN_MS));
  }
}

/** Every section the person can open, searched by the worker (search.ts):
 *  the first documents that match, each with its first matching lines. What
 *  this page has typed and not yet sent is not in it. */
async function search(ws: Workspace, query: string, tags: TagFilter[], withDrive: boolean): Promise<SearchResults> {
  // A tag token rides as `tag=name:value`, how it compares before the value
  // (`due:<=2026-12-20`, `status:!=Done`), or `tag=name` for a note that has
  // the tag at all: a name never holds a colon (src/tags.ts). A person tag's
  // asking for this person is `me`, which the worker reads as whoever asks,
  // since their name may be another's too.
  const me = ws.me;
  const tagged = tags
    .map((t) => {
      const value = t.person !== undefined && t.person === me ? "me" : t.value;
      return `&tag=${encodeURIComponent(value === null ? t.name : `${t.name}:${t.op ?? ""}${value}`)}`;
    })
    .join("");
  // A day of Created or Edited is the whole of it where this browser is.
  const zone = `&zone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`;
  // The Drive's files ride the first page, from the same words and filters
  // (docs/drive.md, *Tags, descriptions and search*), when they are asked for.
  const only = withDrive ? "" : "&only=docs";
  const at = `/api/web/search?q=${encodeURIComponent(query)}&limit=${SEARCH_LIMIT_MAX}${tagged}${zone}${only}`;
  const needle = query.toLowerCase();
  const files: SearchResults["files"] = [];
  let more = 0;
  let drive: SearchResults["drive"];
  let driveMore = 0;
  let after: number | undefined = 0;
  for (let page = 0; after !== undefined && page < SEARCH_PAGES && files.length < SEARCH_LIMIT_MAX; page += 1) {
    const found: SearchAnswer = await mirrored<SearchAnswer>(after === 0 ? at : `${at}&after=${after}`, "Search is still reading this workspace");
    for (const hit of found.results) {
      const path = ws.pathOfFile(hit.space, hit.fid);
      if (!path) continue;
      files.push({
        path,
        name: path.slice(path.lastIndexOf("/") + 1),
        named: hit.inName === true,
        matches: hit.matches.map((m) => ({
          line: m.line ?? null,
          column: Math.max(0, m.text.toLowerCase().indexOf(needle)),
          preview: m.text,
        })),
        facts: hit.facts,
      });
    }
    more += found.total - found.results.length;
    if (found.drive) {
      drive = found.drive;
      driveMore = found.driveMore ?? 0;
    }
    after = found.next;
  }
  return withDrive ? { files, more, drive: drive ?? [], driveMore } : { files, more };
}

type Linker = LinkersAnswer["to"][number];

/** The notes that link to the document at `path` of `space`, as the
 *  worker's index has them (`getLinks`, cloud-worker/src/webDocs.ts), in
 *  every section. None for a document the worker holds none of yet. */
async function linkersAsked(space: string, path: string): Promise<Linker[]> {
  const at = `/api/web/links?space=${encodeURIComponent(space)}&path=${encodeURIComponent(path)}`;
  const to: Linker[] = [];
  let after: number | undefined = 0;
  try {
    for (let page = 0; after !== undefined && page < SEARCH_PAGES; page += 1) {
      const found: LinkersAnswer = await mirrored<LinkersAnswer>(after === 0 ? at : `${at}&after=${after}`, "The notes that link here are still being read");
      to.push(...found.to);
      after = found.next;
    }
  } catch (e) {
    if (e instanceof Refused && e.status === 404) return [];
    throw e;
  }
  return to;
}

/** `Documents.linkers`. Each answer is a request, so one is kept for as long
 *  as this page knows of no change to the workspace's files
 *  (`Workspace.turn`): going back to a note asks nothing. The notes are
 *  named where they are now, so one that moved since is still listed, and
 *  one that is gone is not. */
function linkersOf(ws: Workspace): Documents["linkers"] {
  let kept = { turn: ws.turn, answers: new Map<string, Promise<Linker[]>>() };
  return async (_root, path) => {
    const place = ws.place(path);
    if (!place || place.path === "") return [];
    if (kept.turn !== ws.turn) kept = { turn: ws.turn, answers: new Map() };
    const { answers } = kept;
    const key = `${place.space}\n${place.path}`;
    let answer = answers.get(key);
    if (!answer) {
      answer = linkersAsked(place.space, place.path);
      answers.set(key, answer);
      // One that failed is asked for again.
      answer.catch(() => answers.delete(key));
    }
    const paths = (await answer).flatMap((l) => {
      const abs = ws.pathOfFile(l.space, l.fid);
      return (abs === null ? null : ws.rel(abs)) ?? [];
    });
    return [...new Set(paths)].sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0));
  };
}

/** A change to the tree that fails is said under the row it was asked on,
 *  as it is: rejected with the sentence itself, as the Mac's commands are. */
const said =
  <A extends unknown[], T>(change: (...args: A) => Promise<T>) =>
  async (...args: A): Promise<T> => {
    try {
      return await change(...args);
    } catch (e) {
      throw e instanceof Error ? e.message : String(e);
    }
  };

function documentsOf(ws: Workspace, saving: Saving): Documents {
  return {
    open: (path) => saving.open(path),
    read: (path) => saving.read(path),
    meta: (path) => saving.meta(path),
    view: (path) => saving.view(path),
    removeView: said((path) => saving.removeView(path)),
    save: (path, parts, over) => saving.save(path, parts, over),
    exists: async (path) => saving.exists(path),
    // A file list names documents and nothing else, so every file is the same list.
    tree: async (root) => ws.tree(root),
    documents: async () => ws.documents(),
    linkers: linkersOf(ws),
    onLinksSaved: (cb) => saving.onLinksSaved(cb),
    create: said((path, kind) => saving.create(path, kind)),
    move: said((from, to, kind) => saving.move(from, to, kind)),
    // The worker writes them: with the move, and in the requests `Saving`
    // makes after it (`relink`, saving.ts). None is this page's to write.
    relink: async () => [],
    copy: said((from, to, kind) => saving.copy(from, to, kind)),
    remove: said((path, kind) => saving.remove(path, kind)),
    // A deletion here is a tombstone: there is no Trash to take it back out of.
    removeUndoes: false,
    async watch(paths) {
      ws.watch(paths);
    },
    onChange: (cb) => ws.onChange(cb),
    search: (_root, query, _caseSensitive, tags, opts) => search(ws, query, tags, opts?.drive === true),
    // The worker searches a lower-cased mirror.
    searchByCase: false,
    searchesDrive: true,
    async facts(_root, path) {
      const facts = ws.facts(path);
      const typed = saving.typedAt(path);
      return typed === null ? facts : { ...(facts ?? { created: typed, createdBy: ws.me }), edited: typed, editedBy: ws.me };
    },
  };
}

/** What Cut or Copy in the tree parked: this tab's own. */
function fileClipboard(): FileClipboard {
  let clip: FileClipboardPayload | null = null;
  const heard = new Set<(clip: FileClipboardPayload | null) => void>();
  const set = (next: FileClipboardPayload | null) => {
    clip = next;
    for (const cb of heard) cb(clip);
  };
  return {
    get: async () => clip,
    set: async (items, cut) => set({ items, cut, elsewhere: false }),
    clear: async () => set(null),
    onChange(cb) {
      heard.add(cb);
      return () => void heard.delete(cb);
    },
  };
}

/** The cloud as a browser answers it: the status and what changed, from the
 *  picture this page holds; a page's link, made here; and publishing, which
 *  the worker does and this page then reads back. */
function cloudOf(ws: Workspace, saving: Saving): Cloud {
  /** Where an absolute path is, for publishing it. */
  const placed = (path: string) => {
    const place = ws.place(path);
    if (!place) throw new Error("That isn’t in a part of the workspace a page can be published from.");
    return place;
  };
  return {
    status: async () => [ws.status()],
    onStatus: (cb) => ws.onStatus(cb),
    onApplied: (cb) => ws.onApplied(cb),
    onConflict: (cb) => ws.onConflict(cb),
    onSpaceLeft: (cb) => ws.onSpaceLeft(cb),
    onSpaceMoved: (cb) => ws.onSpaceMoved(cb),
    async setActivity(path) {
      ws.setActivity(path);
    },
    async takeOver(_root, path) {
      ws.takeOver(path);
    },
    async link(path) {
      // A document made a moment ago is the workspace's once it has been sent.
      if (!ws.stored(path)) await saving.flush(path);
      const link = linkTo(ws, path);
      if (!link) throw new Error("it isn’t in the workspace yet");
      return link;
    },
    async follow(url) {
      return followLink(ws, url);
    },
    // Nothing to wait for: following a link asks the worker, and what a
    // link names is in the lists it answers with or nowhere.
    async awaitPage(url) {
      const path = await followLink(ws, url);
      if (path === null) throw new Error("That isn't a link to a page in Doklin.");
      return path;
    },

    async publish(path, opts = {}) {
      // A document made a moment ago is the workspace's once it has been sent.
      if (!ws.stored(path)) await saving.flush(path);
      const place = placed(path);
      const made = await askJson<{ slug: string }>("PUT", "/api/web/pages", {
        body: { space: place.space, path: place.path, ...opts },
      });
      await ws.reread([place.space]);
      return made.slug;
    },
    async unpublish(_root, slug) {
      const space = ws.pageSpace(slug);
      await ask("DELETE", `/api/web/pages?slug=${encodeURIComponent(slug)}`);
      await ws.reread([space]);
    },
    async setRoot(_root, slug) {
      await ask("PUT", "/api/web/home", { body: { slug } });
      await ws.reread([""]);
    },
    pages: () => askJson<{ pages: EveryPage[] }>("GET", "/api/pages"),
    async pageTakeDown(_root, slug) {
      const space = ws.pageSpace(slug);
      await ask("DELETE", `/api/pages/${encodeURIComponent(slug)}`);
      await ws.reread([space]);
    },
    // The list is Library's file list's: read again once changed.
    async setTag(_root, at, def) {
      await ask("PUT", "/api/web/tags", { body: { at, tag: def } });
      await ws.reread([""]);
    },
    async removeTag(_root, name) {
      await ask("DELETE", `/api/web/tags?name=${encodeURIComponent(name)}`);
      await ws.reread([""]);
    },

    directory: (_root, fresh) => ws.directory(fresh),
    notifications: (_root, before = null) => ws.notifications(before),
    notificationsHeld: async () => ws.heldNotifications(),
    notificationsRead: (_root, ids) => ws.notificationsRead(ids),
    onNotified: (cb) => ws.onNotified(cb),
    banners: async () => ws.banners(),
    setBanners: async (on) => ws.setBanners(on),
  };
}

/** What an agent may do, as the worker spells and orders it; `read` is always held. */
const SCOPES: readonly AgentScope[] = ["read", "comment", "edit", "publish"];
const cleanScopes = (scopes: AgentScope[]): AgentScope[] => SCOPES.filter((s) => s === "read" || scopes.includes(s));

/** People, their devices and agents: each is one of the routes a Mac's
 *  engine calls (`cloud_people` and the rest, engine/src/cloud/mod.rs), asked
 *  from here, and the worker decides by the person's role as it does for a
 *  Mac. A code is made on this page (codes.ts) and only its sha256 sent. */
function accessOf(ws: Workspace): CloudAccess {
  const here = location.origin;
  /** The row a call named is gone: somebody removed it first. */
  const missing = (e: unknown) => e instanceof Refused && e.status === 404;
  /** A call that names a row which has to be there. */
  const onRow = async <T>(what: string, asked: Promise<T>): Promise<T> => {
    try {
      return await asked;
    } catch (e) {
      if (missing(e)) throw new Error(`That ${what} isn’t on ${location.host} any more. Somebody may have removed it already.`);
      throw e;
    }
  };
  /** A removal: the row being gone already is what was asked for. */
  const removed = async (path: string): Promise<void> => {
    try {
      await ask("DELETE", path);
    } catch (e) {
      if (!missing(e)) throw e;
    }
  };
  const row = encodeURIComponent;

  return {
    async people() {
      // Asked each time the view opens, never remembered: a role is the
      // person's, and an owner can change it. Each list is asked for only
      // when the role is answered it, so a member's view costs no refusals.
      const { you } = await ws.probe();
      const may = (action: string) => (you.can as string[]).includes(action);
      const [members, invites, devices] = await Promise.all([
        may("people.see") ? askJson<{ members: CloudMember[] }>("GET", "/api/auth/members").then((a) => a.members) : [],
        may("people.invite") ? askJson<{ invites: CloudInvite[] }>("GET", "/api/auth/invites").then((a) => a.invites) : [],
        may("devices.own") ? askJson<{ devices: CloudDevice[] }>("GET", "/api/auth/devices").then((a) => a.devices) : [],
      ]);
      return {
        // A browser's sign-in is a person's: an agent's token is answered on
        // the document API alone.
        role: you.role as CloudRole,
        me: you.memberId,
        can: you.can,
        deviceId: deviceId(),
        tokenId: you.tokenId,
        members,
        invites,
        devices,
      };
    },
    async invite(_root, email, name, days) {
      const made = await mintInvite(here, days);
      const named = name?.trim();
      const { invite } = await askJson<{ invite: CloudInvite }>("POST", "/api/auth/invites", {
        body: { email: email.trim(), ...(named ? { name: named } : {}), codeHash: made.hash, expiresAt: made.expiresAt },
      });
      return { code: made.code, blob: made.line, invite };
    },
    withdrawInvite: (_root, inviteId) => removed(`/api/auth/invites/${row(inviteId)}`),
    async setRole(_root, memberId, role) {
      const { member } = await onRow(
        "person",
        askJson<{ member: CloudMember }>("PATCH", `/api/auth/members/${row(memberId)}`, { body: { role } }),
      );
      return member;
    },
    revokePerson: (_root, memberId) => removed(`/api/auth/members/${row(memberId)}`),
    async deviceCode() {
      const made = await mintDeviceCode(here);
      await ask("POST", "/api/auth/devices/code", { body: { codeHash: made.hash, expiresAt: made.expiresAt } });
      return { code: made.code, blob: made.line, expiresAt: made.expiresAt };
    },
    revokeDevice: (_root, tokenId) => removed(`/api/auth/devices/${row(tokenId)}`),

    async agents() {
      const lists = await askJson<{ agents: CloudAgent[]; workspaceAgents?: CloudAgent[] }>("GET", "/api/auth/agents");
      return { agents: lists.agents, workspaceAgents: lists.workspaceAgents ?? null };
    },
    async agentAdd(_root, name, scopes, workspace) {
      const called = name.trim();
      if (!called) throw new Error("Give the agent a name. It is what its comments and changes are signed with.");
      const made = await mintAgentLogin(here);
      const { agent } = await askJson<{ agent: CloudAgent }>("POST", "/api/auth/agents", {
        body: { name: called, scopes: cleanScopes(scopes), codeHash: made.hash, expiresAt: made.expiresAt, workspace },
      });
      // It has a name from now on, for whatever it changes.
      await ws.probe();
      return { agent, login: { line: made.line, code: made.code, expiresAt: made.expiresAt } };
    },
    async agentCode(_root, agentId) {
      const made = await mintAgentLogin(here);
      await onRow(
        "agent",
        ask("POST", `/api/auth/agents/${row(agentId)}/code`, { body: { codeHash: made.hash, expiresAt: made.expiresAt } }),
      );
      return { line: made.line, code: made.code, expiresAt: made.expiresAt };
    },
    async agentUpdate(_root, agentId, name, scopes) {
      const called = name?.trim();
      await onRow(
        "agent",
        ask("POST", `/api/auth/agents/${row(agentId)}`, {
          body: { ...(called ? { name: called } : {}), ...(scopes ? { scopes: cleanScopes(scopes) } : {}) },
        }),
      );
      await ws.probe();
    },
    agentRemove: (_root, agentId) => removed(`/api/auth/agents/${row(agentId)}`),
    agentRevokeMachine: (_root, agentId, tokenId) => removed(`/api/auth/agents/${row(agentId)}/tokens/${row(tokenId)}`),
  };
}

/** Integrations: the routes a Mac's engine calls (`cloud_integrations` and
 *  the rest, engine/src/cloud/integrations.rs). */
function integrationsOf(): CloudIntegrations {
  const at = "/api/integrations";
  /** A call about a connection, which may be gone since: disconnected from
   *  another device, or by an owner. */
  const onIt = async <T>(asked: Promise<T>): Promise<T> => {
    try {
      return await asked;
    } catch (e) {
      if (e instanceof Refused && e.status === 404) {
        throw new Error("That isn't connected any more. It may have been disconnected from another device.");
      }
      throw e;
    }
  };
  const connection = (asked: Promise<{ connection: Connection }>): Promise<Connection> => onIt(asked).then((a) => a.connection);
  return {
    list: () => askJson<IntegrationsAnswer>("GET", at),
    key: (_root, service, key) => connection(askJson("PUT", `${at}/${service}/key`, { body: { key } })),
    async signIn(_root, service) {
      // Opened by the press itself: a browser keeps back a tab that is only
      // opened once an answer is in. The page gets no hold of this one.
      const tab = window.open("", "_blank");
      if (!tab) throw new Error("Your browser kept the page from opening. Let this site open new tabs, then try again.");
      tab.opener = null;
      try {
        const { url } = await askJson<IntegrationSignIn>("POST", `${at}/${service}/sign-in`, { body: {} });
        tab.location.replace(url);
      } catch (e) {
        tab.close();
        throw e;
      }
    },
    change: (_root, service, change) => connection(askJson("PATCH", `${at}/${service}`, { body: change })),
    folders: (_root, service) => onIt(askJson<IntegrationFolders>("POST", `${at}/${service}/folders`, { body: {} })).then((a) => a.folders),
    webhook: (_root, service) => onIt(askJson<IntegrationWebhook>("GET", `${at}/${service}/webhook`)),
    catchUp: (_root, service) => connection(askJson("POST", `${at}/${service}/catch-up`, { body: {} })),
    async disconnect(_root, service, memberId) {
      try {
        await ask("DELETE", `${at}/${service}${memberId === null ? "" : `/${encodeURIComponent(memberId)}`}`);
      } catch (e) {
        // Gone already is what was asked for.
        if (!(e instanceof Refused && e.status === 404)) throw e;
      }
    },
  };
}

/** Calling this person's own agents: the routes a Mac's engine calls
 *  (`webhook`, engine/src/cloud/webhooks.rs), and tags over this page's saves
 *  (agentTags.ts). */
function webhooksOf(ws: Workspace, saving: Saving): CloudWebhooks {
  const tags = new AgentTags(ws, (path) => saving.waiting(path));
  saving.onLinksSaved(() => void tags.say());
  const at = (agent: string, tail = "") => `/api/auth/agents/${encodeURIComponent(agent)}/webhook${tail}`;
  const query = (folder: { space: string; dir: string }) => `?space=${encodeURIComponent(folder.space)}&dir=${encodeURIComponent(folder.dir)}`;
  const answer = (method: string, path: string, body?: unknown) => ofIts(askJson<WebhookAnswer>(method, path, body === undefined ? {} : { body }));
  const ofIts = async <T>(asked: Promise<T>): Promise<T> => {
    try {
      return await asked;
    } catch (e) {
      if (e instanceof Refused && e.status === 404) throw new Error("That agent isn't here any more. It may have been removed on another device.");
      throw e;
    }
  };
  /** Set up or removed, the agent is one more or one fewer that this person
   *  can tag, which the domain's list of people says. */
  const relisted = async (asked: Promise<WebhookAnswer>): Promise<WebhookAnswer> => {
    const now = await asked;
    await ws.probe().catch(() => {});
    return now;
  };
  return {
    webhook(_root, agent, ask) {
      switch (ask.do) {
        case "show":
          return answer("GET", at(agent));
        case "set":
          return relisted(answer("PUT", at(agent), { service: ask.service, ...(ask.url === null ? {} : { url: ask.url.trim() }), key: ask.key.trim() }));
        case "most":
          return answer("POST", at(agent), { most: ask.most });
        case "test":
        case "resume":
          return answer("POST", at(agent, `/${ask.do}`), {});
        case "follow":
          return answer("PUT", at(agent, "/folders"), { space: ask.space, dir: ask.dir, added: ask.added, changed: ask.changed, removed: ask.removed });
        case "unfollow":
          return answer("DELETE", at(agent, `/folders${query(ask)}`));
        case "remove":
          return relisted(answer("DELETE", at(agent)));
      }
    },
    added: async (_root, agent, folder) => (await ofIts(askJson<{ added: number }>("GET", at(agent, `/folder${query(folder)}`)))).added,
    login: async (_root, agent) => (await ofIts(askJson<AgentLogin>("POST", `/api/auth/agents/${encodeURIComponent(agent)}/logins`, { body: {} }))).login,
    tag: async (path, agent, thread, comment) => tags.tag(path, agent, thread, comment),
    tags: (path) => tags.read(path),
    onTags: (cb) => tags.onChange(cb),
  };
}

/** Sharing: each is the route a Mac's engine calls (`create_space` and the
 *  rest, engine/src/cloud/remote.rs), and the worker answers the people who
 *  can open the share and nobody else. What a Mac does by syncing, this page
 *  asks for: the files of what is shared are carried into the share
 *  (saving.ts), and something left or deleted goes from the picture held
 *  here at once (workspace.ts). */
function sharesOf(ws: Workspace, saving: Saving): CloudShares {
  // What was typed in it goes first, while there is still somewhere to send it.
  const flushed = async (id: string) => {
    const item = ws.itemAt(id);
    if (item !== null) await saving.flush(item);
  };
  return {
    share: (_root, path, members) => saving.share(path, members),
    async shareMember(_root, id, memberId, add) {
      if (!add && memberId === ws.me) await flushed(id);
      await ws.shareMember(id, memberId, add);
    },
    async shareDelete(_root, id) {
      await flushed(id);
      await ws.deleteShare(id);
    },
    shareRestore: (_root, id) => ws.restoreShare(id),
    async libraryNew(_root, name, members) {
      const { id } = await ws.makeLibrary(name, members);
      const space = ws.status().spaces.find((s) => s.id === id);
      if (!space) throw new Error("The library is made, and will show in a moment.");
      return space;
    },
    libraryRename: (_root, id, name) => ws.renameShare(id, name),
    librariesUnowned: () => ws.unownedLibraries(),
    libraryAdopt: (_root, id) => ws.adoptLibrary(id),
  };
}

export function webBackend(ws: Workspace, saving: Saving): Backend {
  const leaving: Leaving = { onLeave: (flush) => saving.onLeave(flush) };
  const session: Session = {
    async signOut() {
      // What waits is sent first. What cannot be is lost with the sign-in,
      // as the question before this said: the worker's answer clears what
      // this browser kept (auth.ts), drafts included.
      await saving.flush().catch(() => {});
      await ask("DELETE", "/api/auth/session");
      saving.drop();
      location.reload();
    },
  };
  // What a banner chosen in this browser asked to see, until the app takes it.
  const chosen: Show[] = [];
  const arrived = new Set<() => void>();
  const shows: Shows = {
    take: async () => [...takeLink(ws), ...chosen.splice(0)],
    onArrive(cb) {
      addEventListener("hashchange", cb);
      arrived.add(cb);
      return () => {
        removeEventListener("hashchange", cb);
        arrived.delete(cb);
      };
    },
  };
  // What is new while this tab is not in front is the browser's own banner
  // to say, where the person has allowed them. Choosing one opens it as its
  // row in the list does; the one line that stands for many opens the list.
  ws.onNotified((e) => {
    if (e.front) return;
    showBanners(ws.name, e.items, (item) => {
      chosen.push(item === null ? { path: ws.root, kind: "notifications" } : { path: ws.root, kind: "notification", item });
      for (const cb of arrived) cb();
    });
  });
  // The tab's title carries how many are unread, "(2) Plan.md": what a tab
  // behind others can say.
  let titled = document.title;
  const retitle = () => {
    const { unread } = ws.status().notifications;
    document.title = unread > 0 ? `(${unreadLabel(unread)}) ${titled}` : titled;
  };
  ws.onStatus(retitle);
  return {
    documents: documentsOf(ws, saving),
    boards: boardsOf(ws, saving),
    cloud: cloudOf(ws, saving),
    fileClipboard: fileClipboard(),
    // The addresses the Mac agrees to open, and no others (`open_external`,
    // src-tauri/src/lib.rs): a document shown in a frame may ask for this,
    // and what it asks for is not to be trusted.
    async openExternal(url) {
      if (!/^(https?:\/\/|mailto:)./i.test(url)) throw new Error(`Doklin doesn't open addresses like ${url}.`);
      // A link to a page of this workspace is followed here, as the address
      // it would come back as: the link page would only send it round again.
      const own = ownLink(url);
      if (own !== null) location.hash = own;
      else window.open(url, "_blank", "noopener,noreferrer");
    },
    authorName: async () => ws.status().me,
    setTitle(title) {
      titled = title;
      retitle();
    },
    device: "browser",
    home: ws.root,
    htmlFrame: "/app/frame",
    islandPage: "/app/island",
    access: accessOf(ws),
    integrations: integrationsOf(),
    webhooks: webhooksOf(ws, saving),
    worker: {
      status: () => askJson<WorkerAnswer>("GET", "/api/worker"),
      connect: (_root, paste) => askJson<WorkerAnswer>("PUT", "/api/worker/cloudflare", { body: { paste } }),
      update: (_root, onProgress) => updateWorker(onProgress),
    },
    usage: {
      read: () => askJson<UsageAnswer>("GET", "/api/usage"),
    },
    shares: sharesOf(ws, saving),
    history: historyOf(ws, saving),
    session,
    shows,
    bannerAsk: bannerAsk(),
    leaving,
    browserHistory: browserHistory(),
    drive: driveOf(() => ws.driveLimits(), () => ws.wsId),
  };
}
