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
//   connecting it   its steps, one open at a time: the account (its API key,
//                   or signing in to it in the browser, whichever its person
//                   picks where there are both), the folder, and for a
//                   service whose key makes none, the webhook. What happens
//                   elsewhere, the sign-in and the service's first signed
//                   call, the page watches for, and moves on by itself
//   connected       its folder, how often it is asked for what is new, what
//                   it brings in, the account and the webhook, what came in
//                   lately, and, when nothing arrives any more, why and the
//                   one thing to do
//
// Everybody connects their own account. A key goes to the domain once and is
// never shown again, here or anywhere, and a sign-in is only ever the
// domain's. Nothing waits here for an answer: what is left out is left out by
// the setting, and only said.
//
// The iPhone has the same pages (ios/Doklin/IntegrationsView.swift): change
// both.

import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Connection, IntegrationWebhook, IntegrationsAnswer, OthersConnection } from "../cloud-worker/src/wire";
import firefliesLogo from "./assets/integrations/fireflies.svg";
import granolaLogo from "./assets/integrations/granola.svg";
import Avatar from "./Avatar";
import { backend, type CloudIntegrations as Integrations, type IntegrationChange } from "./backend";
import { whenAt, whenRow, type CloudStatus } from "./cloud";
import { folderAt, folderIcon, folderWords, offeredFolder, pathOfFolder, whoOpens } from "./cloudFolders";
import { FolderPicker, Icon, Row, Step } from "./cloudParts";
import { SecretInput } from "./SecretInput";
import { INTEGRATIONS, type IntegrationId } from "./integrations";
import {
  CHECK_LABEL,
  EVERY_CHOICES,
  KEY_INSTEAD,
  ONLY_ALL,
  ONLY_FULL,
  SERVICES,
  accountLine,
  badgeOf,
  checkedWords,
  firstWay,
  itemWords,
  leaveWords,
  madeWords,
  noneWords,
  onlyChoices,
  onlyFull,
  onlyHint,
  onlyLabel,
  onlyWords,
  serviceStory,
  signInHint,
  signInInstead,
  stageOf,
  stepsLine,
  troubleOf,
  troubleWords,
  unanswered,
  unansweredWords,
  whose,
  type ServicePage,
} from "./integrationsPage";
import { pageLinkUrl } from "./pageLink";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const LOGOS: Record<IntegrationId, string> = { fireflies: firefliesLogo, granola: granolaLogo };

/** How often the domain is asked, while it is watched: for what somebody is
 *  waiting to see happen, for five minutes at most, and otherwise. */
const SOON_MS = 3000;
const SOON_FOR_MS = 5 * 60_000;
const FOLLOW_MS = 20_000;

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
  /** How long ago the domain last said, in milliseconds. */
  age: () => number;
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
  const heard = useRef(0);
  const load = useCallback(async () => {
    if (root === null || !integrations) return;
    turn.current += 1;
    const mine = turn.current;
    try {
      const answer = await integrations.list(root);
      if (turn.current !== mine) return;
      heard.current = Date.now();
      setLists(answer);
      setError(null);
    } catch (e) {
      if (turn.current === mine) setError(errText(e));
    }
  }, [root, integrations]);
  useEffect(() => void load(), [load]);
  const put = useCallback((connection: Connection) => {
    turn.current += 1;
    heard.current = Date.now();
    setLists((was) => ({
      connections: [...(was?.connections ?? []).filter((c) => c.service !== connection.service), connection],
      others: was?.others ?? [],
    }));
  }, []);
  const age = useCallback(() => Date.now() - heard.current, []);
  return { lists, error, load, age, put };
}

const mineOf = (held: IntegrationsHeld, service: IntegrationId): Connection | null =>
  held.lists?.connections.find((c) => c.service === service) ?? null;

/* ---------- Small parts ---------- */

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

/** What is in the notes only once its person turns it on. */
function ExtraSwitch({ service: { extra }, on, disabled, onFlip }: { service: ServicePage; on: boolean; disabled?: boolean; onFlip: () => void }) {
  return (
    <Row
      title={extra.label}
      action={
        <button type="button" role="switch" className="switch" aria-checked={on} aria-label={extra.label} data-testid={`integration-${extra.what}`} disabled={disabled} onClick={onFlip}>
          <span />
        </button>
      }
    >
      {extra.hint}
    </Row>
  );
}

