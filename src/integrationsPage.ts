// What the Cloud window's Integrations page says and works out, apart from
// how it is drawn (CloudIntegrations.tsx): each service's own words and
// addresses, how far a connection has come, which folders its notes can go
// in, and when something was. Pure, so it is tested without a page
// (verify-harness/integrations.test.mjs). The iPhone's screens say the same
// by the same rules (`IntegrationWords`, `IntegrationFolders`,
// ios/DoklinKit/Sources/DoklinKit/Models/Integrations.swift): change both.

import type { Connection, IntegrationItem, IntegrationTrouble, IntegrationsAnswer } from "../cloud-worker/src/wire";
import { LIBRARY_DIR, MY_FILES_DIR, SHARED_DIR, audienceLine, clockTime, placeOf, type CloudStatus } from "./cloud";
import { CHECK_EVERY, INTEGRATIONS, ONLY_MOST, type IntegrationId } from "./integrations";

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
  /** How a thing gets here, the start of its story (`serviceStory`). */
  arrives: string;
  /** A note of its, as its page draws one: what its link is called, and its
   *  headings. */
  note: { link: string; headings: [string, string] };
  features: { icon: "list" | "folder" | "lock" | "wait"; title: string; text: string }[];
  /** Said while it has brought nothing in. */
  none: string;
  /** Its account is reached by an API key its person makes there: where, and
   *  in words how to get there. Null: they sign in to it in the browser, and
   *  it is asked for what is new every so often. */
  key: { url: string; where: string } | null;
  /** Where its person adds the webhook, and what they tick there. Null: there
   *  is none to add. */
  webhook: { url: string; events: string[] } | null;
  /** What is in the notes only once its person turns it on. */
  extra: { what: "private" | "typed"; label: string; hint: string };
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
    arrives: "When a meeting you organised is over, Fireflies sends it here.",
    note: { link: "Recording in Fireflies", headings: ["Summary", "Action items"] },
    features: [
      { icon: "list", title: "Summary, action items and transcript", text: "With who said what, when, and a link to the recording." },
      { icon: "folder", title: "In the folder you choose", text: "Everyone who can open that folder can read the notes." },
      { icon: "lock", title: "Private meetings stay out", text: "Unless you turn them on in the settings." },
    ],
    none: "None yet. The next meeting you organise is a note here a few minutes after it ends.",
    key: { url: "https://app.fireflies.ai/integrations/custom/fireflies", where: "Copy it from Fireflies, under Integrations, Fireflies API." },
    webhook: { url: "https://app.fireflies.ai/integrations/api/webhook", events: ["meeting.transcribed", "meeting.summarized"] },
    extra: { what: "private", label: "Include private meetings", hint: "Meetings that only you, or only their participants, can open in Fireflies." },
    folder: "Meetings",
  },
  granola: {
    id: "granola",
    name: "Granola",
    about: "Meeting notes",
    does: "Every meeting you record, as a note with the summary Granola wrote.",
    category: "Meetings",
    website: { label: "granola.ai", url: "https://www.granola.ai" },
    may: "Read your Granola meetings. It changes nothing there.",
    needs: "A Granola account. A free one will do.",
    arrives: "When Granola has written up a meeting you recorded, Doklin fetches it at its next check.",
    note: { link: "Notes in Granola", headings: ["Summary", "Next steps"] },
    features: [
      { icon: "list", title: "The summary Granola wrote", text: "With who was there, and a link to the meeting in Granola." },
      { icon: "folder", title: "In the folder you choose", text: "Everyone who can open that folder can read the notes." },
      { icon: "wait", title: "Every 3 hours, or as often as you like", text: "And at once when you press Check now." },
    ],
    none: "None yet. The next meeting you record is a note here at the first check after Granola has written its summary.",
    key: null,
    webhook: null,
    extra: { what: "typed", label: "Include what you typed", hint: "Your own notes in Granola, under its summary." },
    folder: "Meetings",
  },
};

/** The service of a connection, or null for one only a newer Doklin knows. */
export const serviceOf = (connection: Connection): ServicePage | null => INTEGRATIONS.find((one) => one.id === connection.service) ? SERVICES[connection.service] : null;

export const integrationsLede = (workspace: string): string => `Connect the tools you use, and what they make arrives in ${workspace} as notes.`;

/** What a service does here, on its page before it is connected. */
export const serviceStory = (service: ServicePage, workspace: string): string =>
  `${service.arrives} In ${workspace} it becomes an ordinary note: searchable, on all your devices, and there for your agents to read.`;

/** Over its steps: how much there is to do. */
export const stepsLine = (service: ServicePage): string => (service.webhook === null ? "Two steps, about a minute." : "Three steps, about two minutes.");

