// Drives the REAL viewer (src/DriveViewer.tsx) over drive-thedrive-viewer.html
// (a pretend folder held in memory) through what docs/drive.md's *The
// viewer* says of the Mac and the web.
//
// The walk: a see-through SVG fits the stage, zooms by keys and at the
// pointer, and keeps its backdrop; opening the current version sends *seen*
// once; ← and → go through the folder and never reach what lies under the
// viewer; a PDF is read by ranges and drawn by the app, with its page rail,
// ↑ ↓, zoom and find; a video plays as it opens, under the viewer's own
// controls, and ← never seeks it; a picture shows its thumbnail, then its
// preview, then itself; a HEIC shows its preview and says so; a Figma file
// and a video the player cannot play show their card; an older version is
// shown in place and made current; a file that went meanwhile says so, with
// Try again; Esc goes back. Then the same on a Mac: Open, and a file
// arriving. Then an HTML file: its page in a sandboxed frame, whose script
// reaches nothing of the app.
//
// `PORT` picks the vite server (default 1420). The video is made here with
// ffmpeg when there is one; the page records a few frames when there is not.
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";

const SHOTS = new URL("./shots/", import.meta.url).pathname;
const FILMS = `${SHOTS}viewer/`;
mkdirSync(FILMS, { recursive: true });
const PORT = process.env.PORT ?? "1420";
const PAGE = `http://localhost:${PORT}/verify-harness/drive-thedrive-viewer.html`;

if (!existsSync(`${FILMS}hero-loop.webm`)) {
  try {
    execFileSync(
      "ffmpeg",
      ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=24", "-c:v", "libvpx", "-b:v", "600k", "-an", `${FILMS}hero-loop.webm`],
      { stdio: "ignore" },
    );
  } catch {
    console.log("no ffmpeg: the page records its own video");
  }
}

const results = [];
const step = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
};

async function poll(fn, timeout = 8000, every = 50) {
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
  throw new Error("poll timeout: " + last);
}
const settle = (ms = 350) => new Promise((r) => setTimeout(r, ms));
const attempt = async (name, fn) => {
  try {
    const detail = await fn();
    step(name, true, typeof detail === "string" ? detail : "");
  } catch (e) {
    step(name, false, String(e.message ?? e).split("\n")[0]);
  }
};
const expect = (ok, what) => {
  if (!ok) throw new Error(what);
};

const browser = await chromium.launch(
  existsSync("/opt/pw-browsers/chromium")
    ? { executablePath: "/opt/pw-browsers/chromium", args: ["--no-sandbox", "--autoplay-policy=no-user-gesture-required"] }
    : { args: ["--autoplay-policy=no-user-gesture-required"] },
);
const errors = [];

async function open(query = "") {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.log("PAGEERROR:", e.message);
  });
  await page.goto(`${PAGE}${query}`);
  await page.waitForFunction(() => window.__viewer?.ready, null, { timeout: 30000 });
  await page.waitForSelector(".dv");
  return page;
}

const calls = (page, name) => page.evaluate((n) => window.__viewer.calls.filter((c) => c.name === n).map((c) => c.args), name);
const text = (page, sel) => page.locator(sel).first().innerText();
const count = (page) => text(page, ".dv-count");
const zoom = (page) => text(page, ".dv-pill-num");
// The zoom once the scroll box has stopped changing size: a fit follows the
// box, so a read straight after the rail comes or goes can see the old width.
async function steadyZoom(page) {
  let last = await zoom(page);
  await poll(async () => {
    await settle(150);
    const now = await zoom(page);
    const same = now === last;
    last = now;
    return same;
  });
  return last;
}
const shot = (page, name) => page.screenshot({ path: `${SHOTS}viewer-${name}.png` });

/* ---------- A browser ---------- */

let page = await open();

