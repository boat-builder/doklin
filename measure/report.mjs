// Joins `wrangler tail --format json` output with a driver's answers: CPU
// per request kind and size (median, p90, max), Cloudflare's cut-offs, and
// for the D1 probe the rows read and written per request.
//
//   node measure/report.mjs <tail file> <answers.jsonl> [more answers.jsonl…]
//
// A request is matched by its `x-measure` header ("<kind> <size> <round>"),
// which the tail shows; rounds 0 (seeding) and 99 (correctness) are left out.
import { readFileSync } from "node:fs";

const [tailFile, ...answerFiles] = process.argv.slice(2);
if (!tailFile || answerFiles.length === 0) throw new Error("report.mjs <tail file> <answers.jsonl>…");

/** Every top-level JSON object in a file, whether one a line or pretty-printed. */
function objects(text) {
  const out = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i += 1;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{") {
      if (depth === 0) start = i;
      depth += 1;
    } else if (c === "}") {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        try {
          out.push(JSON.parse(text.slice(start, i + 1)));
        } catch {}
        start = -1;
      }
    }
  }
  return out;
}

const headerOf = (e, name) => {
  const h = e?.event?.request?.headers ?? {};
  return h[name] ?? h[name.toLowerCase()] ?? Object.entries(h).find(([k]) => k.toLowerCase() === name)?.[1];
};

const events = objects(readFileSync(tailFile, "utf8")).filter((e) => e.event?.request);
const answers = answerFiles.flatMap((f) =>
  readFileSync(f, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l)),
);

const groups = new Map();
const group = (op, size) => {
  const key = `${op}\t${size}`;
  if (!groups.has(key)) groups.set(key, { op, size, cpu: [], wall: [], cut: 0, outcomes: {}, read: [], written: [], d1ms: [], count: [] });
  return groups.get(key);
};
let unlabelled = 0;
for (const e of events) {
  const label = headerOf(e, "x-measure");
  if (!label) {
    unlabelled += 1;
    continue;
  }
  const [op, size, round] = label.split(" ");
  if (round === "0" || round === "99") continue;
  const g = group(op, Number(size));
  if (typeof e.cpuTime === "number") g.cpu.push(e.cpuTime);
  if (typeof e.wallTime === "number") g.wall.push(e.wallTime);
  g.outcomes[e.outcome] = (g.outcomes[e.outcome] ?? 0) + 1;
  if (e.outcome === "exceededCpu") g.cut += 1;
}
for (const a of answers) {
  if (a.round === 0 || a.round === 99) continue;
  const g = group(a.op, a.size);
  if (typeof a.rowsRead === "number") g.read.push(a.rowsRead);
  if (typeof a.rowsWritten === "number") g.written.push(a.rowsWritten);
  if (typeof a.d1ms === "number") g.d1ms.push(a.d1ms);
  const n = a.count ?? a.moved ?? a.files;
  if (typeof n === "number") g.count.push(n);
}

const pct = (xs, p) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((p / 100) * (s.length - 1))];
};
const fmt = (x) => (x === null ? "  -  " : x.toFixed(1).padStart(5));
const rows = [...groups.values()].sort((a, b) => a.op.localeCompare(b.op) || a.size - b.size);
console.log("kind        size   n  cut   cpu p50   p90   max   rows read  written   d1 ms  items");
for (const g of rows) {
  const n = Object.values(g.outcomes).reduce((x, y) => x + y, 0);
  console.log(
    `${g.op.padEnd(10)} ${String(g.size).padStart(5)} ${String(n).padStart(3)} ${String(g.cut).padStart(4)}   ${fmt(pct(g.cpu, 50))} ${fmt(pct(g.cpu, 90))} ${fmt(pct(g.cpu, 100))}   ${String(pct(g.read, 50) ?? "-").padStart(9)} ${String(pct(g.written, 50) ?? "-").padStart(8)}   ${fmt(pct(g.d1ms, 50))}  ${pct(g.count, 50) ?? "-"}`,
  );
}
if (unlabelled > 0) console.log(`(${unlabelled} requests in the tail carried no x-measure header)`);
// What the whole session spent of the account's daily allowance, seeding
// included: Workers Free 100,000 requests, D1 5M rows read, 100,000 written.
const sum = (k) => answers.reduce((t, a) => t + (typeof a[k] === "number" ? a[k] : 0), 0);
console.log(`session: ${events.length} requests in the tail, ${answers.length} answers; D1 rows read ${sum("rowsRead")}, written ${sum("rowsWritten")} (seeding included)`);
