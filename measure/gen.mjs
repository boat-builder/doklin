// A synthetic workspace shaped like company-os, at any size, for measuring
// what a request costs as the file count grows. Throwaway: a measurement
// kit, never shipped (see measure/README.md).
//
// Library holds one "hot" folder, the files every measured request touches:
// fifty newsletter notes, their README linking each, and the README's meta
// sidecar. Every other file is filler: folders of notes, each folder with a
// README and its sidecar, sized like company-os's (notes about 12 KB, READMEs
// 20 to 40 KB). Filler has no content stored; only its manifest entry exists.
//
// The first n files of workspace(N) are workspace(n) for every n ≤ N: a size
// grows by adding files, and nothing already listed changes.
import { createHash } from "node:crypto";

export const HOT = "product/to-learn/steve-toth-newsletters";
const HOT_NAMES = [
  "2025-12-09 The smartest holiday SEO tactic you’re not using",
  "2025-12-16 Google’s Future of Search = A New UI",
  "2025-12-23 GPT Bots, Brand Hacks & SEO That Converts",
  "2025-12-30 My most-used SEO plays from July-Dec 2025",
  "2026-01-06 SEO Levers That Still Work in 2026",
  "2026-01-13 Why Search Volume Is Misleading",
  "2026-01-20 The AI Prompt That Designs Better Blog Visuals",
  "2026-01-27 Facebook Groups are EXPLODING on Google!!",
  "2026-02-03 Guerrilla SEO Part 2 - 10 Platforms, One Prompt",
  "2026-02-10 The EEAT Page Checklist",
  "2026-02-17 WebMCP, Google’s new menu for AI agents",
  "2026-02-24 The minimum viable content refresh",
  "2026-03-03 Your keyword research is only 10% complete",
  "2026-03-10 One page, two prices in AI Mode shopping",
  "2026-03-17 Once your GSC history is gone, it's gone",
  "2026-03-24 How Google's Infrastructure Is Changing",
  "2026-03-31 Spy on competitors' real Core Web Vitals",
  "2026-04-07 The SEO play that brought Mashable back",
  "2026-04-14 The signal most YouTube creators miss",
  "2026-04-21 Google Discover's code was cracked open",
  "2026-04-28 How to take down a damaging Reddit thread",
  "2026-05-05 Steal your competitor's most powerful mentions",
  "2026-05-12 Google's non-commodity content warning, solved",
  "2026-05-19 We turned location pages into a traffic machine",
  "2026-05-26 How to win client trust (and keep it)",
  "2026-06-02 Get into the lists ChatGPT actually cites",
  "2026-06-09 Google quietly published your content rubric",
  "2026-06-16 The add-me link hiding inside AI Overviews",
  "2026-06-23 The 3-word format that got HubSpot cited",
  "2026-06-30 Bruce Clay’s Top 25 most-linked articles",
  "2026-07-07 Google just told us how it hunts AI slop",
  "2026-07-14 The SERP eye-tracking study",
  "2026-07-21 Visual Semantics and 6 Local SEO Plays",
  "2026-07-28 14 supporting content types LLMs cite",
  "2026-08-04 Reddit done right and your invisible map pin",
  "2026-08-11 The Secret Questions Google Asks your Reviewers",
  "2026-08-18 Your WhatsApp chats are now GBP intel",
  "2026-08-25 Why your next content sprint might kill money pages",
  "2026-09-01 My bot checks you against 32 content guidelines",
  "2026-09-08 Google, be careful in discussing search",
  "2026-09-10 SEO Notebook's new home",
  "2026-09-15 A competitor grew 1,100% overnight, then fell",
  "2026-09-22 Anyone can change your Business Profile",
  "2026-09-29 The standard that lets AI agents buy products",
  "2026-10-02 This is the email I would send to my mom",
  "2026-10-13 I wire-tapped 53 ChatGPT conversations",
  "2026-10-20 The AI chats hiding in Search Console",
  "2026-10-27 The Wikipedia traffic spy tool",
  "2026-11-03 60% of AI citations vanish by day 2",
  "2026-11-10 OpenAI rewrote one sentence",
];
/** The notes the driver reads, writes, moves and links from, as Library paths without the extension. */
export const TARGETS = {
  read: `${HOT}/${HOT_NAMES[44]}`,
  write: `${HOT}/${HOT_NAMES[44]}`,
  move: `${HOT}/${HOT_NAMES[13]}`,
  links: `${HOT}/${HOT_NAMES[44]}`,
};

const sha = (s) => createHash("sha256").update(s).digest("hex");
export const blobHash = (text) => sha(text).slice(0, 16);

