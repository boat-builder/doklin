// A custom view's file (`<stem>.view`, docs/views.md): the strict reader
// the apps and the worker share, and its stylesheet made safe to put on a
// page. Pure: no DOM, so the worker reads a view as the apps do.
//
// A view holds a stylesheet and a few rules over the note's structure, and
// none of the note's words. Anything the reader does not know is refused
// with a sentence, so a view is drawn as written or not at all.

import { partsIn, readSelectors, scopedText, type Complex } from "./viewSelector";

/** The most a view file may hold, in bytes. */
export const VIEW_MAX_BYTES = 256 * 1024;

type Picks = { for: string; selectors: Complex[] };
export type ViewRule =
  | ({ kind: "tabs" } & Picks)
  | ({ kind: "toggle"; start: "open" | "closed" } & Picks)
  | ({ kind: "values" } & Picks)
  | ({ kind: "expect"; maxWords: number | null; maxItems: number | null } & Picks)
  | ({ kind: "island"; place: "above" | "below" | "instead"; style: string; markup: string; script: string } & Picks);

export type View = {
  /** The stylesheet as written: put on a page only through `viewCss`. */
  style: string;
  rules: ViewRule[];
  /** The part names its stylesheet and rules use. */
  parts: string[];
};

export type ViewRead = { ok: true; view: View } | { ok: false; problem: string };

class Refused extends Error {}
function refuse(why: string): never {
  throw new Refused(why);
}

const ELEMENTS = "<style>, <tabs>, <toggle>, <values>, <expect> and <island>";
const ATTRS: Record<string, { required: string[]; optional: string[] }> = {
  tabs: { required: ["for"], optional: [] },
  toggle: { required: ["for"], optional: ["start"] },
  values: { required: ["for"], optional: [] },
  expect: { required: ["for"], optional: ["max-words", "max-items"] },
  island: { required: ["for"], optional: ["place"] },
};

/** A view file as Doklin reads it, or the sentence that says why it cannot. */
export function readView(text: string): ViewRead {
  try {
    return { ok: true, view: read(text) };
  } catch (e) {
    if (e instanceof Refused) return { ok: false, problem: e.message };
    throw e;
  }
}

function read(text: string): View {
  if (new TextEncoder().encode(text).length > VIEW_MAX_BYTES) refuse(`A view file holds at most ${VIEW_MAX_BYTES / 1024} KB.`);
  let i = 0;
  const skip = () => {
    for (;;) {
      while (i < text.length && /\s/.test(text[i])) i++;
      if (!text.startsWith("<!--", i)) return;
      const end = text.indexOf("-->", i + 4);
      if (end < 0) refuse("A comment in the view is not closed with -->.");
      i = end + 3;
    }
  };
  skip();
  const open = /^<view\s+v="1"\s*>/.exec(text.slice(i));
  if (!open) refuse(/^<view\b/.test(text.slice(i)) ? 'This view is not in a version Doklin reads: it opens with <view v="1">.' : 'A view file opens with <view v="1"> and ends with </view>.');
  i += open[0].length;

  let style: string | null = null;
  const rules: ViewRule[] = [];
  for (;;) {
    skip();
    if (i >= text.length) refuse("The view is not closed with </view>.");
    if (text.startsWith("</view>", i)) {
      i += "</view>".length;
      break;
    }
    if (text[i] !== "<") refuse(`The view holds words outside its elements: "${quoted(text, i)}". A view holds ${ELEMENTS}, and none of the note's words.`);
    const tag = /^<([a-zA-Z][\w-]*)/.exec(text.slice(i))?.[1] ?? "";
    if (tag === "style") {
      if (style !== null) refuse("A view has one <style>.");
      const inner = rawElement(text, i, "style");
      style = inner.body;
      i = inner.end;
      checkStyle(style);
    } else if (tag === "script") {
      refuse("A script may only stand inside an <island>.");
    } else if (tag === "island") {
      const head = elementHead(text, i, tag);
      if (head.closed) refuse('An <island> holds its script: write <island for="…">, then </island>.');
      const inner = rawElement(text, i, "island");
      i = inner.end;
      rules.push(island(head.attrs, inner.body));
    } else if (tag in ATTRS) {
      const head = elementHead(text, i, tag);
      if (!head.closed) refuse(`<${tag}> stands alone: write <${tag} for="…"/>.`);
      i = head.end;
      rules.push(rule(tag, head.attrs));
    } else refuse(tag ? `Doklin does not know <${tag}> in a view: a view holds ${ELEMENTS}.` : `The view holds "${quoted(text, i)}", which Doklin cannot read.`);
  }
  skip();
  if (i < text.length) refuse("Nothing may follow </view> but comments.");

  const css = style ?? "";
  const parts = new Set(stylesheetParts(css));
  for (const r of rules) for (const p of partsIn(r.selectors)) parts.add(p);
  return { style: css, rules, parts: [...parts] };
}

