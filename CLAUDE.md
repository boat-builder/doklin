# Doklin

macOS-only (Apple Silicon) Tauri 2 markdown editor. `src/` React + Milkdown
Crepe frontend (`src/web/`: the same frontend in a browser, served by the
worker at `/app`), `src-tauri/` Rust backend, `engine/` the sync engine and
version store (Rust, no Tauri: the Mac and iPhone apps both build it in),
`cloud-worker/` Cloudflare Worker, `cli/` the `doklin` command, `ios/` the
iPhone and iPad app with its notification extension (Swift, built from Xcode
by hand), `site/` the doklin.cc product page (static, deployed by
`.github/workflows/site.yml`), `relay/` the push.doklin.cc Worker that passes
sealed notifications to Apple (deployed by `.github/workflows/relay.yml`).

## Commands

```sh
pnpm install && pnpm tauri dev                 # run the app
pnpm build && pnpm lint                        # typecheck + build the frontend, eslint
(cd engine && cargo test --workspace)          # Rust: the sync engine, versions, the C interface
cd src-tauri && cargo test --lib               # Rust: the Mac app's own (tree, untitled)
scripts/ios-release.sh                         # on a Mac: the latest release's iPhone app to TestFlight
pnpm typecheck:worker && pnpm test:worker      # the cloud worker
pnpm typecheck:relay && pnpm test:relay        # the push relay
(cd cli && cargo build --release && cargo test) # the CLI
node verify-harness/drive-ios.mjs             # the iOS app's core against a harness worker
node verify-harness/drive-ios.mjs --app       # the iOS app in a simulator (a Mac with Xcode)
node verify-harness/drive-web.mjs             # the browser version, built, against a harness worker
node verify-harness/drive-open.mjs            # doklin.cc's link page (site/public/open.html)
```

`swift test --package-path ios/DoklinKit` links the engine: `scripts/ios-engine.sh
host` first, and `-Xlinker -L$PWD/ios/Engine/host` (drive-ios.mjs does both).

`verify-harness/drive-*.mjs` drive real `src/` components in Chromium with
Tauri IPC stubbed: `(cd verify-harness && npm install)` once, a vite server on
`:1420` (`pnpm exec vite --port 1420 --strictPort`), then `node <driver>`.

## Rules

- A merge to `main` releases no app: a release is cut by hand (Run workflow on
  `release.yml`) and ships every app at once, the iPhone's from a Mac with
  `scripts/ios-release.sh`. A push to `main` that touches `site/` puts it on
  doklin.cc, and one that touches `relay/` on push.doklin.cc.
- The frontend never `fetch`es. The cloud engine in Rust is the only code that
  holds a token or talks to a domain. In a browser the one module that
  fetches is `src/web/http.ts`, and it holds no token.
- The UI asks `src/backend.ts`. Only `src/mac/` imports Tauri; `src/web/`
  answers it in a browser.
- Contracts mirrored in two places say "change both" on both sides — change both.
- A number with one source is parsed from it, never retyped.
- macOS-specific Rust is tagged `macOS-only`.
- User-facing errors are sentences.

## Docs

Read a doc only when the change is in its area.

| Area | Doc |
|---|---|
| App shell, `src/backend.ts`, `src/web/`, saving, tabs, windows, editor, frontmatter, mentions, the Notifications list, a note's sections, parts, title and tags in the editor, drawing a view and its switch (`src/viewSections.ts`, `viewDraw.ts`, `noteHead.ts`) | `docs/architecture.md` |
| `engine/` (not `versions/`), `src-tauri/src/engine.rs`, `src/cloud.ts`, sync | `docs/cloud.md` |
| Publishing, public pages | `docs/cloud-publishing.md` |
| The Drive (files that are not documents): its rules, tables, routes, `doklin drive`, uploads, replacing, sharing, file types, the apps' Drive and viewer, links, comments, tags, files in notes and on pages, the sweep | `docs/drive.md` |
| People, spaces, leases, notifications, agents, webhooks, document API, a browser's sign-in and routes, `cli/` | `docs/cloud-people-agents.md` |
| Worker routes, bucket, D1, the file list | `cloud-worker/README.md` |
| `engine/src/versions/`, history | `docs/versioning.md` |
| Custom views: the `.view` file and how it travels with its note, the structure a view sees, its selectors and stylesheet, the fit check, what drawing a view sets, islands (`src/viewFile.ts`, `viewSelector.ts`, `viewFit.ts`, `viewValues.ts`, `viewTokens.ts`, `viewIslands.ts`, `public/island.html`) | `docs/views.md` |
| `ios/`, `scripts/ios-colors.mjs` | `docs/ios.md` |
| `.github/workflows/`, updater | `docs/release.md` |
| Building live sync (deferred, not built): the Durable Object doorbell | `docs/live-sync-plan.md` |
| Removing the one-time move from `Private/` and `Restricted/`, those two names, and `LIBRARIES_FROM` (not done, waits a few weeks) | `docs/legacy-removal-plan.md` |
| Building what is left of notifications (not built): Request access, the email digest, a browser's push | `docs/notifications-plan.md` |
| Building links phase 2 (not built): `[[`, the iPhone's link preview | `docs/links-phase2-plan.md` |
| Building backup hardening (not built): limits on removing cloud history, scheduled export | `docs/backup-hardening-plan.md` |
| Building the MCP server for chat apps, and agents signing in through it (not approved, not built) | `docs/mcp-plan.md` |
| Building custom views (not built past the format, sync, `--view`, the editor's sections, drawing and islands on every app, public pages, and html kept readable and never written while people move off it): removing HTML documents | `docs/custom-views-plan.md` |

Docs hold rules, shared formats and traps — nothing else. Update one when a
change alters those; never add history, "as built" notes or test walkthroughs.
The one exception is a `*-plan.md`: a design that is not built yet, read only
to build it, and deleted once it is.
