// The agent prompts and the naming rule they share, as
// pure functions: the setup wizard, the recovery wizard, the update card and
// the panel's teardown step render them, and verify-harness/cloudprompts.test.mjs checks that no
// step is left for the agent to invent. Nothing here touches the app — the
// version and the compatibility date come in as arguments (the app reads
// them from virtual:cloud-worker-version via src/cloud.ts).
//
// Setup and teardown are prompts because they carry judgement: a name that
// must be free, an account that may not have R2 on, a zone that may not be
// on the account, a database id only wrangler can print, a bucket that must
// be empty before it goes. The update carries none — fetch the worker,
// confirm the names, write wrangler.toml, deploy over the same name — so it
// is a script (scripts/doklin-cloud-update.sh, attached to every release)
// and its "prompt" only asks an agent to run it.
//
// The two real prompts share one skeleton: the goal in a sentence, fetch the
// artifact, establish credentials, verify identity before mutating, create
// the resources the config will name, the config file verbatim, deploy with
// the failure named, verify and print one line back, and the negative scope
// at the end. Setup and recovery carry a key — a fresh one each, which the
// app trades once for this Mac's own sign-in, so a copy left in the agent's
// chat lets nobody in; update and teardown carry no secret.

export const WORKER_BUNDLE_URL =
  "https://github.com/boat-builder/doklin/releases/latest/download/doklin-cloud-worker.js";
/** The files public pages ask for, which Cloudflare serves beside the worker
 *  without running it; the archive unpacks to doklin-cloud-web/. */
export const WORKER_WEB_URL =
  "https://github.com/boat-builder/doklin/releases/latest/download/doklin-cloud-web.tar.gz";
/** scripts/doklin-cloud-update.sh, attached to every release beside the bundle. */
export const WORKER_UPDATE_SCRIPT_URL =
  "https://github.com/boat-builder/doklin/releases/latest/download/doklin-cloud-update.sh";
/** scripts/install-doklin.sh, attached to every release beside the `doklin`
 *  binaries it fetches. */
export const CLI_INSTALL_SCRIPT_URL =
  "https://github.com/boat-builder/doklin/releases/latest/download/install-doklin.sh";
/** The one line that puts the `doklin` command on an agent's machine — what
 *  the agent login card hands out above the login line itself. */
export const CLI_INSTALL_LINE = `curl -fsSL ${CLI_INSTALL_SCRIPT_URL} | sh`;
export const REPO_URL = "https://github.com/boat-builder/doklin";

/** Where a cloud lives: a domain of the user's own, or a free workers.dev address. */
export type CloudTarget =
  | { kind: "domain"; domain: string }
  | { kind: "workers-dev"; name: string };

const HOST_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
// Cloudflare caps a worker's (and a bucket's) name; the domain-derived
// name has to fit.
const MAX_RESOURCE_NAME = 63;

/** A hostname typed by hand: lowercased, scheme / path / port stripped.
 *  Null when it isn't one (a bare word, an IP address, junk). */
export function cleanDomain(raw: string): string | null {
  let s = raw.trim().toLowerCase();
  s = s
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/:\d+$/, "")
    .replace(/\.$/, "");
  if (!s || s.length > 253) return null;
  const labels = s.split(".");
  if (labels.length < 2 || !labels.every((l) => HOST_LABEL.test(l))) return null;
  if (/^\d+(\.\d+){3}$/.test(s)) return null;
  return s;
}

/** A *.workers.dev hostname is Cloudflare's — it can't be a custom domain. */
const isWorkersDev = (host: string): boolean => /\.workers\.dev$/i.test(host);

/** The chosen workers.dev name: letters, digits and dashes; a typed
 *  "doklin-" prefix is dropped because the name gets one anyway. */
export function cleanWorkersName(raw: string): string | null {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^doklin-/, "");
  if (!s || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(s)) return null;
  return s;
}

/** The one name the worker and the bucket share: `doklin-` plus the domain
 *  with its dots as dashes, or `doklin-` plus the chosen workers.dev name. */
