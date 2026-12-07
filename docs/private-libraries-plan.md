# Private libraries, what is left — the plan (not built)

Not built: making and managing a private library in the apps. Delete this file once step 4 is built; the rules move to `cloud.md`, `cloud-people-agents.md`, `cloud-worker/README.md`, `ios.md` and `architecture.md` as each step lands.

Built on step 1: the worker, the engine and `doklin` know a private library (a space of kind `team`), and the Mac, the browser and the iPhone show one and work inside it. No app makes one. Its rules are in [`cloud.md`](cloud.md) *Sections*, [`cloud-people-agents.md`](cloud-people-agents.md) *Spaces* and *Agents*, [`cloud-worker/README.md`](../cloud-worker/README.md) *Spaces*, [`ios.md`](ios.md) and [`architecture.md`](architecture.md). Each step below changes those, and this file loses the step.

## What people get

A named section at the top of the tree, beside Library, with its own people: `Founders`. Library stays everyone's. A person's own files stay theirs until they share them, where they are.

## Decided

By the user, 2026-12-05:

1. Private libraries sit beside Library: a named top-level section with its own people, owned by the workspace and by none of them.
2. Sharing from My files stays in place. "Shared with me" is hidden while it is empty.
3. Anyone in the workspace can make one.
4. To people outside it, it does not exist.
5. One left with nobody is kept 30 days, and the superadmin can take it over.
6. It is called a "private library", and shown by its own name with a lock.

Mine, not yet objected to:

- Four steps, one pull request each. Step 1 was the one release every device had to take (`mandatory`); the rest are ordinary releases.
- The superadmin's two routes are gated by an action of their own, `libraries.recover`, not `workspace.manage`: taking over a library is no part of running the domain.
- A library left with nobody is in the superadmin's list and is never a banner on a closed phone.

## Step 2: Mac and browser

Where a person first makes one. The Mac and the browser share these components.

- ***New library…*** in the File menu and on the Library heading's menu: a name and the people, with the Share dialog's people picker. Its one line: "Only the people you pick can open it. To everyone else it does not exist." `backend.cloud.libraryNew` is there already (`cloud_library_new`; in a browser `Workspace.makeLibrary`, one request, no files to carry).
- **The heading's menu**: *People…*, *Rename…* (`libraryRename`), *History…*, *Recently deleted*, *Delete library…*.
- ***People…*** reuses the Share dialog's list: add, remove, leave. The last person is told to add someone or delete the library (the worker's `409` says so already).
- **Moves.** A library's heading is a drop target; a library itself is never dragged. A move into or out of one asks first when more people gain access (`widerAudience` words it already).
- **Shared marks.** A folder inside a library shows as shared only when someone outside the library is on it. Its list is kept, so moving it out leaves it shared as it was.
- **Deleted libraries** are listed in Library's *Recently deleted* for the people who can restore them (the poll lists a deleted one to its people; step 1 lists it nowhere). The superadmin also sees the ones left with nobody there (`GET /api/spaces/unowned`), with *Take over* (`POST /api/spaces/<id>/adopt`). Choosing an `unowned` notification opens that list; until then it says the library is kept 30 days (`notificationNotHere`).
- ***New library…* is offered only when the domain's worker is new enough to take one**: name the `WORKER_VERSION` of the worker the domain was updated to after step 1's iPhone build became the minimum. A domain that has not updated cannot make one, so no phone on an old build can meet one.

Checks: `drive-sections` and `drive-web` with two people in a library and one outside it — the outsider's tree, search, links and notifications never show it. `drive-people` covers the people list.

## Step 3: iPhone and iPad

The same on the phone and the tablet, in the Mac's words.

- *New library…* and the heading's menu in the tree (`BrowseView`).
- The people sheet, built on `ShareSheet.swift`.
- The move prompts, deleted libraries in *Recently deleted*, and *Take over* for the superadmin.
- The People journey of the UI tests gains a library.

Needs a TestFlight build made by hand.

## Step 4: moving in

- **The offer.** After *New library…*, and from the heading's menu, the app lists the shared folders and documents this person owns whose people are exactly the library's other people. Each is ticked, and *Move* moves them. Each move is the ordinary move: the engine tells the domain the share sits in the library now (`moved_share`), which uploads no file.
- **doklin.cc.** The "For everyone, or only a few" passage gains private libraries. Proposed: "Library is the whole team's. A private library is for the few you pick. Your own files stay yours until you share them."
- **Agents.** *Copy instructions for agents* and the login prompt (`src/cloudPrompts.ts`, the iPhone's `Agents.swift`: change both) gain one clause: a private library goes by its own name, such as `Founders/`. Whoever pasted the old instructions copies them again.

## Release order

1. Step 1 is merged. Every device must have it before anybody makes a library, so a release from it on is marked mandatory: its own, by the `mandatory` label on its pull request, or the one item 3 cuts, with *mandatory* ticked. The domain keeps its old worker, so nothing changes for anybody yet.
2. An iPhone build from `main` goes on TestFlight.
3. The iPhone's minimum is set to that build with *Run workflow* ([release.md](release.md)), *mandatory* ticked too unless step 1's release was. That cuts a second release, and its worker is the one for the next item.
4. The domain's worker is updated. From here an older Mac app, `doklin` or iPhone build is told to update.
5. Steps 2, 3 and 4 merge after that as ordinary releases. Step 3 needs another TestFlight build.

Step 2 is written after item 3 and names that worker's version as the oldest that may take a new library.

## Traps

- **A library made while the domain runs an old worker**: *New library…* is offered only above a named worker version (step 2).
- **A shared folder moved into a library looks shared with the library's own people**: the mark counts only people outside the library (step 2).
- Several contracts this touches are written in more than one place, and each says "change both": the kind of a section, the names no library carries (`RESERVED_TOPS`), where a section sits on a device, how a taken name is resolved, who can open a place, and the words of the Share dialog and its iPhone sheet.
