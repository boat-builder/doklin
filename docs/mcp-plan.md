# Doklin over MCP, and one sign-in for every agent — the plan (not approved, not built)

Two things: chat apps that can't run a command (Claude, ChatGPT and others) work with a workspace through an MCP server, and an agent that can run `doklin` signs it in through the same connection, so nobody copies a code or a token.

The user put this off on 2026-12-25 without approving it. **Build nothing until the whole plan is approved**, starting with *To decide first*. What it says of other companies' products was checked on 2026-12-25 and moves fast: check it again before building. Delete this file once it is built; the rules move to [`cloud-people-agents.md`](cloud-people-agents.md), [`cloud-worker/README.md`](../cloud-worker/README.md) and [`ios.md`](ios.md).

## Decided

By the user, 2026-12-25:

1. The MCP server is for chat apps that can't run `doklin`. `doklin` stays, for agents that can.
2. **One sign-in flow.** With MCP, an agent signs in through MCP, and `doklin` keeps a short-lived login in its file. There is no other way to sign `doklin` in, such as a browser approval started by `doklin login`.
3. Without MCP, today's sign-in (the pasted code) is good enough and stays as it is.

## To decide first

1. **Is MCP the only way an agent signs in?** Recommended: yes. A script, cron job or CI job with no agent in it can then no longer sign in (*Who this leaves out*). If that is needed, today's sign-in stays and this plan stops.
2. **Does the Mac app go on signing its own terminal in?** Recommended: yes (`terminal.rs`). Nobody copies anything there, and it is what serves commands typed by hand and scripts on that Mac.
3. **A temporary test workspace on the user's Cloudflare account**, deleted afterwards. Claude and ChatGPT reach public addresses only, so the real apps can't be checked without one. The user also adds it once in their own Claude and ChatGPT.

## Why `doklin` stays

In a chat app, everything an agent reads or writes goes through its context. With `doklin`, a script can work on a note the agent never reads. Tokens for the same job, `doklin` measured and MCP computed:

| Job | `doklin` | MCP |
|---|---|---|
| Read a small note | 1,554 | 1,525 |
| Work out something from a table of 1,000 rows | 141 | 24,086 |
| Write that table back | 112 | 25,104 |
| The first line of 100 notes | 69 | 77,993 |

The MCP app keeps its sign-in to itself (in a Claude Code cloud session a proxy outside the sandbox attaches it), so `doklin` can't borrow it and needs a login of its own.

## How it works

1. In Agents, **Connect** opens Claude's *Add custom connector* window with the name and address filled in (`https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=…&connectorUrl=…`). For any other app the person copies one address, `https://<domain>/api/mcp`.
2. The app opens Doklin's approval page. It names the app that asks and the host it goes back to, and the person ticks read, comment, edit and publish. Publish starts unticked, as today. An owner may approve it as a workspace agent instead.
3. When that browser isn't signed in to Doklin, the page opens the Mac or iPhone app and the person approves there. The page shows a short number and the app asks for it, so nobody is led into approving a request they didn't start.
4. The connection is a row in Agents, with each machine it signed `doklin` in on. **Disconnect** ends all of it on the next request.
5. An agent with a terminal calls the tool `sign_in_cli`, gets a one-time code and runs `doklin login <domain> <code>`. When the login ends, `doklin` says to call the tool again, and the agent does so by itself.

