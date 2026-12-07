# Private libraries, what is left — the plan (not built)

Not built: moving shares into a private library. This file is deleted when that is built.

Every app shows a private library, works inside one, and makes and manages one. The rules of that are in [`cloud.md`](cloud.md) *Sections*, [`cloud-people-agents.md`](cloud-people-agents.md) *Spaces* and *Agents*, [`cloud-worker/README.md`](../cloud-worker/README.md) *Spaces*, [`ios.md`](ios.md) and [`architecture.md`](architecture.md). The step below changes those.

## What people get

A named section at the top of the tree, beside Library, with its own people: `Founders`. Library stays everyone's. A person's own files stay theirs until they share them, where they are.

## Decided

By the user, 2026-12-05, as far as it shapes what is left:

- Anyone in the workspace can make a private library.
- To people outside it, it does not exist.
- One left with nobody is kept 30 days, and the superadmin can take it over.
- It is called a "private library", and shown by its own name with a lock.

Mine, not yet objected to: one pull request, an ordinary release.

## Step 4: moving in

- **The offer.** After *New private library…*, and from the heading's menu, on the Mac, in a browser and on the iPhone, the app lists the shared folders and documents this person owns whose people are exactly the library's other people. Each is ticked, and *Move* moves them. Each move is the ordinary move: the engine tells the domain the share sits in the library now (`moved_share`), which uploads no file.
- **doklin.cc.** The "For everyone, or only a few" passage gains private libraries. Proposed: "Library is the whole team's. A private library is for the few you pick. Your own files stay yours until you share them."
- **Agents.** *Copy instructions for agents* and the login prompt (`src/cloudPrompts.ts`, the iPhone's `Agents.swift`: change both) gain one clause: a private library goes by its own name, such as `Founders/`. Whoever pasted the old instructions copies them again.

## Traps

- Several contracts this touches are written in more than one place, and each says "change both": the kind of a section, the names no library carries (`RESERVED_TOPS`), where a section sits on a device, how a taken name is resolved, who can open a place, and the words of the Share dialog and its iPhone sheet.
