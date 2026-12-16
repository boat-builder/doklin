// Dates the `@` list offers (src/mentionMenu.ts).
//
// `@today`, `@tomorrow`, `@yesterday`, a weekday (`@friday` is the next
// one), or a typed date. Picking one writes it as words, the way Notion
// does: "November 28, 2026". No record is kept and no `@` stays: a date is
// text, and tells nobody.
//
// What can be typed: a month's name, short or whole, with a day on either
// side of it ("dec 5", "December 5", "5 dec", "5 december", in any case),
// or the day first in numbers: `dd/mm`, `dd/mm/yy`, `dd/mm/yyyy`, and the
// same three with `-`. Nothing else is read as a date. With no year it is
// this year's; `yy` is 20yy; one digit will do for a day or a month; a date
// that doesn't exist offers nothing.
//
// Pure, so it is tested without an editor (verify-harness/people.test.mjs).
// Ported to Swift for a comment's fields on the iPhone
// (ios/DoklinKit/Sources/DoklinKit/Markdown/Dates.swift): change both;
// verify-harness/dates-fixture.json holds them to it.

/** A day: `month` counts from 1. */
export type Day = { year: number; month: number; day: number };

/** What the list offers: what its row says, a few words beside it, and the
 *  date as picking it writes it. */
export type DateOffer = { label: string; hint: string; words: string };

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** How many offers a query gets at most. */
const MOST = 3;

/** A date as it is written: "November 28, 2026". */
export const dateWords = (d: Day): string => `${MONTHS[d.month - 1]} ${d.day}, ${d.year}`;

/** A day as a date tag's chip shows it: "Dec 20", with the year when it
 *  isn't `today`'s, "Dec 20, 2027". */
export const dayShort = (d: Day, today: Day): string =>
  `${MONTHS[d.month - 1].slice(0, 3)} ${d.day}${d.year === today.year ? "" : `, ${d.year}`}`;

/** The day `days` after `d`. */
export function plus(d: Day, days: number): Day {
  const at = new Date(d.year, d.month - 1, d.day + days);
  return { year: at.getFullYear(), month: at.getMonth() + 1, day: at.getDate() };
}

/** The day of the week, Sunday 0. */
export const weekdayOf = (d: Day): number => new Date(d.year, d.month - 1, d.day).getDay();

/** Whether there is such a day. */
function exists(d: Day): boolean {
  if (d.month < 1 || d.month > 12 || d.day < 1) return false;
  return d.day <= new Date(d.year, d.month, 0).getDate();
}

/** The month a name means, counted from 1: its whole name or its first
 *  three letters, in any case. 0 for anything else. */
function monthNamed(word: string): number {
  const w = word.toLowerCase();
  return MONTHS.findIndex((m) => m.toLowerCase() === w || m.slice(0, 3).toLowerCase() === w) + 1;
}

/** The date typed, when `q` is one. */
function typed(q: string, today: Day): Day | null {
  const named = /^([a-z]+) (\d{1,2})$/i.exec(q) ?? null;
  const dayFirst = named ? null : /^(\d{1,2}) ([a-z]+)$/i.exec(q);
  if (named || dayFirst) {
    const month = monthNamed(named ? named[1] : dayFirst![2]);
    const d = { year: today.year, month, day: Number(named ? named[2] : dayFirst![1]) };
    return month > 0 && exists(d) ? d : null;
  }
  const numbers = /^(\d{1,2})([/-])(\d{1,2})(?:\2(\d{2}|\d{4}))?$/.exec(q);
  if (!numbers) return null;
  const year = numbers[4] === undefined ? today.year : numbers[4].length === 2 ? 2000 + Number(numbers[4]) : Number(numbers[4]);
  const d = { year, month: Number(numbers[3]), day: Number(numbers[1]) };
  return exists(d) ? d : null;
}

/**
 * The dates `query` (what follows the `@`) can mean on the day `today`.
 * With nothing typed: today. A word that starts "today", "tomorrow",
 * "yesterday" or a weekday offers those, a weekday being the next one after
 * today. A typed date offers itself.
 */