await attempt("the bar names the folder, the file, its version and its place", async () => {
  expect((await text(page, ".dv-back")) === "Brand", "Back says " + (await text(page, ".dv-back")));
  expect((await text(page, ".dv-name")) === "logo.svg", "the name");
  expect((await text(page, ".dv-version")).trim() === "Version 5", "the version");
  expect((await count(page)) === "1 of 7", await count(page));
  expect((await page.getByRole("button", { name: "Open", exact: true }).count()) === 0, "a browser has no Open");
  expect((await page.locator(".dv-panel [data-testid='drive-details']").count()) === 1, "Details is the panel");
  expect((await page.locator('[data-testid="dv-copy-link"]').count()) === 1, "Copy link is in the bar");
  expect((await text(page, '[data-testid="dv-comments"]')).replace(/\s+/g, " ").trim() === "Comments 1", "the Comments switch carries the open threads");
});

await attempt("an SVG fits the stage on its backdrop, with its size read from it", async () => {
  await poll(() => page.locator(".dv-pic.on-checks img").count());
  await poll(async () => (await text(page, ".dv-pill-dim")) === "512 × 512");
  const box = await page.locator(".dv-pic").boundingBox();
  const stage = await page.locator(".dv-stage").boundingBox();
  expect(box.x >= stage.x && box.x + box.width <= stage.x + stage.width, "inside the stage");
  expect(Math.abs(box.x + box.width / 2 - (stage.x + stage.width / 2)) < 2, "in the middle");
  await shot(page, "svg");
  return await zoom(page);
});

await attempt("opening the current version sends seen, once", async () => {
  const seen = await poll(async () => {
    const s = await calls(page, "seen");
    return s.length ? s : null;
  });
  expect(seen.length === 1 && seen[0][0] === "logo" && seen[0][1] === 5, JSON.stringify(seen));
});

await attempt("+ and − zoom, 1 is actual size and 0 fits", async () => {
  const fitted = await zoom(page);
  await page.keyboard.press("+");
  await settle();
  const more = await zoom(page);
  expect(parseInt(more) > parseInt(fitted), `${fitted} → ${more}`);
  await page.keyboard.press("1");
  await settle();
  expect((await zoom(page)) === "100%", await zoom(page));
  const box = await page.locator(".dv-pic").boundingBox();
  expect(Math.round(box.width) === 512, "512 wide at actual size, is " + box.width);
  await page.keyboard.press("0");
  await settle();
  expect((await zoom(page)) === fitted, await zoom(page));
  return `${fitted} → ${more} → 100% → ${fitted}`;
});

await attempt("a pinch zooms at the pointer", async () => {
  const before = await page.locator(".dv-pic").boundingBox();
  // A point a quarter of the way into the picture stays under the pointer.
  const px = before.x + before.width * 0.25;
  const py = before.y + before.height * 0.25;
  await page.mouse.move(px, py);
  await page.keyboard.down("Control");
  for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -20);
  await page.keyboard.up("Control");
  await settle(200);
  const after = await page.locator(".dv-pic").boundingBox();
  expect(after.width > before.width * 1.5, "zoomed in");
  const fx = (px - after.x) / after.width;
  const fy = (py - after.y) / after.height;
  // Down the stage it is held from the first step. Across, the picture was
  // narrower than the stage and stood in its middle until it filled it.
  expect(Math.abs(fy - 0.25) < 0.01 && Math.abs(fx - 0.25) < 0.08, `the point moved to ${fx.toFixed(3)}, ${fy.toFixed(3)}`);
  // Once it fills the stage both ways, the point under the pointer stays.
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -30);
  await page.keyboard.up("Control");
  await settle(200);
  const again = await page.locator(".dv-pic").boundingBox();
  const gx = (px - again.x) / again.width;
  expect(again.width > after.width && Math.abs(gx - fx) < 0.003, `across it moved from ${fx.toFixed(4)} to ${gx.toFixed(4)}`);
  // A drag pans it.
  await page.mouse.down();
  await page.mouse.move(px + 60, py + 40, { steps: 4 });
  await page.mouse.up();
  const dragged = await page.locator(".dv-pic").boundingBox();
  expect(Math.round(dragged.x - again.x) === 60 && Math.round(dragged.y - again.y) === 40, "the drag moved it");
  await page.keyboard.press("0");
  await settle();
});

