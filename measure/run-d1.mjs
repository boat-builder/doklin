// Drives the D1 probe (measure/d1-probe/worker.js): grows a synthetic
// Library to each size, then sends every operation in rounds, one request at
// a time, and writes each answer (rows read and written) to a JSON-lines
// file. CPU per request is read from `wrangler tail` (measure/report.mjs).
//
//   PROBE_URL=https://… PROBE_KEY=… node measure/run-d1.mjs [--sizes 1000,3000,4800] [--rounds 8] [--gap 1500] [--out d1.jsonl]
//
// Every request carries `x-measure: <op> <size> <round>`, which the report
// matches against the tail.
import { appendFileSync, writeFileSync } from "node:fs";
import { HOT, TARGETS, entries, workspace } from "./gen.mjs";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const BASE = process.env.PROBE_URL?.replace(/\/$/, "");
const KEY = process.env.PROBE_KEY;
if (!BASE || !KEY) throw new Error("set PROBE_URL and PROBE_KEY");
const SIZES = arg("sizes", "1000,3000,4800").split(",").map(Number);
const ROUNDS = Number(arg("rounds", 8));
const GAP = Number(arg("gap", 1500));
const OUT = arg("out", "d1.jsonl");
const BY = "m-0000beef";
writeFileSync(OUT, "");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function ask(op, size, round, query = "", body) {
  const url = `${BASE}/${op}${query ? `?${query}` : ""}`;
  const started = Date.now();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const res = await fetch(url, {
      method: body === undefined ? "GET" : "POST",
      headers: { "x-probe-key": KEY, "x-measure": `${op} ${size} ${round}` },
      body,
    });
    const text = await res.text();
    let answer;
    try {
      answer = JSON.parse(text);
    } catch {
      answer = { error: `${res.status} ${text.slice(0, 120)}` };
    }
    const line = { op, size, round, status: res.status, wallMs: Date.now() - started, at: started, ...answer };
    appendFileSync(OUT, `${JSON.stringify(line)}\n`);
    if (res.status < 500 || body === undefined) return line;
    await sleep(2000); // a seed cut off: send it again
  }
  throw new Error(`${op} failed three times`);
}
const q = (o) => new URLSearchParams(o).toString();

const schema = await ask("schema", 0, 0);
if (schema.error) throw new Error(schema.error);
let seeded = 0;
let linked = false;
let fresh = 0;
const noteOf = (p) => `${p}.md`;
let moving = noteOf(TARGETS.move);
let folderAt = null;
for (const size of SIZES) {
  const { files, links } = workspace(size);
  const added = files.slice(seeded);
  // Seed in parts of at most 1,500 files: each part is one json_each statement.
  for (let i = 0; i < added.length; i += 1500) {
    const part = added.slice(i, i + 1500);
    const r = await ask("seed", size, 0, "", JSON.stringify({ files: entries(part, BY) }));
    if (r.error) throw new Error(`seed: ${r.error}`);
  }
  seeded = files.length;
  if (!linked) {
    const r = await ask("seedlinks", size, 0, "", JSON.stringify(links));
    if (r.error) throw new Error(`seedlinks: ${r.error}`);
    linked = true;
  }
  const count = await ask("count", size, 0);
  console.log(`size ${size}: ${count.n} files listed`);
  const readme = `${HOT}/README.md`;
  const linkTarget = files.find((f) => f.path === noteOf(TARGETS.links)).fid;
  const folder = files.find((f) => f.path.startsWith("engineering/"))?.path.split("/").slice(0, 2).join("/") ?? "engineering/topic-000";
  folderAt ??= folder;
  const round = async (r) => {
    const plan = [
      ["poll", ""],
      ["read", q({ path: noteOf(TARGETS.read) })],
      ["since", q({ back: 10 })],
      ["since", q({ back: 100 })],
      ["change", `${q({ path: noteOf(TARGETS.write) })}&${q({ path: readme })}&${q({ path: `${HOT}/README.meta.jsonl` })}`],
      ["rename", q({ from: moving, to: `${HOT}/2026-03-10 Fresh name ${(fresh += 1)}.md` })],
      ["movefolder", q({ from: folderAt, to: folderAt === folder ? `${folder}-moved` : folder })],
      ["ls", q({ dir: "" })],
      ["ls", q({ dir: HOT })],
      ["deep", ""],
      ["links", q({ fid: linkTarget })],
      ["search", q({ q: "note 1" })],
    ];
    for (const [op, query] of plan) {
      const line = await ask(op, size, r, query);
      if (line.error) console.log(`  ${op} ${size}: ${line.error}`);
      if (op === "rename" && line.stored) moving = new URLSearchParams(query).get("to");
      if (op === "movefolder" && !line.error) folderAt = new URLSearchParams(query).get("to");
      await sleep(GAP);
    }
  };
  for (let r = 1; r <= ROUNDS; r += 1) await round(r);
  // Correctness, once a size: a failed guard stores nothing; a clash is refused.
  const failed = await ask("change", size, 99, `${q({ path: noteOf(TARGETS.write) })}&${q({ path: readme })}&fail=1`);
  const clash = await ask("clash", size, 99, q({ from: readme, onto: noteOf(TARGETS.read) }));
  console.log(`  guard: stored ${failed.stored}, rolled back ${failed.rolledBack}; clash stored ${clash.stored}`);
}
console.log(`answers in ${OUT}`);
