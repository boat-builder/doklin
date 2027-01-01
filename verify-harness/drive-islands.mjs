// Retired View script surfaces must never start. Exercise the real app's
// change watcher, render fallback and autosave against the synthetic disk.
// HARNESS_ORIGIN=http://127.0.0.1:1420 ENGINE=webkit node verify-harness/drive-islands.mjs
import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const base = process.env.HARNESS_ORIGIN || "http://127.0.0.1:1420";
const browser = await (process.env.ENGINE === "webkit" ? webkit : chromium).launch();
const page = await browser.newPage();
const errors = [];
page.on("pageerror", error => errors.push(error.message));
const path = "/Team notes/Library/Launch plan.md";
const disk = () => page.evaluate(path => window.__tags.doc(path), path);
const write = view => page.evaluate(({ path, view }) => window.__tags.writeView(path, view), { path, view });
const rich = readFileSync(new URL("./rich.view", import.meta.url), "utf8");
try {
  assert.ok(!existsSync(new URL("../public/island.html", import.meta.url)));
  await page.goto(base + "/verify-harness/tags.html?rich");
  const cards = page.locator(".grid .card");
  await cards.first().waitFor();
  const unchanged = await disk();
  for (const input of [
    '<view v="1"><style>.note { color: red; }</style></view>',
    '<view><island for=".schedule"><script>window.didRun=true</script></island></view>',
    '<view><template for="products"><img src="bad" onerror="window.didRun=true"></template></view>',
    '<view><template for="products"><script>window.didRun=true</script></template></view>',
    '<view><template for="products">{{heading}}</template></view>',
    '<view><template for="missing">{{content}}</template></view>',
    '<view><style>body { display: none; }</style></view>',
    '<view><style>.note { background: url(https://invalid.invalid); }</style></view>',
  ]) {
    await write(input);
    await cards.first().waitFor({state:"detached"});
    await page.waitForTimeout(100);
    assert.equal(await page.locator(".editor-pane iframe, [data-dk-source]").count(), 0);
    assert.equal(await page.evaluate(() => window.didRun), undefined);
    const text = await page.locator(".editor-pane .ProseMirror").first().innerText();
    assert.match(text, /North/);
    assert.match(text, /Hilltop/);
    assert.deepEqual(await disk(), unchanged);
    await write(rich);
    await cards.first().waitFor();
  }
  await write(null);
  await cards.first().waitFor({ state: "detached" });
  await page.waitForTimeout(800);
  assert.deepEqual(await disk(), unchanged);
  assert.deepEqual(errors, []);
  console.log("PASS  8 invalid or retired designs fall back safely. Removal leaves the original files unchanged.");
} finally {
  await browser.close();
}
