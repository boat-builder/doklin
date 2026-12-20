// The names a custom view colours and types itself with (docs/views.md, *The
// stylesheet*), defined for every theme in src/styles/tokens.css. A view's
// stylesheet takes them from the note's page; an island, which is a page of
// its own, is handed their values (src/viewIslands.ts). `doklin help views`
// lists exactly these (cli/src/help.rs, whose test reads this list): change
// both. Every view written relies on them, so a name is never renamed or
// removed, only added.

export const VIEW_TOKENS: readonly string[] = [
  // Text.
  "--text-1",
  "--text-2",
  "--text-3",
  // Surfaces.
  "--canvas",
  "--raised",
  "--sunken",
  "--hover",
  // Lines.
  "--border",
  "--border-strong",
  // The accent.
  "--accent",
  "--link",
  "--on-fill",
  "--accent-wash",
  // States: fills, and as text.
  "--live",
  "--warn",
  "--error",
  "--live-ink",
  "--warn-ink",
  "--error-ink",
  // A series' colours, for bars and charts.
  "--dg-cat-1",
  "--dg-cat-2",
  "--dg-cat-3",
  "--dg-cat-4",
  "--dg-cat-5",
  "--dg-cat-6",
  "--dg-cat-7",
  "--dg-cat-8",
  // Type.
  "--font-text",
  "--font-heading",
  "--font-ui",
  "--font-mono",
  // Corners.
  "--r-sm",
  "--r-md",
  "--r-lg",
];
