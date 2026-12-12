// The usage view's numbers and words (UsageView.tsx), out of the worker's
// answer (`UsageAnswer`, cloud-worker/src/wire.ts): what the Cloudflare
// account used, against what its plan allows. The iPhone says the same
// (`UsageWords`, ios/DoklinKit/Sources/DoklinKit/Models/Usage.swift):
// change both.

import type { UsageAllowance, UsageAnswer, UsageShare } from "../cloud-worker/src/wire";

/** The measures counted a day, and what each is called. */
export type DailyKey = "rowsWritten" | "rowsRead" | "requests";

export const DAILY: Record<DailyKey, { title: string; unit: string }> = {
  rowsWritten: { title: "Database rows written", unit: "rows" },
  rowsRead: { title: "Database rows read", unit: "rows" },
  requests: { title: "Requests", unit: "requests" },
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A count as the view prints it: in full under 10,000, then 12.3K, 4.2M, 25B. */
export function count(n: number): string {
  const steps: [number, string][] = [
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "K"],
  ];
  if (n < 10_000) return Math.round(n).toLocaleString("en-US");
  for (const [size, suffix] of steps) {
    if (n >= size) {
      const v = n / size;
      return `${v >= 100 ? Math.round(v) : Math.round(v * 10) / 10}${suffix}`;
    }
  }
  return Math.round(n).toLocaleString("en-US");
}

/** An allowance in words: 100,000, 5 million, 25 billion. */
export function amount(n: number): string {
  if (n >= 1e9 && n % 1e8 === 0) return `${n / 1e9} billion`;
  if (n >= 1e6 && n % 1e5 === 0) return `${n / 1e6} million`;
  return n.toLocaleString("en-US");
}

/** Bytes, in Cloudflare's decimal units: 12 KB, 7.5 MB, 86 MB, 10 GB. */
export function bytes(n: number): string {
  const units: [number, string][] = [
    [1e9, "GB"],
    [1e6, "MB"],
    [1e3, "KB"],
  ];
  for (const [size, unit] of units) {
    if (n >= size) {
      const v = n / size;
      return `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10} ${unit}`;
    }
  }
  return `${Math.round(n)} bytes`;
}

/** `n` as a share of `of`: 62%, 1.3%, under 0.1%, 0%. */
export function percent(n: number, of: number): string {
  if (of <= 0 || n <= 0) return "0%";
  const p = (n / of) * 100;
  if (p < 0.1) return "under 0.1%";
  if (p < 10) return `${Math.round(p * 10) / 10}%`;
  return `${Math.round(p)}%`;
}

/** "Dec 10" from "2026-12-10" — or "Today" for the answer's last day. */
export function dayName(day: string, today?: string): string {
  if (day === today) return "Today";
  const [, m, d] = day.split("-").map(Number);
  return `${MONTHS[m - 1] ?? "?"} ${d}`;
}

/** What the plan allows of a measure, in words: "100,000 a day",
 *  "10 million included a month". */
export function allowanceWords(a: UsageAllowance): string {
  return a.per === "day" ? `${amount(a.amount)} a day` : `${amount(a.amount)} included a month`;
}

/** How far back the view looks: the last 24 hours by the hour, or the last
 *  7 or 31 UTC days by the day — all out of the one answer. */
export type Range = "day" | "week" | "month";

export const RANGES: { key: Range; label: string }[] = [
  { key: "day", label: "1 day" },
  { key: "week", label: "1 week" },
  { key: "month", label: "1 month" },
];

/** What an hour is called: its start, in this device's time. */
export type HourName = (ms: number) => string;

/** One column of a chart and one row of the table: a UTC day, or an hour of
 *  the last day. `now` is the last, still counting. */
export type Slot = {
  key: string;
  label: string;
  now: boolean;
  requests: UsageShare;
  cutOff: number;
  cpuMedian: number | null;
  cpuSlowest: number | null;
  rowsRead: UsageShare;
  rowsWritten: UsageShare;
};

export const allowanceOf = (u: UsageAnswer, key: DailyKey): UsageAllowance => u.allowances[key];

/** The answer's last day: today, so far. */
export const todayOf = (u: UsageAnswer) => u.days[u.days.length - 1];

