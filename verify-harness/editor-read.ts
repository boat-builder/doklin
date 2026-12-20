// How the editor reads a note's markdown, for comments.test.mjs in Node:
// Milkdown's own remark (the processor it makes before any plugin), with the
// comments' plugin from src/criticMark.ts, which every editor (the Mac's, the
// browser's, the iPhone's page) parses through. No page, no editor: only the
// tree the parser makes and the comments' passes over it.
import { Container } from "@milkdown/kit/ctx";
import { remarkCtx } from "@milkdown/kit/core";
import { criticComments } from "../src/criticMark";

const remark = remarkCtx.create(new Container().sliceMap).get();

/** The tree the editor reads `md` as: places in it are the note's own. */
export function readNote(md: string): unknown {
  const processor = remark().use(criticComments);
  return processor.runSync(processor.parse(md), md);
}
