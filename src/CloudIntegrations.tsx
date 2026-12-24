// The Cloud window's Integrations page (CloudPanel.tsx): the services whose
// things arrive here as notes, each with a page of its own. What the page
// says and how a connection's state is read is src/integrationsPage.ts's;
// the domain does the rest (cloud-worker/src/integrations.ts).
//
//   the list        a card for each service: what it does, and Connect or
//                   Manage
//   its page        before it is connected: what arrives, where, and what it
//                   may do there; an owner also sees who else connected
//                   theirs, to disconnect it and nothing more
//   connecting it   three steps, one open at a time: the API key, the
//                   folder, the webhook. The last is done when the service's
//                   first signed call arrives, which the page watches for,
//                   and then it shows the connected page by itself
//   connected       its folder, private meetings (off until turned on), the
//                   account and the webhook, what came in lately, and, when
//                   nothing arrives any more, why and the one thing to do
//
// Everybody connects their own account. The key goes to the domain once and
// is never shown again, here or anywhere. Nothing waits here for an answer:
// what is left out is left out by the setting, and only said.
//
// The iPhone has the same pages (ios/Doklin/IntegrationsView.swift): change
// both.

import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Connection, IntegrationWebhook, IntegrationsAnswer, OthersConnection } from "../cloud-worker/src/wire";
import firefliesLogo from "./assets/integrations/fireflies.svg";
import Avatar from "./Avatar";
import { backend, type CloudIntegrations as Integrations, type IntegrationChange, type TreeNode } from "./backend";
import type { CloudStatus } from "./cloud";
import { INTEGRATIONS, type IntegrationId } from "./integrations";
import {
  PRIVATE_LABEL,
  SERVICES,
  accountLine,
  badgeOf,
  folderAt,
  folderChoices,
  folderIcon,
  folderWords,
  itemWords,
  offeredFolder,
  pathOfFolder,
  privateHint,
  serviceStory,
  stageOf,
  troubleOf,
  troubleWords,
  whenAt,
  whenRow,
  whoOpens,
  whose,
  type ServicePage,
} from "./integrationsPage";
import { pageLinkUrl } from "./pageLink";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const LOGOS: Record<IntegrationId, string> = { fireflies: firefliesLogo };

/** Which service's page shows, null the list. `connecting`: its steps.
 *  `leaving`: it asks whether to disconnect. */
export type IntegrationAt = { service: IntegrationId; connecting: boolean; leaving: boolean } | null;
export const integrationPage = (service: IntegrationId): IntegrationAt => ({ service, connecting: false, leaving: false });

/* ---------- What the domain said ---------- */

export type IntegrationsHeld = {
  /** Null until the domain has answered. */
  lists: IntegrationsAnswer | null;
  error: string | null;
  load: () => Promise<void>;
  /** This person's connection as a change of it was answered. */
  put: (connection: Connection) => void;
};

/** The connections of the workspace at `root`, asked for when the window
 *  opens: the rail's badge and the page both read them. Null: not this
 *  person's to have here. */
export function useIntegrations(root: string | null): IntegrationsHeld {
  const { integrations } = backend;
  const [lists, setLists] = useState<IntegrationsAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  // An answer that was on its way when something changed is older than the
  // change, and says nothing.
  const turn = useRef(0);
  const load = useCallback(async () => {
    if (root === null || !integrations) return;
    turn.current += 1;
    const mine = turn.current;
    try {
      const answer = await integrations.list(root);
      if (turn.current !== mine) return;
      setLists(answer);
      setError(null);
    } catch (e) {
      if (turn.current === mine) setError(errText(e));
    }
  }, [root, integrations]);
  useEffect(() => void load(), [load]);
  const put = useCallback((connection: Connection) => {
    turn.current += 1;
    setLists((was) => ({
      connections: [...(was?.connections ?? []).filter((c) => c.service !== connection.service), connection],
      others: was?.others ?? [],
    }));
  }, []);
  return { lists, error, load, put };
}

const mineOf = (held: IntegrationsHeld, service: IntegrationId): Connection | null =>
  held.lists?.connections.find((c) => c.service === service) ?? null;

/* ---------- Small parts ---------- */

