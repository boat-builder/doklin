// The worker's environment: what wrangler.toml binds and what the secret
// store holds. (Global runtime types — R2Bucket, ExecutionContext,
// ExportedHandler — come from @cloudflare/workers-types via tsconfig.)

import type { SpaceKind } from "./wire";

export interface Env {
  /** The R2 bucket behind this domain: `[[r2_buckets]] binding = "DATA"`. */
  DATA: R2Bucket;
  /** The domain's key — `wrangler secret put OWNER_TOKEN`; the app mints a
   *  fresh one for setup and for each recovery. Never a sign-in: it is
   *  traded, once, for a superadmin's device sign-in (auth.ts, api.ts). */
  OWNER_TOKEN?: string;
  /** The D1 database beside the bucket: `[[d1_databases]] binding = "DB"`.
   *  Optional on purpose — a binding that did not take is a deployment
   *  without one, which still answers the probe (`d1: null`, schema.ts) so
   *  setup can catch it; nobody can sign in to it. */
  DB?: D1Database;
  /** The loop catchers — `[[ratelimits]]` in wrangler.toml, keyed by token
   *  id: a person's device (`DEVICE_LIMIT`) and an agent's machine
   *  (`AGENT_LIMIT`), checked on every authenticated request (api.ts).
   *  Optional: a deployment without one is not checked, and neither are the
   *  tests or the harness. */
  DEVICE_LIMIT?: RateLimit;
  AGENT_LIMIT?: RateLimit;
  /** What makes the Drive's thumbnails (driveThumbs.ts): the Images binding
   *  (`[images] binding = "IMAGES"`) and Media Transformations' (`[media]
   *  binding = "MEDIA"`), both declared by a release. Optional: without one
   *  every thumbnail it would make is `none`, and nothing fails. */
  IMAGES?: ImagesBinding;
  MEDIA?: MediaBinding;
  /** A Cloudflare API token that may edit this worker: the one the
   *  superadmin pasted, which the worker set as its own secret through
   *  Cloudflare's API (update.ts). Absent until somebody connects
   *  Cloudflare; it is how the worker updates itself, and nothing else
   *  reads it. */
  CLOUDFLARE_TOKEN?: string;
  /** Never bound: the worker sets it on the `Env` it hands a space's routes
   *  (spaces.ts). `DATA` is then that space's part of the bucket and `whole`
   *  the bucket itself. `kind` is which kind of section it is, and `placed`
   *  whether the caller can open the section it sits in: only they take its
   *  item out of it. Absent for Library. */
  /** A section with a file list: never a Drive share, which has none. */
  SPACE?: { id: string; whole: R2Bucket; kind: SpaceKind; placed: boolean };
}
