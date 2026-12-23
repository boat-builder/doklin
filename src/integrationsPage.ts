// What the Cloud window's Integrations page says and works out, apart from
// how it is drawn (CloudIntegrations.tsx): each service's own words and
// addresses, how far a connection has come, which folders its notes can go
// in, and when something was. Pure, so it is tested without a page
// (verify-harness/integrations.test.mjs). The iPhone's screens say the same
// by the same rules (`IntegrationWords`, `IntegrationFolders`,
// ios/DoklinKit/Sources/DoklinKit/Models/Integrations.swift): change both.

import type { Connection, IntegrationItem, IntegrationTrouble, IntegrationsAnswer } from "../cloud-worker/src/wire";
import { LIBRARY_DIR, MY_FILES_DIR, SHARED_DIR, audienceLine, clockTime, placeOf, type CloudStatus } from "./cloud";
import type { IntegrationId } from "./integrations";

/* ---------- A service ---------- */

/** What a service's pages say of it. */
export type ServicePage = {
  id: IntegrationId;
  name: string;
  /** Under its name on its own page. */
  about: string;
  /** What the list says it does. */
  does: string;
  category: string;
  website: { label: string; url: string };
  /** What Doklin may do there. */
  may: string;
  needs: string;
  features: { icon: "list" | "folder" | "lock"; title: string; text: string }[];
  /** Where its person makes an API key, and in words how to get there. */
  key: { url: string; where: string };
  /** Where its person adds the webhook, and what they tick there. */
  webhook: { url: string; events: string[] };
  /** What the folder offered first is called. */
  folder: string;
};

export const SERVICES: Record<IntegrationId, ServicePage> = {
  fireflies: {
    id: "fireflies",
    name: "Fireflies",
    about: "Meeting notes and transcripts",
    does: "Every meeting you organise, as a note with its summary, action items and transcript.",
    category: "Meetings",
    website: { label: "fireflies.ai", url: "https://fireflies.ai" },
    may: "Read your Fireflies meetings. It changes nothing there.",
    needs: "A Fireflies account",
    features: [
      { icon: "list", title: "Summary, action items and transcript", text: "With who said what, when, and a link to the recording." },
      { icon: "folder", title: "In the folder you choose", text: "Everyone who can open that folder can read the notes." },
      { icon: "lock", title: "Private meetings stay out", text: "Unless you turn them on in the settings." },
    ],
    key: { url: "https://app.fireflies.ai/integrations/custom/fireflies", where: "Copy it from Fireflies, under Integrations, Fireflies API." },
    webhook: { url: "https://app.fireflies.ai/integrations/api/webhook", events: ["meeting.transcribed", "meeting.summarized"] },
    folder: "Meetings",
  },
};

export const integrationsLede = (workspace: string): string => `Connect the tools you use, and what they make arrives in ${workspace} as notes.`;

/** What a service does here, on its page before it is connected. */
export const serviceStory = (service: ServicePage, workspace: string): string =>
  `When a meeting you organised is over, ${service.name} sends it to ${workspace} and it becomes an ordinary note: searchable, on all your devices, and there for your agents to read.`;

export const PRIVATE_LABEL = "Include private meetings";
export const privateHint = (service: ServicePage): string => `Meetings that only you, or only their participants, can open in ${service.name}.`;

/* ---------- How far a connection has come ---------- */

/** The step a connection waits on, or `connected`. It is made in three: the
 *  key (there is a connection), the folder, and the service's first signed
 *  call. Until that call, a key or a folder that stopped working is a step
 *  to take again. */
export type Stage = "key" | "folder" | "webhook" | "connected";
export function stageOf(connection: Connection | null): Stage {
  if (connection === null) return "key";
  if (connection.heardAt !== null && connection.folder !== null) return "connected";
  if (connection.trouble === "key") return "key";
  return connection.folder === null || connection.trouble !== null ? "folder" : "webhook";
}

/** What the rail says of the integrations: something is to be put right, or
 *  how many are connected. */
export const railBadge = (lists: IntegrationsAnswer | null): { fix: boolean; connected: number } => {
  const mine = lists?.connections ?? [];
  return { fix: mine.some((c) => troubleOf(c) !== null), connected: mine.filter((c) => stageOf(c) === "connected").length };
};

