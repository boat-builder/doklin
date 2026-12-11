// What the Cloudflare account has used, set against its plan's allowances:
// the usage view on a Mac, in a browser and on an iPhone, the superadmin's
// and the owners' (`usage.see`).
//
//   GET /api/usage   UsageAnswer (wire.ts)
//
// Cloudflare counts it, not Doklin: one query to its GraphQL Analytics API
// and one read of this worker's settings (which database and bucket are its
// own), both with the token the superadmin connected to update the worker
// (cloudflare.ts). Reading analytics takes Account Analytics Read on that
// token, beside Editor on Workers; a token without it is told so in a
// sentence. Only asked while somebody looks: nothing polls it. Neither call
// counts as one of the account's requests, the wait for them is no CPU, and
// the answer is a few hundred rows, so a request is about the poll's cost —
// and the database is read once, for three settings, and never written.
//
// The plan's allowances belong to the whole account — every worker,
// database and bucket on it draws on them — so each number comes as this
// domain's and the account's. Days are UTC days, as Cloudflare's daily
// allowances are, and its counts of requests are sampled: estimates. The
// last day comes again by the hour, so the apps show a day, a week or a
// month out of the one answer.

import { analytics, cloudflare, placeOf, type Place } from "./cloudflare";
import type { Env } from "./env";
import { json } from "./http";
import { ALLOWANCES, isPlan } from "./limits";
import { withDb } from "./schema";
import type { UsageAnswer, UsageDay, UsageHour, UsageShare } from "./wire";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** Today and the days before it in the answer: every day of a month so far,
 *  and no further back than Cloudflare keeps its counts (31 days). */
export const USAGE_DAYS = 31;
/** The hours in the answer: this one and the 23 before it. */
export const USAGE_HOURS = 24;

/** The worker's own bindings (env.ts): what its settings name its database
 *  and its bucket by. */
const DATABASE_BINDING = "DB";
const BUCKET_BINDING = "DATA";

/** R2's operations by what they cost (Cloudflare's R2 pricing): class A
 *  writes and lists, class B reads. Deletes are free, and so is anything
 *  neither names. */
const CLASS_A = new Set([
  "ListBuckets",
  "PutBucket",
  "ListObjects",
  "PutObject",
  "CopyObject",
  "CompleteMultipartUpload",
  "CreateMultipartUpload",
  "LifecycleStorageTierTransition",
  "ListMultipartUploads",
  "UploadPart",
  "UploadPartCopy",
  "ListParts",
  "PutBucketEncryption",
  "PutBucketCors",
  "PutBucketLifecycleConfiguration",
]);
const CLASS_B = new Set([
  "HeadBucket",
  "HeadObject",
  "GetObject",
  "UsageSummary",
  "GetBucketEncryption",
  "GetBucketLocation",
  "GetBucketCors",
  "GetBucketLifecycleConfiguration",
]);

/** The one query: this worker's requests, CPU and cut-offs a day and an
 *  hour, every worker's requests a day and an hour, every database's rows a
 *  day and an hour and size now, every bucket's size now, and every bucket's
 *  operations this month. */
