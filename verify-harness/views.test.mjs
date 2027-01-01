// The custom view format (src/viewFile.ts, src/viewSelector.ts,
// src/viewFit.ts, src/viewValues.ts, src/viewWords.ts) against the shared
// cases in verify-harness/views-fixture.json: what the reader takes or
// refuses and in which sentence (read), the stylesheet as a page puts it on
// (css), the outline every app and the worker draw a note with (outline),
// what a write answers about fit (fit), what a values rule reads (values,
// spans), and what the apps say of a view (words, prompts: the iPhone says
// them too, ios/DoklinKit's ViewWords). The apps and the worker run these
// same modules, so these cases are the contract between them. Run:
//
//   node verify-harness/views.test.mjs
//
// Also here: what holds for every view the reader takes, whatever it holds:
// every rule of its stylesheet stays inside the scope a page gives it.
import { build } from "vite";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const harness = path.dirname(fileURLToPath(import.meta.url));
const out = await build({
  configFile: false,
  logLevel: "warn",
  build: {
    write: false,
    target: "es2022",
    lib: { entry: path.join(harness, "views-entry.ts"), formats: ["es"], fileName: "views" },
  },
});
const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === "chunk");
const views = await import(`data:text/javascript,${encodeURIComponent(chunk.code)}`);
const fx = JSON.parse(readFileSync(path.join(harness, "views-fixture.json"), "utf8"));

/** A node of the outline as the fixture writes it: tag.class.class(children). */
const tree = (n) =>
  [n.tag, ...n.classes].join(".") + (n.children.length ? `(${n.children.map(tree).join(",")})` : "");

let n = 0;
const failures = [];
const check = (name, fn) => {
  try {
    fn();
    n += 1;
  } catch (e) {
    failures.push(`${name}: ${e.message}`);
  }
};

for (const c of fx.read) {
  check(`read: ${c.name}`, () => {
    const r = views.readView(c.view);
    if (c.problem !== undefined) {
      assert.equal(r.ok ? "(read)" : r.problem, c.problem);
    } else {
      assert.equal(r.ok, true, r.ok ? "" : r.problem);
      assert.deepEqual(r.view.parts, c.parts);
    }
  });
}

for (const c of fx.css) {
  check(`css: ${c.name}`, () => {
    const r = views.readView(c.view);
    assert.equal(r.ok, true, r.ok ? "" : r.problem);
    assert.equal(views.viewCss(r.view, c.scope), c.css);
  });
}

for (const c of fx.outline) {
  check(`outline: ${c.name}`, () => {
    const o = views.noteOutline(c.note, c.title);
    assert.equal(tree(o.root), c.tree);
    assert.deepEqual(o.problems, c.problems ?? []);
  });
}

for (const c of fx.values) {
  check(`values: ${JSON.stringify(c.words)}`, () => {
    assert.deepEqual(views.viewValue(c.words), { n: c.n, value: c.value });
  });
}

for (const c of fx.spans) {
  check(`spans: ${c.words.join(", ")}`, () => {
    assert.deepEqual(views.valueSpan(c.words.map(views.viewValue)), c.span);
  });
}

for (const c of fx.fit) {
  check(`fit: ${c.name}`, () => {
    assert.deepEqual(views.fitOf(c.view, c.note, c.title), c.problems);
  });
}