await attempt("the backdrop goes Checks, Light, Dark and is kept", async () => {
  await page.getByRole("button", { name: "Backdrop: Checks" }).click();
  expect((await page.locator(".dv-pic.on-light").count()) === 1, "Light");
  await page.getByRole("button", { name: "Backdrop: Light" }).click();
  expect((await page.locator(".dv-pic.on-dark").count()) === 1, "Dark");
  expect((await page.evaluate(() => localStorage.getItem("doklin:drive-viewer-backdrop"))) === "dark", "kept");
  await page.getByRole("button", { name: "Backdrop: Dark" }).click();
});

await attempt("the viewer's keys reach nothing under it", async () => {
  await page.keyboard.type("jkx");
  expect((await page.locator("[data-testid='under-field']").inputValue()) === "", "typed into the field under it");
  expect(await page.evaluate(() => document.querySelector(".dv").contains(document.activeElement)), "focus is in the viewer");
  // Tab goes round inside it.
  for (let i = 0; i < 40; i++) await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.querySelector(".dv").contains(document.activeElement)), "Tab left the viewer");
});

await attempt("→ goes to the next file: a PDF, read by ranges and drawn by the app", async () => {
  await page.evaluate(() => document.querySelector(".dv").focus());
  await page.keyboard.press("ArrowRight");
  expect((await count(page)) === "2 of 7", await count(page));
  await poll(async () => (await text(page, ".dv-pill-page")) === "Page 1 of 24");
  await poll(() => page.locator(".dv-pdf-page canvas").count());
  expect((await page.locator(".dv iframe, .dv embed, .dv object").count()) === 0, "nothing is framed");
  const reads = await calls(page, "read");
  expect(reads.length >= 1 && reads.every((r) => r[0] === "guide"), "read by ranges: " + JSON.stringify(reads));
  expect((await calls(page, "show")).every((s) => s[0] !== "guide"), "a PDF is never asked for as an address");
  // The words are drawn in the reader's own font, which ships with the app.
  const drawn = await page.evaluate(() => {
    const canvas = document.querySelector(".dv-pdf-page canvas");
    const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, Math.floor(canvas.height / 3)).data;
    let dark = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] < 80 && data[i + 1] < 80 && data[i + 2] < 80) dark++;
    return dark;
  });
  expect(drawn > 500, "the title is drawn: " + drawn);
  await poll(() => page.locator(".dv-pdf-thumb canvas").count());
  await shot(page, "pdf");
  return `${reads.length} read(s)`;
});

await attempt("↓ and ↑ go a page, and the rail follows and hides", async () => {
  await page.keyboard.press("ArrowDown");
  await poll(async () => (await text(page, ".dv-pill-page")) === "Page 2 of 24");
  expect((await page.locator(".dv-pdf-thumb.is-on").getAttribute("data-thumb")) === "2", "the rail marks page 2");
  await page.keyboard.press("ArrowUp");
  await poll(async () => (await text(page, ".dv-pill-page")) === "Page 1 of 24");
  await page.locator(".dv-pdf-thumb[data-thumb='5']").click();
  await poll(async () => (await text(page, ".dv-pill-page")) === "Page 5 of 24");
  await page.getByRole("button", { name: "Show or hide the pages" }).click();
  expect((await page.locator(".dv-pdf-rail").count()) === 0, "the rail hides");
  await settle();
  expect((await text(page, ".dv-pill-page")) === "Page 5 of 24", "the page stays through it: " + (await text(page, ".dv-pill-page")));
  await page.getByRole("button", { name: "Show or hide the pages" }).click();
  expect((await page.locator(".dv-pdf-rail").count()) === 1, "and shows again");
});

await attempt("a PDF zooms and fits, sharp at each", async () => {
  const fitted = await steadyZoom(page);
  await page.keyboard.press("+");
  await settle(500);
  const more = await zoom(page);
  expect(parseInt(more) > parseInt(fitted), `${fitted} → ${more}`);
  // Drawn again at the zoom: the canvas has the page's pixels.
  await poll(async () => {
    const [css, own] = await page.evaluate(() => {
      const canvas = document.querySelector(".dv-pdf-page canvas");
      return [canvas.getBoundingClientRect().width, canvas.width];
    });
    return Math.abs(css - own) < 3;
  });
  expect((await text(page, ".dv-pill-page")) === "Page 5 of 24", "the page stays through a zoom");
  await page.getByRole("button", { name: "Fit", exact: true }).click();
  await settle(500);
  expect((await zoom(page)) === fitted, await zoom(page));
  return `${fitted} → ${more}`;
});