export const USAGE_QUERY = `query Usage($account: String!, $script: String!, $since: Date!, $yesterday: Date!, $month: Date!, $lately: Time!, $hours: Time!) {
  viewer {
    accounts(filter: { accountTag: $account }) {
      domainRequests: workersInvocationsAdaptive(limit: 100, filter: { scriptName: $script, date_geq: $since }) {
        sum { requests }
        quantiles { cpuTimeP50 cpuTimeP99 }
        dimensions { date }
      }
      cutOffs: workersInvocationsAdaptive(limit: 100, filter: { scriptName: $script, date_geq: $since, status: "exceededResources" }) {
        sum { requests }
        dimensions { date }
      }
      accountRequests: workersInvocationsAdaptive(limit: 100, filter: { date_geq: $since }) {
        sum { requests }
        dimensions { date }
      }
      rows: d1AnalyticsAdaptiveGroups(limit: 5000, filter: { date_geq: $since }) {
        sum { rowsRead rowsWritten }
        dimensions { date databaseId }
      }
      domainHours: workersInvocationsAdaptive(limit: 100, filter: { scriptName: $script, datetime_geq: $hours }) {
        sum { requests }
        quantiles { cpuTimeP50 cpuTimeP99 }
        dimensions { datetimeHour }
      }
      cutOffHours: workersInvocationsAdaptive(limit: 100, filter: { scriptName: $script, datetime_geq: $hours, status: "exceededResources" }) {
        sum { requests }
        dimensions { datetimeHour }
      }
      accountHours: workersInvocationsAdaptive(limit: 100, filter: { datetime_geq: $hours }) {
        sum { requests }
        dimensions { datetimeHour }
      }
      rowHours: d1AnalyticsAdaptiveGroups(limit: 5000, filter: { datetimeHour_geq: $hours }) {
        sum { rowsRead rowsWritten }
        dimensions { datetimeHour databaseId }
      }
      databases: d1StorageAdaptiveGroups(limit: 1000, filter: { date_geq: $yesterday }) {
        max { databaseSizeBytes }
        dimensions { databaseId }
      }
      buckets: r2StorageAdaptiveGroups(limit: 1000, filter: { datetime_geq: $lately }) {
        max { objectCount payloadSize metadataSize }
        dimensions { bucketName }
      }
      operations: r2OperationsAdaptiveGroups(limit: 5000, filter: { date_geq: $month }) {
        sum { requests }
        dimensions { actionType bucketName }
      }
    }
  }
}`;

const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
/** The start of the UTC hour `ms` is in. */
const hourOf = (ms: number): number => Math.floor(ms / HOUR_MS) * HOUR_MS;

/** What the query asks for, from `now`. */
export function usageVariables(place: Place, now: number): Record<string, string> {
  const today = utcDay(now);
  return {
    account: place.account,
    script: place.script,
    since: utcDay(now - (USAGE_DAYS - 1) * DAY_MS),
    yesterday: utcDay(now - DAY_MS),
    month: `${today.slice(0, 7)}-01`,
    lately: new Date(now - DAY_MS).toISOString(),
    hours: new Date(hourOf(now) - (USAGE_HOURS - 1) * HOUR_MS).toISOString(),
  };
}

/** Which database and bucket are this worker's, off its settings' bindings. */
export function ownResources(settings: unknown): { database: string | null; bucket: string | null } {
  const bindings = (settings as { bindings?: unknown } | null)?.bindings;
  const list = Array.isArray(bindings) ? (bindings as Record<string, unknown>[]) : [];
  const named = (type: string, name: string) => list.find((b) => b && b.type === type && b.name === name);
  const db = named("d1", DATABASE_BINDING);
  const bucket = named("r2_bucket", BUCKET_BINDING);
  const id = db?.id ?? db?.database_id;
  return {
    database: typeof id === "string" ? id : null,
    bucket: typeof bucket?.bucket_name === "string" ? bucket.bucket_name : null,
  };
}

type Row = Record<string, Record<string, unknown> | undefined>;
const rowsOf = (v: unknown): Row[] => (Array.isArray(v) ? (v as Row[]) : []);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const share = (): UsageShare => ({ domain: 0, account: 0 });
/** Cloudflare's CPU quantiles are microseconds; the answer's are ms, to a tenth. */
const ms = (micro: unknown): number | null => (typeof micro === "number" && Number.isFinite(micro) ? Math.round(micro / 100) / 10 : null);

/**
 * The answer out of what Cloudflare said: `data` is the query's
 * `viewer.accounts[0]`, `own` this worker's database and bucket.
 */