/** `<tag a="…" b="…">` or `<tag …/>` at `at`: its attributes, and where it ends. */
function elementHead(text: string, at: number, tag: string): { attrs: Map<string, string>; closed: boolean; end: number } {
  let i = at + 1 + tag.length;
  const attrs = new Map<string, string>();
  for (;;) {
    const ws = /^\s*/.exec(text.slice(i))![0].length;
    i += ws;
    if (text.startsWith("/>", i)) return { attrs, closed: true, end: i + 2 };
    if (text[i] === ">") return { attrs, closed: false, end: i + 1 };
    const m = /^([a-z][a-z-]*)="([^"<]*)"/.exec(text.slice(i));
    if (!m || ws === 0) {
      if (i >= text.length) refuse(`<${tag}> is not closed.`);
      const gt = text.indexOf(">", i);
      const head = text.slice(at, gt < 0 ? text.length : gt + 1).split("\n")[0];
      refuse(`<${tag}>'s attributes are written name="value", in double quotes: "${head}" is not.`);
    }
    if (attrs.has(m[1])) refuse(`<${tag}> says ${m[1]}="…" twice.`);
    attrs.set(m[1], decoded(m[2]));
    i += m[0].length;
  }
}

/** An attribute's value, with the five entities HTML writes in one
 *  (`&quot;` lets a selector inside for="…" hold a quote). */
