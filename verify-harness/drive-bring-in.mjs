// Drives the REAL App's sidebar in Chromium (split.html boots <App/> over an
// in-memory IPC stub with a /docs workspace): files another app (Finder)
// copied, pasted with ⌘V; Paste enabled once the window comes forward; and
// files dragged in from Finder, dropped on a folder row. The pasteboard and
// the drag are the Rust side's, so they are stubbed here: `clipboard_get_files`
// answers `window.__clip`, and the drag events are fired at the listeners the
// app registered. PORT picks the vite server (default 1420).
import { chromium } from "playwright";
import { existsSync } from "node:fs";

const PORT = process.env.PORT ?? "1420";
const results = [];
const step = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
};

async function poll(fn, timeout = 5000, every = 100) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, every));
  }
  return last;
}
const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch(
  existsSync("/opt/pw-browsers/chromium")
    ? { executablePath: "/opt/pw-browsers/chromium", args: ["--no-sandbox"] }
    : {},
);
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on("pageerror", (e) => console.log("PAGEERROR:", e.message));

// Wrap the page's own stub as it is installed: the clipboard, copies, the
// folder copy, kinds of dropped paths, a tree read from the in-memory files,
// and event listeners kept by id so the drags reach the live ones only.
await page.addInitScript(() => {
  window.__calls = [];
  window.__clip = null;
  window.__dirs = new Set(["/docs/sub"]);
  window.__kinds = {};
  window.__bringReply = { documents: 2, leftOut: ["x.csv"] };
  window.__listeners = new Map();
  let nextId = 100;
  const isDoc = (p) => /\.(md|markdown|mdown|mkd)$/i.test(p);
  const parentOf = (p) => p.slice(0, p.lastIndexOf("/"));
  const nameOf = (p) => p.slice(p.lastIndexOf("/") + 1);
  const treeOf = (dir) => {
    const dirs = [...window.__dirs].filter((d) => parentOf(d) === dir).sort();
    const files = [...window.__fs.keys()].filter((f) => parentOf(f) === dir && isDoc(f)).sort();
    return [
      ...dirs.map((d) => ({ kind: "dir", name: nameOf(d), path: d, children: treeOf(d) })),
      ...files.map((f) => ({ kind: "file", name: nameOf(f), path: f })),
    ];
  };
  let real;
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    configurable: true,
    get: () => real,
    set: (v) => {
      const orig = v.invoke;
      v.invoke = (cmd, args) => {
        switch (cmd) {
          case "plugin:event|listen": {
            const id = nextId++;
            window.__listeners.set(id, { event: args.event, handler: args.handler });
            return Promise.resolve(id);
          }
          case "plugin:event|unlisten":
            window.__listeners.delete(args.eventId);
            return Promise.resolve(null);
          case "clipboard_get_files":
            return Promise.resolve(window.__clip);
          case "clipboard_set_files":
            window.__clip = { items: args.items, cut: args.cut, elsewhere: false };
            return Promise.resolve(null);
          case "clipboard_clear_files":
            window.__clip = null;
            return Promise.resolve(null);
          case "copy_path": {
            window.__calls.push(["copy_path", args.from, args.to]);
            const c = window.__fs.get(args.from);
            if (c === undefined) return Promise.reject(`no such file: ${args.from}`);
            window.__fs.set(args.to, c);
            return Promise.resolve(null);
          }
          case "move_path":
            window.__calls.push(["move_path", args.from, args.to]);
            return orig(cmd, args);
          case "bring_folder":
            window.__calls.push(["bring_folder", args.from, args.to]);
            if (window.__bringReply.documents > 0) {
              window.__dirs.add(args.to);
              window.__fs.set(`${args.to}/inside.md`, "# Inside\n");
            }
            return Promise.resolve(window.__bringReply);
          case "file_entries":
            return Promise.resolve(
              args.paths.filter((p) => window.__kinds[p]).map((p) => ({ path: p, kind: window.__kinds[p] })),
            );
          case "path_exists":
            return Promise.resolve(args.path === "/docs" || window.__fs.has(args.path) || window.__dirs.has(args.path));
          case "list_md_tree":
            return Promise.resolve({ kind: "dir", name: "docs", path: "/docs", children: treeOf("/docs") });
        }
        return orig(cmd, args);
      };
      real = v;
    },
  });
});

