// A part of the document area tells its scroller how tall it is.

import { useLayoutEffect, type RefObject } from "react";

/** The element's height, as the CSS variable `name` on its parent: the
 *  document's scroller (`.editor-wrap`), where a note is a viewport tall less
 *  what stands above and below it, so a short one doesn't scroll. Gone with
 *  the element. */
export function useHeightVar(ref: RefObject<HTMLElement | null>, name: string) {
  useLayoutEffect(() => {
    const el = ref.current;
    const wrap = el?.parentElement;
    if (!el || !wrap) return;
    const observer = new ResizeObserver(() => wrap.style.setProperty(name, `${el.offsetHeight}px`));
    observer.observe(el);
    return () => {
      observer.disconnect();
      wrap.style.removeProperty(name);
    };
  }, [ref, name]);
}