export function usageFrom(
  data: unknown,
  own: { database: string | null; bucket: string | null },
  plan: UsageAnswer["plan"],
  now: number,
): UsageAnswer {
  const at = (data ?? {}) as Record<string, unknown>;
  const days = new Map<string, UsageDay>();
  for (let i = USAGE_DAYS - 1; i >= 0; i--) {
    const day = utcDay(now - i * DAY_MS);
    days.set(day, { day, requests: share(), cutOff: 0, cpuMedian: null, cpuSlowest: null, rowsRead: share(), rowsWritten: share() });
  }
  const dayOf = (row: Row) => days.get(String(row.dimensions?.date ?? ""));

  for (const row of rowsOf(at.domainRequests)) {
    const day = dayOf(row);
    if (!day) continue;
    day.requests.domain += num(row.sum?.requests);
    day.cpuMedian = ms(row.quantiles?.cpuTimeP50);
    day.cpuSlowest = ms(row.quantiles?.cpuTimeP99);
  }
  for (const row of rowsOf(at.cutOffs)) {
    const day = dayOf(row);
    if (day) day.cutOff += num(row.sum?.requests);
  }
  for (const row of rowsOf(at.accountRequests)) {
    const day = dayOf(row);
    if (day) day.requests.account += num(row.sum?.requests);
  }
  for (const row of rowsOf(at.rows)) {
    const day = dayOf(row);
    if (!day) continue;
    const read = num(row.sum?.rowsRead);
    const written = num(row.sum?.rowsWritten);
    day.rowsRead.account += read;
    day.rowsWritten.account += written;
    if (own.database !== null && row.dimensions?.databaseId === own.database) {
      day.rowsRead.domain += read;
      day.rowsWritten.domain += written;
    }
  }

  const hours = new Map<number, UsageHour>();
  for (let i = USAGE_HOURS - 1; i >= 0; i--) {
    const hour = hourOf(now) - i * HOUR_MS;
    hours.set(hour, { hour, requests: share(), cutOff: 0, cpuMedian: null, cpuSlowest: null, rowsRead: share(), rowsWritten: share() });
  }
  const hourOfRow = (row: Row) => hours.get(Date.parse(String(row.dimensions?.datetimeHour ?? "")));
  for (const row of rowsOf(at.domainHours)) {
    const hour = hourOfRow(row);
    if (!hour) continue;
    hour.requests.domain += num(row.sum?.requests);
    hour.cpuMedian = ms(row.quantiles?.cpuTimeP50);
    hour.cpuSlowest = ms(row.quantiles?.cpuTimeP99);
  }
  for (const row of rowsOf(at.cutOffHours)) {
    const hour = hourOfRow(row);
    if (hour) hour.cutOff += num(row.sum?.requests);
  }
  for (const row of rowsOf(at.accountHours)) {
    const hour = hourOfRow(row);
    if (hour) hour.requests.account += num(row.sum?.requests);
  }
  for (const row of rowsOf(at.rowHours)) {
    const hour = hourOfRow(row);
    if (!hour) continue;
    const read = num(row.sum?.rowsRead);
    const written = num(row.sum?.rowsWritten);
    hour.rowsRead.account += read;
    hour.rowsWritten.account += written;
    if (own.database !== null && row.dimensions?.databaseId === own.database) {
      hour.rowsRead.domain += read;
      hour.rowsWritten.domain += written;
    }
  }

  const database = share();
  for (const row of rowsOf(at.databases)) {
    const bytes = num(row.max?.databaseSizeBytes);
    database.account += bytes;
    if (own.database !== null && row.dimensions?.databaseId === own.database) database.domain += bytes;
  }
  const bucket = share();
  let objects = 0;
  for (const row of rowsOf(at.buckets)) {
    const bytes = num(row.max?.payloadSize) + num(row.max?.metadataSize);
    bucket.account += bytes;
    if (own.bucket !== null && row.dimensions?.bucketName === own.bucket) {
      bucket.domain += bytes;
      objects += num(row.max?.objectCount);
    }
  }
  const classA = share();
  const classB = share();
  for (const row of rowsOf(at.operations)) {
    const action = String(row.dimensions?.actionType ?? "");
    const into = CLASS_A.has(action) ? classA : CLASS_B.has(action) ? classB : null;
    if (!into) continue;
    const n = num(row.sum?.requests);
    into.account += n;
    if (own.bucket !== null && row.dimensions?.bucketName === own.bucket) into.domain += n;
  }

  return {
    plan,
    at: now,
    days: [...days.values()],
    hours: [...hours.values()],
    database,
    bucket,
    objects,
    month: `${utcDay(now).slice(0, 7)}-01`,
    classA,
    classB,
    allowances: ALLOWANCES[plan],
  };
}