export function resourceName(target: CloudTarget): string {
  return target.kind === "domain"
    ? `doklin-${target.domain.replace(/\./g, "-")}`
    : `doklin-${target.name}`;
}

/** Why a target can't be set up, or null when it can. */
export function targetProblem(target: CloudTarget): string | null {
  if (target.kind === "domain" && isWorkersDev(target.domain)) {
    return "That is a workers.dev address — pick the free address option instead.";
  }
  if (resourceName(target).length > MAX_RESOURCE_NAME) {
    return `Too long: Cloudflare limits a worker's name to ${MAX_RESOURCE_NAME} characters, and this one would be "${resourceName(target)}".`;
  }
  return null;
}

/** The endpoint a target answers at, when it is knowable before the deploy.
 *  A workers.dev address includes the account's subdomain, which only
 *  wrangler knows — the agent prints it. */
export function endpointOf(target: CloudTarget): string | null {
  return target.kind === "domain" ? `https://${target.domain}` : null;
}

export type DeploymentNames = {
  worker: string;
  bucket: string;
  /** The D1 database beside the bucket — the same name again. */
  database: string;
  /** The custom domain the route re-asserts; null for a workers.dev address. */
  domain: string | null;
  /** True when the endpoint literally carries the name (workers.dev). */
  certain: boolean;
};

/** Recover the resource names from an endpoint. A workers.dev hostname
 *  carries the worker name in its first label; a custom domain falls back
 *  to the naming convention, and the prompts say to verify it. */
export function deploymentNames(endpoint: string): DeploymentNames {
  const host = cleanDomain(endpoint) ?? endpoint.trim().toLowerCase();
  const m = host.match(/^([a-z0-9-]+)\.[^.]+\.workers\.dev$/);
  if (m) return { worker: m[1], bucket: m[1], database: m[1], domain: null, certain: true };
  const name = resourceName({ kind: "domain", domain: host });
  return { worker: name, bucket: name, database: name, domain: host, certain: false };
}

function routingLines(domain: string | null): string {
  return domain
    ? `workers_dev = false\nroutes = [{ pattern = "${domain}", custom_domain = true }]`
    : "workers_dev = true";
}

/** The worker's loop catchers (`DEVICE_LIMIT`, `AGENT_LIMIT`,
 *  cloud-worker/src/api.ts): a person's device, or an agent's machine, past
 *  its block's requests a minute is a loop, and is told 429. The numbers live
 *  here and in scripts/doklin-cloud-update.sh, the other writer of this file;
 *  verify-harness/cloudprompts.test.mjs holds the two to each other. */
const RATE_LIMITS = [
  `[[ratelimits]]`,
  `name = "DEVICE_LIMIT"`,
  `namespace_id = "1001"`,
  `simple = { limit = 600, period = 60 }`,
  `[[ratelimits]]`,
  `name = "AGENT_LIMIT"`,
  `namespace_id = "1002"`,
  `simple = { limit = 120, period = 60 }`,
];

/** The config the setup prompt writes verbatim. Two fill-ins, both captured
 *  by an earlier step and neither guessable: the account id from `whoami`,
 *  and the database id `d1 create` prints. */
function wranglerToml(
  worker: string,
  bucket: string,
  database: string,
  domain: string | null,
  compatibilityDate: string,
): string {
  return [
    `name = "${worker}"`,
    `main = "doklin-cloud-worker.js"`,
    `compatibility_date = "${compatibilityDate}"`,
    `account_id = "<from whoami>"`,
    routingLines(domain),
    `[assets]`,
    `directory = "doklin-cloud-web"`,
    `[triggers]`,
    `crons = ["17 3 * * *"]`,
    `[[r2_buckets]]`,
    `binding = "DATA"`,
    `bucket_name = "${bucket}"`,
    `[[d1_databases]]`,
    `binding = "DB"`,
    `database_name = "${database}"`,
    `database_id = "<from d1 create>"`,
    ...RATE_LIMITS,
  ].join("\n");
}

