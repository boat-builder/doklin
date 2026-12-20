// The selectors of a custom view (docs/views.md): the one grammar that a
// view's rules (`for="…"`) and its stylesheet are written in, read by the
// view reader (viewFile.ts), and matched by the fit check against a note's
// outline (viewFit.ts). Pure: no DOM, so the worker runs it as the apps do.
//
// Only what Doklin draws the same way in every app is allowed. Inside a list
// or a table the apps draw wrappers of their own, so there a selector steps
// with a space only, and never asks where an item or a row stands.

/** A node of the structure a view sees: the canonical tree every app draws
 *  (docs/views.md), as the fit check builds it from the Markdown. */
export type ViewNode = {
  tag: string;
  classes: string[];
  attrs: Record<string, string>;
  children: ViewNode[];
  parent: ViewNode | null;
  /** A leaf's words as written in the Markdown, for `expect`; a
   *  container's are its children's. */
  text: string;
};

export type Nth = { a: number; b: number };
export type Pseudo = { name: string; nth?: Nth; list?: Complex[] };
export type AttrTest = { name: string; op: "" | "=" | "~=" | "^=" | "$=" | "*=" | "|="; value: string };
export type Compound = {
  tag: string | null;
  classes: string[];
  attrs: AttrTest[];
  pseudos: Pseudo[];
  /** A pseudo-element (`::before`), only in a stylesheet and only last. */
  element: string | null;
};
export type Combinator = " " | ">" | "+" | "~";
export type Complex = { compounds: Compound[]; combinators: Combinator[] };

/** Where a selector stands: a rule's `for` picks blocks of the note, so it
 *  asks nothing of the pointer and has no pseudo-element. */
export type SelectorUse = "rule" | "style";

/** Elements a note is drawn with. */
export const VIEW_TAGS = new Set([
  "header", "section", "h1", "h2", "h3", "h4", "h5", "h6", "p", "ul", "ol", "li", "blockquote", "pre", "code",
  "figure", "hr", "table", "tr", "th", "td", "strong", "em", "del", "a", "img", "br",
]);
/** Words and marks inside a block: a stylesheet may dress them, a rule
 *  picks blocks and never one of these. */
const INLINE_TAGS = new Set(["code", "strong", "em", "del", "a", "img", "br"]);
/** Inside a list or a table: reached with a space only. */
const INNER_TAGS = new Set(["li", "tr", "th", "td", "table"]);
/** Classes that are the note's own structure, never a part's name. */
export const STRUCTURE_CLASS = /^(note|title|tags|tag|body|table|task|callout|callout-(note|tip|important|warning|caution)|callout-body|island|level-[1-6])$/;
/** A part's name, as `<!-- part: name -->` gives it. */
export const PART_NAME = /^[a-z][a-z0-9-]{0,39}$/;
/** `<!-- part: name -->` alone on its line, whatever the name. */
export const PART_COMMENT = /^<!--\s*part:\s*(.*?)\s*-->$/;

/** The name a part comment gives its block, or null: a comment that is not
 *  one, or one whose name is not a part's (the fit check says why). The
 *  outline and the editor both name blocks by this, so they always agree. */
export function partOfComment(html: string): string | null {
  const name = PART_COMMENT.exec(html.trim())?.[1];
  return name !== undefined && PART_NAME.test(name) && !STRUCTURE_CLASS.test(name) ? name : null;
}
/** Attributes Doklin sets on the structure, all a view can test. */
const VIEW_ATTRS = new Set(["data-active", "data-open", "data-value", "data-checked"]);
const STRUCTURAL = new Set(["first-child", "last-child", "only-child", "first-of-type", "last-of-type", "only-of-type", "empty"]);
const NTH = new Set(["nth-child", "nth-last-child", "nth-of-type", "nth-last-of-type"]);
const LOGICAL = new Set(["not", "is", "where"]);
const POINTER = new Set(["hover", "focus", "focus-within", "focus-visible", "active"]);
const ELEMENTS = new Set(["before", "after", "marker", "first-line", "first-letter", "selection"]);

export type SelectorRead = { ok: true; list: Complex[] } | { ok: false; problem: string };