const noDatabase = (): Response => json({ error: "the domain's database isn't answering — try again in a moment" }, 503);

/** `GET /api/usage`, for a caller `usage.see` lets in (api.ts). What the
 *  superadmin is told to do about a missing token or permission, an owner
 *  is told is the superadmin's. */
export async function handleUsage(request: Request, env: Env, role: string, now = Date.now()): Promise<Response> {
  if (request.method !== "GET") return json({ error: "method not allowed" }, 405);
  const superadmin = role === "superadmin";
  const rows = await withDb(env, (db) =>
    db
      .prepare("SELECT key, value FROM settings WHERE key IN ('cloudflare.account', 'cloudflare.script', 'plan')")
      .all<{ key: string; value: string }>(),
  );
  if (rows === null) return noDatabase();
  const settings = new Map((rows.results ?? []).map((r) => [r.key, r.value]));
  const plan = settings.get("plan");
  const place = placeOf(settings);
  if (!place) {
    return json(
      {
        error: superadmin
          ? "Connect Cloudflare first, under Update the worker: the usage comes from Cloudflare’s analytics, read with the token you connect there."
          : "Cloudflare isn’t connected yet. The superadmin connects it once, under Update the worker, and then the usage shows here.",
      },
      409,
    );
  }
  // Cloudflare puts a new secret in place in a new deployment, which takes a
  // moment to reach every request.
  const token = env.CLOUDFLARE_TOKEN;
  if (!token) return json({ error: "Cloudflare is still putting the worker’s token in place — try again in a minute." }, 503);

  const [own, counted] = await Promise.all([
    cloudflare(token, `/accounts/${place.account}/workers/scripts/${encodeURIComponent(place.script)}/settings`),
    analytics(token, USAGE_QUERY, usageVariables(place, now)),
  ]);
  // Refused for this worker's own settings: a token Cloudflare no longer
  // takes, or one that lost its way to this worker.
  if (own.status === 400 || own.status === 401 || own.status === 403) {
    return json(
      {
        error: superadmin
          ? "Cloudflare no longer accepts the worker’s token for this worker. Make a new one and connect it under Update the worker."
          : "Cloudflare no longer accepts the worker’s token for this worker: the superadmin connects a new one under Update the worker.",
      },
      409,
    );
  }
  if ("refused" in counted && counted.refused) {
    return json(
      {
        error: superadmin
          ? "Cloudflare won’t show its analytics to the worker’s token. On Cloudflare, under Manage Account → Account API Tokens, edit the token you connected and add Account Analytics with Read. The token stays the same, so nothing needs pasting again."
          : "Cloudflare won’t show its analytics to the worker’s token yet: the superadmin adds Account Analytics with Read to it on Cloudflare.",
      },
      409,
    );
  }
  if ("error" in counted) {
    return json({ error: `Cloudflare’s analytics didn’t answer just now (${counted.error}) — try again in a moment.` }, 502);
  }
  if (own.status !== 200) {
    return json({ error: `Cloudflare didn’t say which database and bucket are this worker’s (${own.error ?? own.status}) — try again in a moment.` }, 502);
  }
  const account = (counted.data as { viewer?: { accounts?: unknown[] } } | null)?.viewer?.accounts?.[0];
  if (account == null) {
    return json({ error: "Cloudflare’s analytics said nothing of this worker’s account — try again in a moment." }, 502);
  }
  return json(usageFrom(account, ownResources(own.result), isPlan(plan) ? plan : "free", now));
}
