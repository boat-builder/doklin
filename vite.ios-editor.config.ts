// The iPhone's note editor (src/ios-editor/): built into ios/Editor/, which
// scripts/ios-editor.sh copies into the app. The app serves it from a scheme
// of its own (`doklin-editor://app/`), so its paths are absolute and its
// chunks load as modules. Nothing in it fetches: the app blocks every load
// that is not its own.
//
// Beside it goes the sealed page a custom view's islands are drawn in
// (public/island.html, src/viewIslands.ts), as it is: the page frames it
// from `/island.html`.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const islandPage = fileURLToPath(new URL("public/island.html", import.meta.url));

export default defineConfig({
  root: "src/ios-editor",
  base: "/",
  logLevel: "warn",
  publicDir: false,
  plugins: [
    {
      name: "island-page",
      generateBundle() {
        this.emitFile({ type: "asset", fileName: "island.html", source: readFileSync(islandPage) });
      },
    },
  ],
  build: {
    outDir: "../../ios/Editor",
    emptyOutDir: true,
    target: "safari18",
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 4000,
    reportCompressedSize: false,
  },
});