await attempt("find marks the words and goes through them", async () => {
  await page.keyboard.press("ControlOrMeta+f");
  await page.keyboard.type("orange");
  await poll(async () => (await text(page, ".dv-find-count")) === "1 of 3", 8000).catch(async () => {
    throw new Error("count says " + (await text(page, ".dv-find-count")));
  });
  await poll(() => page.locator(".dv-pdf-hit.is-front").count());
  expect((await text(page, ".dv-pdf-hit.is-front")).toLowerCase() === "orange", "the mark is on the word");
  const where = await text(page, ".dv-pill-page");
  await page.keyboard.press("Enter");
  await poll(async () => (await text(page, ".dv-find-count")) === "2 of 3");
  await poll(async () => (await text(page, ".dv-pill-page")) !== where);
  await shot(page, "pdf-find");
  // Esc closes find, not the viewer.
  await page.keyboard.press("Escape");
  expect((await page.locator(".dv-find").count()) === 0, "find closed");
  expect((await page.locator(".dv").count()) === 1, "the viewer stayed");
  return `${where} → ${await text(page, ".dv-pill-page")}`;
});

await attempt("→ a video plays as it opens, under the viewer's controls", async () => {
  await page.evaluate(() => document.querySelector(".dv").focus());
  await page.keyboard.press("ArrowRight");
  expect((await count(page)) === "3 of 7", await count(page));
  expect((await page.locator(".dv-video-poster").count()) === 1, "its preview is the poster");
  await poll(() => page.evaluate(() => {
    const v = document.querySelector(".dv video");
    return v && !v.paused && v.currentTime > 0.3;
  }), 15000);
  expect(!(await page.evaluate(() => document.querySelector(".dv video").controls)), "no controls of the browser's");
  await page.keyboard.press("k");
  await poll(() => page.evaluate(() => document.querySelector(".dv video").paused));
  const at = await page.evaluate(() => document.querySelector(".dv video").currentTime);
  await page.keyboard.press("l");
  await poll(async () => (await page.evaluate(() => document.querySelector(".dv video").currentTime)) >= at + 9);
  await page.keyboard.press("j");
  await poll(async () => (await page.evaluate(() => document.querySelector(".dv video").currentTime)) <= at + 1);
  await page.keyboard.press("m");
  expect(await page.evaluate(() => document.querySelector(".dv video").muted), "M mutes");
  expect((await page.evaluate(() => localStorage.getItem("doklin:drive-viewer-muted"))) === "1", "and the sound is kept as left");
  await page.keyboard.press("m");
  await page.getByRole("button", { name: /^Speed/ }).click();
  expect((await page.evaluate(() => document.querySelector(".dv video").playbackRate)) === 1.5, "speed 1.5");
  await page.getByRole("button", { name: "Loop" }).click();
  expect(await page.evaluate(() => document.querySelector(".dv video").loop), "loop");
  // Space on a button presses the button; anywhere else it plays.
  await page.evaluate(() => document.querySelector(".dv").focus());
  await page.keyboard.press(" ");
  await poll(() => page.evaluate(() => !document.querySelector(".dv video").paused));
  await shot(page, "video");
  return await text(page, ".dv-video-time");
});

await attempt("← never seeks: it goes to the file before", async () => {
  await page.evaluate(() => document.querySelector(".dv").focus());
  await page.keyboard.press("ArrowLeft");
  expect((await count(page)) === "2 of 7", await count(page));
  await page.getByRole("button", { name: "Next file" }).click();
  await page.getByRole("button", { name: "Next file" }).click();
  expect((await count(page)) === "4 of 7", await count(page));
});