/** A seeded generator (mulberry32): the same workspace on every machine. */
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hex = (rnd, n) => Array.from({ length: n }, () => Math.floor(rnd() * 16).toString(16)).join("");

/** A note's text of about `kb` KB: headings, paragraphs with links and emphasis, lists. */
function noteText(title, kb, rnd) {
  const out = [`- **Date:** ${title.slice(0, 10)}`, "", `Notes on ${title.slice(11)}.`, ""];
  let size = out.join("\n").length;
  for (let i = 0; size < kb * 1024; i += 1) {
    const lines = [];
    if (i % 6 === 0) lines.push(`## Section ${i / 6 + 1}`, "");
    if (i % 9 === 4) lines.push(`- point one about [this](https://example.com/${hex(rnd, 6)})`, "- point two, **bold** words", "- point three", "");
    lines.push(
      `Paragraph ${i} with **bold**, *emphasis*, a [link](https://example.com/p${i}) and \`code\`, then words that fill the line out the way a newsletter does, ${hex(rnd, 8)}.`,
      "",
    );
    out.push(...lines);
    size += lines.join("\n").length + 1;
  }
  return out.join("\n") + "\n";
}

/** A folder README: a link line and a summary per note, newest first. */
function readmeText(title, names, summaryRepeat) {
  const dest = (n) => (/[\s()<>]/.test(n) ? `<${n}.md>` : `${n}.md`);
  const lines = [`# ${title}`, "", "Links to [the source](https://example.com/source).", ""];
  for (const n of [...names].reverse()) {
    lines.push(`### [📄 ${n.slice(11)}](${dest(n)})`, "", `**${n.slice(0, 10)}**`, "", "A summary line about it, of some length, to read like the real one does. ".repeat(summaryRepeat), "");
  }
  return lines.join("\n");
}

const sidecarText = (records) => [`{"doklin":"meta","v":1}`, ...records.map((r) => JSON.stringify(r))].join("\n") + "\n";

/**
 * The first `n` files of the workspace, in a fixed order: `{path, fid, size,
 * hash, text?}`, paths relative to Library. `text` is there for the hot
 * folder alone. `links` is every [README fid, note fid] pair the hot README
 * links.
 */
export function workspace(n) {
  const rnd = random(20261211);
  const files = [];
  const add = (path, text, size) => {
    const fid = `f-${hex(rnd, 12)}`;
    if (text !== undefined) files.push({ path, fid, size: Buffer.byteLength(text), hash: blobHash(text), text });
    else files.push({ path, fid, size, hash: hex(rnd, 16) });
    return fid;
  };
  // The hot folder: always whole, whatever n is.
  const noteFids = HOT_NAMES.map((name) => add(`${HOT}/${name}.md`, noteText(name, 6 + Math.floor(rnd() * 14), rnd)));
  const readmeFid = add(`${HOT}/README.md`, readmeText("Steve Toth", HOT_NAMES, 4));
  add(`${HOT}/README.meta.jsonl`, sidecarText(HOT_NAMES.map((name, i) => ({ t: "link", id: `${name}.md`, file: noteFids[i] }))));
  const links = noteFids.map((fid) => [readmeFid, fid]);
  // Filler: folders of about 40 notes, each with a README and its sidecar.
  const groups = ["product", "engineering", "meetings", "sales", "research", "operations", "marketing", "people"];
  for (let folder = 0; files.length < n; folder += 1) {
    const dir = `${groups[folder % groups.length]}/topic-${String(Math.floor(folder / groups.length)).padStart(3, "0")}${folder % 3 === 0 ? "/archive" : ""}`;
    const count = 30 + Math.floor(rnd() * 20);
    for (let i = 0; i < count && files.length < n; i += 1) {
      const kb = 6 + Math.floor(rnd() * 12) + (rnd() < 0.1 ? 8 : 0);
      add(`${dir}/2026-${String(1 + (i % 12)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")} Note ${i} on topic ${folder}.md`, undefined, kb * 1024 + Math.floor(rnd() * 1024));
    }
    if (files.length < n) add(`${dir}/README.md`, undefined, (20 + Math.floor(rnd() * 20)) * 1024);
    if (files.length < n) add(`${dir}/README.meta.jsonl`, undefined, 2048 + Math.floor(rnd() * 3072));
  }
  return { files: files.slice(0, Math.max(n, 52)), links };
}

/** The manifest entries of `files`, as Library's manifest stores them. */
export function entries(files, by, mtime = 1765400000000) {
  const out = {};
  for (const f of files) out[f.fid] = { path: f.path, rev: 1, hash: f.hash, size: f.size, mtime, by };
  return out;
}