/** A selector list read and checked for `use`, or the sentence that says why not. */
export function readSelectors(text: string, use: SelectorUse): SelectorRead {
  const reader = new Reader(text, use);
  try {
    const list = reader.list(false);
    if (!reader.done()) reader.fail(`"${text.trim()}" is not a selector Doklin can read`);
    for (const complex of list) checkComplex(complex, text, use);
    return { ok: true, list };
  } catch (e) {
    if (e instanceof Refused) return { ok: false, problem: e.message };
    throw e;
  }
}

class Refused extends Error {}

class Reader {
  private i = 0;
  constructor(
    private readonly s: string,
    private readonly use: SelectorUse,
  ) {}

  fail(why: string): never {
    throw new Refused(`${why}.`);
  }

  done(): boolean {
    this.space();
    return this.i >= this.s.length;
  }

  private space(): boolean {
    const from = this.i;
    while (this.i < this.s.length && /\s/.test(this.s[this.i])) this.i++;
    return this.i > from;
  }

  private ident(): string {
    const m = /^-?[a-zA-Z_][a-zA-Z0-9_-]*/.exec(this.s.slice(this.i));
    if (!m) {
      const c = this.s[this.i];
      if (c === "\\") this.fail(`A view's selectors cannot use escapes ("\\")`);
      if (c !== undefined && /[^\x00-\x7f]/.test(c)) this.fail(`A view's selectors use plain letters only: "${c}" is not one`);
      this.fail(`"${this.s.trim()}" is not a selector Doklin can read`);
    }
    this.i += m[0].length;
    return m[0];
  }

  /** `a, b, c`; inside a pseudo-class's brackets it ends at the bracket. */
  list(inner: boolean): Complex[] {
    const out: Complex[] = [];
    for (;;) {
      this.space();
      out.push(this.complex());
      this.space();
      if (this.s[this.i] === ",") {
        this.i++;
        continue;
      }
      if (inner ? this.s[this.i] === ")" : this.i >= this.s.length) return out;
      this.fail(`"${this.s.trim()}" is not a selector Doklin can read`);
    }
  }

  private complex(): Complex {
    const compounds: Compound[] = [this.compound()];
    const combinators: Combinator[] = [];
    for (;;) {
      const spaced = this.space();
      const c = this.s[this.i];
      if (c === ">" || c === "+" || c === "~") {
        this.i++;
        this.space();
        combinators.push(c);
        compounds.push(this.compound());
      } else if (spaced && c !== undefined && c !== "," && c !== ")") {
        combinators.push(" ");
        compounds.push(this.compound());
      } else return { compounds, combinators };
    }
  }