await attempt("a picture shows its thumbnail, then its preview, then itself", async () => {
  // The thumbnail is there at once, before anything has arrived.
  expect((await page.locator(".dv-layer.is-small").count()) === 1 || (await page.locator(".dv-layer").count()) >= 1, "something shows at once");
  await poll(async () => (await page.locator(".dv-layer:not(.is-waiting)").count()) === 1 && (await page.locator(".dv-layer.is-small").count()) === 0);
  await poll(() => page.evaluate(() => document.querySelector(".dv-layer:not(.is-waiting)")?.naturalWidth === 2400));
  expect((await text(page, ".dv-pill-dim")) === "2400 × 1350", await text(page, ".dv-pill-dim"));
  expect((await page.getByRole("button", { name: /^Backdrop/ }).count()) === 1, "a PNG can be see-through");
  // The neighbours' previews were asked for ahead.
  const previews = (await calls(page, "preview")).map((p) => p[0]);
  expect(previews.includes("shoot"), "the next file's preview is fetched ahead: " + previews.join(","));
  await shot(page, "png");
});

await attempt("a HEIC shows its preview and says so", async () => {
  await page.keyboard.press("ArrowRight");
  await poll(() => page.locator(".dv-layer:not(.is-waiting):not(.is-small)").count());
  expect((await text(page, ".dv-banner")) === "This is a preview. Download team-shoot.heic for the full picture.", await text(page, ".dv-banner"));
  expect((await calls(page, "show")).every((s) => s[0] !== "shoot"), "the file itself is never asked for");
  expect((await page.getByRole("button", { name: "Actual size" }).count()) === 0, "no actual size of a preview");
  await shot(page, "preview");
});

await attempt("a Figma file shows its card", async () => {
  await page.keyboard.press("ArrowRight");
  await poll(() => page.locator(".dv-none").count());
  expect((await text(page, ".dv-none p")) === "Doklin can’t show Figma files. Download it to open it.", await text(page, ".dv-none p"));
  expect((await text(page, ".dv-none-kind")) === "Figma file · 12 MB", await text(page, ".dv-none-kind"));
  await page.locator(".dv-none").getByRole("button", { name: "Download" }).click();
  await poll(async () => (await calls(page, "download")).some((d) => d[0] === "icons" && d[1] === 7));
  await shot(page, "none");
});

await attempt("a video the player cannot play shows its card", async () => {
  await page.keyboard.press("ArrowRight");
  await poll(() => page.locator(".dv-none").count());
  expect((await text(page, ".dv-none p")) === "This browser can’t play intro.mov. Download it to watch it.", await text(page, ".dv-none p"));
  // → from the last file is the first.
  await page.keyboard.press("ArrowRight");
  expect((await count(page)) === "1 of 7", await count(page));
});

await attempt("an older version is shown in place, and made current", async () => {
  await page.locator(".dv-version").click();
  await poll(async () => (await page.locator(".dv-menu-row").count()) === 5);
  expect((await page.locator(".dv-menu-row .dv-pill").count()) === 1, "one is Current");
  await shot(page, "versions");
  await page.locator(".dv-menu-row").nth(1).click();
  await poll(async () => (await text(page, ".dv-banner > span")) === "You’re looking at version 4, from You.");
  expect((await text(page, ".dv-version")).trim() === "Version 4", "the bar says version 4");
  await poll(async () => (await calls(page, "show")).some((s) => s[0] === "logo" && s[1] === 4));
  expect((await calls(page, "seen")).length === 1, "an older version sends no seen");
  await shot(page, "older");
  await page.getByRole("button", { name: "Back to version 5" }).click();
  expect((await page.locator(".dv-banner").count()) === 0, "back at the current one");
  // From the Details panel's row as well.
  await page.locator("[data-testid='drive-version-4'] .drive-version-go").click();
  await poll(() => page.locator(".dv-banner").count());
  await page.locator(".dv-banner").getByRole("button", { name: "Make current" }).click();
  await poll(async () => (await text(page, ".dv-version")).trim() === "Version 6");
  const made = await calls(page, "makeCurrent");
  expect(made.length === 1 && made[0].join() === "logo,4,5", JSON.stringify(made));
  expect((await text(page, ".dv-note")) === "logo.svg updated to version 6, a copy of version 4.", await text(page, ".dv-note"));
  expect((await page.locator(".dv-banner").count()) === 0, "the new one is current");
});

