// SPIKE (custom views, never merged): reading a view file. Ported from the
// design's mock-up; pull request 1 makes it the shared module with
// fixtures that the apps and the worker both pass.
//
// A view file holds a stylesheet and a few rules over the note's
// structure. It holds none of the note's words.

export type ViewRule =
  | { kind: "tabs" | "toggle" | "values" | "expect"; for: string; [attr: string]: string }
  | { kind: "island"; for: string; place: string; style: string; script: string; markup: string };

export type ParsedView = { css: string; rules: ViewRule[]; parts: string[]; errors: string[] };

const RULES = ["tabs", "toggle", "values", "expect"];

// Classes that are the note's own structure, not parts named in the markdown.
const STRUCTURE = /^(note|body|table|level-\d)$/;

function attrsOf(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of text.matchAll(/([\w-]+)\s*=\s*"([^"]*)"/g)) out[m[1]] = m[2];
  return out;
}

const selectorWorks = (sel: string): boolean => {
  try {
    document.createDocumentFragment().querySelector(sel);
    return true;
  } catch {
    return false;
  }
};

/** The view as Doklin reads it. With an error it is not drawn. `scope` is
 *  the selector every rule of its stylesheet is rewritten to begin at. */
export function parseView(text: string, scope: string): ParsedView {
  const errors: string[] = [];
  const whole = /^\s*<view\s+v="1"\s*>([\s\S]*)<\/view>\s*$/.exec(text);
  if (!whole) return { css: "", rules: [], parts: [], errors: ['A view file opens with <view v="1"> and ends with </view>.'] };
  let rest = whole[1];
  const rules: ViewRule[] = [];

  rest = rest.replace(/<island\b((?:[^>"]|"[^"]*")*)>([\s\S]*?)<\/island>/g, (_all, attrs: string, inner: string) => {
    let style = "";
    let script = "";
    let markup = inner.replace(/<style>([\s\S]*?)<\/style>/g, (_s, css: string) => ((style += css), ""));
    markup = markup.replace(/<script>([\s\S]*?)<\/script>/g, (_s, js: string) => ((script += js), ""));
    const a = attrsOf(attrs);
    rules.push({ kind: "island", for: a.for ?? "", place: a.place ?? "above", style, script, markup: markup.trim() });
    return "";
  });

  let css = "";
  rest = rest.replace(/<style>([\s\S]*?)<\/style>/g, (_all, t: string) => ((css += t), ""));
  rest = rest.replace(new RegExp(`<(${RULES.join("|")})\\b((?:[^>"]|"[^"]*")*?)/>`, "g"), (_all, kind: string, attrs: string) => {
    const a = attrsOf(attrs);
    rules.push({ ...a, kind: kind as "tabs", for: a.for ?? "" });
    return "";
  });
  rest = rest.replace(/<!--[\s\S]*?-->/g, "");

  if (/<script/i.test(rest)) errors.push("A script may only stand inside an island.");
  else if (rest.trim()) errors.push(`The view holds something Doklin does not know: "${rest.trim().slice(0, 48)}".`);
  for (const rule of rules) {
    if (!rule.for) errors.push(`A <${rule.kind}> rule needs for="…": the part of the note it is about.`);
    else if (!selectorWorks(rule.for)) errors.push(`for="${rule.for}" on <${rule.kind}> is not a selector Doklin can read.`);
  }

  const scoped = scopeCss(css, scope);
  errors.push(...scoped.errors);
  for (const rule of rules) for (const m of rule.for.matchAll(/\.([a-zA-Z][\w-]*)/g)) if (!STRUCTURE.test(m[1])) scoped.parts.add(m[1]);
  return { css: scoped.css, rules, parts: [...scoped.parts], errors };
}

// Split on commas that stand outside brackets: ":is(a, b), c" is two selectors.
function splitTop(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === "," && depth === 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out.map((s) => s.trim()).filter(Boolean);
}

/** Every selector rewritten to begin at the note, so a view cannot style
 *  anything outside it. ".note" is the note itself. */
export function scopeCss(css: string, scope: string): { css: string; parts: Set<string>; errors: string[] } {
  const errors: string[] = [];
  const parts = new Set<string>();
  const src = css.replace(/\/\*[\s\S]*?\*\//g, "");
  if (/@import/i.test(src)) errors.push("A view cannot load another stylesheet (@import).");
  if (/url\(\s*(?!["']?(data:|#))/i.test(src)) errors.push("A view cannot load anything from outside: url(…) may only hold data: or #id.");

  const rulesOf = (text: string): string => {
    let out = "";
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf("{", i);
      const semi = text.indexOf(";", i);
      if (open < 0) break;
      if (semi >= 0 && semi < open) {
        i = semi + 1;
        continue;
      }
      let depth = 1;
      let end = open + 1;
      while (end < text.length && depth > 0) {
        if (text[end] === "{") depth++;
        else if (text[end] === "}") depth--;
        end++;
      }
      const head = text.slice(i, open).trim();
      const body = text.slice(open + 1, end - 1);
      i = end;
      if (/^@(keyframes|property)\b/.test(head)) out += `${head}{${body}}\n`;
      else if (/^@(media|container|supports)\b/.test(head)) out += `${head}{\n${rulesOf(body)}}\n`;
      else if (head.startsWith("@")) errors.push(`A view's stylesheet cannot use ${head.split(/\s/)[0]}.`);
      else {
        const selectors = splitTop(head).map((sel) => {
          for (const m of sel.matchAll(/\.([a-zA-Z][\w-]*)/g)) if (!STRUCTURE.test(m[1])) parts.add(m[1]);
          return /^\.note(?![\w-])/.test(sel) ? scope + sel.slice(5) : `${scope} ${sel}`;
        });
        out += `${selectors.join(", ")} {${body.replace(/position\s*:\s*fixed/gi, "position: absolute")}}\n`;
      }
    }
    return out;
  };
  return { css: rulesOf(src), parts, errors };
}

const number = (text: string): number | null => {
  const m = /^-?\d+(\.\d+)?$/.exec(text.trim().replace(/[,%]/g, ""));
  return m ? Number(m[0]) : null;
};

/** A cell's number, where it holds only a number. */
export const cellNumber = number;