  private compound(): Compound {
    const out: Compound = { tag: null, classes: [], attrs: [], pseudos: [], element: null };
    const start = this.i;
    if (this.s[this.i] === "*") {
      this.i++;
      out.tag = "*";
    } else if (/[a-zA-Z]/.test(this.s[this.i] ?? "")) out.tag = this.ident().toLowerCase();
    for (;;) {
      const c = this.s[this.i];
      if (out.element && c !== undefined && !/[\s,>+~)]/.test(c)) this.fail("A pseudo-element (::before) comes last in a selector");
      if (c === ".") {
        this.i++;
        out.classes.push(this.ident());
      } else if (c === "#") {
        this.fail(`A view cannot use ids ("#"): name the block with a part instead`);
      } else if (c === "[") {
        this.i++;
        out.attrs.push(this.attr());
      } else if (c === ":" && this.s[this.i + 1] === ":") {
        this.i += 2;
        const name = this.ident().toLowerCase();
        if (this.use === "rule") this.fail(`A rule's for="…" picks blocks of the note, so it cannot hold ::${name}`);
        if (!ELEMENTS.has(name)) this.fail(`A view cannot use ::${name}`);
        out.element = name;
      } else if (c === ":") {
        this.i++;
        out.pseudos.push(this.pseudo());
      } else break;
    }
    if (this.i === start) this.fail(`"${this.s.trim()}" is not a selector Doklin can read`);
    return out;
  }

  private attr(): AttrTest {
    this.space();
    const name = this.ident().toLowerCase();
    this.space();
    let op: AttrTest["op"] = "";
    let value = "";
    const m = /^([~^$*|]?=)/.exec(this.s.slice(this.i));
    if (m) {
      op = m[1] as AttrTest["op"];
      this.i += m[1].length;
      this.space();
      const q = this.s[this.i];
      if (q === '"' || q === "'") {
        const end = this.s.indexOf(q, this.i + 1);
        if (end < 0) this.fail(`A quote in "${this.s.trim()}" is not closed`);
        value = this.s.slice(this.i + 1, end);
        if (value.includes("\\")) this.fail(`A view's selectors cannot use escapes ("\\")`);
        this.i = end + 1;
      } else value = this.ident();
      this.space();
    }
    if (this.s[this.i] !== "]") this.fail(`"${this.s.trim()}" is not a selector Doklin can read`);
    this.i++;
    if (!VIEW_ATTRS.has(name)) this.fail(`A view can only test the attributes Doklin sets (${[...VIEW_ATTRS].join(", ")}), not [${name}]`);
    if (this.use === "rule" && name !== "data-checked")
      this.fail(`A rule's for="…" picks blocks of the note, so it cannot ask [${name}], which Doklin sets as it draws the view`);
    return { name, op, value };
  }

  private pseudo(): Pseudo {
    const name = this.ident().toLowerCase();
    if (STRUCTURAL.has(name)) return { name };
    if (POINTER.has(name)) {
      if (this.use === "rule") this.fail(`A rule's for="…" picks blocks of the note, so it cannot ask :${name}`);
      return { name };
    }
    if (NTH.has(name) || LOGICAL.has(name)) {
      if (this.s[this.i] !== "(") this.fail(`:${name} needs brackets, as in :${name}(…)`);
      this.i++;
      this.space();
      let out: Pseudo;
      if (NTH.has(name)) {
        const close = this.s.indexOf(")", this.i);
        if (close < 0) this.fail(`A bracket in "${this.s.trim()}" is not closed`);
        out = { name, nth: nthOf(this.s.slice(this.i, close), name) };
        this.i = close;
      } else out = { name, list: this.list(true) };
      this.space();
      if (this.s[this.i] !== ")") this.fail(`A bracket in "${this.s.trim()}" is not closed`);
      this.i++;
      return out;
    }
    if (name === "has") this.fail("A view cannot use :has(): it would slow typing in a long note");
    if (["root", "host", "scope"].includes(name)) this.fail(`A view styles only its note, so it cannot use :${name}`);
    this.fail(`A view cannot use :${name}`);
  }
}

function nthOf(text: string, name: string): Nth {
  const t = text.replace(/\s+/g, "").toLowerCase();
  if (t === "odd") return { a: 2, b: 1 };
  if (t === "even") return { a: 2, b: 0 };
  const m = /^([+-]?\d*)n([+-]\d+)?$/.exec(t);
  if (m) return { a: m[1] === "" || m[1] === "+" ? 1 : m[1] === "-" ? -1 : Number(m[1]), b: m[2] ? Number(m[2]) : 0 };
  if (/^[+-]?\d+$/.test(t)) return { a: 0, b: Number(t) };
  throw new Refused(`:${name}(${text}) is not a position Doklin can read: write a number, "odd", "even" or a form such as 2n+1.`);
}

/** What holds for a selector wherever it stands, past its grammar. */
function checkComplex(c: Complex, text: string, use: SelectorUse): void {
  const head = c.compounds[0];
  if (head.classes.includes("note")) {
    if (head.classes.length > 1 || head.attrs.length || head.pseudos.some((p) => !POINTER.has(p.name)))
      throw new Refused(`.note is the note's own box, so it takes nothing but :hover, :focus-within and the like: "${text.trim()}" asks more of it.`);
    if (c.combinators[0] === "+" || c.combinators[0] === "~")
      throw new Refused(`A view styles only its note: "${text.trim()}" steps from .note to what stands beside it.`);
  }
  c.compounds.forEach((compound, k) => {
    checkCompound(compound, use, k === 0, text);
    if (k > 0) {
      const step = c.combinators[k - 1];
      const before = c.compounds[k - 1];
      if (step !== " " && (inner(before) || inner(compound)))
        throw new Refused(
          `Inside a list, a table or the tags, step with a space: "${text.trim()}" uses "${step}", but Doklin's apps draw lists, tables and tags with wrappers of their own, so it would not hold everywhere.`,
        );
    }
  });
}

/** Inside a list, a table or the tags, where the apps draw wrappers of
 *  their own: reached with a space only, never asked where it stands. */
const inner = (c: Compound): boolean => (c.tag !== null && INNER_TAGS.has(c.tag)) || c.classes.includes("tag");

