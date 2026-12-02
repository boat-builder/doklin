# Notifications, what is left — the plan (not built)

Not built. Delete this file once it is built; the rules move to `cloud.md`, `cloud-people-agents.md`, `ios.md` and `cloud-worker/README.md`.

Built on the Notifications list: its `notifications` table and routes, the poll's count, `shared` and `mention` rows, banners while an app runs, and the rule that a notification shows only while its reader can open what it is about. Its rules are in [`cloud-worker/README.md`](../cloud-worker/README.md) *Notifications* (the rows and routes), [`cloud.md`](cloud.md) *Notifications* (the engine), [`architecture.md`](architecture.md) *Notifications* (the list and banners) and [`ios.md`](ios.md). Each release here moves `WORKER_VERSION` and the D1 step once, from what `main` has when it is built.

## What people get

- **Request access:** a third kind in the list, "Dave asks to open “Marketing”", with **Share** and **Dismiss**.
- **An email digest** of what is still unread after a while, through whichever email provider the workspace's admin connects. Only to addresses that are proven: an invitation that arrived by email, or a confirm link.
- **Push to a closed app**, later.

## Decided

By the user, 2026-11-26:

1. A digest names who did what and to which document ("Maya mentioned you in Q3 plan"), though the names pass through the team's email provider.
2. The digest's default is hourly.
3. For an app that is closed, email is enough for now. Web Push for the browser and iPhone push through a relay come in the near future (*Later: push to a closed app*).

Mine, not yet objected to:

- Two releases, each useful alone: (1) Request access; (2) email. Then the two pushes.
- A request goes to everyone who can open the share, since everyone on a share may add people. Whoever settles it settles it for all; the asker is told only when they are added.
- Five email providers first: Cloudflare Email Service, Amazon SES, Loops, Resend, Postmark. Others are added when someone needs one (each is a fetch of ~30 lines). No SMTP.

## Request access

- **Where:** wherever a link is refused because the person can't open it (`cloud_follow_link` on a Mac and an iPhone, `followLink` in a browser), for a link into a workspace this device is in. The refusal gets a **Request access** button.
- `cloud_request_access {url}` → `POST /api/requests {space, file}`. The app answers "If it's still there, the people on it will get your request." That sentence is the same for a share that exists and one that doesn't, so a request never tells a share apart from nothing.
- The recipients' row offers **Share** (the people route, adding the asker to that share) and **Dismiss** (`cloud_request_dismiss`). Settled, it says who settled it and how.

**D1** (one step): `notifications` gains `done_by` (who settled a request, by sharing or dismissing) and the kind `request`.

**Who writes a row:** `POST /api/requests`, to everyone who can open the share but the asker.

**Routes** (people only; browsers too, in `ALSO`; agents get none):

```
POST /api/requests  {space, file?} → 202 {} — the same answer whether the share exists, is deleted,
     or never was
POST /api/requests/dismiss  {space, member} → 204; whoever can open the share
```

- `GET /api/notifications` gains `doneBy` on a row.
- One pending request per person per share; asking again while one is pending writes nothing. At most 20 asks a day per person.
- A request is settled when anyone adds the asker by the people route (their `shared` row is their answer) or dismisses it; every recipient's row gets `done_by`.
- A request's batch is bounded by the people who can open the share.

## Email

**D1** (one step): `notifications` gains `emailed_at`; `members` gains `email_verified_at`.

### Proven addresses

