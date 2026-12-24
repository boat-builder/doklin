// Mounts the REAL editor (src/Editor.tsx) on a note that holds Drive files
// (*Files in notes*), over a Drive held in memory, to try it by hand and
// from drive-thedrive-embeds.mjs: a block for each way a file is shown, the
// card for one with none, chips, the picker, and uploads into the note that
// are started with a reserved id and go only when the driver says.
//
//   ?theme=dark
//   ?mac=1
//
// The files are made here, in the page: pictures on a canvas, a PDF of six
// pages written out whole, a second of sound, a few frames of film.
//
// `window.__note` loads a note and reads it back; `window.__drive` makes
// what a person cannot from here.
import React, { useCallback, useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import "../src/App.css";
import "../src/styles/drive.css";
import { installBackend, type Backend, type Drive as DriveBackend } from "../src/backend";
import {
  DriveRefused,
  type DriveAt,
  type DriveDrag,
  type DriveFile,
  type DriveFolder,
  type DriveSource,
  type DriveUploaded,
  type DriveUploadJob,
  type DriveVersion,
} from "../src/drive";
import Editor from "../src/Editor";
import { splitLinkRecords } from "../src/docLinks";
import { driveLinkUrl } from "../src/driveLink";
import { driveLinks } from "../src/driveLinks";
import { NO_LINKS } from "../src/linkMark";

const params = new URLSearchParams(location.search);
const MAC = params.get("mac") === "1";
document.documentElement.dataset.theme = params.get("theme") ?? "light";
const ROOT = "/Boat Builder";
const DOMAIN = "boat.example.com";
const WORKSPACE = "ws-boat01";
const ME = "u-sherin";
const MAYA = "u-maya";
const MINE = "p-sherin00";
const MIN = 60_000;
const DAY = 86_400_000;
const now = Date.now();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
  });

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
  });

const logoSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 64 64"><path d="M32 8a24 24 0 100 48 24 24 0 000-48z M32 20l13 23H19z" fill="#256abf" fill-rule="evenodd"/></svg>`;

