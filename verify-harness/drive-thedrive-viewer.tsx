// Mounts the REAL viewer (src/DriveViewer.tsx) over a pretend folder held in
// memory, to try it by hand and from drive-thedrive-viewer.mjs: a see-through
// SVG with five versions, a PDF of 24 pages, a video, a large PNG, a HEIC
// shown by its preview, a Figma file, and a video this browser cannot play.
//
// The files are made here, in the page: the pictures on a canvas, the PDF
// written out object by object (its text in Helvetica, which it does not
// carry, so the reader's own fonts are asked for). The video is the driver's
// (ffmpeg, into shots/viewer/), or a few frames recorded off a canvas when
// it made none.
//
//   ?mac=1     a backend that can Open a file in its app, and whose files
//              arrive before they show ("Loading 12 of 48 MB")
//   ?page=1    an HTML file after the rest, whose script says what it reached
//   ?file=3    which file is open first
//   ?v=4       an older version to show first
//   ?comments=1  opened from a mention: the panel is the file's Comments
//   ?theme=dark
import React, { useState } from "react";
import ReactDOM from "react-dom/client";
import "../src/App.css";
// The questions' card (Delete this thread?), which the Drive's view brings in the app.
import "../src/styles/drive.css";
import { installBackend, type Backend, type Drive } from "../src/backend";
import { DriveRefused, type DriveAt, type DriveFile, type DriveLoading, type DriveVersion } from "../src/drive";
import DriveViewer from "../src/DriveViewer";
import { commentsStub } from "./drive-comments-stub";

const params = new URLSearchParams(location.search);
const MAC = params.get("mac") === "1";
document.documentElement.dataset.theme = params.get("theme") ?? "light";
const ROOT = "/Boat Builder";
const ME = "u-sherin";
const MAYA = "u-maya";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = Date.now();
const MIN = 60_000;
const DAY = 86_400_000;

/* ---------- The files' bytes ---------- */

const blobOf = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), type, quality));

function draw(w: number, h: number, paint: (ctx: CanvasRenderingContext2D) => void): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  paint(canvas.getContext("2d")!);
  return canvas;
}

