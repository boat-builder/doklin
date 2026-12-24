// What the worker does on a timer: the cron trigger wrangler.toml declares
// (`*/5 * * * *`, one of the account's five on Workers Free), told apart by
// the time a run was scheduled for. One run a day, 03:15 UTC's, is the sweep
// (sweep.ts) and nothing else, since the sweep plans on every query a run may
// make. Every other run is the duties below, one after another.
//
// A run is one invocation, whatever it has to do: 50 queries to D1
// (`D1_QUERIES_PER_INVOCATION`, limits.ts), 50 requests out and 10 ms of CPU
// on Workers Free. So a duty
//
//   · reads what is due in one query, and costs nothing more when nothing is;
//   · takes one or two things a run, and leaves the rest to the next: there
//     are 287 a day;
//   · stops before a step the queries left (`Queries`) don't pay for. The
//     database it is given counts them, and refuses one past the last.
//
// No duty starves another: each run starts with the next one of them, and one
// that fails leaves the others their turn.

import { checkDue } from "./checks";
import type { Env } from "./env";
import { D1_QUERIES_PER_INVOCATION } from "./limits";
import { Budget, metered, type Queries } from "./schema";
import { callDue } from "./webhooks";

const EVERY_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Which of a day's runs is the sweep's: the one scheduled in these five minutes. */
const SWEEP_AT = (3 * 60 + 15) * 60 * 1000;

/** Whether the run scheduled for `at` is the day's sweep. */
export const isSweep = (at: number): boolean => Math.floor((at % DAY_MS) / EVERY_MS) === SWEEP_AT / EVERY_MS;

/** One thing the timer does. What it did, in a few words for the log, or
 *  null when nothing was due. */
export type Duty = (env: Env, now: number, queries: Queries) => Promise<string | null>;

/** Everything the timer does but the sweep. */
export const DUTIES: readonly Duty[] = [callDue, checkDue];

/** The run scheduled for `at`: each of `duties` its turn. What they did. */
export async function everyFive(env: Env, at: number, duties: readonly Duty[] = DUTIES): Promise<string[]> {
  if (!env.DB || duties.length === 0) return [];
  const queries = new Budget(D1_QUERIES_PER_INVOCATION);
  const run: Env = { ...env, DB: metered(env.DB, queries) };
  const first = Math.floor(at / EVERY_MS) % duties.length;
  const did: string[] = [];
  for (let i = 0; i < duties.length && queries.remaining > 0; i += 1) {
    const duty = duties[(first + i) % duties.length];
    try {
      const said = await duty(run, Date.now(), queries);
      if (said !== null) did.push(said);
    } catch (e) {
      did.push(`${duty.name} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return did;
}