/** A PDF of `count` pages, written out whole. */
function makePdf(count: number): Uint8Array {
  const objs: string[] = [];
  const kids: string[] = [];
  objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objs[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
  for (let n = 1; n <= count; n++) {
    const content = [
      "BT /F1 8 Tf 0.43 0.43 0.41 rg 62 722 Td (BOAT BUILDER  -  BRAND GUIDELINES) Tj ET",
      `BT /F2 30 Tf 0.12 0.12 0.11 rg 62 676 Td (Page ${n}) Tj ET`,
      `BT /F1 12 Tf 0.32 0.32 0.31 rg 62 646 Td (The mark sits on page ${n} of ${count}.) Tj ET`,
      `${n % 2 ? "0.914 0.941 0.984" : "0.122 0.118 0.114"} rg 62 110 488 500 re f`,
      `${n % 2 ? "0.145 0.416 0.749" : "1 1 1"} rg 306 470 m 386 310 l 226 310 l h f`,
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

/** A few frames off a canvas. */
async function recorded(): Promise<Blob> {
  const canvas = draw(640, 360, () => {});
  const c = canvas.getContext("2d")!;
  const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: "video/webm" });
  const parts: Blob[] = [];
  recorder.ondataavailable = (e) => parts.push(e.data);
  const done = new Promise<void>((resolve) => (recorder.onstop = () => resolve()));
  recorder.start();
  for (let i = 0; i < 30; i++) {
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

const dataOf = async (blob: Blob): Promise<string> => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};

/* ---------- The Drive, in memory ---------- */

type Row = { file: DriveFile; versions: DriveVersion[]; bytes: Blob; preview?: Blob };
const rows = new Map<string, Row>();
const folders = new Map<string, DriveFolder & { space: string }>();
let seq = 0;
const hex = () => (++seq).toString(16).padStart(12, "0");

function add(id: string, name: string, kind: DriveFile["kind"], view: DriveFile["view"], count: number, bytes: Blob, thumb: DriveFile["thumb"], more: Partial<DriveFile> & { preview?: Blob } = {}): DriveFile {
  const { preview, ...rest } = more;
  const size = rest.size ?? bytes.size;
  const versions: DriveVersion[] = Array.from({ length: count }, (_, k) => ({
    id: `${id}-v${count - k}`, version: count - k, size, sha256: "9f2c".padEnd(64, "0"), by: k % 2 ? ME : MAYA, at: now - [12 * MIN, DAY, 12 * DAY, 26 * DAY, 40 * DAY, 50 * DAY, 60 * DAY][k], thumb,
  }));
  const file: DriveFile = {
    id, space: "", folder: "f-brand", name, size, type: name.slice(name.lastIndexOf(".") + 1), kind, view, version: count, sha256: versions[0].sha256,
    by: versions[0].by, at: versions[0].at, createdBy: ME, createdAt: now - 70 * DAY, description: "", thumb, seen: count, ...rest,
  };
  rows.set(id, { file, versions, bytes, preview });
  return file;
}

const ids = {
  banner: "d-0000000000b1",
  logo: "d-0000000000b2",
  shoot: "d-0000000000b3",
  hero: "d-0000000000b4",
  jingle: "d-0000000000b5",
  guide: "d-0000000000b6",
  icons: "d-0000000000b7",
  old: "d-0000000000b8",
  palette: "d-0000000000b9",
};

async function fill() {
  folders.set("f-brand", { id: "f-brand", space: "", parent: "", name: "Brand", by: ME, at: now - 40 * DAY });
  const small = async (c: HTMLCanvasElement) => dataOf(await blobOf(c, "image/webp", 0.6));
  add(ids.banner, "launch-banner.png", "image", "image", 1, await blobOf(banner(1600, 900), "image/png"), { state: "made", small: await small(banner(192, 108)), w: 1600, h: 900 }, { preview: await blobOf(banner(1280, 720), "image/webp", 0.8) });
  add(ids.logo, "logo.svg", "vector", "svg", 5, new Blob([logoSvg], { type: "image/svg+xml" }), { state: "self" }, { seen: 4 });
  add(ids.shoot, "team-shoot.heic", "image", "preview", 1, new Blob(["not a picture a browser reads"]), { state: "made", small: await small(shoot(192, 144)), w: 4032, h: 3024 }, { preview: await blobOf(shoot(1280, 960), "image/webp", 0.8), size: 3_800_000 });
  add(ids.hero, "hero-loop.webm", "video", "video", 3, await recorded(), { state: "made", small: await small(banner(192, 108)), w: 1280, h: 720 }, { preview: await blobOf(banner(1280, 720), "image/webp", 0.8) });
  add(ids.jingle, "jingle.wav", "audio", "audio", 2, makeWav(), { state: "none" });
  add(ids.guide, "brand-guidelines.pdf", "pdf", "pdf", 2, new Blob([makePdf(6)], { type: "application/pdf" }), { state: "none" });
  add(ids.icons, "icon-set.fig", "design", "none", 7, new Blob(["fig"]), { state: "none" }, { size: 12_000_000 });
  add(ids.old, "old-logo.png", "image", "image", 2, await blobOf(banner(400, 225), "image/png"), { state: "none" }, { deletedAt: now - 5 * MIN, deletedBy: MAYA });
  add(ids.palette, "palette.webp", "image", "image", 4, await blobOf(shoot(800, 600), "image/webp", 0.8), { state: "made", small: await small(shoot(192, 144)), w: 800, h: 600 });
}

const linkTo = (file: string, version: number | null = null) => driveLinkUrl({ domain: DOMAIN, workspace: WORKSPACE, space: rows.get(file)?.file.space ?? "", file, version });
const gone = () => new DriveRefused(404, "gone", "That isn't in the Drive any more: it was moved or deleted, or you can no longer open it.", {});

let jobs: DriveUploadJob[] = [];
const uploadsHeard = new Set<(root: string, list: DriveUploadJob[]) => void>();
const landedHeard = new Set<(e: DriveUploaded) => void>();
const dragHeard = new Set<(d: DriveDrag) => void>();
const sources = new Map<string, DriveSource>();
const calls: { name: string; args: unknown[] }[] = [];
const tell = () => uploadsHeard.forEach((cb) => cb(ROOT, jobs.map((j) => ({ ...j }))));
const urls = new Map<string, string>();
const urlOf = (key: string, blob: Blob) => {
  let url = urls.get(key);
  if (!url) urls.set(key, (url = URL.createObjectURL(blob)));
  return url;
};

const kindOf = (name: string): [DriveFile["kind"], DriveFile["view"]] => {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  if (["png", "jpg", "jpeg", "webp", "gif"].includes(ext)) return ["image", "image"];
  if (ext === "pdf") return ["pdf", "pdf"];
  return ["file", "none"];
};

/** An upload lands: its file is there, under the id it was reserved. */
async function land(jobId: string): Promise<void> {
  const job = jobs.find((j) => j.id === jobId);
  if (!job || !job.reserved) return;
  jobs = jobs.filter((j) => j !== job);
  const source = sources.get(job.id);
  const blob = source?.handle instanceof Blob ? source.handle : await blobOf(shoot(800, 600), "image/png");
  const [kind, view] = kindOf(job.name);
  const file = add(job.reserved, job.name, kind, view, 1, blob, { state: "none" }, { space: job.space, folder: job.folder ?? "", by: ME, at: Date.now(), size: job.size });
  tell();
  landedHeard.forEach((cb) => cb({ root: ROOT, job, committed: { file, version: rows.get(file.id)!.versions[0], created: true, keptBoth: true, usedIn: [] } }));
}

const drive = {
  state: async () => ({ state: "ready", limits: { maxFileBytes: 10e9, capBytes: 100e9, partBytes: 50e6 } }),
  places: async () => ({
    sections: [
      { space: "", kind: "library", name: "Library", people: [] },
      { space: MINE, kind: "private", name: "My files", people: [ME] },
    ],
    shared: [],
  }),
  folders: async (_r: string, space: string) => [...folders.values()].filter((f) => f.space === space).map(({ space: _s, ...f }) => f),
  folderNew: async (_r: string, space: string, parent: string, name: string) => {
    calls.push({ name: "folderNew", args: [space, parent, name] });
    const made = { id: `f-${hex()}`, space, parent, name, by: ME, at: Date.now() };
    folders.set(made.id, made);
    const { space: _s, ...out } = made;
    return out;
  },
  list: async (_r: string, space: string, inFolder: string) => {
    await wait(30);
    const at = folders.get(inFolder);
    return {
      folder: { id: inFolder, name: at?.name ?? (space === "" ? "Library" : "My files"), trail: [] },
      folders: [...folders.values()].filter((f) => f.space === space && f.parent === inFolder).map(({ space: _s, ...f }) => f),
      files: [...rows.values()].map((r) => r.file).filter((f) => f.space === space && f.folder === inFolder && f.deletedAt === undefined).sort((a, b) => a.name.localeCompare(b.name)),
      shares: [],
    };
  },
  file: async (_r: string, _space: string, id: string) => {
    calls.push({ name: "file", args: [id] });
    await wait(40);
    const row = rows.get(id);
    if (!row) throw gone();
    const at = folders.get(row.file.folder);
    return { file: row.file, trail: at ? [{ id: at.id, name: at.name }] : [], usedIn: [], links: [] };
  },
  // The Drive's search, by name alone: what the picker's search box asks.
  search: async (_r: string, ask: { q?: string }) => {
    calls.push({ name: "search", args: [ask.q] });
    await wait(30);
    const q = (ask.q ?? "").toLowerCase();
    const files = [...rows.values()]
      .map((r) => r.file)
      .filter((f) => f.deletedAt === undefined && f.name.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((f) => {
        const at = folders.get(f.folder);
        return { ...f, trail: at ? [{ id: at.id, name: at.name }] : [], inName: true as const };
      });
    return { files, more: 0, where: [] };
  },
  versions: async (_r: string, _space: string, id: string) => ({ versions: rows.get(id)?.versions ?? [] }),
  copyLink: async (_r: string, _space: string, id: string, version?: number) => linkTo(id, version ?? null),
  fileRestore: async (_r: string, _space: string, id: string) => {
    const row = rows.get(id)!;
    row.file = { ...row.file, deletedAt: undefined, deletedBy: undefined };
    return { file: row.file };
  },
  seen: async (_r: string, _space: string, id: string, version: number) => {
    const row = rows.get(id);
    if (row) row.file = { ...row.file, seen: Math.max(row.file.seen ?? 0, version) };
  },
  uploads: async () => jobs.map((j) => ({ ...j })),
  onUploads: (cb: (root: string, list: DriveUploadJob[]) => void) => {
    uploadsHeard.add(cb);
    return () => uploadsHeard.delete(cb);
  },
  onUploaded: (cb: (e: DriveUploaded) => void) => {
    landedHeard.add(cb);
    return () => landedHeard.delete(cb);
  },
  // An upload is started and then waits: the driver sends it on, starts it
  // over, or lands it.
  upload: async (_r: string, source: DriveSource, aim: { space: string; folder?: string; name?: string; keepBoth?: boolean }, reserve?: boolean) => {
    calls.push({ name: "upload", args: [source.name, aim, reserve] });
    await wait(40);
    const name = aim.name ?? source.name;
    if (name.startsWith("huge"))
      throw new DriveRefused(413, "too_large", `${name} is 12.4 GB. The largest file this workspace’s Drive takes is 10 GB; its superadmin, Sherin, can change that.`, {});
    const job: DriveUploadJob = {
      id: `u-${hex()}`, space: aim.space, folder: aim.folder, name, size: source.size ?? 1_000_000, keepBoth: aim.keepBoth ?? false, restore: false,
      reserved: reserve ? `d-${hex()}` : undefined, state: "uploading", sent: 0,
    };
    sources.set(job.id, source);
    jobs = [...jobs, job];
    tell();
    return { ...job };
  },
  pause: async (_r: string, id: string, paused: boolean) => {
    calls.push({ name: "pause", args: [id, paused] });
    const job = jobs.find((j) => j.id === id);
    if (job) job.state = paused ? "paused" : "uploading";
    tell();
  },
  cancel: async (_r: string, id: string) => {
    calls.push({ name: "cancel", args: [id] });
    jobs = jobs.filter((j) => j.id !== id);
    tell();
  },
  answer: async () => {},
  uploadPicture: async () => null,
  pickFiles: async () => (window as unknown as { __pick?: DriveSource[] | null }).__pick ?? null,
  onDrag: (cb: (d: DriveDrag) => void) => {
    dragHeard.add(cb);
    return () => dragHeard.delete(cb);
  },
  held: async (_root: string, file: File) => {
    calls.push({ name: "held", args: [file.name, file.size] });
    return { name: file.name, size: file.size, handle: file };
  },
  show: async (_r: string, at: DriveAt) => {
    calls.push({ name: "show", args: [at.file, at.version] });
    await wait(60);
    const row = rows.get(at.file);
    if (!row) throw gone();
    return { url: urlOf(`${at.file}:${at.version}`, row.bytes), size: row.bytes.size };
  },
  read: async (_r: string, at: DriveAt, start: number, end: number) => {
    const row = rows.get(at.file);
    if (!row) throw gone();
    return new Uint8Array(await row.bytes.slice(start, end).arrayBuffer());
  },
  preview: async (_r: string, _space: string, id: string) => {
    const row = rows.get(id);
    return row?.preview ? urlOf(`${id}:preview`, row.preview) : null;
  },
  onLoading: () => () => {},
  download: async (_r: string, at: DriveAt) => {
    calls.push({ name: "download", args: [at.file, at.version] });
    return true;
  },
  comments: async () => [],
} as unknown as DriveBackend;

const people = [
  { id: ME, name: "Sherin", person: null, workspaceAgent: false, integration: false, gone: false },
  { id: MAYA, name: "Maya", person: null, workspaceAgent: false, integration: false, gone: false },
];

installBackend({ device: MAC ? "Mac" : "browser", drive, cloud: { directory: async () => people } } as unknown as Backend);
driveLinks.setHome({ root: ROOT, domain: DOMAIN, workspace: WORKSPACE, me: ME });

/* ---------- The note ---------- */

const shown: { file: string; how: string; page?: number }[] = [];
const notices: string[] = [];
// The note is Library/Marketing/plan.md: its files go to Library / Marketing.
const LINKS = { ...NO_LINKS, note: { path: "Library/Marketing/plan.md", section: null }, workspace: WORKSPACE };

const every = () =>
  [
    "# Launch plan",
    "The header:",
    `![launch-banner.png](${linkTo(ids.banner)})`,
    "The mark, which Maya changed:",
    `![logo.svg](${linkTo(ids.logo)})`,
    "From the shoot:",
    `![team-shoot.heic](${linkTo(ids.shoot)})`,
    "The loop:",
    `![hero-loop.webm](${linkTo(ids.hero)})`,
    "The jingle:",
    `![jingle.wav](${linkTo(ids.jingle)})`,
    "The rules:",
    `![brand-guidelines.pdf](${linkTo(ids.guide)})`,
    "The icons:",
    `![icon-set.fig](${linkTo(ids.icons)})`,
    `In a sentence [launch-banner.png](${linkTo(ids.banner)}) is a chip, and so is ![logo.svg](${linkTo(ids.logo)}) here.`,
    "",
  ].join("\n\n");

type Note = { key: number; md: string };

function Frame() {
  const [note, setNote] = useState<Note | null>(null);
  useEffect(() => {
    driveLinks.setShower((target, how, page) => void shown.push({ file: target.file, how, page }));
    Object.assign(window, {
      __note: {
        /** Show a note of this markdown, anew. */
        load: (md: string) => setNote((was) => ({ key: (was?.key ?? 0) + 1, md })),
        every,
        /** The note as it would be written to its file. */
        md: () => splitLinkRecords((window as unknown as { __md: string }).__md ?? "").md,
        records: () => splitLinkRecords((window as unknown as { __md: string }).__md ?? "").records,
      },
    });
    void fill().then(() => {
      setNote({ key: 1, md: params.get("note") === "empty" ? "Start\n" : every() });
      (window as unknown as { __ready: boolean }).__ready = true;
    });
    return () => driveLinks.setShower(null);
  }, []);
  const onChange = useCallback((md: string) => {
    (window as unknown as { __md: string }).__md = md;
  }, []);
  const onNotice = useCallback((text: string) => void notices.push(text), []);
  return (
    <div className="app">
      <main className="editor-area">
        <div className="editor-wrap" style={{ height: "100%" }}>
          {note && <Editor key={note.key} initialMarkdown={note.md} onChange={onChange} onNotice={onNotice} links={LINKS} onOpenLink={() => {}} />}
        </div>
      </main>
    </div>
  );
}

/* ---------- What a driver reaches for ---------- */

Object.assign(window, {
  __drive: {
    ids,
    linkTo,
    calls,
    shown,
    notices,
    jobs: () => jobs,
    folders: () => [...folders.values()],
    src: (name: string, size: number): DriveSource => ({ name, size, handle: name }),
    over: (x: number, y: number) => dragHeard.forEach((cb) => cb({ type: "over", x, y })),
    drop: (x: number, y: number, list: DriveSource[]) => dragHeard.forEach((cb) => cb({ type: "drop", x, y, sources: list, folders: 0 })),
    /** Bytes of an upload arrive. */
    send: (jobId: string, part: number) => {
      const job = jobs.find((j) => j.id === jobId);
      if (job) job.sent = Math.round(job.size * part);
      tell();
    },
    /** The domain started an upload over: its file is to have another id. */
    startOver: (jobId: string) => {
      const job = jobs.find((j) => j.id === jobId);
      if (job) job.reserved = `d-${hex()}`;
      tell();
      return job?.reserved;
    },
    land,
    /** Maya uploads a newer version of a file. */
    newer: (id: string) => {
      const row = rows.get(id)!;
      const version = row.file.version + 1;
      row.versions.unshift({ ...row.versions[0], id: `${id}-v${version}`, version, by: MAYA, at: Date.now() });
      row.file = { ...row.file, version, by: MAYA, at: Date.now() };
    },
  },
});

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(<Frame />);