function checkCompound(c: Compound, use: SelectorUse, first: boolean, text: string): void {
  if (c.tag && c.tag !== "*" && !VIEW_TAGS.has(c.tag)) {
    if (c.tag === "html" || c.tag === "body") throw new Refused(`A view styles only its note, so it cannot name <${c.tag}>.`);
    throw new Refused(`Doklin draws no <${c.tag}> in a note: the structure names are in doklin help views.`);
  }
  if (use === "rule" && c.tag && INLINE_TAGS.has(c.tag))
    throw new Refused(`A rule's for="…" picks blocks of the note, so it cannot name <${c.tag}>, which stands inside a block.`);
  if (use === "rule" && (c.classes.includes("tags") || c.classes.includes("tag")))
    throw new Refused(`A rule's for="…" picks blocks of the note, and the tags are not one: each app shows them as its settings say.`);
  if (use === "rule" && c.classes.includes("island"))
    throw new Refused(`A rule's for="…" picks blocks of the note, and an island is not one: the view draws it beside its block.`);
  if (c.classes.includes("island") && c.pseudos.some((p) => STRUCTURAL.has(p.name) || NTH.has(p.name)))
    throw new Refused(`A view cannot ask where an island stands: it is drawn beside its block and counts among no blocks.`);
  for (const name of c.classes) {
    if (name === "note") {
      if (!first || c.tag) throw new Refused(`.note is the note itself, so it can only start a selector, as in ".note > header".`);
    } else if (!STRUCTURE_CLASS.test(name) && !PART_NAME.test(name))
      throw new Refused(`".${name}" is not a part's name: a part is named in lower-case letters, digits and hyphens, as in .launch-stats.`);
  }
  for (const p of c.pseudos) {
    if (inner(c) && (STRUCTURAL.has(p.name) || NTH.has(p.name)) && c.tag !== "td" && c.tag !== "th") {
      if (c.classes.includes("tag"))
        throw new Refused(`A view cannot ask where a tag stands (:${p.name}): Doklin's apps draw the tags with wrappers of their own.`);
      throw new Refused(
        `A view cannot ask where ${c.tag === "li" ? "an item" : c.tag === "tr" ? "a row" : "a table"} stands (:${p.name}): Doklin's apps draw lists and tables with wrappers of their own. Name the block with a part instead.`,
      );
    }
    // A block's kind is its tag: what has none cannot be counted among its kind.
    if (p.name.endsWith("-of-type") && (!c.tag || c.tag === "*"))
      throw new Refused(`:${p.name} counts blocks of one kind, so it needs the tag before it, as in "p:${p.name}${NTH.has(p.name) ? "(2)" : ""}".`);
    for (const inside of p.list ?? []) {
      for (const k of inside.compounds) if (k.classes.includes("note")) throw new Refused(`.note cannot stand inside :${p.name}().`);
      checkComplex(inside, text, use);
    }
  }
}

/** The part names a selector list uses: its classes that are not structure. */
export function partsIn(list: Complex[]): string[] {
  const out = new Set<string>();
  const walk = (c: Complex) => {
    for (const k of c.compounds) {
      for (const name of k.classes) if (name !== "note" && !STRUCTURE_CLASS.test(name)) out.add(name);
      for (const p of k.pseudos) for (const inside of p.list ?? []) walk(inside);
    }
  };
  list.forEach(walk);
  return [...out];
}

/* ---------- Writing selectors back, scoped ---------- */

function compoundText(c: Compound): string {
  let s = c.tag ?? "";
  for (const name of c.classes) s += `.${name}`;
  for (const a of c.attrs) s += a.op ? `[${a.name}${a.op}"${a.value}"]` : `[${a.name}]`;
  for (const p of c.pseudos)
    s += p.nth ? `:${p.name}(${p.nth.a}n${p.nth.b < 0 ? "" : "+"}${p.nth.b})` : p.list ? `:${p.name}(${p.list.map((x) => complexText(x)).join(", ")})` : `:${p.name}`;
  if (c.element) s += `::${c.element}`;
  return s;
}

function complexText(c: Complex): string {
  let s = compoundText(c.compounds[0]);
  for (let k = 1; k < c.compounds.length; k++) {
    const step = c.combinators[k - 1];
    s += step === " " ? " " : ` ${step} `;
    s += compoundText(c.compounds[k]);
  }
  return s;
}

/** A selector rewritten to begin at `scope`, the note's own box: `.note`
 *  becomes the scope, and anything else is looked for inside it. */