const FETCH_STEP = `Make an empty working directory and download the worker — one ready-to-deploy file — and the web files its pages ask for, both attached to every Doklin release:
   mkdir doklin-cloud && cd doklin-cloud
   curl -fsSL ${WORKER_BUNDLE_URL} -o doklin-cloud-worker.js
   curl -fsSL ${WORKER_WEB_URL} -o doklin-cloud-web.tar.gz
   tar -xzf doklin-cloud-web.tar.gz
   The last line makes a doklin-cloud-web directory beside the worker. If a download 404s, clone ${REPO_URL}, run \`pnpm install && node scripts/bundle-worker.mjs\` in the clone, and copy cloud-worker/dist/doklin-cloud-worker.js and the cloud-worker/dist/doklin-cloud-web directory into the working directory.`;

const LOGIN_STEP =
  "Run `npx -y wrangler@4 whoami`. If it says you're not logged in, run `npx -y wrangler@4 login` and ask me to finish the sign-in in the browser window it opens; then run whoami again and note the account id it prints.";

const NEGATIVE_SCOPE =
  "Do not commit wrangler.toml anywhere, and do not create or modify any other Cloudflare resources.";

export type SetupPromptInput = {
  target: CloudTarget;
  /** The key the app minted — the one secret the prompt carries. */
  key: string;
  workspaceName: string;
  /** The worker version this app was built for (the download may be newer). */
  workerVersion: number;
  compatibilityDate: string;
};

/** Setup: a fresh worker and bucket, the key as the secret, the endpoint back. */
export function buildSetupPrompt(i: SetupPromptInput): string {
  const name = resourceName(i.target);
  const domain = i.target.kind === "domain" ? i.target.domain : null;
  const where = domain
    ? `at ${domain}`
    : `at a free workers.dev address — the worker is named ${name}, so it will answer at https://${name}.<this account's subdomain>.workers.dev`;
  const endpoint = domain ? `https://${domain}` : "<the workers.dev URL wrangler printed>";
  const deploy = domain
    ? `Deploy: \`npx -y wrangler@4 deploy\`. Wrangler binds ${domain} and provisions DNS and TLS itself when the domain's zone is active on this account. If it errors because the zone isn't on this account, pause and ask me to add the registrable domain in the Cloudflare dashboard (Account Home → Add a domain, the free plan is enough) and to point the registrar's nameservers at Cloudflare; retry once the zone is active. The first certificate can take a minute or two.`
    : `Deploy: \`npx -y wrangler@4 deploy\`. Note the workers.dev URL it prints — that is the endpoint.`;
  return `Set up Doklin's cloud for my workspace "${i.workspaceName}": one Cloudflare Worker in front of one R2 bucket and one D1 database, serving ${where}. Everything runs on my Cloudflare account. The worker is a single published file; nothing else on the account is to be touched.

1. ${FETCH_STEP}
2. ${LOGIN_STEP}
3. Verify the names are free — a same-name deploy silently replaces an existing worker, and a shared bucket or database serves two sites:
   \`npx -y wrangler@4 deployments list --name ${name}\` must fail because no such worker exists,
   \`npx -y wrangler@4 r2 bucket list\` must not list ${name}, and
   \`npx -y wrangler@4 d1 list\` must not list ${name}.
   If any of them exists, stop and ask me; never reuse or replace them on your own.
4. Create the bucket: \`npx -y wrangler@4 r2 bucket create ${name}\`. If the account has never enabled R2, pause and ask me to enable it once in the Cloudflare dashboard (it may ask for a payment method; the free allowance covers this use).
5. Create the database: \`npx -y wrangler@4 d1 create ${name}\`. It prints a \`database_id\` — a uuid; keep it, the next step needs it verbatim. Confirm with \`npx -y wrangler@4 d1 list\`, which must now list ${name}; if it doesn't, stop and ask me. If the id has scrolled away, \`npx -y wrangler@4 d1 info ${name}\` prints it again — never make one up, and never copy one from another database.
6. Next to the downloaded file, write wrangler.toml with exactly this. Two fill-ins, both from steps above: the account_id from step 2 and the database_id from step 5.
${wranglerToml(name, name, name, domain, i.compatibilityDate)}
7. Store the app's key as the worker's secret: run \`npx -y wrangler@4 secret put OWNER_TOKEN\` and give it exactly this value:
${i.key}
8. ${deploy}
9. Verify: \`curl -fsS -H "Authorization: Bearer ${i.key}" ${endpoint}/api/meta\` must answer 200 with JSON whose "workspace" is null, whose "version" is at least ${i.workerVersion}, and whose "d1" is a number — a null "d1" means the database binding didn't take, so re-check the database_id in wrangler.toml and deploy again. On a custom domain, retry the whole check for up to five minutes while the certificate is being issued before treating it as a failure.
10. Then print exactly this line, filled in:
ENDPOINT: ${endpoint}

The key is already in the app, so the endpoint is the only value I need back. ${NEGATIVE_SCOPE}`;
}