/** What happens elsewhere is waited for: the page moves on by itself. */
function Waiting({ children, testid }: { children: ReactNode; testid: string }) {
  return (
    <div className="integ-waiting" role="status" data-testid={testid}>
      <span className="integ-waiting-dot" aria-hidden />
      <b>{children}</b>
      <span className="integ-note">This page moves on by itself.</span>
    </div>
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
          <p className="integ-note">{steps ? stepsLine(service) : service.about}</p>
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
  signIn: SigningIn;
  /** Bring in what waited, once what held it back is put right. */
  catchUp: (connection: Connection) => void;
};

/** Signing in to a service, on its own page in the browser. */
type SigningIn = {
  open: () => void;
  /** The page is being opened. */
  opening: boolean;
  /** It is open, and its person is not back from it. */
  waiting: boolean;
  error: string | null;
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
  const { load, age, put } = held;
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
  // each; what is left then is the domain's to try. A service that is asked
  // for what is new is asked first, so `check` is this with nothing waiting
  // too. The connection as it is then, or null while another call does it.
  const catching = useRef(false);
  const [checking, setChecking] = useState(false);
  const check = useCallback(
    async (connection: Connection, waiting = Infinity): Promise<Connection | null> => {
      if (catching.current) return null;
      catching.current = true;
      setChecking(true);
      try {
        for (let left = waiting; ; ) {
          const now = await integrations.catchUp(root, connection.service);
          if (gone.current) return now;
          put(now);
          if (now.waiting === 0 || now.waiting >= left || now.trouble !== null) return now;
          left = now.waiting;
        }
      } finally {
        catching.current = false;
        setChecking(false);
      }
    },
    [integrations, root, put],
  );
  const catchUp = useCallback(
    async (connection: Connection) => {
      if (connection.waiting === 0 || connection.trouble !== null || connection.folder === null) return;
      // What fails is still waiting, as the page says.
      await check(connection, connection.waiting).catch(() => null);
    },
    [check],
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

  // Signing in happens in the browser, and ends at the domain. Which
  // service's page was opened, until its account is there.
  const [signing, setSigning] = useState<{ service: IntegrationId; opened: boolean; error: string | null } | null>(null);
  const here = signing !== null && signing.service === at?.service ? signing : null;
  const signedIn = mine?.how === "signin" && mine.trouble !== "signin";
  const signIn: SigningIn = {
    opening: here !== null && !here.opened && here.error === null,
    waiting: here !== null && here.opened && !signedIn,
    error: here?.error ?? null,
    open: () => {
      if (at === null) return;
      const { service } = at;
      const now = (opened: boolean, error: string | null) => !gone.current && setSigning({ service, opened, error });
      now(false, null);
      integrations.signIn(root, service).then(
        () => now(true, null),
        (e) => now(false, errText(e)),
      );
    },
  };
  // Back from it: what came while its person was signed out comes in now.
  useEffect(() => {
    if (!here?.opened || !signedIn) return;
    setSigning(null);
    if (mine.folder !== null) void check(mine).catch(() => null);
  }, [here, signedIn, mine, check]);

  // The sign-in, and the last step of a service that calls, are done by
  // something that arrives at the domain: it is asked whether it did, while
  // the page waits for it. A connected service's page follows what comes in,
  // and when it was asked. Either is asked at once when its person comes
  // back here.
  const waiting = showing && at !== null && ((at.connecting && stage === "webhook") || signIn.waiting);
  const watching = waiting || (showing && at !== null && stage === "connected");
  useEffect(() => {
    if (!watching) return;
    const back = () => void (document.visibilityState === "visible" && load());
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [watching, load]);
  useEffect(() => {
    if (!watching) return;
    const since = Date.now();
    let timer = 0;
    const every = () => (waiting && Date.now() - since < SOON_FOR_MS ? SOON_MS : FOLLOW_MS);
    const next = (after: number) => {
      timer = window.setTimeout(() => {
        const asked = document.visibilityState === "visible" ? load() : Promise.resolve();
        void asked.then(() => !gone.current && timer !== 0 && next(every()));
      }, after);
    };
    // What was said before the page opened may be old by now.
    next(Math.max(0, every() - age()));
    return () => {
      window.clearTimeout(timer);
      timer = 0;
    };
  }, [watching, waiting, load, age]);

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
  const parts: Parts = { integrations, cloud, service, held, copy, copied, onOpenExternal, signIn, catchUp: (c) => void catchUp(c) };
  const others = held.lists.others.filter((o) => o.service === at.service);
  const steps = at.connecting && stage !== "connected";
  return (
    <div className="integ-page" key={at.service}>
      {at.leaving && mine && !steps && <Leave {...parts} connection={mine} onDone={() => onAt(integrationPage(at.service))} />}
      {steps ? (
        <Steps {...parts} connection={mine} />
      ) : mine && stage === "connected" ? (
        <Connected
          {...parts}
          connection={mine}
          checking={checking}
          onCheck={() => check(mine)}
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
              <span>{service.note.link}</span>
              {service.note.length && ` · ${service.note.length}`} · Maya, Omar
            </span>
            <span className="integ-preview-heading">{service.note.headings[0]}</span>
            <i style={{ width: "82%" }} />
            <i style={{ width: "60%" }} />
            <span className="integ-preview-heading">{service.note.headings[1]}</span>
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

function Leave({ integrations, cloud, service, held, connection, onDone }: Parts & { connection: Connection; onDone: () => void }) {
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
      <p className="integ-note">{leaveWords(service, connection, cloud.name)}</p>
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

/* ---------- The steps ---------- */

function Steps({ connection, ...parts }: Parts & { connection: Connection | null }) {
  const { service, cloud } = parts;
  const stage = stageOf(connection);
  /** A done step opened again. */
  const [again, setAgain] = useState<"account" | "folder" | null>(null);
  const [way, setWay] = useState(connection && !needsSignIn(connection) ? "key" : firstWay(service));
  // The account is there, another way than before: its step is done.
  const how = connection?.how;
  const [was, setWas] = useState(how);
  if (how !== was) {
    setWas(how);
    if (how) setWay("key");
    setAgain(null);
  }
  const open = again ?? stage;
  const done = (step: "account" | "folder") => open !== step && (step === "account" ? connection !== null : connection?.folder != null && stage !== "folder");
  const folder = connection?.folder ? pathOfFolder(cloud, connection.folder) : null;
  const change = (step: "account" | "folder", words = "Change") => (
    <button className="cloud-link" data-testid={`integration-change-${step}`} onClick={() => setAgain(step)}>
      {words}
    </button>
  );
  // Signed in to, what is left to change is the way.
  const changeAccount = () => change("account", how === "signin" ? KEY_INSTEAD : undefined);
  return (
    <ol className="integ-steps" data-testid="integration-steps">
      <Step
        n={1}
        testid="integration-step-1"
        open={open === "account"}
        done={done("account")}
        title={done("account") && connection ? accountLine(service, connection) : way === "key" ? "Paste your API key" : `Sign in to ${service.name}`}
        change={service.key && changeAccount()}
      >
        <Account {...parts} connection={connection} way={way} onWay={setWay} choosing testid="integration-step-key" onSaved={() => setAgain(null)} onCancel={again === "account" ? () => setAgain(null) : null} />
      </Step>
      <Step
        n={2}
        testid="integration-step-2"
        open={open === "folder"}
        done={done("folder")}
        title={done("folder") ? (folder === null ? "A folder" : folderWords(folder)) : "Choose a folder"}
        change={change("folder")}
      >
        {connection && <FolderStep {...parts} connection={connection} onSaved={() => setAgain(null)} />}
      </Step>
      {service.webhook && (
        <Step n={3} testid="integration-step-3" open={open === "webhook"} done={false} title={`Add the webhook in ${service.name}`}>
          <WebhookStep {...parts} webhook={service.webhook} unsigned={connection?.unsigned === true} />
        </Step>
      )}
    </ol>
  );
}

type KeySaved = { testid: string; onSaved: () => void; onCancel: (() => void) | null };

/** Signed in to, and signed out there since. */
const needsSignIn = (connection: Connection): boolean => connection.how === "signin" && connection.trouble === "signin";

/** The account, by one of the ways to it, and the other where there are
 *  both: the first step, and how it is put right or changed. `choosing`: it
 *  says what a key gives over signing in; where it does not, the page has
 *  that in a row of its own. */
function Account({
  connection,
  way,
  onWay,
  choosing,
  testid,
  onSaved,
  onCancel,
  ...parts
}: Parts & KeySaved & { connection: Connection | null; way: Connection["how"]; onWay: (way: Connection["how"]) => void; choosing: boolean }) {
  const { service } = parts;
  const { key, signIn } = service;
  if (way === "key" && key) {
    return (
      <div className="integ-form">
        {choosing && key.better && <p className="integ-note">{key.better}</p>}
        <KeyForm {...parts} where={key} testid={testid} onSaved={onSaved} onCancel={onCancel} />
        {signIn && (connection?.how !== "signin" || needsSignIn(connection)) && (
          <p className="integ-note">
            <button className="cloud-link" data-testid="integration-way-signin" onClick={() => onWay("signin")}>
              {signInInstead(service)}
            </button>
          </p>
        )}
      </div>
    );
  }
  return (
    <div className="integ-form">
      <SignIn {...parts} onCancel={onCancel} />
      {choosing && key && (
        <p className="integ-note">
          {key.better}{" "}
          <button className="cloud-link" data-testid="integration-way-key" onClick={() => onWay("key")}>
            {KEY_INSTEAD}
          </button>
        </p>
      )}
    </div>
  );
}

/** Signing in to the service, on its own page. */
function SignIn({ cloud, service, signIn, onCancel }: Parts & Pick<KeySaved, "onCancel">) {
  return (
    <div className="integ-form" data-testid="integration-step-sign-in">
      <p className="integ-note">{signInHint(service, cloud.name)}</p>
      <div className="integ-actions">
        <button className={`modal-btn integ-out${signIn.waiting ? "" : " is-primary"}`} data-testid="integration-sign-in" disabled={signIn.opening} onClick={signIn.open}>
          {signIn.waiting ? "Open the page again" : `Sign in to ${service.name}`}
          <Icon name="out" size={12} />
        </button>
        {onCancel && (
          <button className="modal-btn" data-testid="integration-sign-in-cancel" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
      {signIn.waiting && <Waiting testid="integration-signing-in">Waiting for you to sign in…</Waiting>}
      {signIn.error && (
        <div className="modal-error" data-testid="integration-sign-in-error">
          {signIn.error}
        </div>
      )}
    </div>
  );
}

/** The API key, pasted. */
function KeyForm({
  where,
  integrations,
  cloud,
  service,
  held,
  onOpenExternal,
  catchUp,
  testid,
  onSaved,
  onCancel,
}: Parts & KeySaved & { where: NonNullable<ServicePage["key"]> }) {
  const id = useId();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // What was said of the key before is not said of this one.
  const type = (to: string) => {
    setKey(to);
    setError(null);
  };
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
      <p className="integ-note">{where.where}</p>
      <label className="modal-field-label" htmlFor={id}>
        API key
      </label>
      <div className="integ-field">
        <SecretInput id={id} autoFocus placeholder="Paste it here" data-testid="integration-key" value={key} onValue={type} />
        <button type="button" className="modal-btn integ-out" data-testid="integration-get-key" onClick={() => onOpenExternal(where.url)}>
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

/** The folder, and what else comes into it. */
function FolderStep({ integrations, connection, onSaved, ...parts }: Parts & { connection: Connection; onSaved: () => void }) {
  const { cloud, service, held } = parts;
  const [path, setPath] = useState(() => (connection.folder && pathOfFolder(cloud, connection.folder)) ?? offeredFolder(cloud, service.folder));
  const { what } = service.extra;
  const [extra, setExtra] = useState(connection[what]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const folder = folderAt(cloud, path);
    if (!folder) return;
    setBusy(true);
    setError(null);
    try {
      const changed = await integrations.change(cloud.root, service.id, { folder, [what]: extra, zone: zoneHere() });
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
        <ExtraSwitch service={service} on={extra} onFlip={() => setExtra((on) => !on)} />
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

type WebhookPage = NonNullable<ServicePage["webhook"]>;

function WebhookStep({ webhook, unsigned, ...parts }: Parts & { webhook: WebhookPage; unsigned: boolean }) {
  const { service, cloud, onOpenExternal } = parts;
  return (
    <div className="integ-form" data-testid="integration-step-webhook">
      <p className="integ-note">
        This is how {service.name} tells {cloud.name} that a meeting is ready. Open its webhook page and fill it in with these.
      </p>
      <div className="integ-actions">
        <button className="modal-btn integ-out" data-testid="integration-open-webhook" onClick={() => onOpenExternal(webhook.url)}>
          Open {whose(service.name)} webhook page
          <Icon name="out" size={12} />
        </button>
      </div>
      <WebhookFields {...parts} />
      <p className="integ-note">
        <Events webhook={webhook} />, save, then press <b>Send Test Event</b>.
      </p>
      {unsigned ? (
        <div className="integ-waiting is-warn" role="status" data-testid="integration-waiting">
          <span className="integ-waiting-dot" aria-hidden />
          <span>
            <b>{service.name} called, signed with another secret.</b> Copy the signing secret above into the webhook again, save, and send the test once more.
          </span>
        </div>
      ) : (
        <Waiting testid="integration-waiting">Waiting for {whose(service.name)} test…</Waiting>
      )}
    </div>
  );
}

/** "Tick `a` and `b`". */
function Events({ webhook }: { webhook: WebhookPage }) {
  return (
    <>
      Tick{" "}
      {webhook.events.map((event, i) => (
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

type Under = "folder" | "only" | "account" | "webhook";

function Connected({
  connection,
  checking,
  onCheck,
  onOpenNote,
  ...parts
}: Parts & {
  connection: Connection;
  /** The service is being asked for what is new. */
  checking: boolean;
  /** Ask it now: the connection as it is then. */
  onCheck: () => Promise<Connection | null>;
  onOpenNote: (note: { space: string; file: string }) => void;
}) {
  const { integrations, cloud, service, held, signIn } = parts;
  const { key, webhook, extra } = service;
  const { how } = connection;
  /** What is open under its row. */
  const [open, setOpen] = useState<Under | null>(null);
  /** The way to the account that is open there. */
  const [way, setWay] = useState(how);
  const account = (to: Connection["how"]) => {
    setWay(to);
    setOpen("account");
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toggle = (what: Under) => setOpen((was) => (was === what ? null : what));
  const change = async (what: IntegrationChange) => {
    setBusy(true);
    setError(null);
    try {
      const changed = await integrations.change(cloud.root, service.id, { ...what, zone: zoneHere() });
      held.put(changed);
      if (what.folder) setOpen(null);
      parts.catchUp(changed);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const check = async () => {
    setError(null);
    try {
      const now = await onCheck();
      if (now && unanswered(connection, now)) setError(unansweredWords(service));
    } catch (e) {
      setError(errText(e));
    }
  };

  const trouble = troubleOf(connection);
  const words = troubleWords(service, connection);
  const path = connection.folder && pathOfFolder(cloud, connection.folder);
  const lost = trouble === "folder" || path === null;
  const shut = trouble === "signin" || trouble === "key";
  // The account is good again, or reached another way: there is nothing more
  // to do under its row.
  const reached = `${how} ${shut}`;
  const [was, setWas] = useState(reached);
  if (reached !== was) {
    setWas(reached);
    if (open === "account") setOpen(null);
  }
  // Signed in to, a key is given under the row that says what it is for.
  const byBetter = open === "account" && how === "signin" && way === "key";
  const accountForm = open === "account" && (
    <div className="integ-under">
      <Account {...parts} connection={connection} way={way} onWay={setWay} choosing={false} testid="integration-key-form" onSaved={() => setOpen(null)} onCancel={() => setOpen(null)} />
    </div>
  );
  const fix = () => {
    if (trouble === "down") return void check();
    if (shut) account(how);
    else setOpen(trouble === "secret" ? "webhook" : "folder");
    if (trouble === "signin") signIn.open();
  };
  return (
    <>
      {words && (
        <div className="integ-trouble" role="status" data-testid="integration-trouble">
          <span className="integ-trouble-dot" aria-hidden />
          <div className="integ-row-words">
            <span className="integ-row-title">{words.title}</span>
            <span className="integ-note">{words.text}</span>
          </div>
          <button className="modal-btn is-primary" data-testid="integration-fix" disabled={trouble === "down" && checking} onClick={fix}>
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
          {connection.checks && (
            <Row
              title={CHECK_LABEL}
              testid="integration-checks"
              action={
                <span className="integ-row-actions">
                  <select
                    className="modal-field-input"
                    aria-label={CHECK_LABEL}
                    data-testid="integration-every"
                    disabled={busy}
                    value={connection.checks.every}
                    onChange={(e) => void change({ every: Number(e.target.value) })}
                  >
                    {EVERY_CHOICES.map(({ minutes, words }) => (
                      <option key={minutes} value={minutes}>
                        {words}
                      </option>
                    ))}
                  </select>
                  <button className="modal-btn" data-testid="integration-check" disabled={checking || shut || lost} onClick={() => void check()}>
                    {checking ? "Checking…" : "Check now"}
                  </button>
                </span>
              }
            >
              {checkedWords(connection)}
            </Row>
          )}
          {service.limits && (
            <Row
              title={onlyLabel(service)}
              testid="integration-only"
              action={
                <button className="modal-btn integ-pick" aria-expanded={open === "only"} data-testid="integration-only-change" disabled={shut} onClick={() => toggle("only")}>
                  <span>{onlyWords(connection.only)}</span>
                  <Icon name="down" size={12} />
                </button>
              }
            >
              {onlyHint(service, connection)}
            </Row>
          )}
          {service.limits && open === "only" && !shut && (
            <div className="integ-under">
              <OnlyPicker {...parts} only={connection.only} disabled={busy} onChange={(only) => void change({ only })} />
            </div>
          )}
          <ExtraSwitch service={service} on={connection[extra.what]} disabled={busy} onFlip={() => void change({ [extra.what]: !connection[extra.what] })} />
        </div>
        {error && (
          <div className="modal-error" data-testid="integration-error">
            {error}
          </div>
        )}
      </section>

      <section className="integ-section">
        <h3>Connection</h3>
        <div className="integ-rows">
          <Row
            title="Account"
            testid="integration-account"
            action={
              // One that is refused has its button above.
              how === "key" &&
              trouble !== "key" && (
                <button className="modal-btn" aria-expanded={open === "account"} data-testid="integration-update-key" onClick={() => (open === "account" ? setOpen(null) : account("key"))}>
                  Update key
                </button>
              )
            }
          >
            {[connection.account.name, connection.account.email].filter((s) => s !== "").join(" · ") || `Your ${service.name} account`}
          </Row>
          {!byBetter && accountForm}
          {how === "signin" && key && (
            <Row
              title="Transcripts"
              testid="integration-better"
              action={
                <button className="modal-btn" aria-expanded={byBetter} data-testid="integration-use-key" onClick={() => (byBetter ? setOpen(null) : account("key"))}>
                  {KEY_INSTEAD}
                </button>
              }
            >
              {key.better}
            </Row>
          )}
          {byBetter && accountForm}
          {how === "key" && !webhook && (
            <Row title="Webhook" testid="integration-webhook">
              {madeWords(service, connection)}
            </Row>
          )}
          {webhook && (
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
          )}
          {webhook && open === "webhook" && (
            <div className="integ-under integ-form">
              <WebhookFields {...parts} />
              <p className="integ-note">
                What the webhook in {service.name} is filled in with. <Events webhook={webhook} />.
              </p>
            </div>
          )}
        </div>
      </section>

      <section className="integ-section" data-testid="integration-recent">
        <h3>Recent meetings</h3>
        {connection.recent.length === 0 ? (
          <p className="integ-note">{noneWords(service, connection)}</p>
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

/** The folders this person has at the service, to limit what comes in to
 *  some of them. */
function OnlyPicker({ integrations, cloud, service, only, disabled, onChange }: Parts & { only: Connection["only"]; disabled: boolean; onChange: (only: Connection["only"]) => void }) {
  const { root } = cloud;
  const [there, setThere] = useState<Connection["only"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    integrations
      .folders(root, service.id)
      .then((folders) => live && setThere(folders))
      .catch((e) => live && setError(errText(e)));
    return () => {
      live = false;
    };
  }, [integrations, root, service.id]);
  if (error) return <div className="modal-error">{error}</div>;
  if (there === null) return <p className="integ-note">Asking {service.name}…</p>;
  const choices = onlyChoices(there, only);
  const option = (key: string, name: string, on: boolean, off: boolean, next: Connection["only"]) => (
    <label key={key} className="integ-check">
      <input type="checkbox" checked={on} disabled={disabled || off} onChange={() => onChange(next)} />
      <span>{name}</span>
    </label>
  );
  return (
    <div className="integ-checks" role="group" aria-label={onlyLabel(service)} data-testid="integration-only-folders">
      {option("", ONLY_ALL, only.length === 0, only.length === 0, [])}
      {choices.map((one) => {
        const on = only.some((o) => o.id === one.id);
        return option(one.id, one.name, on, !on && onlyFull(only), on ? only.filter((o) => o.id !== one.id) : [...only, one]);
      })}
      {choices.length === 0 && <p className="integ-note">You have no folders in {service.name}.</p>}
      {onlyFull(only) && <p className="integ-note">{ONLY_FULL}</p>}
    </div>
  );
}

