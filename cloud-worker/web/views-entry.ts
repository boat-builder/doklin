// Entry for the standalone views module a domain serves at
// /__web/<tag>/views.js. scripts/bundle-worker.mjs builds it into one ES
// module and writes it into the web directory Cloudflare serves beside the
// worker. A public page of a note drawn in its custom view names it when
// the view makes tabs or sections that open and close (docs/views.md,
// *Drawing a view*).
//
// The worker draws the note with its tabs and sections as they start
// (cloud-worker/src/render.ts, viewPage.ts): `data-tabs` on a section whose
// sections are tabs, `data-active` on the tab shown, `data-toggle` on a
// section that opens and closes, `data-open` while it is open. This module
// lets a reader change that: a press on a tab's heading shows that tab, a
// press on a toggled section's heading opens or closes it, and Enter or
// Space on either does the same. What is not shown is hidden until found
// (`hidden="until-found"`), so a find in the page opens the tab or section
// its hit is in. The page's styles hide what is not shown outright until
// this module has taken the note (`data-live`), and show everything to a
// reader with scripts off. The names are the worker's too: change both.
//
// It is one of the three scripts a public page runs: the page's policy names
// their addresses (cloud-worker/src/public.ts) and refuses every script
// written into a page. Browser code: typechecked with the app, never bundled
// into it.

/** The note's box (`NOTE_ID`, cloud-worker/src/viewPage.ts). */
const note = document.getElementById("dk-note");

/** The body of a section: its heading's sibling. */
const bodyOf = (section: Element): Element | null => section.querySelector(":scope > .body");

/** The section that holds `section` as one of its tabs, if it is a tab. */
function tabsOf(section: Element): Element | null {
  const holder = section.parentElement?.parentElement;
  return section.parentElement?.classList.contains("body") && holder?.hasAttribute("data-tabs") ? holder : null;
}

/** Whether a section's body is shown: a tab while it is the one picked, a
 *  toggled section while it is open, any other always. */
function shown(section: Element): boolean {
  if (tabsOf(section)) return section.hasAttribute("data-active");
  if (section.hasAttribute("data-toggle")) return section.hasAttribute("data-open");
  return true;
}

/** Hides or shows a section's body, as its attributes now say. */
function paint(section: Element): void {
  const body = bodyOf(section);
  const open = shown(section);
  if (body) {
    if (open) body.removeAttribute("hidden");
    else body.setAttribute("hidden", "until-found");
  }
  section.firstElementChild?.setAttribute("aria-expanded", String(open));
}

/** Shows `tab`, and no other tab of its section. */
function pick(tab: Element): void {
  const body = tab.parentElement;
  if (!body) return;
  for (const other of body.children) {
    if (other.tagName !== "SECTION") continue;
    other.toggleAttribute("data-active", other === tab);
    paint(other);
  }
}

/** Opens a toggled section, or closes it. */
function flip(section: Element, open = !section.hasAttribute("data-open")): void {
  section.toggleAttribute("data-open", open);
  paint(section);
}

/** What a press on a section's heading does: shows a tab, or opens or
 *  closes a toggled section. False when the heading is neither's. */
function press(heading: Element): boolean {
  const section = heading.parentElement;
  if (!section || section.tagName !== "SECTION" || section.firstElementChild !== heading) return false;
  if (tabsOf(section)) pick(section);
  else if (section.hasAttribute("data-toggle")) flip(section);
  else return false;
  return true;
}

if (note) {
  const moving = [...note.querySelectorAll("section")].filter((s) => tabsOf(s) || s.hasAttribute("data-toggle"));
  for (const section of moving) {
    const heading = section.firstElementChild;
    if (!heading) continue;
    heading.setAttribute("role", "button");
    heading.setAttribute("tabindex", "0");
    paint(section);
  }
  // Hidden until found from here on, not outright: the page's styles go by this.
  note.setAttribute("data-live", "");

  note.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    // A link in a heading is followed, and words being selected stay selected.
    if (!target || target.closest("a") || !getSelection()?.isCollapsed) return;
    const heading = target.closest("h1, h2, h3, h4, h5, h6");
    if (heading && note.contains(heading)) press(heading);
  });
  note.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = event.target as Element | null;
    if (target?.getAttribute("role") === "button" && press(target)) event.preventDefault();
  });
  // A find in the page landed in a hidden body: the browser shows it, and
  // its tab is picked, or its section opened, to match.
  note.addEventListener(
    "beforematch",
    (event) => {
      const section = (event.target as Element | null)?.parentElement;
      if (!section || section.tagName !== "SECTION") return;
      if (tabsOf(section)) pick(section);
      else if (section.hasAttribute("data-toggle")) flip(section, true);
    },
    true,
  );
}