await page.goto(`http://localhost:${PORT}/verify-harness/split.html`);
await page.waitForSelector('[data-tree-path="/docs/other.md"]', { timeout: 15000 });
await settle(600);

const calls = () => page.evaluate(() => window.__calls.splice(0));
const toastText = () => page.locator(".toast .toast-text").last().textContent({ timeout: 3000 }).catch(() => null);
const clearToasts = () => page.evaluate(() => document.querySelectorAll(".toast").forEach((t) => t.remove()));
const fromFinder = (items) =>
  page.evaluate((items) => {
    window.__clip = { items, cut: false, elsewhere: true };
  }, items);
// ⌘V with nothing in focus and nothing selected (a click on the tree's empty
// space): pasted into the workspace's top. What a paste selects would
// otherwise be where the next one lands.
const pasteKey = async () => {
  await page.locator(".sidebar-body").click({ position: { x: 40, y: 380 } });
  await settle(150);
  await page.evaluate(() => {
    document.activeElement?.blur?.();
    window.getSelection()?.removeAllRanges();
  });
  await page.keyboard.press("Meta+v");
  await settle(500);
};
const rowSelected = (path) =>
  page
    .locator(`[data-tree-path="${path}"]`)
    .first()
    .evaluate((el) => (el.closest(".tree-row") ?? el).classList.contains("is-selected"))
    .catch(() => false);

/* ---------- ⌘V: Finder's files ---------- */
await page.evaluate(() => {
  window.__fs.set("/finder/a.md", "# A\n");
  window.__fs.set("/finder/pic.png", "PNG");
});
await fromFinder([
  { path: "/finder/a.md", kind: "file" },
  { path: "/finder/pic.png", kind: "file" },
  { path: "/finder/Proj", kind: "dir" },
]);
await pasteKey();
let got = await calls();
step(
  "⌘V copies Finder's document and folder in, nothing else",
  JSON.stringify(got) ===
    JSON.stringify([
      ["copy_path", "/finder/a.md", "/docs/a.md"],
      ["bring_folder", "/finder/Proj", "/docs/Proj"],
    ]),
  JSON.stringify(got),
);
let text = await toastText();
step(
  "one notice names what was left out",
  text === "Added 3 documents. Left out 2 files Doklin doesn’t open: pic.png and x.csv.",
  String(text),
);
step(
  "what came in is selected",
  (await poll(() => rowSelected("/docs/a.md"))) === true && (await rowSelected("/docs/Proj")) === true,
);
await clearToasts();

await pasteKey();
got = await calls();
step(
  "pasting again never clashes",
  JSON.stringify(got) ===
    JSON.stringify([
      ["copy_path", "/finder/a.md", "/docs/a copy.md"],
      ["bring_folder", "/finder/Proj", "/docs/Proj copy"],
    ]),
  JSON.stringify(got),
);
await clearToasts();

/* ---------- Only what isn't a document ---------- */
await page.evaluate(() => {
  window.__bringReply = { documents: 0, leftOut: ["a.jpg", "b.jpg", "c.jpg", "d.jpg"] };
});
await fromFinder([
  { path: "/finder/pic.png", kind: "file" },
  { path: "/finder/Photos", kind: "dir" },
]);
await pasteKey();
got = await calls();
text = await toastText();
step(
  "nothing to add says so, with a few names",
  text === "Nothing added. Doklin opens only Markdown files, so it left out pic.png, a.jpg, b.jpg and 2 more.",
  String(text),
);
step("a folder with no documents is not selected", !(await rowSelected("/docs/Photos")));
await clearToasts();

/* ---------- A note and its view, copied together; an html file is left out ---------- */
await page.evaluate(() => {
  window.__fs.set("/finder/p.md", "# P\n");
  window.__fs.set("/finder/p.view", '<view v="1">\n\n</view>\n');
  window.__fs.set("/finder/p.html", "<p>P</p>");
});
await fromFinder([
  { path: "/finder/p.md", kind: "file" },
  { path: "/finder/p.view", kind: "file" },
  { path: "/finder/p.html", kind: "file" },
]);
await pasteKey();
got = await calls();
step(
  "a note brings its view, which is not copied twice, and an html file is no document",
  JSON.stringify(got) ===
    JSON.stringify([
      ["copy_path", "/finder/p.md", "/docs/p.md"],
      ["copy_path", "/finder/p.view", "/docs/p.view"],
    ]),
  JSON.stringify(got),
);
const leftOutSaid = await page.locator(".toast").first().textContent({ timeout: 3000 }).catch(() => "");
step(
  "and the notice names what was left out",
  /Added 1 document\. Left out 1 file Doklin doesn’t open: p\.html\./.test(leftOutSaid ?? ""),
  leftOutSaid,
);
await clearToasts();

