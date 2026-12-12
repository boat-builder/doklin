// The usage view's numbers and words (UsageView.tsx), out of the worker's
// answer (`UsageAnswer`, cloud-worker/src/wire.ts): what the Cloudflare
// account used, against what its plan allows. The iPhone says the same
// (`UsageWords`, ios/DoklinKit/Sources/DoklinKit/Models/Usage.swift):
// change both.

import type { UsageAllowance, UsageAnswer, UsageDay, UsageShare } from "../cloud-worker/src/wire";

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

/** Each measure's share of a day, and its allowance. */
export const pick = (key: DailyKey) => (day: UsageDay): UsageShare => day[key];
export const allowanceOf = (u: UsageAnswer, key: DailyKey): UsageAllowance => u.allowances[key];

/** The answer's last day: today, so far. */
export const todayOf = (u: UsageAnswer): UsageDay => u.days[u.days.length - 1];

/** The account's busiest day for a measure — the latest of equals — or
 *  null when every day counted nothing. */
export function busiest(u: UsageAnswer, key: DailyKey): { day: string; value: number } | null {
  let best: { day: string; value: number } | null = null;
  for (const day of u.days) {
    const value = day[key].account;
    if (value > 0 && (!best || value >= best.value)) best = { day: day.day, value };
  }
  return best;
}

/** The account's count of a measure over the UTC month so far. */
export function monthSoFar(u: UsageAnswer, key: DailyKey): number {
  return u.days.filter((d) => d.day >= u.month).reduce((sum, d) => sum + d[key].account, 0);
}

/** The line beside a measure's title. On a plan whose allowance is a day's,
 *  today and the busiest day, set against it; on one whose allowance is a
 *  month's, the month so far. */
export function dailySummary(u: UsageAnswer, key: DailyKey): string {
  const allowance = allowanceOf(u, key);
  const today = todayOf(u)[key].account;
  if (allowance.per === "month") {
    const month = monthSoFar(u, key);
    return `${count(month)} this month, ${percent(month, allowance.amount)} of ${amount(allowance.amount)} included`;
  }
  const top = busiest(u, key);
  const so = `Today ${count(today)}`;
  if (!top) return so;
  return `${so} · busiest ${count(top.value)} on ${dayName(top.day, todayOf(u).day)}, ${percent(top.value, allowance.amount)} of the day’s ${amount(allowance.amount)}`;
}

/** Whether others on the account hold enough of a share to say this
 *  domain's part apart: a hundredth of it or more. */
export const othersHold = (s: UsageShare): boolean => s.account - s.domain >= s.account / 100 && s.account > s.domain;

/** Whether any of the account's count of a measure is another worker's,
 *  database's or bucket's: then the view tells this domain's part apart. */
export const othersCount = (u: UsageAnswer, key: DailyKey): boolean => u.days.some((d) => d[key].account > d[key].domain);

/** Cloudflare's own count of the worker's requests it cut off, in these days. */
export function cutOffWords(u: UsageAnswer): string {
  const days = u.days.filter((d) => d.cutOff > 0).reverse();
  if (days.length === 0) return `Cloudflare cut off none of the worker’s requests in these ${u.days.length} days.`;
  const total = days.reduce((sum, d) => sum + d.cutOff, 0);
  const today = todayOf(u).day;
  const listed = days.slice(0, 4).map((d) => `${count(d.cutOff)} on ${dayName(d.day, today)}`);
  const more = days.length > 4 ? `, and ${days.length - 4} more day${days.length - 4 === 1 ? "" : "s"}` : "";
  return `Cloudflare cut off ${count(total)} of the worker’s request${total === 1 ? "" : "s"} in these ${u.days.length} days: ${listed.join(", ")}${more}.`;
}

/** A CPU time, in ms. */
export const ms = (v: number): string => `${v < 10 ? Math.round(v * 10) / 10 : Math.round(v)} ms`;

/** The line beside the CPU chart's title: today's, or the last day with any. */
export function cpuSummary(u: UsageAnswer): string {
  const day = [...u.days].reverse().find((d) => d.cpuMedian !== null && d.cpuSlowest !== null);
  if (!day) return "No requests in these days";
  return `${dayName(day.day, todayOf(u).day)}: half under ${ms(day.cpuMedian!)}, the slowest 1% over ${ms(day.cpuSlowest!)}`;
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