/** Over the button that opens its page to sign in on. */
export const signInHint = (service: ServicePage, workspace: string): string =>
  `Sign in to ${service.name} on the page that opens and let Doklin read your meetings, then come back here. ${workspace} keeps the sign-in encrypted.`;

/** What disconnecting does. */
export const leaveWords = (service: ServicePage, connection: Connection, workspace: string): string =>
  `New meetings stop arriving, and ${workspace} ${connection.how === "signin" ? `signs out of ${service.name}` : "forgets your API key"}. The notes you have stay where they are.`;

/* ---------- How far a connection has come ---------- */

/** The step a connection waits on, or `connected`. It is made of the account
 *  (there is a connection), the folder, and, for a service that calls, its
 *  first signed call. Until the last of them, an account or a folder that
 *  stopped working is a step to take again. */
export type Stage = "account" | "folder" | "webhook" | "connected";
export function stageOf(connection: Connection | null): Stage {
  if (connection === null) return "account";
  if (connection.folder !== null && (connection.how === "signin" || connection.heardAt !== null)) return "connected";
  if (connection.trouble === "key" || connection.trouble === "signin") return "account";
  return connection.folder === null || connection.trouble !== null ? "folder" : "webhook";
}

/** What the rail says of the integrations: something is to be put right, or
 *  how many are connected. */
export const railBadge = (lists: IntegrationsAnswer | null): { fix: boolean; connected: number } => {
  const mine = lists?.connections.filter((c) => serviceOf(c) !== null) ?? [];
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
    case "signin":
      return { text: "Signed out", tone: "warn" };
    case "down":
      return { text: "Not answering", tone: "warn" };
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
    case "signin":
      return {
        title: `${service.name} signed you out`,
        text: `${since} Sign in again, and the meetings from since then arrive too.`,
        button: "Sign in",
      };
    case "down":
      return {
        title: `${service.name} isn’t answering`,
        text: `${since} Doklin keeps trying, and the meetings from since then arrive once it answers.`,
        button: "Check now",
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

/* ---------- Asking it for what is new ---------- */

export const CHECK_LABEL = "Check for new meetings";

/** How often a service is asked, by name. */
export const everyWords = (minutes: number): string =>
  minutes === 1440 ? "Once a day" : minutes === 60 ? "Every hour" : minutes > 60 ? `Every ${minutes / 60} hours` : `Every ${minutes} minutes`;

export const EVERY_CHOICES = CHECK_EVERY.map((minutes) => ({ minutes, words: everyWords(minutes) }));

/** How far off a check is: "in a few minutes", "in about 3 hours". */
function soon(at: number, now: number): string {
  const minutes = (at - now) / 60_000;
  if (minutes <= 5) return "in a few minutes";
  if (minutes < 55) return `in about ${Math.round(minutes / 5) * 5} minutes`;
  return minutes < 90 ? "in about an hour" : `in about ${Math.round(minutes / 60)} hours`;
}

/** When it was last asked, and when it is asked next. */
export function checkedWords(connection: Connection, now = Date.now()): string {
  const { last, next } = connection.checks ?? { last: null, next: null };
  const then = next === null ? "" : soon(next, now);
  if (last === null) return then === "" ? "Not checked yet." : `The first check is ${then}.`;
  return `Last checked ${whenAt(last, now)}.${then === "" ? "" : ` The next check is ${then}.`}`;
}

/** Whether Check now, which made `after` of `before`, got no answer. What
 *  its person is to put right first says so itself. */
export const unanswered = (before: Connection, after: Connection): boolean =>
  (after.trouble === null || after.trouble === "down") && after.waiting >= before.waiting && after.checks?.last === before.checks?.last;
export const unansweredWords = (service: ServicePage): string => `${service.name} didn’t answer. Doklin tries again within half an hour.`;

export const onlyLabel = (service: ServicePage): string => `${service.name} folders`;
export const onlyHint = (service: ServicePage): string => `Which of your ${service.name} folders meetings come from.`;
export const ONLY_ALL = "All meetings";
export const onlyFull = (only: Connection["only"]): boolean => only.length >= ONLY_MOST;
export const ONLY_FULL = `${ONLY_MOST} folders at most.`;

/** The folders there it is limited to, as its button says them. */
export const onlyWords = (only: Connection["only"]): string => (only.length === 0 ? ONLY_ALL : only.length === 1 ? only[0].name : `${only.length} folders`);

/** The folders there to choose from: those there are, and any chosen that is
 *  gone since, to take off. */
export const onlyChoices = (there: Connection["only"], only: Connection["only"]): Connection["only"] => [
  ...there,
  ...only.filter((one) => !there.some((t) => t.id === one.id)),
];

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
