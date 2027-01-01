// A template builds a tree of containers and references to outline nodes.
// Both renderers consume this exact plan. There is no HTML evaluation, text
// substitution, or second copy of the document in the view.
import { PART_NAME, STRUCTURE_CLASS, type ViewNode } from "./viewSelector";

export const CONTAINERS = new Set("div section article header footer nav aside main span small strong em h1 h2 h3 h4 h5 h6 p blockquote ul ol li table thead tbody tr th td".split(" "));
type Piece =
  | { kind: "tag"; tag: string; classes: string[]; children: Piece[] }
  | { kind: "each"; collection: string; children: Piece[] }
  | { kind: "bind"; name: string };
export type Template = { body: Piece[]; classes: Set<string> };
export type Layout = { tag: string; classes: string[]; children: Layout[]; anchor?: string; field?: ViewNode };
export type Layouts = Map<string, { source: ViewNode; layout: Layout }>;
export class TemplateError extends Error {}

export function parseTemplate(input: string): Template {
  let i = 0;
  const classes = new Set<string>();
  const fail = (why: string): never => {
    throw new TemplateError(why + " Near " + JSON.stringify(input.slice(i, i + 48)));
  };
  function read(end: string, depth: number): Piece[] {
    if (depth > 24) fail("Template nested too deeply.");
    const parts: Piece[] = [];
    while (i < input.length) {
      const rest = input.slice(i);
      if (end && rest.startsWith(end)) {
        i += end.length;
        return parts;
      }
      const space = /^\s+/.exec(rest);
      if (space) { i += space[0].length; continue; }
      const tag = /^<([a-z][a-z0-9]*)(?:\s+class="([a-z0-9\s-]+)")?\s*>/.exec(rest);
      if (tag && CONTAINERS.has(tag[1])) {
        const names = tag[2]?.trim().split(/\s+/) ?? [];
        for (const name of names) {
          if (!PART_NAME.test(name) || STRUCTURE_CLASS.test(name) || /^(dk|milkdown|critic|comment|comments|editor|doc|note)-/.test(name))
            fail("Use a non-reserved lower-case class name.");
          classes.add(name);
        }
        i += tag[0].length;
        parts.push({ kind: "tag", tag: tag[1], classes: names, children: read("</" + tag[1] + ">", depth + 1) });
        continue;
      }
      const each = /^\{\{\s*#each\s+(sections|blocks|items|headers|rows|cells)\s*\}\}/.exec(rest);
      if (each) {
        i += each[0].length;
        parts.push({ kind: "each", collection: each[1], children: read("{{/each}}", depth + 1) });
        continue;
      }
      const slot = /^\{\{\s*(heading|content|cell [1-9]\d{0,3})\s*\}\}/.exec(rest);
      if (slot) {
        i += slot[0].length;
        parts.push({ kind: "bind", name: slot[1] });
        continue;
      }
      fail("Use layout tags with class only, {{heading}}, {{content}} or {{#each …}}. Keep words and links in Markdown." + (end ? " Expected " + end + "." : ""));
    }
    if (end) fail("Missing " + end + ".");
    return parts;
  }
  return { body: read("", 0), classes };
}

export const partNameOf = (n: ViewNode) => n.classes.find((name) => !STRUCTURE_CLASS.test(name));
const leaf = (n: ViewNode) => /^(h[1-6]|p|th|td)$/.test(n.tag);
const body = (n: ViewNode) => n.tag === "section" ? n.children[1].children : n.children;

function collections(n: ViewNode): Record<string, ViewNode[]> {
  if (n.tag === "section") return { sections: body(n).filter(c => c.tag === "section"), blocks: body(n).filter(c => c.tag !== "section") };
  if (n.tag === "ol" || n.tag === "ul") return { items: n.children };
  if (n.classes.includes("table")) {
    const [header, ...rows] = n.children[0].children;
    return { headers: header.children, rows };
  }
  if (n.tag === "tr") return { cells: n.children };
  if (n.tag === "li" || n.tag === "blockquote") return { blocks: n.children };
  return {};
}

/** Also used by the read-only CLI helpers. No prose or comment data. */
export function inspectParts(root: ViewNode) {
  const parts: { name: string; kind: string; bindings: string[]; each: Record<string, number> }[] = [];
  function walk(n: ViewNode) {
    const name = partNameOf(n);
    if (name) parts.push({
      name, kind: n.classes.includes("table") ? "table" : n.tag,
      bindings: n.tag === "section" ? ["heading", "content"] : ["content"],
      each: Object.fromEntries(Object.entries(collections(n)).map(([k, v]) => [k, v.length])),
    });
    n.children.forEach(walk);
  }
  walk(root);
  return parts;
}

export function layoutsOf(root: ViewNode, templates: Map<string, Template>): Layouts {
  const layouts: Layouts = new Map();
  if (!templates.size) return layouts;
  let remaining = 20000;
  let fields = 1500;
  const seen = new Set<string>();
  const budget = () => {
    if (--remaining < 0) throw new TemplateError("View exceeds the layout limit. Use smaller named parts.");
  };
  function project(n: ViewNode, name: string, template: Template): Layout {
    const missing = new Set<ViewNode>();
    function fail(message: string): never { throw new TemplateError('Template "' + name + '": ' + message); }
    function check(c: ViewNode) {
      if (leaf(c)) missing.add(c);
      else if (c.tag !== "hr" && (!c.children.length && !c.classes.includes("body") || c.classes.includes("task") || c.classes.includes("callout")))
        fail("Keep " + (c.classes[0] || c.tag) + " outside templates for standard rendering.");
      c.children.forEach(check);
    }
    check(n);
    function field(c: ViewNode): Layout {
      budget();
      if (--fields < 0) fail("Use standard rendering for large parts. A View supports 1,500 projected fields.");
      missing.delete(c);
      return { tag: "span", classes: [], children: [], field: c };
    }
    function ordinary(c: ViewNode): Layout {
      budget();
      const anchor = partNameOf(c);
      if (c !== n && anchor && templates.has(anchor)) fail("Put templates on separate parts, outside each other.");
      return { tag: c.tag, classes: c.classes, anchor: c === n ? undefined : anchor, children: leaf(c) ? [field(c)] : c.children.map(ordinary) };
    }
    function expand(parts: Piece[], context: ViewNode): Layout[] {
      const out: Layout[] = [];
      for (const p of parts) {
        budget();
        if (p.kind === "tag") out.push({ tag: p.tag, classes: p.classes, children: expand(p.children, context) });
        else if (p.kind === "each") {
          const items = collections(context)[p.collection];
          if (!items) fail("Cannot iterate " + p.collection + " here. Available collections: " + (Object.keys(collections(context)).join(", ") || "none") + ".");
          for (const item of items) {
            budget();
            const children = expand(p.children, item);
            const anchor = partNameOf(item);
            if (anchor && templates.has(anchor)) fail("Put templates on separate parts, outside each other.");
            if (anchor) out.push({ tag: "div", classes: item.classes, anchor, children });
            else out.push(...children);
          }
        } else if (p.name === "heading") {
          if (context.tag !== "section") fail("{{heading}} needs a section.");
          out.push(field(context.children[0]));
        } else if (p.name.startsWith("cell ")) {
          const cell = context.children[Number(p.name.slice(5)) - 1];
          if (context.tag !== "tr" || !cell) fail("{{" + p.name + "}} needs a row with that column.");
          out.push(field(cell));
        } else if (leaf(context)) out.push(field(context));
        else if (context.tag === "section" || context.tag === "li" || context.tag === "tr") out.push(...body(context).map(ordinary));
        else out.push(ordinary(context));
      }
      return out;
    }
    const children = expand(template.body, n);
    // A section layout may address only the cards. Keep the owner's
    // heading and introduction in their normal places above those cards.
    if (n.tag === "section") {
      const prefix = [n.children[0], ...collections(n).blocks].filter(c => {
        const unbound = (b: ViewNode): boolean => leaf(b) ? missing.has(b) : b.children.length > 0 && b.children.every(unbound);
        return unbound(c);
      });
      children.unshift(...prefix.map(ordinary));
    }
    if (missing.size) fail("Missing " + missing.size + " text field(s). Include {{content}} or iterate all sections, headers and cells.");
    return { tag: n.tag === "section" ? "section" : "div", classes: n.classes, anchor: name, children };
  }
  function walk(n: ViewNode) {
    const name = partNameOf(n);
    if (name) {
      if (seen.has(name)) throw new TemplateError('Duplicate part "' + name + '". Give each fragment a unique name.');
      seen.add(name);
      const template = templates.get(name);
      if (template) layouts.set(name, { source: n, layout: project(n, name, template) });
    }
    n.children.forEach(walk);
  }
  walk(root);
  for (const name of templates.keys()) if (!layouts.has(name)) throw new TemplateError('Missing <!-- part: ' + name + ' --> above the block to design.');
  return layouts;
}