const ICONS = {
  back: "M15 5l-7 7 7 7",
  out: "M14 4h6v6M20 4l-9 9M18 14v6H4V6h6",
  folder: "M3 6h6l2 2h10v11H3z",
  lock: "M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3",
  list: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01",
  note: "M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h5",
  wait: "M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4",
  down: "M6 9l6 6 6-6",
  check: "M5 12.5l4.5 4.5L19 7.5",
};

function Icon({ name, size = 15 }: { name: keyof typeof ICONS; size?: number }) {
  return (
    <svg className="integ-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={ICONS[name]} />
    </svg>
  );
}

function Logo({ service, large = false }: { service: IntegrationId; large?: boolean }) {
  return (
    <span className={`integ-logo${large ? " is-large" : ""}`}>
      <img src={LOGOS[service]} alt="" />
    </span>
  );
}

function Badge({ connection }: { connection: Connection | null }) {
  const badge = badgeOf(connection);
  return badge && (
    <span className={`integ-badge is-${badge.tone}`} data-testid="integration-badge">
      {badge.text}
    </span>
  );
}

/** A setting's row: its name, what it is, and what changes it. */
function Row({ title, children, action, testid }: { title: ReactNode; children?: ReactNode; action?: ReactNode; testid?: string }) {
  return (
    <div className="integ-row" data-testid={testid}>
      <div className="integ-row-words">
        <span className="integ-row-title">{title}</span>
        {children && <span className="integ-note">{children}</span>}
      </div>
      {action}
    </div>
  );
}

function PrivateSwitch({ service, on, disabled, onFlip }: { service: ServicePage; on: boolean; disabled?: boolean; onFlip: () => void }) {
  return (
    <Row
      title={PRIVATE_LABEL}
      action={
        <button type="button" role="switch" className="switch" aria-checked={on} aria-label={PRIVATE_LABEL} data-testid="integration-private" disabled={disabled} onClick={onFlip}>
          <span />
        </button>
      }
    >
      {privateHint(service)}
    </Row>
  );
}

/* ---------- The head ---------- */

/** What stands over a service's page in the place of the window's own title:
 *  the way back, its logo and name, and what can be done with it. */
