// The page of one agent's webhook, reached from that agent’s own page
// (CloudAgents.tsx): where Doklin calls it, and what about. What the page
// says is src/webhookPage.ts's; the domain does the rest
// (cloud-worker/src/webhooks.ts) and says what each service calls things.
//
//   setting it up   three steps, one open at a time: where the bot runs; the
//                   lines it is given, and for a service whose runs start on
//                   a new computer a login to keep there as a secret; the
//                   address and the key, which are kept once a test call was
//                   taken
//   set up          why it is not called, if it is not, and the one thing to
//                   do; the folders it is called about; how many calls about
//                   files a day; the address and the key, to test and to
//                   change; and the last calls
//
// Only for an agent of one's own, and only its person: the domain answers
// nobody else. The address and the key go to the domain once and are never
// shown again, here or anywhere.
//
// The iPhone has the same pages (ios/Doklin/WebhookView.swift): change both.

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { Webhook, WebhookAnswer, WebhookFolder, WebhookServiceId, WebhookSetup } from "../cloud-worker/src/wire";
import Avatar from "./Avatar";
import { backend, type CloudWebhooks } from "./backend";
import type { CloudStatus, WebhookAsk } from "./cloud";
import { folderAt, folderIcon, folderWords, pathOfFolder, whoOpens } from "./cloudFolders";
import { FolderPicker, Icon, Row, Step } from "./cloudParts";
import { SecretInput } from "./SecretInput";
import { documentName } from "./docLinks";
import { pageLinkUrl } from "./pageLink";
import {
  FOLDER_KINDS,
  SENDS,
  TROUBLE_BUTTON,
  addedLine,
  badgeOf,
  callWords,
  lastKind,
  mostChoices,
  pasteTitle,
  readyTitle,
  removeText,
  serviceLabel,
  setUpLede,
  troubleOf,
  type FolderKind,
} from "./webhookPage";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Whose webhook shows, null the agent's own page. `moving`: the steps again, for
 *  one that is set up. `leaving`: it asks whether to remove it. */
export type WebhookAt = { id: string; name: string; moving?: boolean; leaving?: boolean } | null;

/* ---------- What the domain said ---------- */

export type WebhookHeld = {
  /** Null until the domain has answered. */
  answer: WebhookAnswer | null;
  error: string | null;
  load: () => Promise<void>;
  /** Change it: the page shows what it is then. Rejects with why not. */
  ask: (what: WebhookAsk) => Promise<void>;
};

/** The webhook of the agent `at`, asked for when its page opens. `onTaggable`:
 *  it was set up or removed, so whom the reader can tag is another list. */
export function useWebhook(root: string | null, at: WebhookAt, onTaggable: () => void): WebhookHeld {
  const { webhooks } = backend;
  const taggable = useRef(onTaggable);
  taggable.current = onTaggable;
  const agent = at?.id ?? null;
  const [held, setHeld] = useState<{ agent: string; answer: WebhookAnswer | null; error: string | null } | null>(null);
  // An answer that was on its way when something changed is older than the
  // change, and says nothing.
  const turn = useRef(0);
  const say = useCallback(
    async (what: WebhookAsk) => {
      if (root === null || agent === null || !webhooks) return;
      turn.current += 1;
      const mine = turn.current;
      const answer = await webhooks.webhook(root, agent, what);
      if (turn.current === mine) setHeld({ agent, answer, error: null });
      if (what.do === "set" || what.do === "remove") taggable.current();
    },
    [root, agent, webhooks],
  );
  const load = useCallback(async () => {
    try {
      await say({ do: "show" });
    } catch (e) {
      if (agent !== null) setHeld((was) => ({ agent, answer: was?.agent === agent ? was.answer : null, error: errText(e) }));
    }
  }, [say, agent]);
  useEffect(() => void load(), [load]);
  const now = held !== null && held.agent === agent ? held : null;
  return { answer: now?.answer ?? null, error: now?.error ?? null, load, ask: say };
}

/* ---------- The head ---------- */

