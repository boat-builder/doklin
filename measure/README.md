# Throwaway: measuring the free plan's limits (not for main)

Answers two questions for the file-list plan: if each section's file list
moved into D1, does the 10 ms CPU problem go away and what does it cost in
D1 rows; and on today's R2 manifest, up to how many files does Workers Free
hold. Delete this folder before any build pull request.

- `session-d1.sh`: a probe worker over a D1 file table (`d1-probe/worker.js`),
  seeded to 1,000 and 3,000 files, each request kind measured, then deleted.
- `session-r2.sh`: release v0.1.207's worker on its own bucket and database,
  grown from 100 to 4,800 files, measured at each size, then wiped and deleted.
- `gen.mjs` makes the same synthetic Library for both; `report.mjs` joins
  `wrangler tail` (CPU, cut-offs) with the drivers' answers (D1 rows).

Each session touches only resources named `doklin-measure-d1` or
`doklin-measure-r2`, needs `CLOUDFLARE_ACCOUNT_ID` and a signed-in wrangler,
and runs from an empty directory, where it leaves its report.