export function datesFor(query: string, today: Day): DateOffer[] {
  const q = query.trim().replace(/\s+/g, " ");
  const offer = (label: string, d: Day): DateOffer => ({ label, hint: dateWords(d), words: dateWords(d) });
  if (q === "") return [offer("Today", today)];
  if (/^[a-z]+$/i.test(q)) {
    const low = q.toLowerCase();
    const named: [string, Day][] = [
      ["Today", today],
      ["Tomorrow", plus(today, 1)],
      ["Yesterday", plus(today, -1)],
    ];
    for (let ahead = 1; ahead <= 7; ahead += 1) {
      const d = plus(today, ahead);
      named.push([WEEKDAYS[weekdayOf(d)], d]);
    }
    return named
      .filter(([label]) => label.toLowerCase().startsWith(low))
      .slice(0, MOST)
      .map(([label, d]) => offer(label, d));
  }
  const d = typed(q, today);
  return d ? [{ label: dateWords(d), hint: WEEKDAYS[weekdayOf(d)], words: dateWords(d) }] : [];
}

/**
 * Whether `query` is the start of a typed date that what is typed next
 * could finish: "5 ", "5 de", "dec ", "5/", "05-12-". The list stays open
 * through it, though it offers nothing yet: a date has a space in it, and a
 * space with nothing to pick otherwise ends the list.
 */
export function dateBegun(query: string): boolean {
  const q = query.replace(/\s+/g, " ").replace(/^ /, "").toLowerCase();
  const dayFirst = /^\d{1,2} ([a-z]*)$/.exec(q);
  if (dayFirst) return MONTHS.some((m) => m.toLowerCase().startsWith(dayFirst[1]));
  const named = /^([a-z]+) \d{0,2}$/.exec(q);
  if (named) return monthNamed(named[1]) > 0;
  return /^\d{1,2}([/-](\d{1,2}([/-]\d{0,4})?)?)?$/.test(q);
}

/** Today, as this device has it. */
export function todayHere(): Day {
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
}

/* ---------- A day in a date tag's line, and the words that name one ---------- */

const two = (n: number) => String(n).padStart(2, "0");

/** A day as a date tag's line holds it: "2026-12-20", the date YAML and
 *  every Markdown tool read, which sorts as text. */
export const isoDay = (d: Day): string => `${String(d.year).padStart(4, "0")}-${two(d.month)}-${two(d.day)}`;

/** The day a line's value holds, when it is a day written "2026-12-20" that
 *  exists: nothing else is one. */
export function dayOfIso(value: string): Day | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const d = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
  return exists(d) ? d : null;
}

/**
 * The day `words` name, whole: a day written "2026-12-20", `today`,
 * `tomorrow`, `yesterday`, a weekday (the next one, as the `@` list's), the
 * words the `@` list writes ("December 20, 2026"), or a date typed as it
 * reads one ("dec 20", "20/12/2026"). Any case.
 * Where a filter or a date tag's picker takes words; never a part of a word,
 * which only the `@` list offers from.
 */
export function dayNamed(words: string, today: Day): Day | null {
  const q = words.trim().replace(/\s+/g, " ");
  const iso = dayOfIso(q);
  if (iso) return iso;
  const low = q.toLowerCase();
  if (low === "today") return today;
  if (low === "tomorrow") return plus(today, 1);
  if (low === "yesterday") return plus(today, -1);
  for (let ahead = 1; ahead <= 7; ahead += 1) {
    const d = plus(today, ahead);
    if (WEEKDAYS[weekdayOf(d)].toLowerCase() === low) return d;
  }
  // The words the `@` list writes: "December 20, 2026".
  const written = /^([a-z]+) (\d{1,2}), (\d{4})$/i.exec(q);
  if (written) {
    const d = { year: Number(written[3]), month: monthNamed(written[1]), day: Number(written[2]) };
    return d.month > 0 && exists(d) ? d : null;
  }
  return typed(q, today);
}