export function scopedText(c: Complex, scope: string): string {
  const head = c.compounds[0];
  if (head.classes.includes("note")) {
    const rest: Compound = { ...head, classes: head.classes.filter((n) => n !== "note") };
    const tail = complexText({ compounds: [rest, ...c.compounds.slice(1)], combinators: c.combinators });
    return scope + tail;
  }
  return `${scope} ${complexText(c)}`;
}

/* ---------- Matching against a note's outline ---------- */

/** Every node under `root` (the note) that a selector list picks, in order. */
export function selectAll(root: ViewNode, list: Complex[]): ViewNode[] {
  const out: ViewNode[] = [];
  const visit = (n: ViewNode) => {
    if (list.some((c) => matches(n, c, root))) out.push(n);
    n.children.forEach(visit);
  };
  visit(root);
  return out;
}

function matches(n: ViewNode, c: Complex, root: ViewNode): boolean {
  return matchFrom(n, c, c.compounds.length - 1, root);
}

function matchFrom(n: ViewNode, c: Complex, k: number, root: ViewNode): boolean {
  if (!compoundMatches(n, c.compounds[k], root)) return false;
  if (k === 0) return true;
  const step = c.combinators[k - 1];
  if (step === ">") return !!n.parent && matchFrom(n.parent, c, k - 1, root);
  if (step === " ") {
    for (let p = n.parent; p; p = p.parent) if (matchFrom(p, c, k - 1, root)) return true;
    return false;
  }
  const sibs = n.parent?.children ?? [];
  const at = sibs.indexOf(n);
  if (step === "+") return at > 0 && matchFrom(sibs[at - 1], c, k - 1, root);
  for (let j = at - 1; j >= 0; j--) if (matchFrom(sibs[j], c, k - 1, root)) return true;
  return false;
}

function compoundMatches(n: ViewNode, c: Compound, root: ViewNode): boolean {
  // The note is what a view is drawn in: only `.note` is it, as a page's
  // stylesheet scoped to it finds only what is inside it.
  if (n === root && !c.classes.includes("note")) return false;
  if (c.tag && c.tag !== "*" && c.tag !== n.tag) return false;
  for (const name of c.classes) if (name === "note" ? n !== root : !n.classes.includes(name)) return false;
  for (const a of c.attrs) if (!attrMatches(n.attrs[a.name], a)) return false;
  for (const p of c.pseudos) if (!pseudoMatches(n, p, root)) return false;
  return true;
}

function attrMatches(v: string | undefined, a: AttrTest): boolean {
  if (v === undefined) return false;
  switch (a.op) {
    case "":
      return true;
    case "=":
      return v === a.value;
    case "~=":
      return v.split(/\s+/).includes(a.value);
    case "^=":
      return a.value !== "" && v.startsWith(a.value);
    case "$=":
      return a.value !== "" && v.endsWith(a.value);
    case "*=":
      return a.value !== "" && v.includes(a.value);
    case "|=":
      return v === a.value || v.startsWith(`${a.value}-`);
  }
}

function pseudoMatches(n: ViewNode, p: Pseudo, root: ViewNode): boolean {
  const sibs = n.parent?.children ?? [n];
  const at = sibs.indexOf(n);
  const typed = sibs.filter((s) => s.tag === n.tag);
  const tat = typed.indexOf(n);
  const fits = (nth: Nth, i: number) => (nth.a === 0 ? i === nth.b : (i - nth.b) / nth.a >= 0 && (i - nth.b) % nth.a === 0);
  switch (p.name) {
    case "first-child":
      return at === 0;
    case "last-child":
      return at === sibs.length - 1;
    case "only-child":
      return sibs.length === 1;
    case "first-of-type":
      return tat === 0;
    case "last-of-type":
      return tat === typed.length - 1;
    case "only-of-type":
      return typed.length === 1;
    case "empty":
      return n.children.length === 0 && n.text === "";
    case "nth-child":
      return fits(p.nth!, at + 1);
    case "nth-last-child":
      return fits(p.nth!, sibs.length - at);
    case "nth-of-type":
      return fits(p.nth!, tat + 1);
    case "nth-last-of-type":
      return fits(p.nth!, typed.length - tat);
    case "not":
      return !p.list!.some((c) => matches(n, c, root));
    case "is":
    case "where":
      return p.list!.some((c) => matches(n, c, root));
    default:
      // The pointer's: no block is pointed at in an outline.
      return false;
  }
}
