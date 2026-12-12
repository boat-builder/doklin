// The worker's API version, in a file of its own so the
// app's build can read the integer straight out of the source (a virtual
// module in vite.config.ts) without bundling
// the worker. Keep the declaration on one line in exactly this shape: the
// bundle script and the app parse it with /^export const WORKER_VERSION = (\d+);$/m.
//
// Bump it when a deployed domain needs this build: the API grew, or a rule
// or a page's look changed — the update badge is the only way a new worker
// reaches a domain. Once per release, from the number main has. GET /api/meta
// reports it, the engine compares it with the integer the app was built
// with, and a worker that is behind becomes an "update the worker" state
// rather than an error. The counter starts at 1: nothing older speaks this
// API, so no version below 1 can ever show up.
export const WORKER_VERSION = 63;

// The oldest worker the apps of this release sync with: an app that finds
// its domain's worker older (GET /api/meta, the engine's probe) waits in
// `worker-outdated` until the worker is updated, and sends nothing. It moves
// when what sync says changes — a route, a field a device relies on — and
// never down; the other way round, an app too old for its worker, is the
// minimums below. Keep the declaration on one line in exactly this shape:
// the engine's build parses it with /^export const MINIMUM_WORKER = (\d+);$/m
// (engine/build.rs).
export const MINIMUM_WORKER = 63;

// The format of the manifest each section's file list was kept in on the
// bucket before it moved into D1 (filesMove.ts reads the last of them).
export const MANIFEST_VERSION = 7;

// The oldest clients this worker answers (clients.ts): an older one is
// refused on every request, with a sentence telling it to update. Only a
// release marked mandatory moves them (release.yml's `bump`: a PR labelled
// `mandatory`, or Run workflow), and they never go down. MINIMUM_APP is a release version, the Mac app's and
// `doklin`'s alike. MINIMUM_IOS is the iPhone's version and build, the pair
// TestFlight shows: "0.1.0+57" while builds share a version, a version alone
// ("1.2.0") once every release has its own. "0.0.0" turns nobody away. Keep
// each declaration on one line in exactly this shape: release.yml rewrites
// them with /^export const MINIMUM_(APP|IOS) = "([^"]+)";$/m and reads them.
export const MINIMUM_APP = "0.1.206";
export const MINIMUM_IOS = "0.1.0+18";

// The first worker whose MINIMUM_IOS is an iPhone build that shows a private
// library. An app offers *New Private Library…* only on a domain whose worker is at
// least this (`mayMakeLibrary`, src/cloud.ts), so nobody's phone meets a
// library it cannot show: a domain on an older worker still answers older
// builds. Keep the declaration on one line in exactly this shape: the app's
// build parses it with /^export const LIBRARIES_FROM = (\d+);$/m
// (vite.config.ts), and the engine's does for the iPhone (engine/build.rs).
export const LIBRARIES_FROM = 50;

// The Workers runtime compatibility date wrangler.toml pins — the app writes
// that file verbatim into the setup prompt, so this is its one source.
// Moving it changes runtime behaviour for every new deploy; do it on purpose.
export const COMPATIBILITY_DATE = "2025-05-05";
