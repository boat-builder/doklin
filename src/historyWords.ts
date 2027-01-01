// How a document's history reads: its days and times, who made a version,
// and what a restore says it did. The words are the iPhone's too
// (`HistoryWords`, ios/DoklinKit/Sources/DoklinKit/Models/HistoryWords.swift)
// — change both.

import type { FileVersion, VersionAt } from "./versions";

/** Whoever an id names: a person or an agent of the workspace. */
export type Maker = { name: string; agent: boolean; me: boolean };

/* ---------- Days and times ---------- */

const DAY_MS = 24 * 60 * 60 * 1000;

const startOfDay = (ms: number) => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

const daysAgo = (ms: number, now: number) => Math.round((startOfDay(now) - startOfDay(ms)) / DAY_MS);

/** A day this close is known without its year. */
const near = (ms: number, now: number) => daysAgo(ms, now) < 180;

/** "Today" / "Yesterday" / "Tue, Dec 29" / "Dec 29, 2025": the heading a
 *  day's versions sit under. */
export function dayLabel(ms: number, now = Date.now()): string {
  const days = daysAgo(ms, now);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return new Date(ms).toLocaleDateString(undefined, {
    weekday: near(ms, now) ? "short" : undefined,
    day: "numeric",
    month: "short",
    year: near(ms, now) ? undefined : "numeric",
  });
}

export const timeLabel = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** "today, 10:42 AM", in the middle of a sentence. */
export function momentLabel(ms: number, now = Date.now()): string {
  const day = dayLabel(ms, now);
  return `${daysAgo(ms, now) <= 1 ? day.toLowerCase() : day}, ${timeLabel(ms)}`;
}

/** The same where today goes without saying: "10:42 AM". */
const shortMoment = (ms: number, now: number): string => (daysAgo(ms, now) <= 0 ? timeLabel(ms) : momentLabel(ms, now));

/** Newest first, grouped into days. Today and yesterday are open: that is
 *  where a reader is looking for "the one from just before lunch". */
export function groupByDay<T extends { ts: number }>(versions: T[], now = Date.now()) {
  const groups: { day: number; label: string; versions: T[] }[] = [];
  for (const version of versions) {
    const day = startOfDay(version.ts);
    const last = groups[groups.length - 1];
    if (last && last.day === day) last.versions.push(version);
    else groups.push({ day, label: dayLabel(version.ts, now), versions: [version] });
  }
  return groups;
}

export const isRecent = (day: number, now = Date.now()) => startOfDay(now) - day <= DAY_MS;

export const versionsCount = (n: number): string => (n === 1 ? "1 version" : `${n} versions`);

/** How far back a document's versions go, under the list of them. */
export function goesBack(oldest: number, now = Date.now()): string {
  const day = new Date(oldest).toLocaleDateString(undefined, { day: "numeric", month: "short", year: near(oldest, now) ? undefined : "numeric" });
  return `Versions go back to ${day}`;
}

/* ---------- The list ---------- */

export const HISTORY_TITLE = "Version history";
export const HISTORY_PROMISE = "Restoring never removes a version, so you can always come back.";
export const HISTORY_EMPTY = "No versions of this document yet. One is kept a couple of minutes after you stop typing.";
export const HISTORY_PARTIAL =
  "The workspace’s domain isn’t answering, so versions made by other people and on other devices may be missing.";

/** Whose version it is, as its row says it: a person or an agent where the
 *  domain says, else the device that kept it. */
export function rowName(version: Pick<FileVersion, "device">, maker: Maker | null): string {
  if (maker) return maker.me ? "You" : maker.name;
  return version.device ? `On ${version.device}` : "Someone";
}

/** "Restored from 10:42 AM", on a version that is an earlier one again. */
export const restoredFrom = (version: Pick<FileVersion, "ts" | "restoredFrom">): string | null =>
  version.restoredFrom === null ? null : `Restored from ${shortMoment(version.restoredFrom, version.ts)}`;

/* ---------- One version, and putting it back ---------- */

const possessive = (maker: Maker | null, start: boolean): string => {
  if (!maker) return start ? "The version" : "the version";
  if (maker.me) return start ? "Your version" : "your version";
  return `${maker.name}’s version`;
};

/** What the banner over an old version calls it, before its moment: "Your
 *  version", "“Before the rewrite”, Maya Chen’s version". */
export const versionName = (label: string | null, maker: Maker | null): string =>
  label === null ? possessive(maker, true) : `“${label}”, ${possessive(maker, false)}`;

/** What a restore did. `replaced`: whoever made the version it took the
 *  place of; undefined where there was none. */
export function restoredWords(version: VersionAt, maker: Maker | null, replaced: Maker | null | undefined, now = Date.now()): string {
  const did = `Restored ${possessive(maker, false)} from ${shortMoment(version.ts, now)}.`;
  if (replaced === undefined) return did;
  const left = replaced === null ? "What it replaced" : replaced.me ? "The version you had" : `${replaced.name}’s version`;
  return `${did} ${left} is still in the history.`;
}