export type RecoverPromptInput = {
  endpoint: string;
  /** The fresh key the app minted — the one secret the prompt carries. */
  key: string;
};

/** Recovery: a fresh key on the worker, nothing else. Whoever can set it
 *  controls the Cloudflare account, which is what makes them the
 *  workspace's superadmin once the app trades it. */
export function buildRecoverPrompt(i: RecoverPromptInput): string {
  const endpoint = endpointArg(i.endpoint);
  const { worker, certain } = deploymentNames(i.endpoint);
  const nameNote = certain
    ? "certain: it is the first label of the workers.dev hostname"
    : "Doklin's naming convention — verify it before changing anything";
  return `Put a fresh key on the Doklin cloud worker serving ${endpoint}, so I can get back into my workspace from this Mac. The worker is on my Cloudflare account; this sets one secret on it and changes nothing else.

1. ${LOGIN_STEP}
2. Confirm the worker. It should be "${worker}" (${nameNote}): \`npx -y wrangler@4 deployments list --name ${worker}\` must list its deployments. If wrangler knows no such worker, ask me for the exact name — I can see it in the Cloudflare dashboard under Workers & Pages — and never set a secret on a worker you guessed.
3. Set the key as the worker's secret: run \`npx -y wrangler@4 secret put OWNER_TOKEN --name ${worker}\` and give it exactly this value:
${i.key}
   That redeploys the worker with the new secret; its bucket, its database and its domain stay as they are.
4. Verify: \`curl -fsS -H "Authorization: Bearer ${i.key}" ${endpoint}/api/meta\` must answer 200. Retry for up to a minute while the new secret takes effect.
5. Then print exactly this line:
KEY SET: ${endpoint}

The key works once, and the app is what uses it. Do not deploy anything, and do not create or modify any other Cloudflare resource.`;
}

export type UpdatePromptInput = {
  endpoint: string;
  /** What the domain runs now (null when it never answered a version). */
  fromVersion: number | null;
  /** What this app was built for. */
  toVersion: number;
};

/** The endpoint as a bare `https://<host>`: what goes on a command line, and
 *  what the script parses back into the same names as `deploymentNames`. */
function endpointArg(endpoint: string): string {
  return `https://${cleanDomain(endpoint) ?? endpoint.trim().toLowerCase()}`;
}

/** The two lines that update a domain — fetch the script, run it against the
 *  endpoint. Shown on the update card for anyone who would rather run it than
 *  hand it to an agent, and quoted inside the prompt below. */
export function updateCommands(endpoint: string): string {
  return [
    `curl -fsSL ${WORKER_UPDATE_SCRIPT_URL} -o doklin-cloud-update.sh`,
    `sh doklin-cloud-update.sh ${endpointArg(endpoint)}`,
  ].join("\n");
}