- `members.email_verified_at`, set when an invitation that was emailed is redeemed (the code reached that inbox), or a confirm link is opened. **Only proven addresses get email.**
- **Invite by email:** with mail set up, the invite dialog's default is *Send invitation email* (the line is still shown to copy). The device sends `code` in place of `codeHash`: the worker stores its hash as now and emails it, and never stores or logs the code. Device codes are never emailed and prove nothing. Mirrored invite code is untouched: the device still mints (`invite.rs` ⇄ `codes.ts`).
- The email's button is a link page, `https://doklin.cc/open#d=<domain>&i=<code>`: the app (`doklin://` fills the join screen, the person presses Join) or the browser (`/app#i=<code>` fills the sign-in), offered as for page links, with *Get Doklin* when neither applies. The code is after the `#`, so no server sees it. `i=` joins the link's keys in `link.rs`, `open.html`, `src/pageLink.ts`, the `Info.plist`s and `Workspaces.isPageLink`: **change all of them together.**
- **Somebody who joined from a pasted line** confirms in Settings (*Email me a confirm link*). The link goes to `https://<domain>/app/mail#t=<token>`, a page that sends the token to `POST /api/mail/confirm` on load.
- Tokens are `<member>.<kind>.<expiry>.<hmac>` under a key the worker makes once in `settings` (`mail_key`): no table. A confirm link lasts 7 days; an unsubscribe link lasts until the key changes.

### The mail interface (`cloud-worker/src/mail/`)

```ts
type Mail = { to: string; subject: string; text: string; html: string; unsubscribe: string };
type Mailer = { send(mail: Mail): Promise<void> };   // throws a sentence
```

| Provider | How | Needs |
| --- | --- | --- |
| Cloudflare Email Service | the `EMAIL` binding, `env.EMAIL.send({from, to, subject, html, text, headers})` | a sending domain on Cloudflare DNS, onboarded in the account. **On Workers Free it reaches only addresses each recipient verified with Cloudflare**; any address needs Workers Paid (3,000 a month included). Public beta. |
| Amazon SES | `POST /v2/email/outbound-emails`, `Content.Simple`, signed SigV4 (`aws4fetch`) | a verified domain, an IAM key, a region |
| Loops | `POST /api/v1/transactional`: no subject or html of ours; a template the admin builds once in Loops, with data variables Doklin fills (`subject`, `heading`, `body`, `button`, `unsubscribe`) | the template's id. To check before building: whether a Loops subject can be a data variable. |
| Resend | `POST /emails` | a verified domain, an API key |
| Postmark | `POST /email` (`X-Postmark-Server-Token`) | a confirmed sender, a server token |

**Configured** by the superadmin (`workspace.manage`), in Settings → Email:

- What isn't secret goes in D1 `settings` (`mail`: provider, from address, from name, region, template), by `PUT /api/settings/mail`. A wipe keeps it.
- The provider's key is a Worker secret, `MAIL_KEY` (SES: `<id>:<secret>`). The app hands the superadmin a prompt for an agent: make the key at the provider (the person does), then `wrangler secret put MAIL_KEY --name <worker>`. No app, browser or D1 row ever holds it. A secret survives the update script.
- **The trap:** the update script writes `wrangler.toml` whole, so the `[[send_email]]` binding is written on every deploy, by the setup prompt, the update script and the example alike (`cloudprompts.test.mjs` holds them). To check before building: a binding on an account that hasn't onboarded Email Service must not fail the deploy.
- `GET /api/settings/mail` says whether it is ready (key present, binding there), and on Workers Free that Cloudflare reaches only verified addresses. *Send a test email* (`POST /api/settings/mail/test`) mails the superadmin's own address and answers the provider's refusal as a sentence.

### The digest

- **The cron becomes hourly**: `crons = ["17 * * * *"]`, still one of the account's five on Free. `scheduled` sweeps in the 03:17 UTC run, as today, and sends the digest in every run.
- **Per person, each run:** email on, address proven, and unread rows never emailed that are at least 30 minutes old (seen in an app in time, never mailed). That is one email holding all of them, and those rows get `emailed_at`.
- **Each person picks** in Settings: *Hourly* (default), *Daily* (the run nearest 08:00 in the time zone their device gave when they chose it) or *Off*.
- **What it says:** subject "3 new in Acme"; a line per row ("Maya mentioned you in Q3 plan"), each a page link (`doklin.cc/open#…`), a request's to the list. The worker names each document from its section's manifest, one read per section a run. Text and plain html, no images or tracking.
- **Footer:** why they get it and *Turn off*. `List-Unsubscribe` + `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058), answered by `POST /api/mail/off`. The footer link goes to `/app/mail#t=…`, which asks for a click: link scanners fetch what an email links to.
- At most 40 emails a run (Free: 50 subrequests an invocation); the rest go in the next run.
- A failing provider leaves the rows unmailed and says why in Settings → Email (`settings.mail_error`, the last refusal).
- The cron: 24 invocations a day. Email costs whatever the provider charges.

