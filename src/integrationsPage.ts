// What the Cloud window's Integrations page says and works out, apart from
// how it is drawn (CloudIntegrations.tsx): each service's own words and
// addresses, and how far a connection has come. Which folders its notes can
// go in is src/cloudFolders.ts's. Pure, so it is tested without a page
// (verify-harness/integrations.test.mjs). The iPhone's screens say the same
// by the same rules (`IntegrationWords`,
// ios/DoklinKit/Sources/DoklinKit/Models/Integrations.swift): change both.

import type { Connection, IntegrationItem, IntegrationTrouble, IntegrationsAnswer } from "../cloud-worker/src/wire";
import { whenAt } from "./cloud";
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
  /** A note of its, as its page draws one: what its link is called, how long
   *  it says the meeting was, where its first way in tells that, and its
   *  headings. */
  note: { link: string; length: string | null; headings: [string, string] };
  features: { icon: "list" | "folder" | "lock" | "wait"; title: string; text: string }[];
  /** The ways to its account, one at least: signing in to it in the browser,
   *  after which it is asked for what is new every so often, or an API key
   *  its person makes there, `where` in words, and it calls. The first is
   *  offered first, and `better` is what the key gives over it. `none` is
   *  said while nothing has come in. */
  signIn: { none: string } | null;
  key: { url: string; where: string; better: string | null; none: string } | null;
  /** Where its person adds the webhook, and what they tick there. Null: there
   *  is none to add, since a key makes its own. */
  webhook: { url: string; events: string[] } | null;
  /** What comes in can be limited to folders its person has there. */
  limits: boolean;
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
    note: { link: "Recording in Fireflies", length: "42 minutes", headings: ["Summary", "Action items"] },
    features: [
      { icon: "list", title: "Summary, action items and transcript", text: "With who said what, when, and a link to the recording." },
      { icon: "folder", title: "In the folder you choose", text: "Everyone who can open that folder can read the notes." },
      { icon: "lock", title: "Private meetings stay out", text: "Unless you turn them on in the settings." },
    ],
    signIn: null,
    key: {
      url: "https://app.fireflies.ai/integrations/custom/fireflies",
      where: "Copy it from Fireflies, under Integrations, Fireflies API.",
      better: null,
      none: "None yet. The next meeting you organise is a note here a few minutes after it ends.",
    },
    webhook: { url: "https://app.fireflies.ai/integrations/api/webhook", events: ["meeting.transcribed", "meeting.summarized"] },
    limits: false,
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
    needs: "A Granola account. A free one will do. An API key needs a Business or Enterprise plan.",
    arrives: "When Granola has written up a meeting you recorded, Doklin fetches it at its next check, or at once with an API key.",
    note: { link: "Notes in Granola", length: null, headings: ["Summary", "Next steps"] },
    features: [
      { icon: "list", title: "The summary Granola wrote", text: "With who was there, and a link to the meeting in Granola. With an API key, the transcript too." },
      { icon: "folder", title: "In the folder you choose", text: "Everyone who can open that folder can read the notes." },
      { icon: "wait", title: "Every 3 hours, or as often as you like", text: "And at once when you press Check now. With an API key, always at once." },
    ],
    signIn: { none: "None yet. The next meeting you record is a note here at the first check after Granola has written its summary." },
    key: {
      url: "https://grano.la/app?path=%2Fsettings%2Fintegrations%2Fapi-keys",
      where: "Make a key in the Granola app, under Connect, Personal API keys, with access to your personal notes.",
      better: "On a Business or Enterprise plan, an API key brings each meeting in as soon as Granola has written it up, with its transcript.",
      none: "None yet. The next meeting you record is a note here as soon as Granola has written its summary.",
    },
    webhook: null,
    limits: true,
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

/** The way to its account offered first. */
export const firstWay = (service: ServicePage): Connection["how"] => (service.signIn ? "signin" : "key");

export const KEY_INSTEAD = "Use an API key";
export const signInInstead = (service: ServicePage): string => `Sign in to ${service.name} instead`;

/** Over the button that opens its page to sign in on. */
export const signInHint = (service: ServicePage, workspace: string): string =>
  `Sign in to ${service.name} on the page that opens and let Doklin read your meetings, then come back here. ${workspace} keeps the sign-in encrypted.`;

/** What disconnecting does. */
export const leaveWords = (service: ServicePage, connection: Connection, workspace: string): string =>
  `New meetings stop arriving, and ${workspace} ${connection.how === "signin" ? `signs out of ${service.name}` : "forgets your API key"}. The notes you have stay where they are.`;

/* ---------- How far a connection has come ---------- */

/** Whether its person adds a webhook for it, by hand. */
const callsByHand = (connection: Connection): boolean => connection.how === "key" && serviceOf(connection)?.webhook != null;

/** The step a connection waits on, or `connected`. It is made of the account
 *  (there is a connection), the folder, and, for a service whose webhook its
 *  person adds, its first signed call. Until the last of them, an account or
 *  a folder that stopped working is a step to take again. */
export type Stage = "account" | "folder" | "webhook" | "connected";
export function stageOf(connection: Connection | null): Stage {
  if (connection === null) return "account";
  if (connection.folder !== null && (connection.heardAt !== null || !callsByHand(connection))) return "connected";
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
  stageOf(connection) !== "connected" ? null : (connection.trouble ?? (connection.unsigned && callsByHand(connection) ? "secret" : null));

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
/** One that is asked looks again at a meeting put in a folder later; one that
 *  calls says it once. */
export const onlyHint = (service: ServicePage, connection: Connection): string =>
  `Which of your ${service.name} folders meetings come from.${connection.how === "key" ? ` A meeting has to be in one by the time ${service.name} writes its summary.` : ""}`;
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

/** Of the webhook a key made: that it is there, and when it was last used. */
export const madeWords = (service: ServicePage, connection: Connection, now = Date.now()): string =>
  `Doklin made it in ${service.name} with your key.${connection.heardAt === null ? "" : ` Last heard from ${service.name} ${whenAt(connection.heardAt, now)}.`}`;

/* ---------- What it brought in ---------- */

/** Said while nothing has come in. */
export const noneWords = (service: ServicePage, connection: Connection): string => (connection.how === "signin" ? service.signIn : service.key)?.none ?? "None yet.";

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
