// Crepe made of the features Doklin's editors use, and of nothing else.
//
// Crepe's own class imports every feature it has, used or not: the MDX
// editor, the AI's prompts, the top bar and the table (a table is Doklin's
// own, src/tables.ts), close to half a megabyte in each editor's download.
// Its builder takes features one by one, each from a module of its own, so
// an editor here is the builder with the features below, in Crepe's order.
// An editor turns one off by name, as with Crepe (`features`), and configures
// one the same way (`featureConfigs`), over Doklin's defaults (`DEFAULTS`).

import { languages } from "@codemirror/language-data";
import { CrepeFeature, type CrepeConfig } from "@milkdown/crepe";
import { CrepeBuilder } from "@milkdown/crepe/builder";
import { blockEdit } from "@milkdown/crepe/feature/block-edit";
import { codeMirror } from "@milkdown/crepe/feature/code-mirror";
import { cursor } from "@milkdown/crepe/feature/cursor";
import { imageBlock } from "@milkdown/crepe/feature/image-block";
import { latex } from "@milkdown/crepe/feature/latex";
import { linkTooltip } from "@milkdown/crepe/feature/link-tooltip";
import { listItem } from "@milkdown/crepe/feature/list-item";
import { placeholder } from "@milkdown/crepe/feature/placeholder";
import { toolbar } from "@milkdown/crepe/feature/toolbar";
import { editorViewCtx, EditorViewReady } from "@milkdown/kit/core";
import type { MilkdownPlugin } from "@milkdown/kit/ctx";

const PARTS = {
  [CrepeFeature.Cursor]: cursor,
  [CrepeFeature.ListItem]: listItem,
  [CrepeFeature.LinkTooltip]: linkTooltip,
  [CrepeFeature.ImageBlock]: imageBlock,
  [CrepeFeature.BlockEdit]: blockEdit,
  [CrepeFeature.Placeholder]: placeholder,
  [CrepeFeature.Toolbar]: toolbar,
  [CrepeFeature.CodeMirror]: codeMirror,
  [CrepeFeature.Latex]: latex,
} as const;

type Part = keyof typeof PARTS;

/** What every editor's features start from. */
const DEFAULTS: { [P in Part]?: NonNullable<CrepeConfig["featureConfigs"]>[P] } = {
  // Code blocks know every language CodeMirror can load, as in Crepe.
  [CrepeFeature.CodeMirror]: { languages },
  // A numbered list is numbered as its Markdown is, at every depth: Crepe
  // would letter a list in a list (a., b.) and number one in that (i., ii.).
  [CrepeFeature.ListItem]: { orderedListMarkers: ["decimal"] },
};

/** An editor that closes closes its view with its first part. Milkdown takes
 *  the parts away at once and destroys the view some moments later: a view
 *  told something in between (its file's workspace is no longer the window's)
 *  would draw itself without them and throw, and an error thrown inside a
 *  React effect takes the whole window with it. */
const viewClosesFirst: MilkdownPlugin = (ctx) => async () => {
  await ctx.wait(EditorViewReady);
  return () => ctx.get(editorViewCtx).destroy();
};

export { CrepeFeature };
export type Crepe = CrepeBuilder;

/** An editor of every feature above but the ones `features` turns off. */
export function makeCrepe({
  features = {},
  featureConfigs = {},
  ...builder
}: Omit<CrepeConfig, "features"> & { features?: Partial<Record<Part, false>> }): Crepe {
  const crepe = new CrepeBuilder(builder);
  crepe.editor.use(viewClosesFirst);
  for (const part of Object.keys(PARTS) as Part[]) {
    if (features[part] === false) continue;
    const config = { ...DEFAULTS[part], ...featureConfigs[part] };
    crepe.addFeature(PARTS[part] as Parameters<CrepeBuilder["addFeature"]>[0], config);
  }
  return crepe;
}