// The starter, inspector, publisher and both editors share this grammar.
const rich = readFileSync(path.join(harness, "rich.view"), "utf8");
const note = readFileSync(path.join(harness, "rich.md"), "utf8");
for (const [name, body] of [
  ["raw prose", "<article>hardcoded title</article>"],
  ["raw link", '<a href="javascript:bad()">{{content}}</a>'],
  ["active attribute", '<div onclick="bad()">{{content}}</div>'],
  ["unknown slot", "{{raw}}"],
  ["broken nesting", "<article>{{content}}</aside>"],
  ["script", "<script>bad()</script>"],
  ["invalid loop", "{{#each a}}{{content}}{{/each}}"],
  ["reserved class", '<div class="comment-card">{{content}}</div>'],
]) check("refuses " + name, () => {
  const result = views.readView('<view><template for="products">' + body + '</template></view>');
  assert.equal(result.ok, false);
});
check("old and invalid views fail closed", () => {
  assert.equal(views.readView('<view v="1"><style></style></view>').ok, false);
  assert.equal(views.readView('<view><template for="x">{{content}}</template><template for="x">{{content}}</template></view>').ok, false);
});
check("new items and rows require no layout change", () => {
  assert.deepEqual(views.fitOf(rich, note.replace("- Early access", "- Another\n- Early access").replace("| Second", "| New | New site |\n| Second"), "Directory"), []);
});
check("reusable layouts, column bindings and invalidation", () => {
  const shared = '<view><template for="a b"><nav>{{content}}</nav></template></view>';
  assert.deepEqual(views.fitOf(shared, "<!-- part: a -->\nFirst\n\n<!-- part: b -->\nLast", ""), []);
  assert.match(views.fitOf(shared, "<!-- part: a -->\nFirst", "").join(" "), /part: b/);
  const cells = rich.replace("{{#each cells}}<td>{{content}}</td>{{/each}}", "<td>{{cell 2}}</td><td>{{cell 1}}</td>");
  assert.deepEqual(views.fitOf(cells, note, ""), []);
  assert.match(views.fitOf(cells.replace("{{cell 1}}", ""), note, "").join(" "), /Missing/);
  assert.match(views.fitOf(cells.replace("{{cell 1}}", "{{cell 3}}"), note, "").join(" "), /column/);
  assert.match(views.fitOf(rich.replace("#each rows", "#each items"), note, "").join(" "), /Cannot iterate/);
});
check("simple cards keep the parent heading and introduction", () => {
  const cards = '<view><template for="products"><div class="grid">{{#each sections}}<article class="card"><h3>{{heading}}</h3>{{content}}</article>{{/each}}</div></template></view>';
  assert.deepEqual(views.fitOf(cards, note, ""), []);
});

// A view one byte over the limit is refused before it is read.
check("read: a view over the size limit", () => {
  const filler = `<view>\n<style>\n/* ${"x".repeat(views.VIEW_MAX_BYTES)} */\n</style>\n</view>\n`;
  const r = views.readView(filler);
  assert.equal(r.ok, false);
  assert.match(r.problem, /KB/);
});

// Every view the reader takes keeps its stylesheet inside the page's scope.
const SCOPE = { selector: "#v9", animations: "v9-" };
const taken = [...fx.read, ...fx.css].filter((c) => views.readView(c.view).ok);
for (const c of taken) {
  check(`scoped: ${c.name}`, () => {
    const css = views.viewCss(views.readView(c.view).view, SCOPE);
    for (const head of ruleHeads(css)) {
      if (head.startsWith("@") || /^(from|to|\d)/.test(head)) continue;
      for (const sel of head.split(",").map((s) => s.trim())) {
        assert.ok(sel === SCOPE.selector || sel.startsWith(`${SCOPE.selector} `) || sel.startsWith(`${SCOPE.selector}:`) || sel.startsWith(`${SCOPE.selector}.`) || sel.startsWith(`${SCOPE.selector}[`), `${sel} is outside the scope`);
      }
    }
  });
}

// What the apps say of a view: every word of src/viewWords.ts, as the
// fixture has it (and the iPhone's ViewWords is held to the same), and the
// prompts for an agent.
check("words: every one of viewWords.ts is in the fixture, and only those", () => {
  const own = Object.entries(views.viewWords).filter(([, v]) => typeof v === "string");
  const named = Object.keys(fx.words).filter((k) => !k.includes("("));
  assert.deepEqual(own.map(([k]) => k).sort(), named.sort());
});
for (const [key, said] of Object.entries(fx.words)) {
  check(`words: ${key}`, () => {
    const w = views.viewWords;
    const got = {
      "removeViewBody(trash)": () => w.removeViewBody(true),
      "removeViewBody(history)": () => w.removeViewBody(false),
      "viewNotRemoved(why)": () => w.viewNotRemoved("the disk is full"),
      "promptNotCopied(why)": () => w.promptNotCopied("the clipboard is off"),
    }[key];
    assert.equal(got ? got() : w[key], said);
  });
}
for (const c of fx.prompts) {
  check(`prompts: ${c.kind} for ${c.name}`, () => {
    assert.equal(views.viewWords.viewPrompt(c.kind, c.name, c.path, c.problems), c.prompt);
  });
}

/** The selector or at-rule before each `{` of a stylesheet viewCss wrote. */
function ruleHeads(css) {
  const heads = [];
  let at = 0;
  for (;;) {
    const open = css.indexOf("{", at);
    if (open < 0) return heads;
    const start = Math.max(css.lastIndexOf("}", open), css.lastIndexOf("\n", open)) + 1;
    heads.push(css.slice(start, open).trim());
    at = open + 1;
  }
}

if (failures.length) {
  console.error(failures.join("\n\n"));
  console.error(`\n${failures.length} failed, ${n} passed.`);
  process.exit(1);
}
console.log(`views: ${n} cases pass.`);