/** What stands over the page in the place of the window's own title. */
export function WebhookHead({ at, held, onAt }: { at: NonNullable<WebhookAt>; held: WebhookHeld; onAt: (at: WebhookAt) => void }) {
  const webhook = held.answer?.webhook ?? null;
  const steps = webhook === null || at.moving === true;
  const badge = webhook && !steps ? badgeOf(webhook) : null;
  const known = held.answer !== null;
  return (
    <div className="integ-head" data-testid="webhook-head">
      <button className="cloud-link integ-back" data-testid="webhook-back" onClick={() => onAt(at.moving ? { id: at.id, name: at.name } : null)}>
        <Icon name="back" size={13} />
        {at.moving ? "Webhook" : at.name}
      </button>
      <div className="integ-head-row">
        <Avatar name={at.name} size={48} agent />
        <div className="integ-head-words">
          <h2 className="cloud-page-title" data-testid="cloud-page-title">
            {known && steps ? "Set up a webhook" : at.name}
            {badge && (
              <span className={`integ-badge is-${badge.tone}`} data-testid="webhook-badge">
                {badge.text}
              </span>
            )}
          </h2>
          {known && <p className="integ-note">{webhook && !steps ? `Called at ${webhook.name}` : setUpLede(at.name)}</p>}
        </div>
        {webhook && !steps && !at.leaving && (
          <div className="integ-head-actions">
            <button className="modal-btn is-danger-outline" data-testid="webhook-remove" onClick={() => onAt({ ...at, leaving: true })}>
              Remove webhook
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------- The page ---------- */

/** What every part of the page is given. */
type Parts = {
  webhooks: CloudWebhooks;
  cloud: CloudStatus;
  agent: { id: string; name: string };
  held: WebhookHeld;
  copy: (key: string, text: string) => void;
  copied: string | null;
  onOpenExternal: (url: string) => void;
};

/** How often a page that shows a call being tried looks how it went. */
const LOOK_MS = 15_000;

export default function CloudWebhook({
  at,
  onAt,
  showing,
  onOpenLink,
  ...rest
}: Omit<Parts, "agent"> & {
  at: NonNullable<WebhookAt>;
  onAt: (at: WebhookAt) => void;
  /** The page is the one on screen. */
  showing: boolean;
  /** Open the note a link to a page names; the window closes. */
  onOpenLink: (url: string) => void;
}) {
  const { held, cloud } = rest;
  const { answer, load } = held;
  const agent = { id: at.id, name: at.name };
  const parts: Parts = { ...rest, agent };
  /** The service that just took its test call. */
  const [taken, setTaken] = useState<string | null>(null);

  const tried = answer?.webhook != null && (answer.webhook.failingAt !== null || answer.recent.some((c) => c.state === "trying"));
  useEffect(() => {
    if (!showing || !tried) return;
    const timer = window.setInterval(() => document.visibilityState === "visible" && void load(), LOOK_MS);
    return () => window.clearInterval(timer);
  }, [showing, tried, load]);

  if (answer === null) {
    return (
      <p className="integ-note" data-testid="webhook-asking">
        {held.error ?? `Asking ${cloud.domain}…`}
      </p>
    );
  }
  const { webhook } = answer;
  if (webhook === null || at.moving) {
    return (
      <div className="integ-page">
        <Steps
          {...parts}
          services={answer.services}
          onDone={(name) => {
            setTaken(name);
            onAt(agent);
          }}
        />
      </div>
    );
  }
  const setup = answer.services.find((s) => s.id === webhook.service) ?? null;
  return (
    <div className="integ-page">
      {at.leaving && <Leave {...parts} onDone={() => onAt(agent)} />}
      {taken !== null && (
        <div className="cloud-card cloud-card--ok" role="status" data-testid="webhook-taken">
          <div className="cloud-card-title">{taken} answered</div>
          <p className="integ-note">
            You can tag {at.name} in a comment on any note now. Add a folder below for it to hear of files too.
          </p>
        </div>
      )}
      <Trouble {...parts} webhook={webhook} waiting={answer.waiting} setup={setup} />
      <CallWhen {...parts} webhook={webhook} />
      <Settings {...parts} webhook={webhook} setup={setup} onMove={() => onAt({ ...agent, moving: true })} />
      <Recent {...parts} answer={answer} onOpenLink={onOpenLink} />
    </div>
  );
}

function Leave({ agent, held, onDone }: Parts & { onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const leave = async () => {
    setBusy(true);
    setError(null);
    try {
      await held.ask({ do: "remove" });
      onDone();
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  return (
    <div className="cloud-card" data-testid="webhook-leave">
      <div className="cloud-card-title">Remove {agent.name}’s webhook?</div>
      <p className="integ-note">{removeText(agent.name)}</p>
      <div className="modal-buttons">
        <button className="modal-btn is-danger-solid" data-testid="webhook-leave-yes" disabled={busy} onClick={() => void leave()}>
          Remove webhook
        </button>
        <button className="modal-btn" disabled={busy} onClick={onDone}>
          Cancel
        </button>
      </div>
      {error && <div className="modal-error">{error}</div>}
    </div>
  );
}

/* ---------- Setting it up ---------- */

function Steps({ services, onDone, ...parts }: Parts & { services: WebhookSetup[]; onDone: (service: string) => void }) {
  const [chosen, setChosen] = useState<WebhookServiceId | null>(null);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const setup = services.find((s) => s.id === chosen) ?? null;
  const back = (to: 1 | 2, label: string) => (
    <button className="cloud-link" data-testid={`webhook-again-${to}`} onClick={() => setStep(to)}>
      {label}
    </button>
  );
  return (
    <>
      <ol className="integ-steps" data-testid="webhook-steps">
        <Step n={1} testid="webhook-step-1" open={step === 1} done={step > 1} title={step > 1 && setup ? serviceLabel(setup) : "Where does your bot run?"} change={back(1, "Change")}>
          <div className="integ-form">
            <div className="integ-rows webhook-services" role="list">
              {services.map((s) => (
                <button
                  key={s.id}
                  role="listitem"
                  className="webhook-service"
                  data-testid={`webhook-service-${s.id}`}
                  onClick={() => {
                    setChosen(s.id);
                    setStep(2);
                  }}
                >
                  <span className="integ-row-words">
                    <span className="integ-row-title">{serviceLabel(s)}</span>
                    <span className="integ-note">{s.note}</span>
                  </span>
                  <Icon name="next" size={14} />
                </button>
              ))}
            </div>
          </div>
        </Step>
        <Step n={2} testid="webhook-step-2" open={step === 2} done={step > 2} title={setup ? readyTitle(setup) : "Get it ready"} change={back(2, "Show the lines")}>
          {setup && <Ready {...parts} setup={setup} onNext={() => setStep(3)} />}
        </Step>
        <Step n={3} testid="webhook-step-3" open={step === 3} done={false} title={setup ? pasteTitle(setup) : "Paste its address and key"}>
          {setup && <LineForm {...parts} setup={setup} address onSaved={onDone} onCancel={null} />}
        </Step>
      </ol>
      <p className="webhook-sends integ-note" data-testid="webhook-sends">
        <b>{SENDS.what}</b> {SENDS.text}
      </p>
    </>
  );
}

/** What the bot is told once, and a login for one that needs it kept. */
function Ready({ setup, onNext, ...parts }: Parts & { setup: WebhookSetup; onNext: () => void }) {
  const { copy, copied } = parts;
  return (
    <div className="integ-form" data-testid="webhook-ready">
      <p className="integ-note">{setup.paste}</p>
      <pre className="cloud-prompt" data-testid="webhook-lines">
        {setup.lines}
      </pre>
      <div className="integ-actions">
        <button className="modal-btn is-primary" data-testid="webhook-copy-lines" onClick={() => copy("webhook-lines", setup.lines)}>
          {copied === "webhook-lines" ? "Copied ✓" : "Copy the lines"}
        </button>
        {setup.page && <OpenPage {...parts} setup={setup} page={setup.page} />}
      </div>
      {setup.login !== null && (
        <>
          <p className="integ-note">{setup.login}</p>
          <Login {...parts} />
        </>
      )}
      <div className="integ-actions">
        <button className="modal-btn" data-testid="webhook-next" onClick={onNext}>
          Continue
        </button>
      </div>
    </div>
  );
}

function OpenPage({ setup, page, onOpenExternal }: Parts & { setup: WebhookSetup; page: string }) {
  return (
    <button type="button" className="modal-btn integ-out" data-testid="webhook-open-page" onClick={() => onOpenExternal(page)}>
      Open {serviceLabel(setup)}
      <Icon name="out" size={12} />
    </button>
  );
}

/** A login to be kept as a secret where the agent runs. Shown this once. */
function Login({ webhooks, cloud, agent, copy, copied }: Parts) {
  const [login, setLogin] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const make = async () => {
    setBusy(true);
    setError(null);
    try {
      setLogin(await webhooks.login(cloud.root, agent.id));
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {login === null ? (
        <div className="integ-actions">
          <button type="button" className="modal-btn" data-testid="webhook-login-make" disabled={busy} onClick={() => void make()}>
            Make a login
          </button>
        </div>
      ) : (
        <>
          <div className="integ-field">
            <input className="modal-field-input modal-field-token" readOnly aria-label="Login" data-testid="webhook-login" value={login} onFocus={(e) => e.target.select()} />
            <button type="button" className="modal-btn" data-testid="webhook-login-copy" onClick={() => copy("webhook-login", login)}>
              {copied === "webhook-login" ? "Copied ✓" : "Copy"}
            </button>
          </div>
          <p className="integ-note">
            This is the only time it is shown. It is one of {agent.name}’s machines under Agents, where you can log it out.
          </p>
        </>
      )}
      {error && <div className="modal-error">{error}</div>}
    </>
  );
}

/** The address and the key, or a new key alone for the address it has. Kept
 *  once a test call was taken. */
function LineForm({
  setup,
  address,
  held,
  cloud,
  agent,
  onSaved,
  onCancel,
  ...parts
}: Parts & { setup: WebhookSetup; address: boolean; onSaved: (service: string) => void; onCancel: (() => void) | null }) {
  const id = useId();
  const [url, setUrl] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // What was said of the line before is not said of this one.
  const typeUrl = (to: string) => {
    setUrl(to);
    setError(null);
  };
  const typeKey = (to: string) => {
    setKey(to);
    setError(null);
  };
  const name = serviceLabel(setup);
  const ready = (!address || url.trim() !== "") && (setup.keyless || key.trim() !== "");
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      await held.ask({ do: "set", service: setup.id, url: address ? url : null, key });
      onSaved(setup.name || "Your bot");
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  const label = setup.key === "key" ? "Key" : "Token";
  return (
    <form className="integ-form" data-testid="webhook-line" onSubmit={(e) => void save(e)}>
      <p className="integ-note">{setup.find}</p>
      {setup.page && (
        <div className="integ-actions">
          <OpenPage {...parts} setup={setup} page={setup.page} held={held} cloud={cloud} agent={agent} />
        </div>
      )}
      {address && (
        <>
          <label className="modal-field-label" htmlFor={`${id}-url`}>
            Address
          </label>
          <input
            id={`${id}-url`}
            className="modal-field-input"
            autoComplete="off"
            spellCheck={false}
            autoFocus
            placeholder="https://"
            data-testid="webhook-url"
            value={url}
            onChange={(e) => typeUrl(e.target.value)}
          />
        </>
      )}
      <label className="modal-field-label" htmlFor={`${id}-key`}>
        {setup.keyless ? `${label}, if it asks for one` : label}
      </label>
      <SecretInput id={`${id}-key`} autoFocus={!address} placeholder="Paste it here" data-testid="webhook-key" value={key} onValue={typeKey} />
      {error && (
        <div className="modal-error" role="alert" data-testid="webhook-line-error">
          {error}
        </div>
      )}
      <div className="integ-actions">
        <button type="submit" className="modal-btn is-primary" data-testid="webhook-save" disabled={busy || !ready}>
          {busy ? `Calling ${name === "Another address" ? "your bot" : name}…` : "Save and send a test"}
        </button>
        {onCancel && (
          <button type="button" className="modal-btn" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
        )}
        <span className="integ-note">
          {address ? `${agent.name} can be tagged once it answers.` : `${cloud.name} keeps it encrypted, and nobody can see it again.`}
        </span>
      </div>
    </form>
  );
}

/* ---------- Set up ---------- */

function Trouble({ webhook, waiting, setup, ...parts }: Parts & { webhook: Webhook; waiting: number; setup: WebhookSetup | null }) {
  const { agent, held } = parts;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const words = troubleOf(agent.name, { webhook, waiting });
  if (!words) return null;
  const put = async (what: WebhookAsk) => {
    setBusy(true);
    setError(null);
    try {
      await held.ask(what);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="integ-trouble" role="status" data-testid="webhook-trouble">
      <span className="integ-trouble-dot" aria-hidden />
      <div className="integ-row-words">
        <span className="integ-row-title">{words.title}</span>
        <span className="integ-note">{words.text}</span>
      </div>
      {words.act !== "key" && (
        <button className="modal-btn is-primary" data-testid="webhook-fix" disabled={busy} onClick={() => void put({ do: words.act === "resume" ? "resume" : "test" })}>
          {TROUBLE_BUTTON[words.act]}
        </button>
      )}
      {error && <div className="modal-error webhook-wide">{error}</div>}
      {words.act === "key" && setup && (
        <div className="webhook-wide">
          <LineForm {...parts} setup={setup} address={false} onSaved={() => {}} onCancel={null} />
        </div>
      )}
    </div>
  );
}

/** What it is called about: a tag, always, and the folders its person adds. */
function CallWhen({ webhook, ...parts }: Parts & { webhook: Webhook }) {
  const { cloud, held } = parts;
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = async (what: WebhookAsk) => {
    setBusy(true);
    setError(null);
    try {
      await held.ask(what);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="integ-section">
      <h3>Call it when</h3>
      <div className="integ-rows" data-testid="webhook-when">
        <div className="integ-row webhook-row">
          <Icon name="at" />
          <div className="integ-row-words">
            <span className="integ-row-title">You tag it in a comment</span>
            <span className="integ-note">Sent when you press Enter</span>
          </div>
          <span className="integ-note">Always on</span>
        </div>
        {webhook.folders.map((folder) => (
          <FolderRow key={`${folder.space}/${folder.dir}`} cloud={cloud} folder={folder} busy={busy} onAsk={(what) => void change(what)} />
        ))}
        {adding ? (
          <AddFolder {...parts} webhook={webhook} onDone={() => setAdding(false)} />
        ) : (
          <button className="webhook-add cloud-link" data-testid="webhook-add-folder" onClick={() => setAdding(true)}>
            <Icon name="plus" />
            Add a folder
          </button>
        )}
      </div>
      {error && <div className="modal-error">{error}</div>}
    </section>
  );
}

function FolderRow({ cloud, folder, busy, onAsk }: { cloud: CloudStatus; folder: WebhookFolder; busy: boolean; onAsk: (what: WebhookAsk) => void }) {
  const path = pathOfFolder(cloud, folder);
  const { space, dir, added, changed, removed } = folder;
  const lost = folder.lost === true || path === null;
  const last = lastKind(folder);
  const name = path === null ? "A folder that isn’t here" : folderWords(path);
  return (
    <div className="integ-row webhook-row" data-testid="webhook-folder">
      <Icon name={path === null ? "folder" : folderIcon(cloud, path)} />
      <div className="integ-row-words">
        <span className="integ-row-title">{name}</span>
        <span className="integ-note">{lost || path === null ? "You can’t open it any more, so nothing in it is told." : `${whoOpens(cloud, path)} can open it`}</span>
      </div>
      <div className="webhook-kinds">
        {FOLDER_KINDS.map(({ kind, label }) => (
          <label key={kind} title={kind === last ? "Remove the folder to stop being called about it" : undefined}>
            <input
              type="checkbox"
              data-testid={`webhook-folder-${kind}`}
              checked={folder[kind]}
              disabled={busy || lost || kind === last}
              onChange={() => onAsk({ do: "follow", space, dir, added, changed, removed, [kind]: !folder[kind] })}
            />
            {label}
          </label>
        ))}
      </div>
      <button className="webhook-drop" title={`Stop calling about ${name}`} aria-label={`Stop calling about ${name}`} data-testid="webhook-folder-remove" disabled={busy} onClick={() => onAsk({ do: "unfollow", space, dir })}>
        <Icon name="close" size={13} />
      </button>
    </div>
  );
}

function AddFolder({ webhooks, cloud, agent, held, webhook, onDone }: Parts & { webhook: Webhook; onDone: () => void }) {
  const [path, setPath] = useState<string | null>(null);
  const [on, setOn] = useState<Record<FolderKind, boolean>>({ added: true, changed: false, removed: false });
  const [line, setLine] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const folder = path === null ? null : folderAt(cloud, path);
  const space = folder?.space ?? null;
  const dir = folder?.dir ?? null;
  const { root } = cloud;
  useEffect(() => {
    setLine(null);
    if (space === null || dir === null) return;
    let live = true;
    webhooks
      .added(root, agent.id, { space, dir })
      .then((n) => live && setLine(addedLine(n)))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [webhooks, root, agent.id, space, dir]);
  const save = async () => {
    if (!folder) return;
    setBusy(true);
    setError(null);
    try {
      await held.ask({ do: "follow", ...folder, ...on });
      onDone();
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  return (
    <div className="integ-form webhook-adding" data-testid="webhook-adding">
      <FolderPicker cloud={cloud} name={null} chosen={path} onChoose={setPath} />
      {path !== null && (
        <p className="integ-note" data-testid="webhook-added-line">
          {folderWords(path)}. {line}
        </p>
      )}
      <h4 className="webhook-kinds-title">Call {agent.name} when a file is</h4>
      <div className="cloud-scopes">
        {FOLDER_KINDS.map(({ kind, label, what }) => (
          <label className="cloud-scope" key={kind}>
            <input type="checkbox" data-testid={`webhook-kind-${kind}`} checked={on[kind]} onChange={() => setOn((was) => ({ ...was, [kind]: !was[kind] }))} />
            <span>
              <strong>{label}</strong> — {what}
            </span>
          </label>
        ))}
      </div>
      <p className="integ-note">{webhook.name} is sent each file’s path and a link, never what the file says. What agents write doesn’t call anyone.</p>
      {error && <div className="modal-error">{error}</div>}
      <div className="integ-actions">
        <button className="modal-btn is-primary" data-testid="webhook-folder-save" disabled={busy || folder === null || !(on.added || on.changed || on.removed)} onClick={() => void save()}>
          Add folder
        </button>
        <button className="modal-btn" disabled={busy} onClick={onDone}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function Settings({ webhook, setup, onMove, ...parts }: Parts & { webhook: Webhook; setup: WebhookSetup | null; onMove: () => void }) {
  const { held } = parts;
  /** What is open under its row. */
  const [open, setOpen] = useState<"key" | "login" | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const put = async (what: WebhookAsk, then: string | null) => {
    setBusy(true);
    setSaid(null);
    setError(null);
    try {
      await held.ask(what);
      setSaid(then);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const toggle = (what: "key" | "login") => setOpen((was) => (was === what ? null : what));
  return (
    <section className="integ-section">
      <h3>Settings</h3>
      <div className="integ-rows">
        <Row
          title="Most calls about files in a day"
          testid="webhook-most"
          action={
            <select className="modal-field-input" aria-label="Most calls about files in a day" data-testid="webhook-most-pick" value={webhook.most} disabled={busy} onChange={(e) => void put({ do: "most", most: Number(e.target.value) }, null)}>
              {mostChoices(webhook.most).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          }
        >
          At this number they pause until you resume them. Tags still work. {webhook.today} today.
        </Row>
        <Row
          title={webhook.name}
          testid="webhook-line-row"
          action={
            <span className="integ-head-actions">
              <button className="modal-btn" data-testid="webhook-test" disabled={busy} onClick={() => void put({ do: "test" }, `${webhook.name} answered.`)}>
                Send a test
              </button>
              {/* A key that is refused has its field above. */}
              {webhook.paused !== "key" && setup && (
                <button className="modal-btn" aria-expanded={open === "key"} data-testid="webhook-update-key" onClick={() => toggle("key")}>
                  Update {setup.key}
                </button>
              )}
              <button className="modal-btn" data-testid="webhook-move" onClick={onMove}>
                Change address
              </button>
            </span>
          }
        >
          {webhook.host} · the address and the key are stored encrypted
        </Row>
        {open === "key" && setup && (
          <div className="integ-under">
            <LineForm {...parts} setup={setup} address={false} onSaved={() => setOpen(null)} onCancel={() => setOpen(null)} />
          </div>
        )}
        {setup?.login != null && (
          <Row
            title="A login to keep as a secret"
            testid="webhook-login-row"
            action={
              <button className="modal-btn" aria-expanded={open === "login"} data-testid="webhook-login-open" onClick={() => toggle("login")}>
                New login
              </button>
            }
          >
            Each run there starts on a new computer.
          </Row>
        )}
        {open === "login" && setup?.login != null && (
          <div className="integ-under integ-form">
            <p className="integ-note">{setup.login}</p>
            <Login {...parts} />
          </div>
        )}
      </div>
      {said && (
        <p className="integ-note" role="status" data-testid="webhook-said">
          {said}
        </p>
      )}
      {error && (
        <div className="modal-error" role="alert" data-testid="webhook-error">
          {error}
        </div>
      )}
    </section>
  );
}

function Recent({ cloud, agent, answer, onOpenLink }: Parts & { answer: WebhookAnswer; onOpenLink: (url: string) => void }) {
  const { root } = cloud;
  const { recent } = answer;
  const [notes, setNotes] = useState<ReadonlyMap<string, string>>(new Map());
  const tagged = recent.some((c) => c.kind === "tag");
  useEffect(() => {
    if (!tagged) return;
    let live = true;
    backend.documents
      .documents(root)
      .then((list) => live && setNotes(new Map(list.flatMap((doc) => (doc.fileId ? [[doc.fileId, documentName(doc.path)] as const] : [])))))
      .catch((e) => console.error("listing the documents failed", e));
    return () => {
      live = false;
    };
  }, [root, tagged]);
  return (
    <section className="integ-section" data-testid="webhook-recent">
      <h3>Recent calls</h3>
      {recent.length === 0 ? (
        <p className="integ-note">None yet. Tag {agent.name} in a comment to call it.</p>
      ) : (
        <div className="integ-rows">
          {recent.map((call) => {
            const path = call.folder ? pathOfFolder(cloud, call.folder) : null;
            const note = call.note ? (notes.get(call.note.file) ?? null) : null;
            const said = callWords(call, { note, folder: path === null ? null : folderWords(path) });
            return (
              <div className="integ-item" key={call.id} data-testid="webhook-call">
                <Icon name={call.kind === "tag" ? "at" : "folder"} />
                <span className="integ-item-title">{said.title}</span>
                <span className={`integ-note integ-item-when${said.tone === "warn" ? " is-warn" : ""}`}>{said.state}</span>
                {call.note && note !== null && (
                  <button
                    className="modal-btn"
                    data-testid="webhook-call-open"
                    onClick={() => onOpenLink(pageLinkUrl({ domain: cloud.domain, workspace: cloud.wsId, space: call.note!.space, file: call.note!.file }))}
                  >
                    Open
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