/** Why nothing arrives: what the domain says, or, where it says nothing,
 *  that the service signs its calls with another secret than ours. A
 *  connection still being made has only its step to say. */
export type Trouble = IntegrationTrouble | "secret";
export const troubleOf = (connection: Connection): Trouble | null =>
  stageOf(connection) !== "connected" ? null : (connection.trouble ?? (connection.unsigned ? "secret" : null));

/** The tag beside a service's name. */
export function badgeOf(connection: Connection | null): { text: string; tone: "ok" | "warn" } | null {
  if (connection === null) return null;
  if (stageOf(connection) !== "connected") return { text: "Not finished", tone: "warn" };
  switch (troubleOf(connection)) {
    case null:
      return { text: "Connected", tone: "ok" };
    case "key":
      return { text: "Needs a new key", tone: "warn" };
    case "secret":
      return { text: "Needs its secret", tone: "warn" };
    default:
      return { text: "Needs a folder", tone: "warn" };
  }
}

/** What a connection that stopped says of it, and what its button does. */
export function troubleWords(service: ServicePage, connection: Connection, now = Date.now()): { title: string; text: string; button: string } | null {
  const since = connection.troubleAt === null ? "Notes stopped arriving." : `Notes stopped arriving ${whenAt(connection.troubleAt, now)}.`;
  switch (troubleOf(connection)) {
    case null:
      return null;
    case "key":
      return {
        title: `${service.name} no longer accepts your API key`,
        text: `${since} Paste a new key, and the meetings from since then arrive too.`,
        button: "Update key",
      };
    case "folder":
      return {
        title: "You can’t open the folder any more",
        text: `${since} Choose another folder, and the meetings from since then arrive too.`,
        button: "Choose a folder",
      };
    case "full":
      return {
        title: "The folder is full",
        text: `${since} Its section holds all the notes it can. Choose another folder, and the meetings from since then arrive too.`,
        button: "Choose a folder",
      };
    case "secret":
      return {
        title: `${service.name} signs its calls with another secret`,
        text: `Notes don’t arrive until it has the right one. Copy the signing secret into the webhook in ${service.name} again.`,
        button: "Show details",
      };
  }
}

/** "Fireflies’", "Maya Chen’s". */
export const whose = (name: string): string => (/s$/i.test(name) ? `${name}’` : `${name}’s`);

/** Whose account a connection is with, as its done step says it. */
export const accountLine = (service: ServicePage, connection: Connection): string => {
  const who = connection.account.name || connection.account.email;
  return `${who === "" ? "Your" : whose(who)} ${service.name} account`;
};

/* ---------- What it brought in ---------- */

/** One of the recent meetings: its words, and what is said of one that is
 *  no note. */
export function itemWords(item: IntegrationItem): { title: string; note: string | null; icon: "note" | "lock" | "wait" } {
  if (item.state === "in") return { title: item.title ?? "A meeting", note: null, icon: "note" };
  if (item.state === "left") {
    return item.why === "private"
      ? { title: "A private meeting, left out", note: null, icon: "lock" }
      : { title: item.title ?? "A meeting", note: "Couldn’t be brought in", icon: "wait" };
  }
  return { title: item.title ?? "A meeting", note: item.why === "summary" ? "Waiting for its summary" : "On its way", icon: "wait" };
}

/** The local day `at` falls on, as days before `now`'s: 0 today, 1
 *  yesterday. */
function daysAgo(at: number, now: number): number {
  const day = (ms: number) => {
    const d = new Date(ms);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  };
  return Math.round((day(now) - day(at)) / 86_400_000);
}

const dated = (at: number, now: number): string =>
  new Date(at).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(new Date(at).getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }),
  });

/** When something was, inside a sentence: "today at 14:32", "yesterday at
 *  09:31", "on Dec 3". */
export function whenAt(at: number, now = Date.now()): string {
  const days = daysAgo(at, now);
  return days === 0 ? `today at ${clockTime(at)}` : days === 1 ? `yesterday at ${clockTime(at)}` : `on ${dated(at, now)}`;
}

/** The same at the end of a row: "Today 14:32", "Yesterday 09:31", "Dec 3". */
export function whenRow(at: number, now = Date.now()): string {
  const days = daysAgo(at, now);
  return days === 0 ? `Today ${clockTime(at)}` : days === 1 ? `Yesterday ${clockTime(at)}` : dated(at, now);
}

