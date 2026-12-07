# Private libraries, what is left — the plan (not built)

Not built: making and managing a private library in the apps. Each step below leaves this file as it is built, and the file is deleted with the last one.

Every app already shows a private library and works inside one, and no app makes one. The rules of that are in [`cloud.md`](cloud.md) *Sections*, [`cloud-people-agents.md`](cloud-people-agents.md) *Spaces* and *Agents*, [`cloud-worker/README.md`](../cloud-worker/README.md) *Spaces*, [`ios.md`](ios.md) and [`architecture.md`](architecture.md). Each step changes those.

## What people get

A named section at the top of the tree, beside Library, with its own people: `Founders`. Library stays everyone's. A person's own files stay theirs until they share them, where they are.

## Decided

By the user, 2026-12-05, as far as it shapes what is left:

- Anyone in the workspace can make a private library.
- To people outside it, it does not exist.
- One left with nobody is kept 30 days, and the superadmin can take it over.
- It is called a "private library", and shown by its own name with a lock.

Mine, not yet objected to: three steps, one pull request each, all ordinary releases.

## Step 2: Mac and browser

Where a person first makes one. The Mac and the browser share these components.

- ***New library…*** in the File menu and on the Library heading's menu: a name and the people, with the Share dialog's people picker. Its one line: "Only the people you pick can open it. To everyone else it does not exist." `backend.cloud.libraryNew` is there already (`cloud_library_new`; in a browser `Workspace.makeLibrary`, one request, no files to carry).
- **The heading's menu**: *People…*, *Rename…* (`libraryRename`), *History…*, *Recently deleted*, *Delete library…*.
- ***People…*** reuses the Share dialog's list: add, remove, leave. The last person is told to add someone or delete the library (the worker's `409` says so already).
- **Moves.** A library's heading is a drop target; a library itself is never dragged. A move into or out of one asks first when more people gain access (`widerAudience` words it already).
- **Shared marks.** A folder inside a library shows as shared only when someone outside the library is on it. Its list is kept, so moving it out leaves it shared as it was.
- **Deleted libraries** are listed in Library's *Recently deleted* for the people who can restore them (the poll lists a deleted one to its people; no screen lists it yet). The superadmin also sees the ones left with nobody there (`GET /api/spaces/unowned`), with *Take over* (`POST /api/spaces/<id>/adopt`). Choosing an `unowned` notification opens that list; until then it says the library is kept 30 days (`notificationNotHere`).
- ***New library…* is offered only when the domain's worker is new enough to take one**: name the `WORKER_VERSION` of the worker the domain was updated to after the iPhone build of *Release order* became the minimum. A domain that has not updated cannot make one, so no phone on an old build can meet one.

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

The release that taught every app to show a library is mandatory. Before step 2 merges:

1. An iPhone build from `main` goes on TestFlight.
2. The iPhone's minimum is set to that build with *Run workflow* ([release.md](release.md)). That cuts a release, and its worker is the one for the next item.
3. The domain's worker is updated. From here an older Mac app, `doklin` or iPhone build is told to update.

Steps 2, 3 and 4 merge after that as ordinary releases. Step 2 is written after item 2 and names that worker's version as the oldest that may take a new library. Step 3 needs another TestFlight build.

## Traps

- **A library made while the domain runs an old worker**: *New library…* is offered only above a named worker version (step 2).
- **A shared folder moved into a library looks shared with the library's own people**: the mark counts only people outside the library (step 2).
- Several contracts this touches are written in more than one place, and each says "change both": the kind of a section, the names no library carries (`RESERVED_TOPS`), where a section sits on a device, how a taken name is resolved, who can open a place, and the words of the Share dialog and its iPhone sheet.