/* ---------- Paste in the menu, read when the window comes forward ---------- */
const pasteItemDisabled = async () => {
  await page.locator(".sidebar-body").click({ position: { x: 40, y: 380 }, button: "right" });
  const item = page.locator(".tree-context-menu .sidebar-menu-item", { hasText: /^Paste$/ });
  const disabled = await item.isDisabled({ timeout: 2000 });
  await page.keyboard.press("Escape");
  await settle(150);
  return disabled;
};
await page.evaluate(() => {
  window.__clip = null;
  window.dispatchEvent(new Event("focus"));
});
await settle();
const before = await pasteItemDisabled();
await fromFinder([{ path: "/finder/a.md", kind: "file" }]);
await page.evaluate(() => window.dispatchEvent(new Event("focus")));
await settle();
const after = await pasteItemDisabled();
step("Paste turns on once Finder's copy is read on focus", before === true && after === false, `${before} → ${after}`);

/* ---------- Dropped from Finder ---------- */
const fire = (event, payload) =>
  page.evaluate(
    ({ event, payload }) => {
      for (const { event: e, handler } of window.__listeners.values()) {
        if (e === event) handler({ event, id: 0, payload });
      }
    },
    { event, payload },
  );
const centerOf = async (sel) => {
  const box = await page.locator(sel).first().boundingBox();
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
};
const dropTargets = () =>
  page.evaluate(() => [...document.querySelectorAll(".is-drop-target")].map((el) => el.closest("[data-tree-path]")?.dataset.treePath ?? el.className));

await page.evaluate(() => {
  window.__fs.set("/finder/b.md", "# B\n");
  window.__kinds["/finder/b.md"] = "file";
});
const sub = await centerOf('[data-tree-path="/docs/sub"]');
await fire("tauri://drag-enter", { paths: ["/finder/b.md"], position: sub });
await fire("tauri://drag-over", { position: sub });
await settle(150);
const lit = await dropTargets();
step("dragging over a folder lights it", lit.length === 1 && lit[0] === "/docs/sub", JSON.stringify(lit));
await fire("tauri://drag-drop", { paths: ["/finder/b.md"], position: sub });
await settle(500);
got = await calls();
step(
  "dropping on a folder copies the file into it",
  JSON.stringify(got) === JSON.stringify([["copy_path", "/finder/b.md", "/docs/sub/b.md"]]),
  JSON.stringify(got),
);
step("the light goes out after the drop", (await dropTargets()).length === 0);

await fire("tauri://drag-over", { position: sub });
await settle(100);
await fire("tauri://drag-leave", null);
await settle(100);
step("leaving puts the light out", (await dropTargets()).length === 0);

const editor = { x: 900, y: 420 };
await fire("tauri://drag-over", { position: editor });
await settle(100);
const none = await dropTargets();
await fire("tauri://drag-drop", { paths: ["/finder/b.md"], position: editor });
await settle(400);
got = await calls();
step("over the editor nothing lights and nothing is copied", none.length === 0 && got.length === 0, JSON.stringify(got));

/* ---------- A row dragged within the tree still moves ---------- */
const from = await centerOf('[data-tree-path="/docs/third.md"]');
const to = await centerOf('[data-tree-path="/docs/sub"]');
await page.mouse.move(from.x, from.y);
await page.mouse.down();
for (let i = 1; i <= 8; i++) {
  await page.mouse.move(from.x + ((to.x - from.x) * i) / 8, from.y + ((to.y - from.y) * i) / 8);
  await settle(30);
}
const litByRow = await dropTargets();
await page.mouse.up();
await settle(500);
got = (await calls()).filter((c) => c[0] === "move_path");
step(
  "a row dragged onto a folder moves into it",
  litByRow[0] === "/docs/sub" && JSON.stringify(got) === JSON.stringify([["move_path", "/docs/third.md", "/docs/sub/third.md"]]),
  `${JSON.stringify(litByRow)} ${JSON.stringify(got)}`,
);

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