/** The columns a range shows, oldest first. */
export function slots(u: UsageAnswer, range: Range, hourName: HourName): Slot[] {
  if (range === "day") {
    return u.hours.map(({ hour, ...counts }, i) => {
      const now = i === u.hours.length - 1;
      return { ...counts, key: String(hour), label: now ? "This hour" : hourName(hour), now };
    });
  }
  const today = todayOf(u).day;
  return (range === "week" ? u.days.slice(-7) : u.days).map(({ day, ...counts }) => ({
    ...counts,
    key: day,
    label: dayName(day, today),
    now: day === today,
  }));
}

/** When a column was, in a sentence: "on Dec 10", "today", "at 5:30 AM". */
function when(slot: Slot, range: Range, hourName: HourName): string {
  if (range === "day") return `at ${hourName(Number(slot.key))}`;
  return slot.now ? "today" : `on ${slot.label}`;
}

/** What a range covers, in a sentence: "in the last 24 hours". */
const span = (range: Range, n: number): string => (range === "day" ? "in the last 24 hours" : `in these ${n} days`);

/** The account's busiest column for a measure — the latest of equals — or
 *  null when every one counted nothing. */
export function busiest(columns: Slot[], key: DailyKey): { slot: Slot; value: number } | null {
  let best: { slot: Slot; value: number } | null = null;
  for (const slot of columns) {
    const value = slot[key].account;
    if (value > 0 && (!best || value >= best.value)) best = { slot, value };
  }
  return best;
}

/** The account's count of a measure over the UTC month so far. */
export function monthSoFar(u: UsageAnswer, key: DailyKey): number {
  return u.days.filter((d) => d.day >= u.month).reduce((sum, d) => sum + d[key].account, 0);
}

/** The line beside a measure's title. On a plan whose allowance is a day's,
 *  today against it, and the range's busiest day — or, by the hour, the
 *  last 24 hours; on one whose allowance is a month's, the month so far. */
export function dailySummary(u: UsageAnswer, key: DailyKey, range: Range, hourName: HourName): string {
  const allowance = allowanceOf(u, key);
  const columns = slots(u, range, hourName);
  const lastDay = range === "day" ? `${count(columns.reduce((sum, s) => sum + s[key].account, 0))} in the last 24 hours` : null;
  if (allowance.per === "month") {
    const month = monthSoFar(u, key);
    const so = `${count(month)} this month, ${percent(month, allowance.amount)} of ${amount(allowance.amount)} included`;
    return lastDay ? `${lastDay} · ${so}` : so;
  }
  const today = todayOf(u)[key].account;
  if (lastDay) return `Today so far ${count(today)}, ${percent(today, allowance.amount)} of the day’s ${amount(allowance.amount)} · ${lastDay}`;
  const top = busiest(columns, key);
  const so = `Today ${count(today)}`;
  if (!top) return so;
  return `${so} · busiest ${count(top.value)} on ${top.slot.label}, ${percent(top.value, allowance.amount)} of the day’s ${amount(allowance.amount)}`;
}

/** Whether others on the account hold enough of a share to say this
 *  domain's part apart: a hundredth of it or more. */
export const othersHold = (s: UsageShare): boolean => s.account - s.domain >= s.account / 100 && s.account > s.domain;

/** Whether any of the account's count of a measure is another worker's,
 *  database's or bucket's: then the view tells this domain's part apart. */
export const othersCount = (columns: Slot[], key: DailyKey): boolean => columns.some((s) => s[key].account > s[key].domain);

/** Cloudflare's own count of the worker's requests it cut off, in the range. */
export function cutOffWords(u: UsageAnswer, range: Range, hourName: HourName): string {
  const columns = slots(u, range, hourName);
  const cut = columns.filter((s) => s.cutOff > 0).reverse();
  if (cut.length === 0) return `Cloudflare cut off none of the worker’s requests ${span(range, columns.length)}.`;
  const total = cut.reduce((sum, s) => sum + s.cutOff, 0);
  const listed = cut.slice(0, 4).map((s) => `${count(s.cutOff)} ${when(s, range, hourName)}`);
  const unit = range === "day" ? "hour" : "day";
  const more = cut.length > 4 ? `, and ${cut.length - 4} more ${unit}${cut.length - 4 === 1 ? "" : "s"}` : "";
  return `Cloudflare cut off ${count(total)} of the worker’s request${total === 1 ? "" : "s"} ${span(range, columns.length)}: ${listed.join(", ")}${more}.`;
}

