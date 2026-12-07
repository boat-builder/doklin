# Private libraries, what is left — the plan (not built)

Not built: making and managing a private library on the iPhone and iPad, and moving shares into one. Each step below leaves this file as it is built, and the file is deleted with the last one.

Every app shows a private library and works inside one, and the Mac and a browser make and manage one. The rules of that are in [`cloud.md`](cloud.md) *Sections*, [`cloud-people-agents.md`](cloud-people-agents.md) *Spaces* and *Agents*, [`cloud-worker/README.md`](../cloud-worker/README.md) *Spaces*, [`ios.md`](ios.md) and [`architecture.md`](architecture.md). Each step changes those.

## What people get

A named section at the top of the tree, beside Library, with its own people: `Founders`. Library stays everyone's. A person's own files stay theirs until they share them, where they are.

## Decided

By the user, 2026-12-05, as far as it shapes what is left:

- Anyone in the workspace can make a private library.
- To people outside it, it does not exist.
- One left with nobody is kept 30 days, and the superadmin can take it over.
- It is called a "private library", and shown by its own name with a lock.

Mine, not yet objected to: two steps, one pull request each, both ordinary releases.

## Step 3: iPhone and iPad

The same on the phone and the tablet, in the Mac's words.

- *New library…* and the heading's menu in the tree (`BrowseView`): *People…*, *Rename…*, *Delete library…*. *New library…* is offered by the Mac's rule (`mayMakeLibrary`, `src/cloud.ts`: the domain's worker is at least `LIBRARIES_FROM`), and its one line is the Mac's (`NEW_LIBRARY_HINT`, `src/LibraryDialog.tsx`).
- The people sheet, built on `ShareSheet.swift`, in the words of the Mac's `LibraryDialog`. The last person is told to add someone or delete the library in the worker's own sentence.
- The move prompts, deleted libraries in *Recently deleted*, and *Take over* for the superadmin (`cloud_libraries_unowned`, `cloud_library_adopt`). Choosing an `unowned` notification opens that list, as the Mac's `openNotification` does; until then the iPhone says how long the library is kept (`NotificationWords.notHere`).
- The editor's page is told of the share or the private library a document is in, so the sentences that say who can open one name a library as the Mac's do (`whoCanOpen` and `pickNotice`, `Links.swift` ⇄ `src/docLinks.ts`). Until then the iPhone's `@` list, in a note and in a comment's field, says "only the people it is shared with" of a document in a library.
- The People journey of the UI tests gains a library.

Needs a TestFlight build made by hand.

## Step 4: moving in

- **The offer.** After *New library…*, and from the heading's menu, the app lists the shared folders and documents this person owns whose people are exactly the library's other people. Each is ticked, and *Move* moves them. Each move is the ordinary move: the engine tells the domain the share sits in the library now (`moved_share`), which uploads no file.
- **doklin.cc.** The "For everyone, or only a few" passage gains private libraries. Proposed: "Library is the whole team's. A private library is for the few you pick. Your own files stay yours until you share them."
- **Agents.** *Copy instructions for agents* and the login prompt (`src/cloudPrompts.ts`, the iPhone's `Agents.swift`: change both) gain one clause: a private library goes by its own name, such as `Founders/`. Whoever pasted the old instructions copies them again.

## Traps

- Several contracts this touches are written in more than one place, and each says "change both": the kind of a section, the names no library carries (`RESERVED_TOPS`), where a section sits on a device, how a taken name is resolved, who can open a place, and the words of the Share dialog and its iPhone sheet.