## Build order

**Release 1:** Request access.
1. Worker: the column and the kind, the two routes, `doneBy`. `cloud-worker/test/run.mjs`.
2. Engine: `cloud_request_access`, `cloud_request_dismiss`. `tests.rs`.
3. Mac and browser: the button on a refused link, the row's **Share** and **Dismiss**. A `verify-harness` drive.
4. iPhone: the same. Journeys on CI.

**Release 2:** email.
1. Worker: `mail/` and the five adapters, settings routes, tokens, confirm and unsubscribe, the digest, the hourly cron.
2. Prompts, the update script, the example, `cloudprompts.test.mjs`.
3. Invite by email: the route, the dialog (Mac, browser, iPhone), `i=` across the link's places.
4. Settings → Email for the superadmin; email cadence for everyone.

## Later: push to a closed app

The user's, for the near future, after the two releases. These are outlines; each gets its design pass before it is built.

**Web Push, for a browser** (a release of its own):

- The worker sends it alone: no third party holds anything. It makes a VAPID key pair once and keeps it in D1 `settings`, where all the key can do is sign pushes to this domain's own subscribers.
- A service worker under `/app` (none today), and a subscription per browser sign-in: `push_subscriptions (endpoint PK, token_hash → tokens CASCADE, p256dh, auth, at)`. Signing that browser out drops it; a `404` or `410` from the push service deletes it.
- Every row written for a person is pushed to their subscriptions in `ctx.waitUntil`. The payload is end-to-end encrypted (RFC 8291, WebCrypto only; Workers libraries exist), so it may carry the sentence.
- Turned on from the list (*Notify me when this tab is closed*): the permission needs that click.
- Reaches Chrome, Edge and Firefox, and Safari on a Mac in a normal tab. A phone isn't offered the browser version.

**iPhone push, through a relay** (a release of its own):

- APNs takes pushes only from the key of the Apple account that publishes Doklin, so no team's worker can hold it. Every self-hosted app with official phone apps runs a relay for this: Mattermost, Rocket.Chat, Bitwarden, ntfy.
- **The relay is a worker on doklin.cc's own Cloudflare account** holding the key as a secret. It sees only a device token and a ping, as ntfy's does: no workspace, person or sentence. A team's worker sends it `{token}`; it posts a generic alert with `mutable-content` to APNs.
- **The phone writes the words:** a Notification Service Extension wakes for the alert, reads the newest rows from the phone's own domain with its Keychain sign-in (shared with the extension through an app group), and replaces the text. With no answer in time, the alert stays generic ("New in Doklin").
- The phone registers its APNs token with its domain (a column on its `tokens` row), so signing the device out ends its pushes.
- What it reverses: `live-sync-plan.md`'s "waking a suspended phone is out of scope", and "doklin.cc stores nothing" becomes "doklin.cc's relay stores nothing".
- Traps known now: APNs needs HTTP/2, which a deployed Worker's `fetch` reaches through Cloudflare but `wrangler dev` cannot. The relay must rate-limit per device token, since anyone holding one could ping it.
- A Mac app that is closed: not in either.

## Not in this plan

- Instant delivery (the Durable Object in `live-sync-plan.md`).
- More kinds: replies to a thread, edits to something followed, a person joining, `@everyone`.
- Muting one document or one share.
- SMTP, which would turn on `nodejs_compat` for the whole worker; bounces and complaints, left to the provider.
