// Where a document's comment cards stand: beside it, or over it.
//
// Beside it, in a column of their own at the pane's right edge
// (`--comments-gutter`, App.css), while the room that column leaves still
// holds the note's column at a width that reads: its side padding
// (`--doc-side`, where the block handle stands) and at least `READABLE` of
// its measure (`--doc-measure`, times the zoom). In a narrower pane, half a
// window or a small one, the column would leave the text a few words a line.
// There the cards lie over the document instead: each thread is a marker in
// a lane at the pane's edge (`--comments-lane`), the text keeps the column it
// has with no comments, and the thread that is open shows its card over the
// text, under its marker (`CommentsRail`'s `over`). A note (Editor.tsx) and an
// html page (HtmlView.tsx) go by this one rule.
//
// Only the pane's width and the zoom move the answer, so it is asked again
// when the pane changes size and when the zoom changes (on `<html>`,
// App.tsx), never as anything is typed. Css cannot be asked: its one way to
// know a pane's width, a container query, has WebKit style every element of
// the note again whenever the pane changes size (tablePane.ts). The pane's
// own box is measured, its scrollbar included, so a scrollbar that comes and
// goes with the change it makes cannot turn the answer back.
//
// `said` is called from a ResizeObserver's callback, while the page answers
// its observers: it may set the pane's classes, but must not have React
// render there and then (`flushSync`). That renders every update the app
// has waiting too (the split's divider one drag step further), and a pane
// that changes size in the middle of the page's answer is one the page
// cannot tell its observers about that round: a ResizeObserver loop error.

/** The least of the measure the text keeps beside the cards' column: about
 *  45 characters, where a line still reads. */
export const READABLE = 0.6;

/** Whether the cards have the room beside the document in `pane`. */
export function cardsBeside(pane: HTMLElement): boolean {
  const set = getComputedStyle(pane);
  const length = (name: string) => parseFloat(set.getPropertyValue(name));
  const zoom = parseFloat(set.getPropertyValue("--doc-zoom")) || 1;
  const needs = length("--comments-gutter") + 2 * length("--doc-side") + READABLE * length("--doc-measure") * zoom;
  // A host without the app's styles has no lane either: the column, as ever.
  return !Number.isFinite(needs) || pane.offsetWidth >= needs;
}

/** Where the cards stand in `pane` now (`beside`), and `said` each time
 *  that changes from then on; `stop` stops it. */
export function watchCardsRoom(pane: HTMLElement, said: (beside: boolean) => void): { beside: boolean; stop: () => void } {
  let beside = cardsBeside(pane);
  const ask = () => {
    const now = cardsBeside(pane);
    if (now === beside) return;
    beside = now;
    said(now);
  };
  const sizes = new ResizeObserver(ask);
  sizes.observe(pane, { box: "border-box" });
  const zoom = new MutationObserver(ask);
  zoom.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
  return {
    beside,
    stop: () => {
      sizes.disconnect();
      zoom.disconnect();
    },
  };
}
