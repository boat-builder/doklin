# Doklin's push relay

One Cloudflare Worker at `push.doklin.cc`, on the developer's own Cloudflare
account. Apple takes a notification for an app only from whoever holds that
app's push key, so a workspace's own worker cannot reach a phone whose app is
closed: it seals each notification for the device it is going to
(`cloud-worker/src/push.ts`) and hands it here, and the relay passes it to
Apple as it came.

## Routes

```
POST /v1/push   {pushes: [{to, env, kind, id, sealed, key}]} → {results: [...]}
GET  /          a line of text: what this is, and which of Apple's services it has a key for
```

One request carries 40 notifications at most. Each is:

| Field | What it is |
|---|---|
| `to` | The device's address: the token Apple gave the app there, lower-case hex. |
| `env` | `production` (a build from TestFlight or the App Store) or `sandbox` (one run from Xcode). An address is good on its own service only. |
| `kind` | `mention`, `tagged`, `answered` or `shared`: which fixed line goes beside it. Or `read`: no notification, but word that its person has read some somewhere else. |
| `id` | The notification's own id. One told again takes the place of itself on the phone. For a `read`, a name for what it says, by the same rule. |
| `sealed` | The notification, or what a `read` says, sealed for that device, in base64. |
| `key` | Which of the device's keys it was sealed with: 16 hex digits. |

`results` has one answer for each, in order:

| Answer | Meaning | What the sender does |
|---|---|---|
| `sent` | Apple took it. | Nothing. |
| `gone` | The address is no longer the app's on that device. | Forgets the address. |
| `later` | Not sent now: Apple or the relay was busy, the relay has no key for that service, or that device has been sent too much this minute. | Tries once more, then lets it go. |
| `refused` | Apple refuses the notification itself. | Lets it go. |

A request that is not this is refused whole, with a sentence: `400`, or `413`
past the size of 40 notifications.

## Rules

- **The relay keeps nothing.** No list of devices, of workspaces or of what
  was sent, and nothing about a request is logged. All it stores is the token
  made from its key (`src/signer.ts`).
- **The relay reads nothing.** What it sees of a notification is the device's
  address, its kind, and bytes it has no key to. The only words it sends Apple
  are the lines in `src/apns.ts`, which name nobody, and which a phone
  shows only when it could not unseal what came with them.
- **A `read` shows nothing.** It goes to Apple as the kind that only wakes
  the app (`content-available` alone, `background`, priority 5), which Apple
  delivers when it chooses and not at all to an app its person has swiped
  away. Apple keeps one thing an app for a phone that is off, so a `read` is
  kept for nobody: one kept would take the place of a notification kept.
- **Anybody may ask.** A workspace is its admin's own worker on a domain the
  relay has never heard of, so there is nobody to tell apart. An address is
  known only to the workspaces its device signed up with, and all one of them
  can have shown there is one of those lines. `DEVICE_RATE`
  (`wrangler.jsonc`) is how often: 30 a minute for one device, whoever asks.
- **One token.** Apple counts it against the relay when a new token turns up
  more often than every twenty minutes, and a Worker runs in many places at
  once. One Durable Object makes the token and every request asks it.
- **What a workspace's worker sends, the relay has to take, whichever is
  older.** A workspace updates its worker when its admin chooses to. A field
  is added, never renamed or removed, and a change that cannot be made that
  way is a new route beside `/v1/push`. A new `kind` is one an older relay
  refuses the whole request for: the relay takes it in a release before the
  one whose worker sends it, or in the same one, since the relay is deployed
  as that merges and a workspace's worker only when its admin updates it.
- The app and the team in `src/apns.ts` are the Xcode project's. A test holds
  them to it.
- **A custom domain, never a route** (`wrangler.jsonc`): a workspace whose own
  worker is on doklin.cc's zone can fetch another Worker's custom domain
  there, and cannot reach one behind a route.

## Secrets

The relay's key is put on the deployed Worker by hand, and is never in the
repository. A deploy leaves it as it is. From `relay/`:

```sh
npx wrangler@4 secret put APNS_KEY < AuthKey_XXXXXXXXXX.p8   # the .p8 file, whole, as Apple gave it
npx wrangler@4 secret put APNS_KEY_ID                        # the key's 10-character id: the X's
```

- **Apple makes a key for one of its two services, or for both.** `APNS_KEY`
  and `APNS_KEY_ID` are the production pair: what TestFlight and App Store
  builds use. `APNS_SANDBOX_KEY` and `APNS_SANDBOX_KEY_ID` are the same for
  builds run from Xcode, and a relay without them sends nothing to such a
  build. A key made for both goes in both pairs.
- **Signed in to more than one Cloudflare account, wrangler asks which**, and
  where it cannot ask, it fails: `CLOUDFLARE_ACCOUNT_ID` says it, the account
  doklin.cc is on.
- **`GET /` says which pairs the relay holds, not that Apple takes them.** A
  notification for an address that is nobody's says that:

  ```sh
  curl -s https://push.doklin.cc/v1/push -H 'content-type: application/json' --data '{"pushes":[{
    "to":"0000000000000000000000000000000000000000000000000000000000000000",
    "env":"production","kind":"mention","id":"check","sealed":"AAAA","key":"0000000000000000"}]}'
  ```

  `{"results":["gone"]}` is Apple's `BadDeviceToken`, which it answers only
  once it has accepted the relay's token: one it refuses is a 403 before it
  looks at the address, and `later` here. `later` is also a relay with no key
  for that `env`.
- **No copy of the key is kept anywhere else.** Cloudflare gives no secret
  back and Apple gives the file once, so a relay that has lost its key gets
  a new one: the old one revoked at Apple, which allows two a service, a new
  one made there (*Keys*, with Apple Push Notifications service; the
  account's holder or an admin), and put here. No app is updated for it, and
  no device signs up again.

## Commands

```sh
pnpm typecheck:relay && pnpm test:relay
```

`.github/workflows/relay.yml` runs both and deploys on a push to `main` that
touches `relay/`.