/** The launch banner, at any size: a sun, two hills, two bars of words. */
const banner = (w: number, h: number) =>
  draw(w, h, (c) => {
    c.scale(w / 160, h / 90);
    c.fillStyle = "#fbe9df";
    c.fillRect(0, 0, 160, 90);
    c.fillStyle = "#f6b38e";
    c.beginPath();
    c.arc(118, 30, 13, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = "#eb6834";
    c.fill(new Path2D("M0 70l34-30 26 20 30-36 70 50v16H0z"));
    c.fillStyle = "#b8431a";
    c.fill(new Path2D("M0 80l40-18 40 12 40-16 40 14v18H0z"));
    c.fillStyle = "#1f1e1d";
    c.fillRect(12, 12, 46, 6);
    c.fillStyle = "#52514e";
    c.fillRect(12, 22, 30, 3);
  });

/** A photo of a boat on the water. */
const shoot = (w: number, h: number) =>
  draw(w, h, (c) => {
    c.scale(w / 160, h / 120);
    c.fillStyle = "#cfe0ee";
    c.fillRect(0, 0, 160, 120);
    c.fillStyle = "#3f78a8";
    c.fillRect(0, 78, 160, 42);
    c.fillStyle = "#f4f3ef";
    c.fill(new Path2D("M40 82h80l-10 14H50z"));
    c.fillStyle = "#ffffff";
    c.fill(new Path2D("M80 34l28 44H80z"));
    c.fillStyle = "#fff6d8";
    c.beginPath();
    c.arc(34, 26, 10, 0, Math.PI * 2);
    c.fill();
  });

const logoSvg = (y: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 64 64"><path d="M32 8a24 24 0 100 48 24 24 0 000-48z M32 ${y}l13 23H19z" fill="#256abf" fill-rule="evenodd"/></svg>`;

/** A PDF of `count` pages, written out whole: a title, a paragraph and a
 *  tinted block a page, in Helvetica, which the file names and does not carry. */
function makePdf(count: number): Uint8Array {
  const titles = ["Brand guidelines", "What the mark means", "The mark", "Clear space", "Colour", "Type", "Photography", "Voice"];
  const bodies = [
    "Version 2, December 2026. How Boat Builder looks and sounds.",
    "A triangle in a circle: a sail seen from above, and a boat seen from the dock.",
    "Use the mark in blue on a light ground, or in white on a dark one.",
    "Keep a margin of half the width of the mark on every side.",
    "Blue for the mark and for links. Orange for one thing a page wants noticed.",
    "Inter for everything on a screen.",
    "Water, wood and hands at work.",
    "Plain words, short sentences.",
  ];
  const objs: string[] = [];
  const kids: string[] = [];
  // 1 the catalog, 2 the pages, 3 and 4 the fonts; then a page and its content, by twos.
  objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objs[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
  for (let n = 1; n <= count; n++) {
    const k = (n - 1) % 8;
    const tint = n % 2 ? "0.914 0.941 0.984" : "0.122 0.118 0.114";
    const ink = n % 2 ? "0.145 0.416 0.749" : "1 1 1";
    const content = [
      "BT /F1 8 Tf 0.43 0.43 0.41 rg 62 722 Td (BOAT BUILDER  -  BRAND GUIDELINES) Tj ET",
      `BT /F2 30 Tf 0.12 0.12 0.11 rg 62 676 Td (${titles[k]}) Tj ET`,
      `BT /F1 12 Tf 0.32 0.32 0.31 rg 62 646 Td (${bodies[k]}) Tj 0 -18 Td (The mark sits on page ${n} of ${count}.) Tj ET`,
      `${tint} rg 62 110 488 500 re f`,
      `${ink} rg 306 470 m 386 310 l 226 310 l h f`,
      `BT /F1 9 Tf 0.43 0.43 0.41 rg 540 62 Td (${n}) Tj ET`,
    ].join("\n");
    const page = 5 + (n - 1) * 2;
    kids.push(`${page} 0 R`);
    objs[page] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${page + 1} 0 R >>`;
    objs[page + 1] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  }
  objs[2] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${count} >>`;
  let out = "%PDF-1.4\n";
  const at: number[] = [];
  for (let i = 1; i < objs.length; i++) {
    at[i] = out.length;
    out += `${i} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objs.length; i++) out += `${String(at[i]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

/** Two seconds of a quiet tone, as a WAV. */
function makeWav(): Blob {
  const rate = 8000;
  const n = rate * 2;
  const buf = new DataView(new ArrayBuffer(44 + n * 2));
  const put = (at: number, s: string) => [...s].forEach((ch, i) => buf.setUint8(at + i, ch.charCodeAt(0)));
  put(0, "RIFF");
  buf.setUint32(4, 36 + n * 2, true);
  put(8, "WAVEfmt ");
  buf.setUint32(16, 16, true);
  buf.setUint16(20, 1, true);
  buf.setUint16(22, 1, true);
  buf.setUint32(24, rate, true);
  buf.setUint32(28, rate * 2, true);
  buf.setUint16(32, 2, true);
  buf.setUint16(34, 16, true);
  put(36, "data");
  buf.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) buf.setInt16(44 + i * 2, Math.sin((i / rate) * 2 * Math.PI * 330) * 1200, true);
  return new Blob([buf], { type: "audio/wav" });
}

/** A few frames off a canvas, when the driver made no video. */
async function recorded(): Promise<Blob> {
  const canvas = draw(640, 360, () => {});
  const c = canvas.getContext("2d")!;
  const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: "video/webm" });
  const parts: Blob[] = [];
  recorder.ondataavailable = (e) => parts.push(e.data);
  const done = new Promise<void>((resolve) => (recorder.onstop = () => resolve()));
  recorder.start();
  for (let i = 0; i < 45; i++) {
    c.fillStyle = "#14324a";
    c.fillRect(0, 0, 640, 360);
    c.fillStyle = "#f4f3ef";
    c.fillRect(120 + i * 6, 200, 160, 40);
    await wait(33);
  }
  recorder.stop();
  await done;
  return new Blob(parts, { type: "video/webm" });
}

async function fetched(path: string): Promise<Blob | null> {
  try {
    const res = await fetch(path);
    return res.ok && !(res.headers.get("content-type") ?? "").includes("html") ? await res.blob() : null;
  } catch {
    return null;
  }
}

const dataOf = async (blob: Blob): Promise<string> => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};

/* ---------- The folder ---------- */

type Held = { file: DriveFile; versions: DriveVersion[]; bytes: Map<number, Blob>; preview?: Blob };
const held = new Map<string, Held>();
const order: string[] = [];

const versionsOf = (id: string, count: number, size: number, thumb: DriveFile["thumb"]): DriveVersion[] =>
  Array.from({ length: count }, (_, k) => ({
    id: `${id}-v${count - k}`,
    version: count - k,
    size,
    sha256: "9f2c".padEnd(60, "0") + "41ab",
    by: k % 2 ? ME : MAYA,
    at: now - [12 * MIN, DAY, 12 * DAY, 26 * DAY, 40 * DAY, 50 * DAY, 60 * DAY][k],
    thumb,
  }));

function add(
  id: string,
  name: string,
  kind: DriveFile["kind"],
  view: DriveFile["view"],
  count: number,
  bytes: Blob,
  thumb: DriveFile["thumb"],
  more: Partial<DriveFile> & { preview?: Blob; older?: Map<number, Blob>; size?: number } = {},
) {
  const size = more.size ?? bytes.size;
  const versions = versionsOf(id, count, size, thumb);
  const file: DriveFile = {
    id,
    space: "",
    folder: "f-brand",
    name,
    size,
    type: name.slice(name.lastIndexOf(".") + 1),
    kind,
    view,
    version: count,
    sha256: versions[0].sha256,
    by: versions[0].by,
    at: versions[0].at,
    createdBy: ME,
    createdAt: now - 70 * DAY,
    description: "",
    thumb,
    seen: more.seen === undefined ? count : more.seen,
    ...(more.threads ? { threads: more.threads } : {}),
  };
  const all = new Map<number, Blob>(more.older ?? []);
  for (let n = 1; n <= count; n++) if (!all.has(n)) all.set(n, bytes);
  held.set(id, { file, versions, bytes: all, preview: more.preview });
  order.push(id);
}

async function fill() {
  const svg = (y: number) => new Blob([logoSvg(y)], { type: "image/svg+xml" });
  add("logo", "logo.svg", "vector", "svg", 5, svg(20), { state: "self" }, { older: new Map([[4, svg(23)]]), seen: 4, threads: 1 });

  add("guide", "brand-guidelines.pdf", "pdf", "pdf", 2, new Blob([makePdf(24)], { type: "application/pdf" }), { state: "none" });

  const film = (await fetched("/verify-harness/shots/viewer/hero-loop.webm")) ?? (await recorded());
  const filmStill = await blobOf(banner(1280, 720), "image/webp", 0.8);
  add("hero", "hero-loop.webm", "video", "video", 3, film, { state: "made", small: await dataOf(await blobOf(banner(192, 108), "image/webp", 0.6)), w: 1280, h: 720 }, { preview: filmStill, size: MAC ? 48_000_000 : undefined });

  add(
    "banner",
    "launch-banner.png",
    "image",
    "image",
    1,
    await blobOf(banner(2400, 1350), "image/png"),
    { state: "made", small: await dataOf(await blobOf(banner(192, 108), "image/webp", 0.6)), w: 2400, h: 1350 },
    { preview: await blobOf(banner(1280, 720), "image/webp", 0.8) },
  );

  add(
    "shoot",
    "team-shoot.heic",
    "image",
    "preview",
    1,
    new Blob(["not a picture a browser reads"]),
    { state: "made", small: await dataOf(await blobOf(shoot(192, 144), "image/webp", 0.6)), w: 4032, h: 3024 },
    { preview: await blobOf(shoot(1280, 960), "image/webp", 0.8), size: 3_800_000 },
  );

  add("icons", "icon-set.fig", "design", "none", 7, new Blob(["fig"]), { state: "none" }, { size: 12_000_000 });

  // Bytes no player reads: the card it gets in place of a stage.
  const cant = new Blob(["no film at all"], { type: "video/quicktime" });
  add("intro", "intro.mov", "video", "video", 1, cant, { state: "failed" }, { size: 1_400_000_000 });

  // ?audio=1: two seconds of a tone, after the rest.
  if (params.get("audio") === "1") add("jingle", "jingle.wav", "audio", "audio", 2, makeWav(), { state: "none" });

  // ?page=1: a page whose script says what it could reach from its frame.
  if (params.get("page") === "1") {
    add("tracker", "launch-tracker.html", "text", "html", 2, new Blob([TRACKER], { type: "text/html;charset=utf-8" }), { state: "none" }, { seen: 1 });
  }
}

const TRACKER = `<!doctype html>
<meta charset="utf-8">
<title>Launch tracker</title>
<h1>Launch tracker — “Q3”</h1>
<p id="reached">its script did not run</p>
<p><a id="out" href="https://example.com/" target="_blank">The launch plan</a></p>
<script>
  var said = [];
  function tryIt(what, fn) { try { fn(); said.push(what + ": reached"); } catch (e) { said.push(what + ": walled"); } }
  tryIt("parent", function () { return parent.document.title; });
  tryIt("storage", function () { return localStorage.length; });
  tryIt("cookie", function () { return document.cookie; });
  said.push("origin: " + self.origin);
  document.getElementById("reached").textContent = said.join(" · ");
</script>`;

/* ---------- The backend ---------- */

const calls: { name: string; args: unknown[] }[] = [];
const said = (name: string, ...args: unknown[]) => calls.push({ name, args });
const loading = new Set<(e: DriveLoading) => void>();
const urls = new Map<string, string>();
let failNext: string | null = null;

const gone = () => new DriveRefused(404, "", "This file is not in the Drive any more.", {});
const bytesOf = (a: DriveAt): Blob => {
  const blob = held.get(a.file)?.bytes.get(a.version);
  if (!blob) throw gone();
  return blob;
};
const urlOf = (key: string, blob: Blob): string => {
  let url = urls.get(key);
  if (!url) urls.set(key, (url = URL.createObjectURL(blob)));
  return url;
};

// logo.svg has a thread from version 3 with a reply and a mention, and one
// resolved; the others have none.
const comments = commentsStub({
  me: ME,
  seed: {
    logo: [
      {
        id: "c-000000000001",
        version: 3,
        comments: [
          { id: "c-000000000001", by: MAYA, at: now - 3 * DAY, body: "@Sherin is the stroke too thin at small sizes?", people: [{ name: "sherin", id: ME }] },
          { id: "c-000000000002", by: ME, at: now - 3 * DAY + 3600_000, body: "A little. Version 4 makes it thicker." },
        ],
      },
      { id: "c-000000000003", version: 4, resolved: { by: MAYA, at: now - DAY }, comments: [{ id: "c-000000000003", by: MAYA, at: now - 2 * DAY, body: "The colour is off in dark mode." }] },
    ],
  },
  current: (id) => held.get(id)?.file.version ?? null,
  counted: (id, open) => {
    const h = held.get(id);
    if (h) h.file = { ...h.file, threads: open || undefined };
  },
});

const drive = {
  comments: comments.comments,
  comment: comments.comment,
  resolveThread: comments.resolveThread,
  removeThread: comments.removeThread,
  versions: async (_root: string, _space: string, id: string) => {
    said("versions", id);
    await wait(60);
    return { versions: held.get(id)!.versions };
  },
  file: async (_root: string, _space: string, id: string) => ({ file: held.get(id)!.file, trail: [], usedIn: [], links: [] }),
  makeCurrent: async (_root: string, _space: string, id: string, version: number, ifRev: number) => {
    said("makeCurrent", id, version, ifRev);
    await wait(80);
    const h = held.get(id)!;
    const next = h.file.version + 1;
    const from = h.versions.find((v) => v.version === version)!;
    h.bytes.set(next, h.bytes.get(version)!);
    h.versions = [{ ...from, id: `${id}-v${next}`, version: next, by: ME, at: Date.now(), madeFrom: version }, ...h.versions];
    h.file = { ...h.file, version: next, by: ME, at: Date.now(), seen: next };
    return h.file;
  },
  seen: async (_root: string, _space: string, file: string, version: number) => {
    said("seen", file, version);
  },
  copyLink: async (_root: string, space: string, id: string, version?: number) =>
    `https://doklin.cc/open#d=boat.example.com&w=ws-boat01${space ? `&s=${space}` : ""}&f=${id}${version ? `&v=${version}` : ""}`,
  fileDelete: async (_root: string, _space: string, id: string) => held.get(id)!.file,
  onUploaded: () => () => {},
  show: async (_root: string, a: DriveAt) => {
    said("show", a.file, a.version);
    if (failNext === "show") {
      failNext = null;
      throw gone();
    }
    const blob = bytesOf(a);
    const total = held.get(a.file)!.file.size;
    // A Mac keeps a copy: the file arrives before it shows.
    if (MAC && total > 1_000_000) {
      for (let i = 0; i <= 12; i++) {
        loading.forEach((cb) => cb({ root: ROOT, file: a.file, version: a.version, done: (total * i) / 12, total }));
        await wait(140);
      }
    } else await wait(a.file === "banner" ? 500 : 40);
    return { url: urlOf(`${a.file}:${a.version}`, blob), size: blob.size };
  },
  page: async (_root: string, a: DriveAt) => {
    said("page", a.file, a.version);
    await wait(40);
    return urlOf(`${a.file}:${a.version}`, bytesOf(a));
  },
  read: async (_root: string, a: DriveAt, start: number, end: number) => {
    said("read", a.file, a.version, start, end);
    await wait(30);
    return new Uint8Array(await bytesOf(a).slice(start, end).arrayBuffer());
  },
  preview: async (_root: string, _space: string, id: string, version: number) => {
    said("preview", id, version);
    await wait(120);
    const blob = held.get(id)?.preview;
    return blob ? urlOf(`p:${id}`, blob) : null;
  },
  onLoading: (cb: (e: DriveLoading) => void) => {
    loading.add(cb);
    return () => loading.delete(cb);
  },
  download: async (_root: string, a: DriveAt) => {
    said("download", a.file, a.version);
    await wait(MAC ? 300 : 0);
    return true;
  },
  ...(MAC
    ? {
        openInApp: async (_root: string, a: DriveAt) => {
          said("openInApp", a.file, a.version);
        },
      }
    : {}),
} as unknown as Drive;

installBackend({
  drive,
  cloud: {
    directory: async () => [
      { id: ME, name: "Sherin", person: null, workspaceAgent: false, integration: false, gone: false },
      { id: MAYA, name: "Maya", person: null, workspaceAgent: false, integration: false, gone: false },
      { id: "u-arjun", name: "Arjun Rao", person: null, workspaceAgent: false, integration: false, gone: false },
      { id: "a-claude", name: "Claude", person: MAYA, workspaceAgent: false, integration: false, gone: false },
    ],
  },
  // A Mac's window has buttons of its own over the bar's start.
  ...(MAC ? { windows: { startDragging() {}, toggleMaximize() {} } } : {}),
} as unknown as Backend);

/* ---------- The page ---------- */

function Page() {
  const [files, setFiles] = useState<DriveFile[]>(() => order.map((id) => held.get(id)!.file));
  const [index, setIndex] = useState<number | null>(Number(params.get("file") ?? 0));
  const [closed, setClosed] = useState(0);
  const first = params.get("v");
  const put = (file: DriveFile) => setFiles((was) => was.map((f) => (f.id === file.id ? file : f)));
  return (
    <>
      <div style={{ padding: 24 }}>
        <p data-testid="under">The folder under the viewer. Closed {closed} times.</p>
        <input data-testid="under-field" placeholder="A field under the viewer" />
        <button type="button" data-testid="reopen" onClick={() => setIndex(0)}>
          Open the first file
        </button>
      </div>
      {index !== null && (
        <DriveViewer
          root={ROOT}
          meId={ME}
          files={files}
          index={index}
          version={first ? Number(first) : undefined}
          comments={params.get("comments") === "1"}
          folderName="Brand"
          onIndex={setIndex}
          onClose={() => {
            setIndex(null);
            setClosed((n) => n + 1);
          }}
          onChanged={put}
          onDeleted={(file) => {
            setFiles((was) => was.filter((f) => f.id !== file.id));
            setIndex(null);
          }}
        />
      )}
    </>
  );
}

declare global {
  interface Window {
    __viewer: { calls: typeof calls; failNext: (what: string) => void; ready: boolean; comments: typeof comments };
  }
}
window.__viewer = { calls, failNext: (what) => (failNext = what), ready: false, comments };

void fill().then(() => {
  ReactDOM.createRoot(document.getElementById("root")!).render(<Page />);
  window.__viewer.ready = true;
});