/** Update: run the script. No secret — the key, the bucket and the domain
 *  all survive a same-name redeploy, so nothing here is sensitive. The
 *  prompt's whole job is the context (which domain, which versions) and the
 *  boundary (the script is the job; don't deploy anything by hand). */
export function buildUpdatePrompt(i: UpdatePromptInput): string {
  const endpoint = endpointArg(i.endpoint);
  const running =
    i.fromVersion != null ? `the domain still runs version ${i.fromVersion}` : "the domain runs an older version";
  const [fetchCmd, runCmd] = updateCommands(i.endpoint).split("\n");
  return `Update the Doklin cloud worker serving ${endpoint} by running Doklin's update script. The app I'm running was built for worker version ${i.toVersion}, and ${running}. The worker is on my Cloudflare account, and this is a code-only redeploy — the R2 bucket binding, the OWNER_TOKEN secret and the domain routing all survive a same-name deploy — so there is no secret anywhere in this job and nothing else on the account is to be touched.

1. In an empty working directory, fetch the script and run it against my domain:
   mkdir -p doklin-cloud-update && cd doklin-cloud-update
   ${fetchCmd}
   ${runCmd}
   If that download 404s, clone ${REPO_URL} and run \`scripts/doklin-cloud-update.sh\` from the clone instead — it is the same file.
2. Let the script do the work, and show me its output. It signs me in to Cloudflare if I'm not signed in already, confirms the worker and its R2 bucket against my account before it writes anything, deploys the new code over the same name, and checks the domain afterwards. If it stops and asks for a worker or a bucket name, ask me — I can see both in the Cloudflare dashboard under Workers & Pages — and never give it a name you invented: deploying under a name that doesn't exist would create a SECOND worker instead of updating mine.
3. When the script finishes, print exactly this line back to me — it is the last thing the script prints:
UPDATED: ${endpoint}

Do not deploy anything by hand, and do not create or modify any Cloudflare resource yourself: the script is the whole job.`;
}

export type AgentLoginPromptInput = {
  /** The workspace's address as its owner knows it: notes.example.com. */
  domain: string;
  /** `doklin login <address> <code>`, as the domain minted it. */
  line: string;
  /** When the code in it stops working, in ms. */
  expiresAt: number;
  /** A workspace agent's: nobody's, no My files. */
  workspace: boolean;
};

/** Where an agent works and where its new work goes, by its kind. */
const PERSONAL_SECTIONS =
  "You see what the person who gave you this sees. Every path starts with its section: `Library/` is what everyone sees, `My files/` is theirs, `Shared with me/` is what others shared with them. Put anything new under `My files/` unless they tell you where it goes, and put a path with a space in quotes.";
const WORKSPACE_SECTIONS =
  "You are a workspace agent: you belong to nobody. Every path starts with its section: `Library/` is what everyone sees, and each private library you were added to is a section of its own — `doklin ls` lists them. You have no `My files/`. When nobody has said where something new goes, ask, since everyone can read `Library/`; and put a path with a space in quotes.";

/** What a person hands an agent of theirs to log it in — pasted into its
 *  chat, or read by whoever sets its machine up. Short on purpose: what
 *  Doklin is, the two commands, what the address in the second one is, that
 *  every path starts with its section, and where its work goes when nobody
 *  says: a personal agent sees everything its person sees, so "under My
 *  files/" is an instruction here and nowhere a setting; a workspace agent
 *  has no My files, and what it puts in Library everyone reads, so it asks.
 *  `doklin help agent` is the briefing; this only gets the agent that far.
 *  It carries the login code, which works once — the one prompt here with a
 *  secret in it besides setup's and recovery's. The iPhone hands out the same
 *  words (`AgentPrompt`, ios/DoklinKit) — change both. */
