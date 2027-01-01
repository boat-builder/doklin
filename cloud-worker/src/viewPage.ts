// A published note drawn in its custom view (docs/views.md, *Drawing a
// view*): its stylesheet as the page puts it on, and what the view's rules
// set on the note's structure. The rules are matched on the outline every
// app draws (`noteOutline`, src/viewFit.ts), with the selectors the fit
// check matches, so a page picks exactly what the apps pick.
//
// render.ts draws the structure from the same Markdown, and finds what
// this says by order: the n-th section, table or list of the outline is
// the n-th the renderer draws, since both walk the note's blocks as they
// are written. Templates use the same outline and the page renderer’s inline tokens.

import { layoutsOf, TemplateError } from "../../src/viewTemplate";
import { readView, viewCss, type View } from "../../src/viewFile";
import { noteOutline } from "../../src/viewFit";
import { selectAll, type ViewNode } from "../../src/viewSelector";

/** The id of the note's box on a page: what a view's `.note` becomes. */
export const NOTE_ID = "dk-note";
/** What a view's `@keyframes` names begin with on a page. */
const ANIMATIONS = "dk-note-";

export type PageView = {
  templates: View['templates'];
  /** The view's stylesheet, scoped to the note's box (`viewCss`). */
  css: string;
  /** What drawing sets on a section (`data-tabs`, `data-active`,
   *  `data-toggle`, `data-open`), by its place among the note's sections. */
  sections: ReadonlyMap<number, readonly string[]>;
  /** The tables and the lists whose values are read (`values`), by their
   *  place among the note's tables, and among its lists. */
  tables: ReadonlySet<number>;
  lists: ReadonlySet<number>;
  /** Whether a reader can pick a tab or open a section: the page then
   *  runs its views module. */
  moves: boolean;
};

/** How the note `file`, named `title`, is drawn in the view `viewText`; null
 *  when Doklin cannot read the view, and the note is drawn as a plain page. */
export function pageView(viewText: string, file: string, title: string): PageView | null {
  const read = readView(viewText);
  if (!read.ok) return null;
  const { root, problems } = noteOutline(file, title);
  if (read.view.templates.size) {
    if (problems.length) return null;
    try {
      layoutsOf(root, read.view.templates);
    } catch (e) {
      if (e instanceof TemplateError) return null;
      throw e;
    }
  }

  // Each section, table and list of the outline, by its place among its kind.
  const place = new Map<ViewNode, number>();
  let sectionsSeen = 0;
  let tablesSeen = 0;
  let listsSeen = 0;
  const walk = (n: ViewNode) => {
    if (n.tag === "section") place.set(n, sectionsSeen++);
    else if (isTable(n)) place.set(n, tablesSeen++);
    else if (isList(n)) place.set(n, listsSeen++);
    n.children.forEach(walk);
  };
  walk(root);

  const sections = new Map<number, Set<string>>();
  const set = (n: ViewNode, ...attrs: string[]) => {
    const at = place.get(n)!;
    const has = sections.get(at) ?? new Set<string>();
    for (const a of attrs) has.add(a);
    sections.set(at, has);
  };
  const tables = new Set<number>();
  const lists = new Set<number>();
  for (const rule of read.view.rules) {
    if (rule.kind !== "tabs" && rule.kind !== "toggle" && rule.kind !== "values") continue;
    for (const n of selectAll(root, rule.selectors)) {
      if (rule.kind === "values") {
        if (isTable(n)) tables.add(place.get(n)!);
        else if (isList(n)) lists.add(place.get(n)!);
        continue;
      }
      // Tabs and toggles take sections; the fit check says so of anything else.
      if (n.tag !== "section") continue;
      if (rule.kind === "toggle") {
        if (rule.start === "open") set(n, "data-toggle", "data-open");
        else set(n, "data-toggle");
        continue;
      }
      const tabs = n.children[1].children.filter((c) => c.tag === "section");
      if (tabs.length === 0) continue;
      set(n, "data-tabs");
      set(tabs[0], "data-active");
    }
  }

  return {
    templates: read.view.templates,
    css: viewCss(read.view, { selector: `#${NOTE_ID}`, animations: ANIMATIONS }),
    sections: new Map([...sections].map(([at, attrs]) => [at, [...attrs]])),
    tables,
    lists,
    moves: [...sections.values()].some((attrs) => attrs.has("data-tabs") || attrs.has("data-toggle")),
  };
}

const isTable = (n: ViewNode): boolean => n.tag === "div" && n.classes.includes("table");
const isList = (n: ViewNode): boolean => n.tag === "ul" || n.tag === "ol";
