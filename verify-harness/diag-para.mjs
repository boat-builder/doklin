// DIAGNOSTIC: a letter typed in a paragraph of the 1,000-row note, plain
// and folded, each with and without src/styles/views.css in the page, to
// tell whether a folded note's extra cost is its stylesheet or its nesting.
// ENGINE=webkit|chromium, PORT (default 1420).
import { chromium, webkit } from "playwright";
const PORT = process.env.PORT ?? "1420";
const WHERE = process.env.WHERE ?? "What has to be true";
const browser = process.env.ENGINE === "webkit" ? await webkit.launch() : await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on("pageerror", (e) => console.log("PAGEERROR:", e.message));

async function measure(query, cssOff) {
  await page.goto(`http://localhost:${PORT}/verify-harness/views.html${query}`);
  await page.waitForFunction(() => window.__ready, null, { timeout: 60000 });
  await page.waitForTimeout(600);
  const off = cssOff
    ? await page.evaluate(() => {
        const style = [...document.querySelectorAll("style[data-vite-dev-id]")].find((s) => s.dataset.viteDevId.endsWith("/views.css"));
        if (style) style.sheet.disabled = true;
        return !!style;
      })
    : null;
  const at = await page.evaluate((text) => {
    const w = document.createTreeWalker(document.querySelector(".ProseMirror"), NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const i = n.data.indexOf(text);
      if (i < 0) continue;
      n.parentElement.scrollIntoView({ block: "center" });
      const r = document.createRange();
      r.setStart(n, i + text.length - 1);
      r.setEnd(n, i + text.length);
      const b = r.getBoundingClientRect();
      return { x: b.right - 1, y: b.top + b.height / 2 };
    }
    return null;
  }, WHERE);
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(400);
  const took = [];
  for (let i = 0; i < 20; i++) {
    await page.evaluate(() => {
      window.__letter = new Promise((resolve) => {
        addEventListener(
          "keydown",
          () => {
            const t = performance.now();
            requestAnimationFrame(() => {
              const c = new MessageChannel();
              c.port1.onmessage = () => resolve(performance.now() - t);
              c.port2.postMessage(0);
            });
          },
          { once: true, capture: true },
        );
        setTimeout(() => resolve(-1), 3000);
      });
    });
    await page.keyboard.type("x");
    took.push(await page.evaluate(() => window.__letter));
    await page.waitForTimeout(30);
  }
  await page.evaluate(() => window.__handle.current.flushMarkdown());
  const landed = await page.evaluate((w) => window.__md.includes(`${w}${"x".repeat(20)}`), WHERE);
  took.sort((a, b) => a - b);
  return { median: took[10], worst: took[19], landed, cssFound: off };
}

const modes = [
  ["plain", "?doc=big&rows=1000&view=0", false],
  ["folded", "?doc=big&rows=1000", false],
  ["folded, views.css off", "?doc=big&rows=1000", true],
  ["plain, views.css off", "?doc=big&rows=1000&view=0", true],
];
const results = new Map(modes.map(([name]) => [name, []]));
for (const round of [0, 1, 2]) {
  for (const [name, query, off] of round % 2 ? [...modes].reverse() : modes) results.get(name).push(await measure(query, off));
}
for (const [name, runs] of results) {
  console.log(`${name.padEnd(24)} ${runs.map((r) => `${r.median.toFixed(1)} ms (worst ${r.worst.toFixed(1)})${r.landed ? "" : " NOT LANDED"}${r.cssFound === false ? " CSS NOT FOUND" : ""}`).join("   ")}`);
}
await browser.close();