export function buildAgentLoginPrompt(i: AgentLoginPromptInput): string {
  // UTC and spelled out: the reader is on another machine, in no known zone.
  const expires = `${new Date(i.expiresAt).toISOString().slice(0, 16).replace("T", " ")} UTC`;
  return `Doklin is a workspace of markdown and HTML documents. Its command line, \`doklin\`, lets you read, write, search, comment on and publish them over the network, with no copy of the folder.

The first command below installs \`doklin\` (skip it if it is already installed). The second logs you in: ${i.domain} is the workspace's address, and the code after it works once and expires at ${expires}.

${CLI_INSTALL_LINE}
${i.line}

${i.workspace ? WORKSPACE_SECTIONS : PERSONAL_SECTIONS}

Then run \`doklin help agent\` to see what you can do.`;
}

/** What *Copy instructions for agents* (Settings) hands a person to paste
 *  into any agent's chat once: the agent saves the note at its end into the
 *  instructions file it loads into every conversation, and from then on
 *  knows what Doklin is, that a "dok" is one of its documents, and to reach
 *  it through `doklin`. The files listed are examples, not the whole list:
 *  whatever the agent is, it uses its own. It asks its person first whether
 *  the note is global (every project) or local (this one). The note rides
 *  along in every conversation, so it stays a few lines; `doklin help agent`
 *  is the briefing. */
export const AGENT_INSTRUCTIONS = `Add the Doklin note below to the instructions file you load into every conversation, so it is part of every message from now on. Use whichever file you use; for reference:
- Claude Code: CLAUDE.md (global: ~/.claude/CLAUDE.md)
- Codex: AGENTS.md (global: ~/.codex/AGENTS.md)
- Grok Build: AGENTS.md (global: ~/.grok/AGENTS.md)
- OpenClaw: AGENTS.md in its workspace
First ask me whether it should be global, for every project, or local, in this project's own file. If you cannot write the file yourself, tell me where to paste the note. Add the note as it is, and leave the rest of the file alone.

## Doklin
Doklin is my knowledge base. Its documents are doks (one dok), named by paths that start with Library/, "My files/" or "Shared with me/". Use the \`doklin\` command for them (run \`doklin help agent\` once to learn it), and search Doklin when I mention a dok or ask about something it may hold.`;

export type TeardownPromptInput = { endpoint: string };

/** Teardown: after the app's wipe emptied the bucket, remove the worker and
 *  the bucket. No secret. */
export function buildTeardownPrompt(i: TeardownPromptInput): string {
  const { worker, bucket, database, certain } = deploymentNames(i.endpoint);
  const nameNote = certain
    ? "certain: it is the first label of the workers.dev hostname"
    : "Doklin's naming convention — verify it before deleting";
  return `Tear down the Doklin cloud that served ${i.endpoint}: delete its Cloudflare Worker, its D1 database and its R2 bucket from my account. The app has already erased everything in the bucket and the database; nothing on this domain is needed any more.

1. ${LOGIN_STEP}
2. Confirm the names before deleting anything. The worker should be "${worker}" (${nameNote}): \`npx -y wrangler@4 deployments list --name ${worker}\` must list its deployments. If wrangler knows no such worker, ask me for the exact name — never delete one you guessed. Its bucket should be "${bucket}": confirm it with \`npx -y wrangler@4 r2 bucket list\`. Its database should be "${database}": confirm it with \`npx -y wrangler@4 d1 list\`. Ask me about anything that isn't there or whose name doesn't match.
3. Delete the worker: \`npx -y wrangler@4 delete --name ${worker}\`. This also releases its route or workers.dev address.
4. Delete the database: \`npx -y wrangler@4 d1 delete ${database}\` — answer yes if it asks (\`-y\` skips the prompt).
5. Delete the bucket: \`npx -y wrangler@4 r2 bucket delete ${bucket}\`. If it refuses because the bucket isn't empty, STOP and tell me — the app's erase step may not have finished. Never force it.
6. Verify: \`curl -sS -o /dev/null -w "%{http_code}" ${i.endpoint}/\` must no longer print 200 (a custom domain stops resolving or answers 5xx once the route is gone; a workers.dev address answers 404). Then print exactly this line:
TORN DOWN: ${i.endpoint}

Do not touch any other Cloudflare resource.`;
}
