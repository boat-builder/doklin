# Removing what only old devices and old workers need — the plan (not done)

Three things in the code serve only a device or a domain that has not been
updated lately. The user chose on 2026-12-07 to keep them for a few weeks and
remove them then. This file is deleted when they are gone.

Each removal was written and checked once (engine, worker, typecheck and lint
green), so the lists below are complete as of v0.1.190. Search again before
trusting them: `ONE-TIME`, `from_library`, `fromLibraryLayout`,
`layoutMoved`, `LIBRARIES_FROM`, `RENAMED`.

## 1. The one-time move from `Private/` and `Restricted/`

A folder the build before sharing in place laid out (`layout: "library"`,
v0.1.154 and older) is brought to today's layout as the app starts, and what
the apps stored by path follows.

**Before removing:** every device has opened a build from v0.1.155 on. A
device that has not keeps its files on disk and does not sync: its person
disconnects the folder and downloads the workspace again, and moves across by
hand anything in the old folder that never synced.

**What goes:**

- `engine/src/cloud/layout.rs`: the module doc's last paragraph, `BEFORE`,
  `NAMES_TAKEN`, their arms in `ready` and `begin`, and everything under
  *ONE-TIME* (`moved_rel`, `from_library`). `NEWER` becomes one sentence for
  any layout this build does not know, since an old one is then unknown too:
  "This folder is laid out in a way this version of Doklin can't sync. Update
  Doklin. If it is up to date, disconnect the folder in Cloud settings and
  download the workspace again." The test
  `a_folder_not_in_the_library_layout_is_never_synced` reads that sentence.
- `engine/src/cloud/mod.rs`: `layout_moved`, the call in `init`, the call in
  the resume, `cloud_layout_moved`. `engine/src/command.rs`: its command.
  `src-tauri/src/cloud.rs` and `lib.rs`: its Tauri command.
- `engine/src/cloud/tests.rs`: the *ONE-TIME* block (three tests and
  `folder_before_sharing_in_place`).
- `src/cloud.ts` `fromLibraryLayout`; `src/backend.ts` and
  `src/mac/backend.ts` `layoutMoved`; `src/App.tsx` the *ONE-TIME* block
  (`fromLibrary`, `moveStoredPathsFromLibrary`), its branch in
  `moveIntoLibrary`, and `renamed` and `fromBefore` at startup;
  `src/Sidebar.tsx` `moveTreeViewFromLibrary`; `verify-harness/cloud.html`
  the `cloud_layout_moved` case.
- The iPhone: `Sections.fromLibraryLayout`, `TreeModel.moveFromLibraryLayout`,
  `SeenStore.moveFromLibraryLayout`, `Workspaces.followLayoutMoved` and its
  call, and `testAPathStoredUnderTheOldLayoutFollowsItsFolder`.
- Docs: the *ONE-TIME* lines in `cloud.md` and `ios.md`.

## 2. The names `Private` and `Restricted`

No private library may be called either, and an agent that names a path under
one is told what it is called now. Both exist only beside the move above.

**What goes, with 1:**

- `RESERVED_TOPS` holds the three sections' names and nothing else
  (`engine/src/cloud/space.rs` ⇄ `cloud-worker/src/layout.ts`, change both).
- `cloud-worker/src/agentPlace.ts`: `RENAMED` and its use. Such a path is then
  in no section, and is told so like any other.
- Tests: the two names in the engine's and the worker's lists of refused
  library names; the engine test that renames a library's folder to `Private`
  uses a name still reserved (`Shared with me`); the worker's three
  `Private/…` and `Restricted/…` cases; `drive-cli.mjs`'s "a path under a
  section's old name" check.
- Docs: `cloud.md` and `cloud-worker/README.md` where they say "the two an
  older layout had", and the README's sentence on `Private/…`.
- A rule of the worker changes, so `WORKER_VERSION` goes up by one.

## 3. `LIBRARIES_FROM`

*New private library…* is offered only on a domain whose worker is at least
50. Workers 45 to 49 take the request and still answer iPhone builds 9 to 11,
which cannot show a library. A worker below 45 refuses the request itself.

**Before removing:** no domain is left on a worker from 45 to 49, or nobody
on one has an iPhone build older than 12.

**What goes:**

- `cloud-worker/src/version.ts` the constant; `vite.config.ts` and
  `src/vite-env.d.ts` its line; `engine/build.rs`, `engine/src/cloud/mod.rs`
  and the `libraries_from` command.
- `src/cloud.ts` `mayMakeLibrary` and `libraryNeedsWorker`; in `src/App.tsx`
  the check in `openNewLibrary`, and `onNewLibrary` is given wherever the
  workspace syncs.
- The iPhone: `Libraries.mayMake`, `Workspace.mayMakeLibrary`,
  `Workspaces.librariesFrom` and its call at the start, the `if` around the
  menu item in `BrowseView.swift`, and the checks of it in `PeopleTests.swift`
  and `EngineLiveTests.swift`.
- `verify-harness/drive-sections.mjs` step 15: `LIBRARIES_FROM`, `setWorker`
  and what is asserted below the number.
- Docs: the rule in `cloud.md` *Sections in the app*, the last sentence of its
  `WORKER_VERSION` rule, and the mentions in `cloud-people-agents.md` and
  `ios.md`.

## Looked at and kept

Not legacy, so not part of this plan:

- **What an app does with a worker that is behind** ("a worker from before
  push", "from before notifications", "from before tags", no `limits`): a
  domain's admin decides when its worker updates, so an app meets these for as
  long as it is in use.
- **Cleaning a manifest written before the md + html rule**
  (`forget_out_of_scope`, `in_scope`, `engine/src/cloud/unit.rs`): a device's
  state has to let go of those files before any manifest does, or they read
  as deletions.
- **The worker's schema steps** (`cloud-worker/src/schema.ts`): a database
  stores only the number it reached, so a shipped step is never removed.
- **`asked-for-banners`** (`ios/Doklin/Alerts.swift`): iOS keeps what a build
  from before push asked for, whatever build runs now.