/* ---------- The folder ---------- */

type Sections = Pick<CloudStatus, "spaces">;

/** Where a folder is here, workspace-relative, from the section it is in
 *  ("" Library) and its path there. Null while that section is not on this
 *  device. */
export function pathOfFolder(cloud: Sections, folder: { space: string; dir: string }): string | null {
  const top = folder.space === "" ? LIBRARY_DIR : cloud.spaces.find((s) => s.id === folder.space)?.path;
  if (!top) return null;
  return folder.dir === "" ? top : `${top}/${folder.dir}`;
}

/** Who can open the folder at `path`: a shared document of the same name
 *  beside it is no section a folder is in. */
const placeOfFolder = (cloud: Sections, path: string) => placeOf({ spaces: cloud.spaces.filter((s) => s.kind !== "document") }, path);

/** The section and the path in it of the folder at `path`, which nobody need
 *  have made. Null for one in no section. */
export function folderAt(cloud: Sections, path: string): { space: string; dir: string } | null {
  const place = placeOfFolder(cloud, path);
  if (place.kind === "nowhere") return null;
  const [space, top] = place.kind === "library" ? ["", LIBRARY_DIR] : [place.space.id, place.space.path];
  return { space, dir: path.slice(top.length + 1) };
}

/** A folder as the page names it: "Library / Sales / Calls". */
export const folderWords = (path: string): string => path.split("/").join(" / ");

/** "Everyone in Acme", "Only you", "You and 2 others". */
export const whoOpens = (cloud: CloudStatus, path: string): string => audienceLine(cloud, placeOfFolder(cloud, path));

/** A private library's folders wear its lock, as in the sidebar. */
export const folderIcon = (cloud: Sections, path: string): "folder" | "lock" => (placeOfFolder(cloud, path).kind === "team" ? "lock" : "folder");

export type FolderChoice = {
  /** Workspace-relative. */
  path: string;
  /** Nobody made it yet: the first note does. */
  fresh: boolean;
};

/** The folder offered first: `name` in My files, which only its person
 *  opens. */
export const offeredFolder = (cloud: Sections, name: string): string =>
  `${cloud.spaces.find((s) => s.kind === "private" && s.path !== "")?.path ?? LIBRARY_DIR}/${name}`;

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** What was typed, as a folder's path: under the section it starts with, or
 *  in My files. Null when it names no folder. */
function typedFolder(cloud: Sections, typed: string): string | null {
  const parts = typed.split("/").map((part) => part.trim()).filter((part) => part !== "");
  if (parts.length === 0) return null;
  const tops = [LIBRARY_DIR, MY_FILES_DIR, SHARED_DIR, ...cloud.spaces.filter((s) => s.kind === "team" && s.path !== "").map((s) => s.path)];
  const top = tops.find((t) => same(t, parts[0]));
  return top ? [top, ...parts.slice(1)].join("/") : offeredFolder(cloud, parts.join("/"));
}

/**
 * The folders to choose from, of the workspace's `folders`
 * (workspace-relative, in the tree's order). With nothing typed: the one
 * offered, whether it is there or not, then the others called `name`, then
 * the rest. Else those whose path holds what was typed, and last what was
 * typed as a new folder, unless there is one.
 */
export function folderChoices(cloud: Sections, folders: string[], name: string, typed: string): FolderChoice[] {
  const there = folders.filter((path) => folderAt(cloud, path) !== null);
  const existing = (path: string): string | undefined => there.find((f) => same(f, path));
  const wanted = typed.trim();
  if (wanted === "") {
    const offered = offeredFolder(cloud, name);
    const first = existing(offered) ?? offered;
    const rest = there.filter((path) => path !== first);
    const named = (path: string) => same(path.slice(path.lastIndexOf("/") + 1), name);
    return [
      { path: first, fresh: existing(offered) === undefined },
      ...[...rest.filter(named), ...rest.filter((path) => !named(path))].map((path) => ({ path, fresh: false })),
    ];
  }
  const plain = wanted.toLowerCase().replace(/\s*\/\s*/g, "/");
  const found = there.filter((path) => path.toLowerCase().includes(plain)).map((path) => ({ path, fresh: false }));
  const made = typedFolder(cloud, wanted);
  return made === null || existing(made) !== undefined || folderAt(cloud, made) === null ? found : [...found, { path: made, fresh: true }];
}
