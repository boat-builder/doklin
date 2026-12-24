// Doklin cloud worker — one Cloudflare Worker in front of one R2 bucket,
// serving one workspace's cloud at one domain.
//
// Two surfaces:
//   /api/*      the engine's — bearer auth, JSON; see api.ts for the routes —
//               and, under /api/agent, an agent's (agentApi.ts); under
//               /api/web, a signed-in browser's (web.ts)
//   everything  the visitor's — no auth, GET/HEAD only; see public.ts
//   else
// and a run every five minutes, the cron trigger wrangler.toml declares: once
// a day the sweep of stored copies no file's row points at (sweep.ts), and
// else whatever is due (everyFive.ts).
//
// The worker holds no page content of its own: the bucket holds the synced
// workspace's content-addressed blobs, D1 its file lists (files.ts), and a
// public page is a rendering of those files. Deployed by an agent running wrangler from the
// app's setup prompt; bundled to one file by scripts/bundle-worker.mjs.

import { handleApi } from "./api";
import type { Env } from "./env";
import { everyFive, isSweep } from "./everyFive";
import { handlePublic } from "./public";
import { sweep } from "./sweep";
import { DbDown } from "./workspace";

function answer(request: Request, env: Env, ctx: ExecutionContext | undefined): Promise<Response> | Response {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/api" || path.startsWith("/api/")) return handleApi(request, env, url, ctx);

  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("method not allowed", { status: 405 });
  }
  return handlePublic(request, env, ctx, url);
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    let res: Response;
    try {
      res = await answer(request, env, ctx);
    } catch (e) {
      // Every file list is in D1: one that cannot answer is the domain down
      // for this moment, said as a sentence every client already tries
      // again on.
      if (!(e instanceof DbDown)) throw e;
      res = Response.json({ error: e.message }, { status: 503 });
    }
    // Every answer is what its Content-Type says and nothing a browser
    // guesses: a stored file is never sniffed into a script or a stylesheet.
    // The files Cloudflare serves beside the worker say the same (web/_headers).
    const headers = new Headers(res.headers);
    headers.set("x-content-type-options", "nosniff");
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  },

  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    if (!isSweep(controller.scheduledTime)) {
      for (const did of await everyFive(env, controller.scheduledTime)) console.log(did);
      return;
    }
    const r = await sweep(env, Date.now());
    console.log(
      `sweep: ${r.deleted} copies deleted; ${r.swept} of ${r.sections} sections swept` +
        (r.unreadable > 0 ? `, ${r.unreadable} with no file list to read left alone` : "") +
        (r.erased > 0 ? `; ${r.erased} deleted shares erased` : "") +
        (r.drive.purged + r.drive.uploads + r.drive.leftovers > 0
          ? `; Drive: ${r.drive.purged} deleted files purged, ${r.drive.uploads} uploads dropped, ${r.drive.leftovers} leftover objects removed`
          : "") +
        (r.arrived > 0 ? `; ${r.arrived} that waited brought in` : ""),
    );
  },
} satisfies ExportedHandler<Env>;