**What goes:** the paste prompt (`buildAgentLoginPrompt` and the iPhone's `AgentPrompt`), the login codes the apps mint for agents, and the login kept as a secret (`POST …/logins`, `DOKLIN_LOGIN`). Agents' logins that exist at the update end 14 days after it, and `doklin` then says how to connect.

### How long each thing lasts

| Credential | Where it is | How long |
|---|---|---|
| The app's connection | with the app, never shown to the agent | renews every hour while used; ends after 90 days without use |
| The one-time code | in the agent's chat | 10 minutes, once |
| `doklin`'s login | `credentials.json`, as today | 24 hours |

The numbers are proposals, each kept in one place.

### Who this leaves out

| Who | What happens | What helps |
|---|---|---|
| A script, cron job or CI job with no agent in it | it can't sign in: nothing is there to ask for a code | nothing here, except on a Mac whose terminal the app signs in |
| An agent app that can't add an MCP server with a sign-in | it can't use Doklin | Claude Code, Codex, Grok Build, Grok Bot and OpenClaw all can |
| A cloud sandbox that blocks the workspace's domain | the tools work, `doklin` doesn't | allow the domain once, as today |
| A bot with nobody there, once its connection has ended | it stops until somebody connects it again | the connection lives as long as it is used |
| Claude Code signed in with an API key | it gets no connectors from claude.ai | add the server in Claude Code itself |

Claude's scheduled tasks are covered: they run with their person's connectors, so each run can sign `doklin` in on its new computer.

## The tools

Fifteen, over the functions the document API's routes call (`agentApi.ts`), so scopes, sections and refusals are the same either way:

| Scope | Tools |
|---|---|
| read | `list`, `search`, `read`, `about` (tags, links, addresses), `comments`, `help` |
| comment | `comment` |
| edit | `write`, `edit`, `tag`, `move`, `remove` |
| publish | `publish`, `unpublish` |
| any connection | `sign_in_cli` |

- **A note is plain Markdown both ways**, never wrapped in JSON. Comment markers and table colours stay in the text as in the file.
- A long note comes in parts of at most 40,000 characters (about 10,000 tokens) with its headings, so the agent asks for the part it needs.
- A listing is short text, not JSON. `doklin ls` prints the same kind: make the text in one place if both can use it.
- No file uploads: Claude hands no files to a server added by its address. Drive files are listed, searched and answered as a link.
- `help` is `doklin help`'s topics, from one source (`cli/src/help.rs` today).

## Building it

It runs in the worker and needs no new Cloudflare binding: a worker that updates itself keeps the bindings it was set up with. One worker version and one D1 step, from what `main` has when it is built.

**Sign-in**

- Cloudflare's own library (`workers-oauth-provider`) keeps its state in KV, which existing workspaces don't have. So the sign-in is written here, on D1, beside `agents`, `agent_codes` and `agent_tokens`: a connection is an agent row, and only a credential's sha256 is stored.
- OAuth 2.1 with PKCE `S256`, for MCP `2026-07-28` and the version before it, `2025-11-25`. The older one begins with `initialize`, which the newer one removed.
- **Accept both ways an app introduces itself:** a Client ID Metadata Document (Claude's first choice, only when the metadata says `client_id_metadata_document_supported: true` and lists `none` in `token_endpoint_auth_methods_supported`), and dynamic registration (deprecated, but what Mistral's docs and Grok Bot's users describe). A registration writes a row for whoever asks, so cap them and sweep the ones never approved.
- Reading a metadata document is the worker fetching an address a stranger chose: `https` only, no redirects, a size and a time limit, and the `client_id` inside must equal the address.
- An unauthenticated call to `/api/mcp` is a `401` with `WWW-Authenticate: Bearer resource_metadata="…"`. The metadata's `resource` equals the address exactly as typed, path included.
- `/.well-known/oauth-protected-resource`, the same with `/api/mcp` after it, and `/.well-known/oauth-authorization-server` are answered by the worker, before `handlePublic` (`index.ts`). No page's slug can begin with a dot.
- Redirects are matched exactly, except the port of a loopback one: Claude Code uses a new port each time, on `localhost` and on `127.0.0.1`. claude.ai's is `https://claude.ai/api/mcp/auth_callback`.
- `/token` takes form encoding, not JSON. A refresh token that has ended is answered `invalid_grant`. Claude waits 10 seconds for the discovery, registration and token routes.
- **Trap:** refresh tokens change on each use, and an answer can be lost to Cloudflare's cut-off (`1102`). The one before must work for a short while, or a lost answer disconnects the app.
- A token made for `/api/mcp` is answered there alone, and `doklin`'s on the document API alone.

**The approval page**

- A page of its own under `/app`, where no public page can be, and not the browser version: `gate.js` turns phones away, and an iPhone has to get as far as *Open in Doklin*.
- The browser's cookie is `SameSite=Strict`, so it doesn't come with the page an app sends the person to. The page's own script asks who is signed in, as `ownScript` requires. The approval is a `POST` from that script.
- `doklin://` only ever navigates, since any web page can fire it: opening the app approves nothing. The person types the number and presses Approve.
- A new kind of link is a new key: **change together** `link.rs`, `open.html`, `src/pageLink.ts`, the `Info.plist`s and `Workspaces.isPageLink`.

**The server**

- MCP's official kit (`@modelcontextprotocol/server` 2.6.0) is 92 KB gzipped on its own, beside a worker of 318 KB and a limit of 3 MB. A request with fifteen tools took under 1 ms of CPU in Node. On Cloudflare it is not measured, and Workers Free stops a request past 10 ms: add it to the worker suite's `cost` test.
- `AGENT_LIMIT` and the daily numbers count a connection as they count a machine. An app keeps no count of its own, so nothing on its side protects the day's budget.
- Cloudflare can block AI agents before the worker sees them. New domains allow them, but on a domain set to block them Claude shows only a connection error: the Connect window names the setting.

**Safety**

- A note with hidden instructions could talk an agent into giving its code away. The code works once, for 10 minutes, with that connection's scopes and no more. Its person is told when a machine is signed in, and Disconnect ends it.

**To settle while building**

- Whom to tell of what: a login a day on every machine, and a new computer on every scheduled run, would fill the Notifications list. Telling only of a machine's first login needs a way to know a machine that its name alone doesn't give.
- How long the Mac terminal's login lasts, and who renews it while the app is closed (decision 2 keeps it, and scripts on that Mac rely on it).
- What an app shows for agents' logins in their last 14 days.

### The order

One pull request each, then one release of every app:

1. **Worker:** connections, the approval page, the time limits and Disconnect.
2. **Worker:** the fifteen tools and their help.
3. **`doklin`:** the 24-hour login, what it says when one ends, `DOKLIN_LOGIN` removed.
4. **Mac, browser, iPhone and iPad:** Connect, approving with the number, the list in Agents; the paste prompt removed, and *Copy instructions for agents* brought in line.
5. **Webhooks:** what a bot is told when Doklin calls it, so that it uses its connection (`webhookSend.ts`).

### Checks before the release

- MCP's own conformance tests and the harness worker, on every pull request.
- Against the test workspace: Claude on the web and on an iPhone, a Claude Code cloud session, a Claude scheduled task, ChatGPT and Grok Bot.

## Which chat apps can add it

| App | Who can add it | Watch out for |
|---|---|---|
| Claude (web, desktop, phone) | [every plan](https://claude.com/docs/connectors/custom/add-unlisted.md) | Free allows one added server; on Team and Enterprise an Owner adds it first, then each person approves their own |
| ChatGPT | [added on the web only](https://developers.openai.com/api/docs/guides/developer-mode) | OpenAI's pages disagree on plans: [as of 12 November](https://fastero.com/blog/chatgpt-mcp) its pricing page listed Plus and Pro, and its help center kept tools that write to Business, Enterprise and Edu |
| Grok | [its docs](https://docs.x.ai/grok/connectors.md) describe adding one | they don't say which plans |
| Gemini app | [personal accounts, 18 or over, in the US](https://support.google.com/gemini/answer/17209137) | English only |
| Mistral | [the account's owner or administrator](https://docs.mistral.ai/vibe/work/connectors/mcp-connectors) | |
| Perplexity | Pro and Max, by [another company's list from July](https://calmara.app/mcp-compatibility) | Perplexity's own page was not read |

The same July list says Meta AI and the consumer Copilot can't add a server at all.

## Read before building

- [Claude's rules for a server's sign-in](https://claude.com/docs/connectors/building/authentication.md), and [the link that fills in its window](https://claude.com/docs/connectors/building/directory-vs-custom.md)
- MCP's rules, 2026-07-28: [how an app finds the sign-in](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/authorization-server-discovery.md), [how it introduces itself](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration.md) and [what to guard against](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/security-considerations.md)
- [MCP in Claude Code](https://code.claude.com/docs/en/mcp.md), [Claude's scheduled tasks](https://code.claude.com/docs/en/routines.md) and [MCP in Codex](https://learn.chatgpt.com/docs/extend/mcp.md)
- [Grok Bot users' checklist for a server with a sign-in](https://forum.cursor.com/t/remote-mcp-with-oauth-in-grok-bot-the-checklist-that-made-it-work-for-us-a-template-to-try/179353)
- [Cloudflare's setting that blocks AI bots](https://developers.cloudflare.com/bots/additional-configurations/block-ai-bots/index.md)