/** A CPU time, in ms. */
export const ms = (v: number): string => `${v < 10 ? Math.round(v * 10) / 10 : Math.round(v)} ms`;

/** The line beside the CPU chart's title: the last column with any. */
export function cpuSummary(u: UsageAnswer, range: Range, hourName: HourName): string {
  const columns = slots(u, range, hourName);
  const last = [...columns].reverse().find((s) => s.cpuMedian !== null && s.cpuSlowest !== null);
  if (!last) return `No requests ${span(range, columns.length)}`;
  return `${last.label}: half under ${ms(last.cpuMedian!)}, the slowest 1% over ${ms(last.cpuSlowest!)}`;
}

/** What the CPU chart's line means, on a plan that has one. */
export function cpuNote(u: UsageAnswer): string | null {
  const limit = u.allowances.cpuMs;
  return limit === null
    ? null
    : `Workers Free stops a request past ${limit} ms of CPU and answers it with an error, so a day whose slowest 1% passes the line is a day some were cut off or close to it.`;
}

/** The database's size against what one may hold, and the account's when
 *  it has others. */
export function databaseWords(u: UsageAnswer): { line: string; account: string | null } {
  const a = u.allowances;
  return {
    line: `${bytes(u.database.domain)} of ${bytes(a.database)}, ${percent(u.database.domain, a.database)}`,
    account: othersHold(u.database)
        ? `Every database on the account: ${bytes(u.database.account)} of ${bytes(a.databases)}, ${percent(u.database.account, a.databases)}`
        : null,
  };
}

/** One of R2's meters: what is stored, or a class of operations this month. */
export type Meter = { title: string; value: number; of: number; line: string; note: string | null };

/** R2's three: storage, writes and reads this month — the account's, which
 *  the free allowance is, with this domain's part when others share it. */
export function bucketMeters(u: UsageAnswer): Meter[] {
  const a = u.allowances;
  const part = (s: UsageShare, say: (n: number) => string) => (othersHold(s) ? `This domain’s part: ${say(s.domain)}.` : null);
  const objects = `${u.objects.toLocaleString("en-US")} object${u.objects === 1 ? "" : "s"} in this domain’s bucket.`;
  return [
    {
      title: "Stored",
      value: u.bucket.account,
      of: a.bucket,
      line: `${bytes(u.bucket.account)} of ${bytes(a.bucket)} free, ${percent(u.bucket.account, a.bucket)}`,
      note: [part(u.bucket, bytes), objects].filter(Boolean).join(" "),
    },
    {
      title: "Writes this month (class A)",
      value: u.classA.account,
      of: a.classA,
      line: `${count(u.classA.account)} of ${amount(a.classA)} free, ${percent(u.classA.account, a.classA)}`,
      note: part(u.classA, count),
    },
    {
      title: "Reads this month (class B)",
      value: u.classB.account,
      of: a.classB,
      line: `${count(u.classB.account)} of ${amount(a.classB)} free, ${percent(u.classB.account, a.classB)}`,
      note: part(u.classB, count),
    },
  ];
}

/** How full a meter is, for its colour: past 80% needs watching, past 100%
 *  is over. */
export function level(value: number, of: number): "ok" | "near" | "over" {
  const p = of > 0 ? value / of : 0;
  return p >= 1 ? "over" : p >= 0.8 ? "near" : "ok";
}

/** A nice top for a chart's scale and its gridlines: the largest of the
 *  values and the line drawn, in at most five steps of 1, 2, 2.5 or 5 of a
 *  power of ten — so a round limit lands on a gridline. */
export function scale(top: number): { max: number; ticks: number[] } {
  if (top <= 0) return { max: 1, ticks: [0, 1] };
  const raw = top / 5;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? 10 * power;
  const max = Math.ceil(top / step) * step;
  const ticks: number[] = [];
  for (let t = 0; t <= max + step / 2; t += step) ticks.push(t);
  return { max, ticks };
}