await attempt("a file that went meanwhile says so, with Try again", async () => {
  await page.getByRole("button", { name: "Next file" }).click();
  await page.getByRole("button", { name: "Next file" }).click();
  await poll(() => page.locator(".dv video").count());
  await page.evaluate(() => window.__viewer.failNext("show"));
  await page.getByRole("button", { name: "Next file" }).click();
  await poll(() => page.locator(".dv-says").count());
  expect((await text(page, ".dv-says p")) === "This file is not in the Drive any more.", await text(page, ".dv-says p"));
  await page.getByRole("button", { name: "Try again" }).click();
  await poll(() => page.evaluate(() => document.querySelector(".dv-layer:not(.is-waiting)")?.naturalWidth === 2400));
});

await attempt("I hides and shows Details, and the choice is kept", async () => {
  await page.evaluate(() => document.querySelector(".dv").focus());
  await page.keyboard.press("i");
  expect((await page.locator(".dv-panel").count()) === 0, "hidden");
  expect((await page.evaluate(() => localStorage.getItem("doklin:drive-viewer-panel"))) === "none", "kept");
  await page.getByRole("button", { name: "Details" }).click();
  expect((await page.locator(".dv-panel").count()) === 1, "shown");
});

await attempt("Esc goes back to the folder", async () => {
  await page.locator(".dv-version").click();
  await page.keyboard.press("Escape");
  expect((await page.locator(".dv-menu").count()) === 0 && (await page.locator(".dv").count()) === 1, "Esc closes the menu first");
  await page.keyboard.press("Escape");
  await poll(async () => (await page.locator(".dv").count()) === 0);
  expect((await text(page, "[data-testid='under']")).includes("Closed 1 times"), "closed once");
  await page.locator("[data-testid='reopen']").click();
  await page.locator(".dv-back").click();
  await poll(async () => (await text(page, "[data-testid='under']")).includes("Closed 2 times"));
});
await page.close();

/* ---------- A Mac ---------- */

page = await open("?mac=1&file=2&theme=dark");

await attempt("a Mac says how much of a file has arrived, then plays it", async () => {
  const said = await poll(async () => {
    const words = await page.locator(".dv-arriving").first().innerText().catch(() => "");
    return /^Loading \d+ of 48 MB$/.test(words) ? words : null;
  });
  await shot(page, "mac-arriving");
  await poll(() => page.evaluate(() => {
    const v = document.querySelector(".dv video");
    return v && !v.paused && v.currentTime > 0.2;
  }), 15000);
  return said;
});

await attempt("a Mac has Open, in the bar and as the card's main button", async () => {
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await poll(async () => (await calls(page, "openInApp")).some((o) => o[0] === "hero" && o[1] === 3));
  expect((await text(page, ".dv-note")) === "Opening hero-loop.webm in its app.", await text(page, ".dv-note"));
  await page.evaluate(() => document.querySelector(".dv").focus());
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
  await poll(() => page.locator(".dv-none").count());
  expect((await text(page, ".dv-none p")) === "Doklin can’t show Figma files. Open it in its app, or download it.", await text(page, ".dv-none p"));
  expect((await page.locator(".dv-none .dv-btn.is-primary").innerText()) === "Open", "Open is the main button");
  await page.keyboard.press("ArrowRight");
  await poll(async () => (await text(page, ".dv-none p")) === "This Mac can’t play intro.mov. Open it in its app, or download it.");
  await shot(page, "mac-cant-play");
});

