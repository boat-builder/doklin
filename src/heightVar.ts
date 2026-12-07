// A part of the document area tells its scroller how tall it is.

import { useLayoutEffect, type RefObject } from "react";

/** The element's height, as the CSS variable `name` on its parent: the
 *  document's scroller (`.editor-wrap`), where a note is a viewport tall less
 *  what stands above and below it, so a short one doesn't scroll. Gone with
 *  the element.
 *
 *  The height is the one the observer was handed, never asked of the page
 *  here: the variable is every element's in the note to take, so setting it
 *  has all of them styled again, and a part that then asked for its own
 *  height would have that done on the spot, once for each part. */
export function useHeightVar(ref: RefObject<HTMLElement | null>, name: string) {
  useLayoutEffect(() => {
    const el = ref.current;
    const wrap = el?.parentElement;
    if (!el || !wrap) return;
    let said = "";
    const observer = new ResizeObserver((entries) => {
      const box = entries[entries.length - 1]?.borderBoxSize?.[0];
      if (!box) return;
      // As `offsetHeight` says it: whole pixels.
      const height = `${Math.round(box.blockSize)}px`;
      if (height === said) return;
      said = height;
      wrap.style.setProperty(name, height);
    });
    observer.observe(el, { box: "border-box" });
    return () => {
      observer.disconnect();
      wrap.style.removeProperty(name);
    };
  }, [ref, name]);
}
