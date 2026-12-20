// DIAGNOSTIC: ⌘N then typing at once (no wait): does the new note's title
// get every letter? ENGINE=webkit|chromium, PORT (default 1420).
import { chromium, webkit } from "playwright";
const PORT = process.env.PORT ?? "1420";
const browser = process.env.ENGINE === "webkit" ? await webkit.launch() : await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on("pageerror", (e) => console.log("PAGEERROR:", e.message));
await page.goto(`http://localhost:${PORT}/verify-harness/untitled.html`);
await page.waitForFunction(() => document.querySelector(".tab.is-active .tab-label")?.textContent === "notes", null, { timeout: 30000 });
await page.waitForTimeout(800);
const title = () => page.locator(".editor-pane.is-focused .doc-title textarea");
for (const delay of [0, 20, 60, 200]) {
  await page.keyboard.press("Meta+KeyN");
  if (delay) await page.waitForTimeout(delay);
  await page.keyboard.type("Fast title", { delay: 15 });
  await page.waitForTimeout(1000);
  const value = await title().inputValue().catch(() => "(no title field)");
  const active = await page.evaluate(() => `${document.activeElement?.tagName}.${String(document.activeElement?.className).slice(0, 40)}`);
  console.log(`typed ${delay} ms after ⌘N: title ${JSON.stringify(value)}, focus ${active}`);
}
await browser.close();