function decoded(value: string): string {
  return value.replace(/&(quot|amp|lt|gt|apos|#39);/g, (_all, e: string) => ENTITIES[e]);
}
const ENTITIES: Record<string, string> = { quot: '"', amp: "&", lt: "<", gt: ">", apos: "'", "#39": "'" };

/** The words at `at`, up to the next element or the end of the line. */
function quoted(text: string, at: number): string {
  return text.slice(at).split(/[<\n]/)[0].slice(0, 40).trim();
}

/** An element whose content is taken as it is: from its head to `</tag>`. */
function rawElement(text: string, at: number, tag: string): { attrs: Map<string, string>; body: string; end: number } {
  const head = elementHead(text, at, tag);
  if (head.closed) refuse(`<${tag}> holds something: write <${tag}>…</${tag}>.`);
  if (tag !== "island" && head.attrs.size) refuse(`<${tag}> takes no attributes.`);
  const close = text.indexOf(`</${tag}>`, head.end);
  if (close < 0) refuse(`<${tag}> is not closed with </${tag}>.`);
  return { attrs: head.attrs, body: text.slice(head.end, close), end: close + tag.length + 3 };
}

function checkAttrs(tag: string, attrs: Map<string, string>): void {
  const known = ATTRS[tag];
  for (const name of attrs.keys())
    if (!known.required.includes(name) && !known.optional.includes(name))
      refuse(`<${tag}> takes ${[...known.required, ...known.optional].map((a) => `${a}="…"`).join(", ")}, not ${name}="…".`);
  for (const name of known.required) if (!attrs.has(name)) refuse(`<${tag}> needs ${name}="…": the part of the note it is about.`);
}

function picks(tag: string, attrs: Map<string, string>): Picks {
  const at = attrs.get("for")!;
  const read = readSelectors(at, "rule");
  if (!read.ok) refuse(`for="${at}" on <${tag}>: ${read.problem}`);
  return { for: at, selectors: read.list };
}

function count(tag: string, name: string, value: string | undefined): number | null {
  if (value === undefined) return null;
  if (!/^[1-9]\d{0,5}$/.test(value)) refuse(`${name}="${value}" on <${tag}> is not a whole number from 1 up.`);
  return Number(value);
}

function rule(tag: string, attrs: Map<string, string>): ViewRule {
  checkAttrs(tag, attrs);
  const p = picks(tag, attrs);
  switch (tag) {
    case "tabs":
      return { kind: "tabs", ...p };
    case "values":
      return { kind: "values", ...p };
    case "toggle": {
      const start = attrs.get("start") ?? "open";
      if (start !== "open" && start !== "closed") refuse(`start="${start}" on <toggle> is "open" or "closed".`);
      return { kind: "toggle", start: start as "open" | "closed", ...p };
    }
    default: {
      const maxWords = count(tag, "max-words", attrs.get("max-words"));
      const maxItems = count(tag, "max-items", attrs.get("max-items"));
      if (maxWords === null && maxItems === null) refuse('<expect> says what the layout holds: max-words="…", max-items="…" or both.');
      return { kind: "expect", maxWords, maxItems, ...p };
    }
  }
}

/** An island: its script, at most one stylesheet of its own, and markup.
 *  What they hold runs only in the island's sealed frame. */
function island(attrs: Map<string, string>, body: string): ViewRule {
  checkAttrs("island", attrs);
  const place = attrs.get("place") ?? "above";
  if (place !== "above" && place !== "below" && place !== "instead") refuse(`place="${place}" on <island> is "above", "below" or "instead".`);
  const take = (tag: string): string[] => {
    const found: string[] = [];
    body = body.replace(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g"), (_all, inner: string) => {
      found.push(inner);
      return "";
    });
    return found;
  };
  const styles = take("style");
  const scripts = take("script");
  if (/<\/?(script|style|island)\b/i.test(body)) refuse("An <island>'s <script> and <style> take no attributes: write <script>…</script> with the code inside, and no island within an island.");
  if (styles.length > 1) refuse("An <island> has at most one <style>.");
  if (scripts.length !== 1) refuse("An <island> holds one <script>: what draws it.");
  // The island's page takes these out of its markup too (public/island.html).
  const loads = /<(iframe|frame|frameset|object|embed|portal|fencedframe|link|meta|base)\b/i.exec(body);
  if (loads) refuse(`An <island>'s markup holds no <${loads[1].toLowerCase()}>: an island is a frame that loads nothing, and draws with its script.`);
  return { kind: "island", place: place as "above" | "below" | "instead", style: styles[0] ?? "", markup: body.trim(), script: scripts[0], ...picks("island", attrs) };
}

/* ---------- The stylesheet ----------

   Read as statements: a rule is a selector list and a block of
   declarations, an at-rule one of four that group rules or name an
   animation. The checks are on tokens, outside strings and comments, so
   nothing written inside a string can hide a rule or a url. */

type Statement =
  | { kind: "rule"; prelude: string; block: string }
  | { kind: "at"; name: string; prelude: string; block: string | null };

/** Where `"` or `'` at `at` ends, past escapes. */
function stringEnd(css: string, at: number): number {
  const q = css[at];
  for (let i = at + 1; i < css.length; i++) {
    if (css[i] === "\\") i++;
    else if (css[i] === q) return i + 1;
    else if (css[i] === "\n") refuse("A string in the view's stylesheet runs past the end of its line.");
  }
  refuse("A string in the view's stylesheet is not closed.");
}

/** Comments out, strings kept whole. */
function uncomment(css: string): string {
  let out = "";
  for (let i = 0; i < css.length; ) {
    if (css.startsWith("/*", i)) {
      const end = css.indexOf("*/", i + 2);
      if (end < 0) refuse("A comment in the view's stylesheet is not closed with */.");
      out += " ";
      i = end + 2;
    } else if (css[i] === '"' || css[i] === "'") {
      const end = stringEnd(css, i);
      out += css.slice(i, end);
      i = end;
    } else out += css[i++];
  }
  return out;
}

function statements(css: string): Statement[] {
  const out: Statement[] = [];
  let i = 0;
  while (i < css.length) {
    while (i < css.length && /\s/.test(css[i])) i++;
    if (i >= css.length) break;
    let j = i;
    let depth = 0;
    while (j < css.length) {
      const c = css[j];
      if (c === '"' || c === "'") j = stringEnd(css, j);
      else if (c === "(") (depth++, j++);
      else if (c === ")") (depth--, j++);
      else if (depth === 0 && (c === "{" || c === ";" || c === "}")) break;
      else j++;
    }
    const prelude = css.slice(i, j).trim();
    if (css[j] === "}") refuse("A } in the view's stylesheet closes nothing.");
    const at = /^@([a-zA-Z-]+)/.exec(prelude);
    if (css[j] === ";" || j >= css.length) {
      if (at) refuse(`A view's stylesheet cannot use @${at[1].toLowerCase()}.`);
      refuse(`"${prelude.slice(0, 40)}" in the view's stylesheet is not inside a rule.`);
    }
    const end = blockEnd(css, j);
    const block = css.slice(j + 1, end - 1);
    out.push(at ? { kind: "at", name: at[1].toLowerCase(), prelude: prelude.slice(at[0].length).trim(), block } : { kind: "rule", prelude, block });
    i = end;
  }
  return out;
}

/** Past the `}` that closes the `{` at `open`. */
function blockEnd(css: string, open: number): number {
  let depth = 0;
  for (let i = open; i < css.length; ) {
    const c = css[i];
    if (c === '"' || c === "'") {
      i = stringEnd(css, i);
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i + 1;
    i++;
  }
  refuse("A { in the view's stylesheet is not closed with }.");
}

/** Text outside strings, for the checks that strings may not hide. */
const bare = (css: string): string => {
  let out = "";
  for (let i = 0; i < css.length; ) {
    if (css[i] === '"' || css[i] === "'") {
      const end = stringEnd(css, i);
      out += '""';
      i = end;
    } else out += css[i++];
  }
  return out;
};

const FORBIDDEN_FUNCTIONS = /(^|[^\w-])(image-set|-webkit-image-set|cross-fade|-webkit-cross-fade|element|-moz-element|expression|src|image)\s*\(/i;
const FORBIDDEN_PROPERTIES = new Set(["behavior", "-moz-binding"]);

/** A declaration block: declarations only, each one checked. */
function declarations(block: string, where: string): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = [];
  let start = 0;
  let depth = 0;
  const flush = (end: number) => {
    const text = block.slice(start, end).trim();
    start = end + 1;
    if (!text) return;
    const colon = text.indexOf(":");
    const name = colon < 0 ? "" : text.slice(0, colon).trim().toLowerCase();
    if (!/^(--[\w-]+|-?[a-z][a-z-]*)$/.test(name)) refuse(`"${text.slice(0, 40)}" in ${where} is not a declaration Doklin can read.`);
    const value = text.slice(colon + 1).trim();
    if (FORBIDDEN_PROPERTIES.has(name)) refuse(`A view's stylesheet cannot use ${name}.`);
    const plain = bare(value);
    if (/!\s*important/i.test(plain)) refuse("A view's stylesheet cannot use !important: Doklin keeps tabs and closed sections working over it.");
    if (FORBIDDEN_FUNCTIONS.test(plain)) refuse(`A view cannot load anything: ${FORBIDDEN_FUNCTIONS.exec(plain)![2]}() is not allowed.`);
    checkUrls(value);
    out.push({ name, value });
  };
  for (let i = 0; i < block.length; ) {
    const c = block[i];
    if (c === '"' || c === "'") {
      i = stringEnd(block, i);
      continue;
    }
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "{") refuse(`A view's stylesheet cannot nest rules: write each selector in full (in ${where}).`);
    else if (c === ";" && depth === 0) flush(i);
    i++;
  }
  flush(block.length);
  return out;
}

/** Every url(…) may hold only data: or a #fragment: a view loads nothing. */
function checkUrls(value: string): void {
  const re = /url\(/gi;
  for (let m = re.exec(value); m; m = re.exec(value)) {
    if (m.index > 0 && /[\w-]/.test(value[m.index - 1])) continue;
    let arg = value.slice(m.index + 4).trimStart();
    if (arg[0] === '"' || arg[0] === "'") arg = arg.slice(1);
    if (!/^(data:|#)/i.test(arg)) refuse("A view cannot load anything from outside: url(…) may only hold data: or a #fragment.");
  }
}

function checkSelectors(prelude: string): Complex[] {
  const read = readSelectors(prelude, "style");
  if (!read.ok) refuse(`In the view's stylesheet: ${read.problem}`);
  return read.list;
}

/** The checks, run once when the view is read. */
function checkStyle(css: string): void {
  if (css.includes("<")) refuse('A view\'s stylesheet cannot hold "<".');
  if (/\\/.test(bare(uncomment(css)))) refuse("A view's stylesheet cannot use escapes (\"\\\") outside its strings.");
  walk(statements(uncomment(css)), () => {});
}

const GROUPS = new Set(["media", "supports", "container"]);

/** Every statement checked; `rule` hears each rule with its selectors. */
function walk(list: Statement[], rule: (selectors: Complex[], decls: { name: string; value: string }[]) => void, inKeyframes = false): void {
  for (const s of list) {
    if (s.kind === "rule") {
      if (inKeyframes) {
        if (!/^(from|to|\d+(\.\d+)?%)(\s*,\s*(from|to|\d+(\.\d+)?%))*$/i.test(s.prelude)) refuse(`"${s.prelude}" is not a step of an animation.`);
        declarations(s.block, `@keyframes`);
        continue;
      }
      rule(checkSelectors(s.prelude), declarations(s.block, `"${s.prelude}"`));
    } else if (GROUPS.has(s.name)) {
      if (/[{};]/.test(s.prelude)) refuse(`@${s.name} ${s.prelude} is not a condition Doklin can read.`);
      walk(statements(s.block ?? ""), rule);
    } else if (s.name === "keyframes" && !inKeyframes) {
      if (!/^-?[a-zA-Z_][\w-]*$/.test(s.prelude)) refuse(`"@keyframes ${s.prelude}" needs a plain name.`);
      walk(statements(s.block ?? ""), rule, true);
    } else refuse(`A view's stylesheet cannot use @${s.name}: it may use @media, @container, @supports and @keyframes.`);
  }
}

function stylesheetParts(css: string): string[] {
  const parts = new Set<string>();
  walk(statements(uncomment(css)), (selectors) => {
    for (const p of partsIn(selectors)) parts.add(p);
  });
  return [...parts];
}

/** What says where a view is drawn: the note's box (`.note` becomes it,
 *  and every other selector is looked for inside it), and the prefix its
 *  animations' names take, so they cannot stand in for the app's. */
export type ViewScope = {
  selector: string;
  animations: string;
  /** How a selector is written for the page it goes on: `scopedText` for a
   *  page drawn as the structure is, the editor's own for its DOM
   *  (`editorSelector`, src/viewEditorCss.ts). */
  write?: (c: Complex, scope: string) => string;
};

/** The view's stylesheet as a page puts it on: every rule inside the note,
 *  `position: fixed` held to the note's box, animations renamed. Only for
 *  a view `readView` read. */
export function viewCss(view: View, scope: ViewScope): string {
  const css = uncomment(view.style);
  const names = new Set<string>();
  for (const m of css.matchAll(/@keyframes\s+(-?[a-zA-Z_][\w-]*)/gi)) names.add(m[1]);
  const rename = (value: string) =>
    value.replace(/(^|[\s,])(-?[a-zA-Z_][\w-]*)(?=$|[\s,])/g, (all, lead: string, name: string) => (names.has(name) ? `${lead}${scope.animations}${name}` : all));
  const block = (decls: { name: string; value: string }[]) =>
    decls
      .map(({ name, value }) => {
        if (name === "position" && /^fixed$/i.test(value)) return "position: absolute;";
        if (name === "animation" || name === "animation-name") return `${name}: ${rename(value)};`;
        return `${name}: ${value};`;
      })
      .join(" ");
  const write = (list: Statement[], indent: string, inKeyframes = false): string => {
    let out = "";
    for (const s of list) {
      if (s.kind === "rule") {
        const head = inKeyframes ? s.prelude : checkSelectors(s.prelude).map((c) => (scope.write ?? scopedText)(c, scope.selector)).join(", ");
        out += `${indent}${head} { ${block(declarations(s.block, s.prelude))} }\n`;
      } else if (s.name === "keyframes") out += `${indent}@keyframes ${scope.animations}${s.prelude} {\n${write(statements(s.block ?? ""), indent + "  ", true)}${indent}}\n`;
      else out += `${indent}@${s.name} ${s.prelude} {\n${write(statements(s.block ?? ""), indent + "  ")}${indent}}\n`;
    }
    return out;
  };
  return write(statements(css), "");
}