export function IntegrationHead({
  at,
  held,
  onAt,
}: {
  at: NonNullable<IntegrationAt>;
  held: IntegrationsHeld;
  onAt: (at: IntegrationAt) => void;
}) {
  const service = SERVICES[at.service];
  const mine = mineOf(held, at.service);
  const connected = stageOf(mine) === "connected";
  const steps = at.connecting && !connected;
  return (
    <div className="integ-head" data-testid="integration-head">
      <button className="cloud-link integ-back" data-testid="integration-back" onClick={() => onAt(steps ? integrationPage(at.service) : null)}>
        <Icon name="back" size={13} />
        {steps ? service.name : "Integrations"}
      </button>
      <div className="integ-head-row">
        <Logo service={at.service} large />
        <div className="integ-head-words">
          <h2 className="cloud-page-title" data-testid="cloud-page-title">
            {steps ? `Connect ${service.name}` : service.name}
            {!steps && <Badge connection={mine} />}
          </h2>
          <p className="integ-note">{steps ? "Three steps, about two minutes." : service.about}</p>
        </div>
        {!steps && held.lists !== null && (
          <div className="integ-head-actions">
            {mine && !at.leaving && (
              <button className="modal-btn is-danger-outline" data-testid="integration-disconnect" onClick={() => onAt({ ...at, leaving: true })}>
                Disconnect
              </button>
            )}
            {!connected && (
              <button className="modal-btn is-primary" data-testid="integration-connect" onClick={() => onAt({ service: at.service, connecting: true, leaving: false })}>
                {mine ? "Continue" : "Connect"}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------- The page ---------- */

/** What every part of a service's page is given. */
type Parts = {
  integrations: Integrations;
  cloud: CloudStatus;
  service: ServicePage;
  held: IntegrationsHeld;
  copy: (key: string, text: string) => void;
  copied: string | null;
  onOpenExternal: (url: string) => void;
  /** Bring in what waited, once what held it back is put right. */
  catchUp: (connection: Connection) => void;
};

export default function CloudIntegrations({
  integrations,
  cloud,
  held,
  at,
  onAt,
  showing,
  copy,
  copied,
  onOpenExternal,
  onOpenLink,
}: {
  integrations: Integrations;
  cloud: CloudStatus;
  held: IntegrationsHeld;
  at: IntegrationAt;
  onAt: (at: IntegrationAt) => void;
  /** The page is the one on screen. */
  showing: boolean;
  copy: (key: string, text: string) => void;
  copied: string | null;
  onOpenExternal: (url: string) => void;
  /** Open the note a link to a page names; the window closes. */
  onOpenLink: (url: string) => void;
}) {
  const { root } = cloud;
  const { load, put } = held;
  const mine = at && mineOf(held, at.service);
  const stage = stageOf(mine);

  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  // What waits is brought in one a request, for as long as fewer wait after
  // each. What is left then is the domain's to try, once a day.
  const catching = useRef(false);
  const catchUp = useCallback(
    async (connection: Connection) => {
      if (catching.current || connection.waiting === 0 || connection.trouble !== null || connection.folder === null) return;
      catching.current = true;
      try {
        for (let left = connection.waiting; ; ) {
          const now = await integrations.catchUp(root, connection.service);
          if (gone.current) return;
          put(now);
          if (now.waiting === 0 || now.waiting >= left || now.trouble !== null) return;
          left = now.waiting;
        }
      } catch {
        // Still waiting, as the page says.
      } finally {
        catching.current = false;
      }
    },
    [integrations, root, put],
  );

  // Once each time a service's page opens.
  const caughtUp = useRef<IntegrationId | null>(null);
  useEffect(() => {
    if (!showing || at === null) {
      caughtUp.current = null;
      return;
    }
    if (mine === null || caughtUp.current === at.service) return;
    caughtUp.current = at.service;
    void catchUp(mine);
  }, [showing, at, mine, catchUp]);

  // The last step is done by a call that arrives at the domain: it is asked
  // whether one did, while the step shows.
  const watching = showing && at !== null && at.connecting && stage === "webhook";
  useEffect(() => {
    if (!watching) return;
    const since = Date.now();
    let timer = 0;
    const next = () => {
      timer = window.setTimeout(
        () => {
          const asked = document.visibilityState === "visible" ? load() : Promise.resolve();
          void asked.then(() => !gone.current && timer !== 0 && next());
        },
        Date.now() - since < 5 * 60_000 ? 3000 : 20_000,
      );
    };
    next();
    return () => {
      window.clearTimeout(timer);
      timer = 0;
    };
  }, [watching, load]);

  if (held.lists === null) {
    return (
      <p className="integ-note" data-testid="integrations-asking">
        {held.error ?? `Asking ${cloud.domain}…`}
      </p>
    );
  }

  if (at === null) {
    return (
      <ul className="integ-cards" data-testid="integrations-list">
        {INTEGRATIONS.map(({ id }) => {
          const service = SERVICES[id];
          const connection = mineOf(held, id);
          const connected = stageOf(connection) === "connected";
          return (
            <li className="integ-card" key={id} data-testid={`integration-${id}`}>
              <div className="integ-card-top">
                <Logo service={id} />
                <Badge connection={connection} />
              </div>
              <div>
                <h3 className="integ-card-name">
                  <button data-testid={`integration-open-${id}`} onClick={() => onAt(integrationPage(id))}>
                    {service.name}
                  </button>
                </h3>
                <p className="integ-note">{service.does}</p>
              </div>
              <div className="integ-card-foot">
                <span className="integ-note">{service.category}</span>
                <button
                  className={`modal-btn${connected ? "" : " is-primary"}`}
                  data-testid={`integration-go-${id}`}
                  onClick={() => onAt({ service: id, connecting: !connected, leaving: false })}
                >
                  {connected ? "Manage" : connection ? "Continue" : "Connect"}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    );
  }

  const service = SERVICES[at.service];
  const parts: Parts = { integrations, cloud, service, held, copy, copied, onOpenExternal, catchUp: (c) => void catchUp(c) };
  const others = held.lists.others.filter((o) => o.service === at.service);
  const steps = at.connecting && stage !== "connected";
  return (
    <div className="integ-page" key={at.service}>
      {at.leaving && mine && !steps && <Leave {...parts} onDone={() => onAt(integrationPage(at.service))} />}
      {steps ? (
        <Steps {...parts} connection={mine} />
      ) : mine && stage === "connected" ? (
        <Connected
          {...parts}
          connection={mine}
          onOpenNote={(note) => onOpenLink(pageLinkUrl({ domain: cloud.domain, workspace: cloud.wsId, space: note.space, file: note.file }))}
        />
      ) : (
        others.length === 0 && <About {...parts} />
      )}
      {!steps && others.length > 0 && <Others {...parts} others={others} />}
      {!steps && stage !== "connected" && others.length > 0 && <About {...parts} />}
    </div>
  );
}

/* ---------- Before it is connected ---------- */

/** Today as a meeting's note starts its name with it. */
const dayHere = (): string => {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
};

function About({ cloud, service, onOpenExternal }: Parts) {
  return (
    <div className="integ-about" data-testid="integration-about">
      <div className="integ-about-main">
        <div className="integ-preview" aria-hidden>
          <div className="integ-preview-note">
            <span className="integ-preview-title">{dayHere()} Weekly sync</span>
            <span className="integ-preview-line">
              <span>Recording in {service.name}</span> · 42 minutes · Maya, Omar
            </span>
            <span className="integ-preview-heading">Summary</span>
            <i style={{ width: "82%" }} />
            <i style={{ width: "60%" }} />
            <span className="integ-preview-heading">Action items</span>
            <i style={{ width: "54%" }} />
          </div>
        </div>
        <p className="integ-story">{serviceStory(service, cloud.name)}</p>
        <ul className="integ-features">
          {service.features.map((f) => (
            <li key={f.title}>
              <Icon name={f.icon} />
              <span>
                <b>{f.title}</b>
                <span className="integ-note">{f.text}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>
      <dl className="integ-facts">
        <div>
          <dt>Category</dt>
          <dd>{service.category}</dd>
        </div>
        <div>
          <dt>Website</dt>
          <dd>
            <button className="cloud-link integ-out" onClick={() => onOpenExternal(service.website.url)}>
              {service.website.label}
              <Icon name="out" size={11} />
            </button>
          </dd>
        </div>
        <div>
          <dt>What it can do</dt>
          <dd>{service.may}</dd>
        </div>
        <div>
          <dt>You need</dt>
          <dd>{service.needs}</dd>
        </div>
      </dl>
    </div>
  );
}

/** To an owner: whose accounts are connected beside their own. */
function Others({ integrations, cloud, service, held, others }: Parts & { others: OthersConnection[] }) {
  const { root } = cloud;
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void backend.cloud
      .directory(root, false)
      .then((rows) => live && setNames(new Map(rows.map((row) => [row.id, row.name]))))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [root]);
  const disconnect = async (member: string) => {
    setBusy(true);
    setError(null);
    try {
      await integrations.disconnect(root, service.id, member);
      setConfirm(null);
      await held.load();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const folder = (o: OthersConnection): string => {
    if (o.hidden) return "A folder you can’t open";
    if (o.folder === null) return "No folder chosen yet";
    const path = pathOfFolder(cloud, o.folder);
    return path === null ? "A folder that isn’t here" : folderWords(path);
  };
  return (
    <section className="integ-section" data-testid="integration-others">
      <h3>Connected by others in {cloud.name}</h3>
      <div className="integ-rows">
        {others.map((o) => {
          const name = names.get(o.member) ?? "Somebody";
          return (
            <div className="integ-row" key={o.member} data-testid={`integration-other-${o.member}`}>
              <Avatar name={name} size={22} />
              <div className="integ-row-words">
                <span className="integ-row-title">{name}</span>
                <span className="integ-note">{folder(o)}</span>
              </div>
              {confirm === o.member ? (
                <span className="cloud-inline-confirm">
                  <span className="integ-note">Their meetings stop arriving.</span>
                  <button className="modal-btn is-danger-solid" data-testid={`integration-other-yes-${o.member}`} disabled={busy} onClick={() => void disconnect(o.member)}>
                    Disconnect
                  </button>
                  <button className="modal-btn" disabled={busy} onClick={() => setConfirm(null)}>
                    Cancel
                  </button>
                </span>
              ) : (
                <button className="modal-btn is-danger-outline" data-testid={`integration-other-disconnect-${o.member}`} onClick={() => setConfirm(o.member)}>
                  Disconnect
                </button>
              )}
            </div>
          );
        })}
      </div>
      <p className="integ-note">
        Everybody connects their own {service.name}. As an owner you can disconnect anyone’s; the notes stay.
      </p>
      {error && <div className="modal-error">{error}</div>}
    </section>
  );
}

function Leave({ integrations, cloud, service, held, onDone }: Parts & { onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const leave = async () => {
    setBusy(true);
    setError(null);
    try {
      await integrations.disconnect(cloud.root, service.id, null);
      await held.load();
      onDone();
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  return (
    <div className="cloud-card" data-testid="integration-leave">
      <div className="cloud-card-title">Disconnect {service.name}?</div>
      <p className="integ-note">
        New meetings stop arriving, and {cloud.name} forgets your API key. The notes you have stay where they are.
      </p>
      <div className="modal-buttons">
        <button className="modal-btn is-danger-solid" data-testid="integration-leave-yes" disabled={busy} onClick={() => void leave()}>
          Disconnect
        </button>
        <button className="modal-btn" disabled={busy} onClick={onDone}>
          Cancel
        </button>
      </div>
      {error && <div className="modal-error">{error}</div>}
    </div>
  );
}

/* ---------- The three steps ---------- */

function Steps({ connection, ...parts }: Parts & { connection: Connection | null }) {
  const { service, cloud } = parts;
  const stage = stageOf(connection);
  /** A done step opened again. */
  const [again, setAgain] = useState<"key" | "folder" | null>(null);
  const open = again ?? stage;
  const done = (step: "key" | "folder") => open !== step && (step === "key" ? connection !== null : connection?.folder != null && stage !== "folder");
  const folder = connection?.folder ? pathOfFolder(cloud, connection.folder) : null;
  const change = (step: "key" | "folder") => (
    <button className="cloud-link" data-testid={`integration-change-${step}`} onClick={() => setAgain(step)}>
      Change
    </button>
  );
  return (
    <ol className="integ-steps" data-testid="integration-steps">
      <Step n={1} open={open === "key"} done={done("key")} title={done("key") && connection ? accountLine(service, connection) : "Paste your API key"} change={change("key")}>
        <KeyForm {...parts} testid="integration-step-key" onSaved={() => setAgain(null)} onCancel={again === "key" ? () => setAgain(null) : null} />
      </Step>
      <Step
        n={2}
        open={open === "folder"}
        done={done("folder")}
        title={done("folder") ? (folder === null ? "A folder" : folderWords(folder)) : "Choose a folder"}
        change={change("folder")}
      >
        {connection && <FolderStep {...parts} connection={connection} onSaved={() => setAgain(null)} />}
      </Step>
      <Step n={3} open={open === "webhook"} done={false} title={`Add the webhook in ${service.name}`}>
        <WebhookStep {...parts} unsigned={connection?.unsigned === true} />
      </Step>
    </ol>
  );
}

function Step({ n, open, done, title, change, children }: { n: number; open: boolean; done: boolean; title: string; change?: ReactNode; children: ReactNode }) {
  return (
    <li className={`integ-step${open ? " is-open" : ""}${done ? " is-done" : ""}`} aria-current={open ? "step" : undefined} data-testid={`integration-step-${n}`}>
      <span className="integ-step-mark">{done ? <Icon name="check" size={13} /> : n}</span>
      <div className="integ-step-body">
        <h3 className="integ-step-title">
          {title}
          {done && change}
        </h3>
        {open && children}
      </div>
    </li>
  );
}

/** The API key, pasted: the first step, and how it is replaced. */
function KeyForm({
  integrations,
  cloud,
  service,
  held,
  onOpenExternal,
  catchUp,
  testid,
  onSaved,
  onCancel,
}: Parts & { testid: string; onSaved: () => void; onCancel: (() => void) | null }) {
  const id = useId();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (key.trim() === "" || busy) return;
    setBusy(true);
    setError(null);
    try {
      const connection = await integrations.key(cloud.root, service.id, key);
      setKey("");
      held.put(connection);
      onSaved();
      catchUp(connection);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="integ-form" data-testid={testid} onSubmit={(e) => void save(e)}>
      <p className="integ-note">{service.key.where}</p>
      <label className="modal-field-label" htmlFor={id}>
        API key
      </label>
      <div className="integ-field">
        <input
          id={id}
          className="modal-field-input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          autoFocus
          placeholder="Paste it here"
          data-testid="integration-key"
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
        <button type="button" className="modal-btn integ-out" data-testid="integration-get-key" onClick={() => onOpenExternal(service.key.url)}>
          Get your key
          <Icon name="out" size={12} />
        </button>
      </div>
      <div className="integ-actions">
        <button type="submit" className="modal-btn is-primary" data-testid="integration-key-save" disabled={busy || key.trim() === ""}>
          {busy ? `Asking ${service.name}…` : onCancel ? "Save" : "Continue"}
        </button>
        {onCancel && (
          <button type="button" className="modal-btn" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
        )}
        <span className="integ-note">{cloud.name} keeps it encrypted, and nobody can see it again.</span>
      </div>
      {error && (
        <div className="modal-error" data-testid="integration-key-error">
          {error}
        </div>
      )}
    </form>
  );
}

const zoneHere = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The folder, and whether private meetings come too. */
function FolderStep({ integrations, connection, onSaved, ...parts }: Parts & { connection: Connection; onSaved: () => void }) {
  const { cloud, service, held } = parts;
  const [path, setPath] = useState(() => (connection.folder && pathOfFolder(cloud, connection.folder)) ?? offeredFolder(cloud, service.folder));
  const [isPrivate, setPrivate] = useState(connection.private);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const folder = folderAt(cloud, path);
    if (!folder) return;
    setBusy(true);
    setError(null);
    try {
      const changed = await integrations.change(cloud.root, service.id, { folder, private: isPrivate, zone: zoneHere() });
      held.put(changed);
      onSaved();
      parts.catchUp(changed);
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  return (
    <div className="integ-form" data-testid="integration-step-folder">
      <p className="integ-note">Every meeting becomes a note here. Everyone who can open the folder can read them.</p>
      <FolderPicker cloud={cloud} name={service.folder} chosen={path} onChoose={setPath} />
      <div className="integ-rows">
        <PrivateSwitch service={service} on={isPrivate} onFlip={() => setPrivate((on) => !on)} />
      </div>
      <div className="integ-actions">
        <button className="modal-btn is-primary" data-testid="integration-folder-save" disabled={busy} onClick={() => void save()}>
          Continue
        </button>
        {/* The folder chosen may not be among the ones a search lists. */}
        <span className="integ-note" data-testid="integration-folder-into">
          Into {folderWords(path)}
        </span>
      </div>
      {error && <div className="modal-error">{error}</div>}
    </div>
  );
}

function WebhookStep({ unsigned, ...parts }: Parts & { unsigned: boolean }) {
  const { service, cloud, onOpenExternal } = parts;
  return (
    <div className="integ-form" data-testid="integration-step-webhook">
      <p className="integ-note">
        This is how {service.name} tells {cloud.name} that a meeting is ready. Open its webhook page and fill it in with these.
      </p>
      <div className="integ-actions">
        <button className="modal-btn integ-out" data-testid="integration-open-webhook" onClick={() => onOpenExternal(service.webhook.url)}>
          Open {whose(service.name)} webhook page
          <Icon name="out" size={12} />
        </button>
      </div>
      <WebhookFields {...parts} />
      <p className="integ-note">
        <Events service={service} />, save, then press <b>Send Test Event</b>.
      </p>
      <div className={`integ-waiting${unsigned ? " is-warn" : ""}`} role="status" data-testid="integration-waiting">
        <span className="integ-waiting-dot" aria-hidden />
        {unsigned ? (
          <span>
            <b>{service.name} called, signed with another secret.</b> Copy the signing secret above into the webhook again, save, and send the test once more.
          </span>
        ) : (
          <>
            <b>Waiting for {whose(service.name)} test…</b>
            <span className="integ-note">This page moves on by itself.</span>
          </>
        )}
      </div>
    </div>
  );
}

/** "Tick `a` and `b`". */
function Events({ service }: { service: ServicePage }) {
  return (
    <>
      Tick{" "}
      {service.webhook.events.map((event, i) => (
        <span key={event}>
          {i > 0 && " and "}
          <code>{event}</code>
        </span>
      ))}
    </>
  );
}

/** What the service is given to call the domain by, each to copy. */
function WebhookFields({ integrations, cloud, service, copy, copied }: Parts) {
  const { root } = cloud;
  const [webhook, setWebhook] = useState<IntegrationWebhook | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    integrations
      .webhook(root, service.id)
      .then((w) => live && setWebhook(w))
      .catch((e) => live && setError(errText(e)));
    return () => {
      live = false;
    };
  }, [integrations, root, service.id]);
  const field = (label: string, key: "url" | "secret") => (
    <div>
      <div className="modal-field-label">{label}</div>
      <div className="integ-field">
        <input className="modal-field-input modal-field-token" readOnly aria-label={label} data-testid={`integration-${key}`} value={webhook?.[key] ?? ""} onFocus={(e) => e.target.select()} />
        <button className="modal-btn" data-testid={`integration-copy-${key}`} disabled={webhook === null} onClick={() => webhook && copy(`integration-${key}`, webhook[key])}>
          {copied === `integration-${key}` ? "Copied ✓" : "Copy"}
        </button>
      </div>
    </div>
  );
  return error ? (
    <div className="modal-error">{error}</div>
  ) : (
    <>
      {field("Webhook URL", "url")}
      {field("Signing secret", "secret")}
    </>
  );
}

/* ---------- Connected ---------- */

function Connected({ connection, onOpenNote, ...parts }: Parts & { connection: Connection; onOpenNote: (note: { space: string; file: string }) => void }) {
  const { integrations, cloud, service, held } = parts;
  /** What is open under its row. */
  const [open, setOpen] = useState<"folder" | "key" | "webhook" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toggle = (what: "folder" | "key" | "webhook") => setOpen((was) => (was === what ? null : what));
  const change = async (what: IntegrationChange) => {
    setBusy(true);
    setError(null);
    try {
      const changed = await integrations.change(cloud.root, service.id, { ...what, zone: zoneHere() });
      held.put(changed);
      setOpen(null);
      parts.catchUp(changed);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const trouble = troubleOf(connection);
  const words = troubleWords(service, connection);
  const path = connection.folder && pathOfFolder(cloud, connection.folder);
  const lost = trouble === "folder" || path === null;
  return (
    <>
      {words && (
        <div className="integ-trouble" role="status" data-testid="integration-trouble">
          <span className="integ-trouble-dot" aria-hidden />
          <div className="integ-row-words">
            <span className="integ-row-title">{words.title}</span>
            <span className="integ-note">{words.text}</span>
          </div>
          <button className="modal-btn is-primary" data-testid="integration-fix" onClick={() => setOpen(trouble === "key" ? "key" : trouble === "secret" ? "webhook" : "folder")}>
            {words.button}
          </button>
        </div>
      )}
      <section className="integ-section">
        <h3>Settings</h3>
        <div className="integ-rows">
          <Row
            title="Folder"
            testid="integration-folder"
            action={
              <button className="modal-btn integ-pick" aria-expanded={open === "folder"} data-testid="integration-folder-change" disabled={busy} onClick={() => toggle("folder")}>
                <Icon name={path === null ? "folder" : folderIcon(cloud, path)} size={14} />
                <span>{path === null ? "Choose a folder" : folderWords(path)}</span>
                <Icon name="down" size={12} />
              </button>
            }
          >
            {lost || path === null ? "You can’t open it here." : `${whoOpens(cloud, path)} can open it.`}
          </Row>
          {open === "folder" && (
            <div className="integ-under">
              <FolderPicker
                cloud={cloud}
                name={service.folder}
                chosen={path}
                onChoose={(to) => {
                  const folder = folderAt(cloud, to);
                  if (folder && !busy) void change({ folder });
                }}
              />
            </div>
          )}
          <PrivateSwitch service={service} on={connection.private} disabled={busy} onFlip={() => void change({ private: !connection.private })} />
        </div>
        {error && <div className="modal-error">{error}</div>}
      </section>

      <section className="integ-section">
        <h3>Connection</h3>
        <div className="integ-rows">
          <Row
            title="Account"
            testid="integration-account"
            action={
              // One that is refused has its button above.
              trouble !== "key" && (
                <button className="modal-btn" aria-expanded={open === "key"} data-testid="integration-update-key" onClick={() => toggle("key")}>
                  Update key
                </button>
              )
            }
          >
            {[connection.account.name, connection.account.email].filter((s) => s !== "").join(" · ") || `Your ${service.name} account`}
          </Row>
          {open === "key" && (
            <div className="integ-under">
              <KeyForm {...parts} testid="integration-key-form" onSaved={() => setOpen(null)} onCancel={() => setOpen(null)} />
            </div>
          )}
          <Row
            title="Webhook"
            testid="integration-webhook"
            action={
              <button className="modal-btn" aria-expanded={open === "webhook"} data-testid="integration-webhook-show" onClick={() => toggle("webhook")}>
                {open === "webhook" ? "Hide details" : "Show details"}
              </button>
            }
          >
            {connection.heardAt !== null && `Last heard from ${service.name} ${whenAt(connection.heardAt)}`}
          </Row>
          {open === "webhook" && (
            <div className="integ-under integ-form">
              <WebhookFields {...parts} />
              <p className="integ-note">
                What the webhook in {service.name} is filled in with. <Events service={service} />.
              </p>
            </div>
          )}
        </div>
      </section>

      <section className="integ-section" data-testid="integration-recent">
        <h3>Recent meetings</h3>
        {connection.recent.length === 0 ? (
          <p className="integ-note">None yet. The next meeting you organise is a note here a few minutes after it ends.</p>
        ) : (
          <div className="integ-rows">
            {connection.recent.map((item, i) => {
              const said = itemWords(item);
              const { note } = item;
              return (
                <div className={`integ-item${item.state === "in" ? "" : " is-quiet"}`} key={note?.file ?? `${item.at}-${i}`} data-testid="integration-item">
                  <Icon name={said.icon} />
                  <span className="integ-item-title">{said.title}</span>
                  {said.note && <span className="integ-note">{said.note}</span>}
                  <span className="integ-note integ-item-when">{whenRow(item.at)}</span>
                  {note && (
                    <button className="modal-btn" data-testid="integration-item-open" onClick={() => onOpenNote(note)}>
                      Open
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </>
  );
}

/* ---------- The folder ---------- */

/** Every folder under a tree's top, workspace-relative, in its order. */
function foldersOf(tree: TreeNode, root: string): string[] {
  if (tree.kind !== "dir") return [];
  return tree.children.flatMap((node) => (node.kind === "dir" ? [node.path.slice(root.length + 1), ...foldersOf(node, root)] : []));
}

/** The most folders a list draws: past it, typing finds the rest. */
const FOLDERS_SHOWN = 200;

/** Find a folder of the workspace, or name a new one, each with who can open
 *  it. */
function FolderPicker({ cloud, name, chosen, onChoose }: { cloud: CloudStatus; name: string; chosen: string | null; onChoose: (path: string) => void }) {
  const { root } = cloud;
  const [folders, setFolders] = useState<string[]>([]);
  const [typed, setTyped] = useState("");
  useEffect(() => {
    let live = true;
    backend.documents
      .tree(root, true)
      .then((tree) => live && setFolders(foldersOf(tree, root)))
      .catch((e) => console.error("listing the folders failed", e));
    return () => {
      live = false;
    };
  }, [root]);
  const choices = useMemo(() => folderChoices(cloud, folders, name, typed), [cloud, folders, name, typed]);
  return (
    <div className="integ-folders">
      <label className="integ-find">
        <Icon name="search" size={14} />
        <input placeholder="Find a folder, or name a new one" aria-label="Find a folder, or name a new one" data-testid="integration-folder-find" value={typed} onChange={(e) => setTyped(e.target.value)} />
      </label>
      <ul role="listbox" aria-label="Folders" data-testid="integration-folders">
        {choices.slice(0, FOLDERS_SHOWN).map(({ path, fresh }) => (
          <li key={path} role="option" aria-selected={path === chosen}>
            <button onClick={() => onChoose(path)}>
              <Icon name={folderIcon(cloud, path)} />
              <span className="integ-folder-name">
                {folderWords(path)}
                {fresh && <span className="integ-note"> · new</span>}
              </span>
              <span className="integ-note">{whoOpens(cloud, path)}</span>
            </button>
          </li>
        ))}
        {choices.length === 0 && <li className="integ-none integ-note">No folder has that in its name.</li>}
      </ul>
    </div>
  );
}
