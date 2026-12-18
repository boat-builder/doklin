// The size an embed is drawn at (docs/drive-plan.md, *Files in notes*): a
// part of the size it has by itself, kept in its link's title as Crepe
// writes a picture's ("0.60"). Read by the editor (driveEmbed.ts,
// driveEmbedView.ts) and by a published page (cloud-worker/src/pageFiles.ts);
// the iPhone reads the same (`DriveEmbed.ratio`, Block.swift: change both).

/** How small and how large a block is resized: a part of the size it has
 *  by itself (its own, never wider than the column). */
export const RATIO_MIN = 0.2;

/** The ratio a block's title says: 1 for none, and for a title that is not
 *  a ratio (a picture's title written by hand), which is kept as written. */
export function ratioOf(title: string): number {
  if (!/^\d+(\.\d+)?$/.test(title.trim())) return 1;
  const ratio = Number.parseFloat(title);
  return Number.isFinite(ratio) && ratio > 0 ? Math.min(1, Math.max(RATIO_MIN, ratio)) : 1;
}

/** A ratio as the title holds it, as Crepe writes a picture's: "0.60". A
 *  block at its own size has no title. */
export const ratioTitle = (ratio: number): string => (ratio >= 0.995 ? "" : Math.max(RATIO_MIN, ratio).toFixed(2));
