# Agents in mentions and person tags — the plan (not built)

Not built. Delete this file once it is built; the rules move to `architecture.md` *Mentions* and *Tags*, `cloud-people-agents.md`, `cloud.md` and `cloud-worker/README.md`.

Today an `@` mention and a person tag name a person, never an agent: the mention list (`src/docPeople.ts`, `Mentions.swift`) offers people only, a person tag refuses an agent's name (`personRefusal`), and a notification is a member's (`notifications.member_id`). Agents make and change documents, so *Created by* and *Edited by* already name them, and search finds by them (`personFilters` with `agents`).

## Decided

By Sherin, 2026-12-16:

1. An agent is in both mentions and person tags, or in neither. Agents in tags but not in mentions is not a place to stop at.
2. Deferred for now: it needs an agent inbox, which is the bigger part. This file is what building it takes.

## What it takes

- **An agent's inbox.** A mention or a tag means something only if the agent hears of it. `notifications.member_id` takes an agent's id (`a-…`) beside a member's; the worker writes `mention` and `tagged` rows for an agent as it does for a person, and only while the agent can open the document (its person's sections, or a workspace agent's scopes). Agents read them with the token they already have: `GET /api/agent/notifications[?after=]` and `POST /api/agent/notifications/read {ids}`.
- **The CLI.** `doklin inbox` lists them (`--json`, `--unread`), `doklin inbox read <id>…` marks them, and `doklin inbox --wait [--timeout s]` blocks until one comes: a long poll on the same route, so an agent can be told to work when it is mentioned. `doklin help agent` says to look there.
- **Who is named.** A sidecar's person record already holds a member id (`{t: "person", id, member}`); an agent's record holds its agent id in `member`. A record's name is the agent's name as the directory says it, folded as a person's is. Two of one name (an agent called "Maya Chen" and Maya Chen) are told apart in the app's list only, as two people are: the CLI refuses such a name, listing who has it.
- **The lists.** The `@` list and a person tag's picker offer agents after people, each marked as an agent and whose it is ("Maya's Scout"): the directory rows `cloud_directory` already gives. A workspace agent is offered too; `me` stays a person.
- **Rules that change.** `personRefusal` takes an agent's name; `taggedPeople` and `newlyTagged` count agents; `peopleOf` gains a sibling that keeps agents for mentions; the tags fixture gains agent cases (held by `src/tags.ts`, `Tags.swift`, `engine/src/cloud/tags.rs`).
- **Removal.** A removed agent is shown as a removed person is: the line keeps its words, the chip goes grey, a filter by its old name still finds it, and nothing is sent to it.
- **Every surface.** Mac, browser, iPhone (lists, chips, notification rows naming an agent as `WhoWords` does) and the CLI (`doklin comment` and `doklin tag` take an agent's name). Push and banners stay people's: an agent reads its inbox.

## Edge cases to settle when building

- May anybody mention somebody else's personal agent, or only its person? (Proposed: anybody who can open the document; the agent's person sees the mention in the document as usual.)
- An agent mentioned in a document it cannot open gets nothing, as a person does; the writer is told who can't open it, as for a person.
- An agent's own writes never notify itself.