await attempt("a sound file plays in the viewer, under its own controls", async () => {
  await page.close();
  page = await open("?audio=1&file=7");
  await page.waitForSelector('[data-testid="drive-viewer-audio"]');
  expect((await count(page)) === "8 of 8", await count(page));
  const words = await text(page, '[data-testid="drive-viewer-audio"]');
  expect(words.includes("jingle.wav"), words);
  await page.click(".dv-audio-play");
  await poll(async () => page.evaluate(() => (document.querySelector(".dv-audio audio")?.currentTime ?? 0) > 0));
  await page.keyboard.press("k");
  await poll(async () => page.evaluate(() => document.querySelector(".dv-audio audio").paused));
  await page.click(".dv-audio-speed");
  expect((await page.evaluate(() => document.querySelector(".dv-audio audio").playbackRate)) === 1.5, "the speed goes up a step");
  await shot(page, "audio");
  return words.replace(/\n/g, " | ");
});

/* ---------- An HTML file ---------- */

await attempt("an HTML file is its page, framed under the sandbox: its script runs and reaches nothing of the app", async () => {
  await page.close();
  page = await open("?page=1&file=7");
  const frame = page.locator('[data-testid="dv-html"]');
  await frame.waitFor();
  expect((await frame.getAttribute("sandbox")) === "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox", await frame.getAttribute("sandbox"));
  expect((await frame.getAttribute("title")) === "launch-tracker.html", "the frame is named by the file");
  const inside = page.frameLocator('[data-testid="dv-html"]');
  const reached = await poll(async () => {
    const words = await inside.locator("#reached").innerText();
    return words.startsWith("parent") ? words : null;
  });
  expect(reached === "parent: walled · storage: walled · cookie: walled · origin: null", reached);
  expect((await inside.locator("h1").innerText()) === "Launch tracker — “Q3”", "its own words, in UTF-8");
  expect((await calls(page, "page")).some((p) => p[0] === "tracker" && p[1] === 2), "asked for as a page");
  expect(!(await calls(page, "show")).some((p) => p[0] === "tracker"), "never as a picture");
  const box = await frame.boundingBox();
  const stage = await page.locator(".dv-stage").boundingBox();
  const next = await page.getByRole("button", { name: "Next file" }).boundingBox();
  expect(box.x + box.width <= next.x && box.width > stage.width - 140, "a sheet over the stage, clear of the buttons beside it");
  await shot(page, "html");
  return reached;
});

await attempt("the page on the screen sends seen, once", async () => {
  const seen = await poll(async () => {
    const s = (await calls(page, "seen")).filter((c) => c[0] === "tracker");
    return s.length ? s : null;
  });
  await settle(300);
  expect(seen.length === 1 && seen[0][1] === 2, JSON.stringify(seen));
});

await attempt("a press in the page puts the Versions menu away, and Download is in the bar", async () => {
  await page.locator(".dv-version").click();
  await poll(() => page.locator(".dv-menu").count());
  await page.frameLocator('[data-testid="dv-html"]').locator("h1").click();
  await poll(async () => (await page.locator(".dv-menu").count()) === 0);
  expect((await page.locator(".dv").count()) === 1, "and the viewer stays");
  await page.getByRole("button", { name: "Download", exact: true }).click();
  await poll(async () => (await calls(page, "download")).some((d) => d[0] === "tracker" && d[1] === 2));
});

await attempt("← from the bar goes to the file before, and the page goes with its stage", async () => {
  await page.evaluate(() => document.querySelector(".dv").focus());
  await page.keyboard.press("ArrowLeft");
  await poll(async () => (await text(page, ".dv-name")) === "intro.mov");
  expect((await page.locator('[data-testid="dv-html"]').count()) === 0, "no frame left");
});

await attempt("a Mac asks for the page from its copy, and has Open", async () => {
  await page.close();
  page = await open("?mac=1&page=1&file=7");
  await page.frameLocator('[data-testid="dv-html"]').locator("h1").waitFor();
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await poll(async () => (await calls(page, "openInApp")).some((o) => o[0] === "tracker" && o[1] === 2));
});

await attempt("an older version to show first is shown first", async () => {
  await page.close();
  page = await open("?mac=1&file=0&v=3");
  await poll(async () => (await text(page, ".dv-banner > span")) === "You’re looking at version 3, from Maya.");
  expect((await calls(page, "seen")).length === 0, "and sends no seen");
});

await browser.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed${errors.length ? `, ${errors.length} page error(s)` : ""}`);
process.exit(failed.length || errors.length ? 1 : 0);
