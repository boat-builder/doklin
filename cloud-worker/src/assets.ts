// The tag of the web directory a release serves beside the worker:
// scripts/bundle-worker.mjs builds that directory and splices its tag in
// here. Cloudflare answers the directory's files without running the worker
// — the fonts, the icons, og.png, robots.txt, and the page's two modules at
// /__web/<tag>/flowchart.js and /__web/<tag>/tables.js, where the tag is a
// short hash of the two, so a build that changes either changes their
// address. A worker compiled from source (test/run.mjs) has no web
// directory, and its pages ask for "dev".
export const WEB_TAG: string = "dev";
