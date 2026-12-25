// The Cloud window's Agents page. An agent is an identity that is not a
// person: a bot on another computer that works with this workspace through
// the `doklin` command line, with no copy of the folder.
//
//   the list   one line for each agent: its name, what it may do, how it
//              stands. Yours is the list it opens on; an owner has two more,
//              the workspace agents, which are nobody's, and other people's,
//              under the person each belongs to
//   adding     its name, whose it is (an owner's to choose) and what it may
//              do; it ends on the agent's own page, with its login
//   an agent   what it may do, where it is logged in, whether Doklin calls
//              it (CloudWebhook.tsx has the page of that), its new name and
//              its removal
//
// An agent is handed one short prompt (cloudPrompts.ts): what Doklin is, the
// command that installs `doklin`, and `doklin login <address> <code>`.
// Nothing on the bot's machine can widen what the boxes say.
//
// Everybody's own agents are theirs to add, change, log in and remove. An
// owner is shown everyone else's to log out or remove and nothing more: a
// login code for somebody's agent is a way in as that person. The workspace
// agents are the owners' to add, change, log in and remove; a library's
// people put one on it (LibraryDialog.tsx). The domain decides all of it
// (cloud-worker/src/agentApi.ts); this draws what it would allow. As
// everywhere in the window, no `fetch` here: the engine makes every call.
// What the page says is src/accessPage.ts's. The iPhone has the same screens
// (ios/Doklin/AgentsView.swift): change both.

import { useCallback, useEffect, useState } from "react";
import Avatar from "./Avatar";
import {
  DEFAULT_SCOPES,
  LOG_OUT_TEXT,
  NO_AGENTS_TEXT,
  OTHERS_TEXT,
  SCOPES,
  SCOPES_TEXT,
  WHOSE_AGENT,
  WORKSPACE_TEXT,
  agentLede,
  agentStanding,
  byPerson,
  nowhereText,
  othersAgentText,
  removeAgentText,
  scopeWords,
  waitingText,
} from "./accessPage";
import type { CloudAccess } from "./backend";
import { agoOrDay, may, timeUntil, type AgentScope, type CloudAgent, type CloudAgentLists, type CloudAgentLogin } from "./cloud";
import { AskingWho, type PeopleHeld } from "./CloudPeople";
import { AccessRow, Confirm, Icon, PersonHeading, Row, WhoseLists, type ListAt } from "./cloudParts";
import { buildAgentLoginPrompt } from "./cloudPrompts";
import type { WebhookAt } from "./CloudWebhook";
import { rowLine } from "./webhookPage";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What of the Agents page shows, null its lists: adding one, an agent's own
 *  page, or that agent's webhook. `asking`: its page asks for a new name, or
 *  whether to remove it. */
export type AgentAt =
  | { page: "new" }
  | { page: "agent"; id: string; name: string; asking?: "name" | "remove" }
  | ({ page: "webhook" } & NonNullable<WebhookAt>)
  | null;

/* ---------- What the domain said ---------- */

export type AgentsHeld = {
  /** Null until the domain has answered. */
  lists: CloudAgentLists | null;
  error: string | null;
  load: () => Promise<void>;
  /** The login just made for an agent, by its id: shown on its page until it
   *  is put away, and never again. */
  logins: Record<string, CloudAgentLogin>;
  showLogin: (id: string, login: CloudAgentLogin | null) => void;
};

/** The agents the reader is shown, asked for when one of the pages that
 *  names them opens, and again once a webhook's page is left: an agent's row
 *  says what it is. */
export function useAgents(access: CloudAccess | undefined, root: string | null, webhookOf: string | null): AgentsHeld {
  const [lists, setLists] = useState<CloudAgentLists | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [logins, setLogins] = useState<Record<string, CloudAgentLogin>>({});
  const load = useCallback(async () => {
    if (!access || root === null) return;
    try {
      setLists(await access.agents(root));
      setError(null);
    } catch (e) {
      setError(errText(e));
    }
  }, [access, root]);
  useEffect(() => {
    if (webhookOf === null) void load();
  }, [load, webhookOf]);
  const showLogin = useCallback((id: string, login: CloudAgentLogin | null) => {
    setLogins(({ [id]: _put, ...rest }) => (login ? { ...rest, [id]: login } : rest));
  }, []);
  return { lists, error, load, logins, showLogin };
}

const allOf = (lists: CloudAgentLists | null): CloudAgent[] => (lists ? [...lists.agents, ...(lists.workspaceAgents ?? [])] : []);

/** Whether the reader keeps it: their own, or, to an owner, the workspace's.
 *  The rest of what an owner is shown is another person's. */
const kept = (agent: CloudAgent): boolean => agent.mine || agent.memberId === null;

/* ---------- The head ---------- */

/** What stands over adding an agent, and over an agent's own page, in the
 *  place of the window's own title. */
export function AgentHead({ at, held, people, onAt }: { at: Extract<NonNullable<AgentAt>, { page: "new" | "agent" }>; held: AgentsHeld; people: PeopleHeld; onAt: (at: AgentAt) => void }) {
  const agent = at.page === "agent" ? (allOf(held.lists).find((a) => a.id === at.id) ?? null) : null;
  return (
    <div className="integ-head" data-testid="agent-head">
      <button className="cloud-link integ-back" data-testid="agent-back" onClick={() => onAt(null)}>
        <Icon name="back" size={13} />
        Agents
      </button>
      {at.page === "new" ? (
        <h2 className="cloud-page-title" data-testid="cloud-page-title">
          Add an agent
        </h2>
      ) : (
        <div className="integ-head-row">
          <Avatar name={agent?.name ?? at.name} size={48} agent />
          <div className="integ-head-words">
            <h2 className="cloud-page-title" data-testid="cloud-page-title">
              {agent?.name ?? at.name}
            </h2>
            {agent && (
              <p className="integ-note" data-testid="agent-lede">
                {agentLede(agent, people.people, people.now)}
              </p>
            )}
          </div>
          {agent && !at.asking && (
            <div className="integ-head-actions">
              {kept(agent) && (
                <button className="modal-btn" data-testid="agent-rename" onClick={() => onAt({ ...at, asking: "name" })}>
                  Rename
                </button>
              )}
              <button className="modal-btn is-danger-outline" data-testid="agent-remove" onClick={() => onAt({ ...at, asking: "remove" })}>
                Remove
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ---------- The page ---------- */

type Parts = {
  access: CloudAccess;
  /** The connected workspace's folder: every command is keyed by it. */
  root: string;
  domain: string;
  held: AgentsHeld;
  /** Who is here, for whose an agent is. */
  people: PeopleHeld;
  onAt: (at: AgentAt) => void;
  copy: (key: string, text: string) => void;
  copied: string | null;
  /** The domain has webhooks: one's own agent can be called. */
  webhooks: boolean;
};

export default function CloudAgents({ at, list, onList, ...parts }: Parts & { at: Extract<AgentAt, { page: "new" | "agent" }> | null; list: ListAt; onList: (at: ListAt) => void }) {
  const { held, people, domain } = parts;
  const { lists } = held;
  // Whose an agent is takes both answers; without the people it is still
  // listed, as nobody's name.
  if (!lists || (!people.people && !people.error)) return <AskingWho held={held} domain={domain} />;

  if (at?.page === "new") {
    return <NewAgent {...parts} whose={lists.workspaceAgents === null ? null : list.whose === "workspace" ? "workspace" : "mine"} onMade={(whose) => onList({ whose, person: null })} />;
  }
  if (at?.page === "agent") {
    const agent = allOf(lists).find((a) => a.id === at.id);
    return agent ? <AgentPage key={agent.id} {...parts} agent={agent} at={at} /> : <p className="integ-note">That agent isn’t here any more.</p>;
  }
  return <AgentLists {...parts} lists={lists} list={list} onList={onList} />;
}

function AgentLists({ held, people, onAt, lists, list, onList }: Parts & { lists: CloudAgentLists; list: ListAt; onList: (at: ListAt) => void }) {
  const mine = lists.agents.filter((a) => a.mine);
  const theirs = people.people && may(people.people, "agents.manage") ? lists.agents.filter((a) => !a.mine) : [];
  const { workspaceAgents } = lists;
  const row = (a: CloudAgent) => {
    const called = rowLine(a.webhook);
    return (
      <AccessRow
        key={a.id}
        testid={`agent-${a.id}`}
        mark={<Avatar name={a.name} size={30} agent />}
        name={a.name}
        line={
          <>
            {scopeWords(a)}
            {called && (
              <span className={`cloud-called is-${called.tone}`} data-testid={`agent-webhook-line-${a.id}`}>
                <span className="cloud-called-dot" aria-hidden />
                {called.text}
              </span>
            )}
          </>
        }
        side={agentStanding(a, people.now)}
        onOpen={() => onAt({ page: "agent", id: a.id, name: a.name })}
      />
    );
  };
  return (
    <>
      <WhoseLists
        what="Whose agents"
        at={list}
        onAt={onList}
        counts={{ mine: mine.length, ...(workspaceAgents ? { workspace: workspaceAgents.length } : {}), ...(theirs.length > 0 ? { others: theirs.length } : {}) }}
        testid="agents-whose"
      >
        {(whose) => {
          if (whose === "mine")
            return mine.length === 0 ? (
              <div className="access-none" data-testid="agents-empty">
                <b>No agents yet</b>
                <p className="integ-note">{NO_AGENTS_TEXT}</p>
              </div>
            ) : (
              <ul className="integ-rows access-list" data-testid="agent-list">
                {mine.map(row)}
              </ul>
            );
          if (whose === "workspace")
            return (
              <>
                <p className="integ-note" data-testid="workspace-agents-hint">
                  {WORKSPACE_TEXT}
                </p>
                {workspaceAgents!.length === 0 ? (
                  <div className="access-none" data-testid="workspace-agents-empty">
                    <b>No workspace agents yet</b>
                  </div>
                ) : (
                  <ul className="integ-rows access-list" data-testid="workspace-agent-list">
                    {workspaceAgents!.map(row)}
                  </ul>
                )}
              </>
            );
          return (
            <>
              <p className="integ-note">{OTHERS_TEXT}</p>
              {byPerson(people.people!, theirs).map(({ person, things }) => (
                <section className="integ-section" key={person.id}>
                  <PersonHeading person={person} asked={list.person === person.id} />
                  <ul className="integ-rows access-list" data-testid={`agents-of-${person.id}`}>
                    {things.map(row)}
                  </ul>
                </section>
              ))}
            </>
          );
        }}
      </WhoseLists>
      {held.error && <div className="modal-error">{held.error}</div>}
    </>
  );
}

/* ---------- Adding one ---------- */

/** The permissions, to tick. */
function Boxes({ scopes, disabled = false, onFlip }: { scopes: AgentScope[]; disabled?: boolean; onFlip: (scope: AgentScope) => void }) {
  return (
    <div className="integ-rows">
      {SCOPES.map((s) => (
        <label className="access-box" key={s.scope}>
          <input type="checkbox" data-testid={`agent-scope-${s.scope}`} checked={scopes.includes(s.scope)} disabled={disabled || s.scope === "read"} onChange={() => onFlip(s.scope)} />
          <span className="integ-row-words">
            <span className="integ-row-title">{s.label}</span>
            <span className="integ-note">{s.what}</span>
          </span>
        </label>
      ))}
    </div>
  );
}

const flipped = (scopes: AgentScope[], scope: AgentScope): AgentScope[] => (scopes.includes(scope) ? scopes.filter((s) => s !== scope) : [...scopes, scope]);

/** `whose`: what the choice starts on, null for whoever has none. */
function NewAgent({ access, root, held, onAt, whose: first, onMade }: Parts & { whose: "mine" | "workspace" | null; onMade: (whose: "mine" | "workspace") => void }) {
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState(DEFAULT_SCOPES);
  const [whose, setWhose] = useState(first ?? "mine");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      const { agent, login } = await access.agentAdd(root, name.trim(), scopes, whose === "workspace");
      // The one moment the code exists in the clear.
      held.showLogin(agent.id, login);
      await held.load();
      onMade(whose);
      onAt({ page: "agent", id: agent.id, name: agent.name });
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  return (
    <form
      className="integ-page"
      data-testid="agent-form"
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <label className="integ-section">
        <h3>Its name</h3>
        <input className="modal-field-input" data-testid="agent-name" placeholder="Research bot" value={name} autoFocus onChange={(e) => setName(e.target.value)} />
        <span className="integ-note">What its comments and changes are signed with.</span>
      </label>
      {first !== null && (
        <section className="integ-section" role="radiogroup" aria-label="Whose it is">
          <h3>Whose it is</h3>
          <div className="integ-rows">
            {(["mine", "workspace"] as const).map((w) => (
              <label className="access-box" key={w}>
                <input type="radio" name="agent-whose" data-testid={`agent-whose-${w}`} checked={whose === w} onChange={() => setWhose(w)} />
                <span className="integ-row-words">
                  <span className="integ-row-title">{WHOSE_AGENT[w].label}</span>
                  <span className="integ-note">{WHOSE_AGENT[w].what}</span>
                </span>
              </label>
            ))}
          </div>
        </section>
      )}
      <section className="integ-section">
        <h3>What it may do</h3>
        <Boxes scopes={scopes} onFlip={(s) => setScopes(flipped(scopes, s))} />
      </section>
      <div className="access-form-foot">
        <button type="button" className="modal-btn" disabled={busy} onClick={() => onAt(null)}>
          Cancel
        </button>
        <button type="submit" className="modal-btn is-primary" data-testid="agent-save" disabled={busy || !name.trim()}>
          {busy ? "Adding…" : "Add, and make a login"}
        </button>
      </div>
      {error && <div className="modal-error">{error}</div>}
    </form>
  );
}

/* ---------- An agent's own page ---------- */

function AgentPage({ access, root, domain, held, people, onAt, copy, copied, webhooks, agent, at }: Parts & { agent: CloudAgent; at: Extract<NonNullable<AgentAt>, { page: "agent" }> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The machine it asks whether to log out. */
  const [asking, setAsking] = useState<string | null>(null);
  const { now } = people;
  const login = held.logins[agent.id] ?? null;
  const own = kept(agent);
  const page = { page: "agent", id: agent.id, name: agent.name } as const;

  /** Do something to the domain, then read the lists back. */
  const act = async (change: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await change();
      await held.load();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const called = rowLine(agent.webhook);
  const waiting = waitingText(agent, now);

  return (
    <div className="integ-page" data-testid="agent-page">
      {at.asking === "remove" && (
        <div className="cloud-card" data-testid="agent-asked">
          <div className="cloud-card-title">Remove {agent.name}?</div>
          <Confirm
            testid="agent-remove-asked"
            text={removeAgentText(agent)}
            yes="Remove"
            onNo={() => onAt(page)}
            onYes={async () => {
              await access.agentRemove(root, agent.id);
              onAt(null);
              await held.load();
            }}
          />
        </div>
      )}
      {at.asking === "name" && (
        <Rename
          was={agent.name}
          onCancel={() => onAt(page)}
          onSave={async (name) => {
            await access.agentUpdate(root, agent.id, name, null);
            await held.load();
            onAt({ ...page, name });
          }}
        />
      )}
      {login && (
        <Login agent={agent} login={login} domain={domain} now={now} copy={copy} copied={copied} onDone={() => held.showLogin(agent.id, null)} />
      )}

      <section className="integ-section">
        <h3>What it may do</h3>
        {own ? (
          <>
            <Boxes scopes={agent.scopes} disabled={busy} onFlip={(s) => void act(() => access.agentUpdate(root, agent.id, null, flipped(agent.scopes, s)))} />
            <p className="integ-note">{SCOPES_TEXT}</p>
          </>
        ) : (
          <div className="integ-rows">
            <Row title={scopeWords(agent)}>{othersAgentText(agent, people.people)}</Row>
          </div>
        )}
      </section>

      <section className="integ-section">
        <div className="access-heading">
          <h3>Logged in on</h3>
          {own && !login && (
            <button
              className="modal-btn"
              data-testid="agent-code"
              disabled={busy}
              onClick={() => void act(async () => held.showLogin(agent.id, await access.agentCode(root, agent.id)))}
            >
              New login code
            </button>
          )}
        </div>
        <ul className="integ-rows access-list" data-testid="agent-machines">
          {agent.machines.map((m) => (
            <AccessRow
              key={m.id}
              testid={`agent-machine-${m.id}`}
              mark={<Icon name="mac" size={18} />}
              name={m.host}
              line={`Logged in ${agoOrDay(m.createdAt, now)}`}
              action={
                <button className="modal-btn" data-testid={`agent-logout-${m.id}`} disabled={asking === m.id} onClick={() => setAsking(m.id)}>
                  Log out
                </button>
              }
              under={
                asking === m.id ? (
                  <Confirm
                    testid={`agent-logout-asked-${m.id}`}
                    text={LOG_OUT_TEXT}
                    yes="Log out"
                    onNo={() => setAsking(null)}
                    onYes={async () => {
                      await access.agentRevokeMachine(root, agent.id, m.id);
                      setAsking(null);
                      await held.load();
                    }}
                  />
                ) : null
              }
            />
          ))}
          {agent.machines.length === 0 && (
            <li className="access-nowhere integ-note" data-testid="agent-nowhere">
              {nowhereText(agent, now)}
            </li>
          )}
        </ul>
        {waiting && <p className="integ-note">{waiting}</p>}
      </section>

      {((webhooks && agent.mine) || called) && (
        <section className="integ-section">
          <h3>Webhook</h3>
          <div className="integ-rows">
            <Row
              title={
                called ? (
                  <span className={`cloud-called is-${called.tone}`} data-testid="agent-called">
                    <span className="cloud-called-dot" aria-hidden />
                    {called.text}
                  </span>
                ) : (
                  "Doklin doesn’t call it"
                )
              }
              action={
                webhooks && agent.mine ? (
                  <button className="modal-btn" data-testid="agent-webhook" onClick={() => onAt({ page: "webhook", id: agent.id, name: agent.name })}>
                    {called ? "Open" : "Set up webhook"}
                  </button>
                ) : null
              }
            >
              {!called && "Set one up for Doklin to call it when you tag it in a comment, or when files change."}
            </Row>
          </div>
        </section>
      )}
      {error && <div className="modal-error">{error}</div>}
    </div>
  );
}

function Rename({ was, onSave, onCancel }: { was: string; onSave: (name: string) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState(was);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSave(name.trim());
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  return (
    <form
      className="cloud-card access-form"
      data-testid="agent-renaming"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label className="modal-field">
        <span className="modal-field-label">Its name</span>
        <input className="modal-field-input" data-testid="agent-name" value={name} autoFocus onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="access-form-foot">
        <button type="button" className="modal-btn" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="modal-btn is-primary" data-testid="agent-save" disabled={busy || !name.trim() || name.trim() === was}>
          {busy ? "Saving…" : "Save"}
        </button>
      </div>
      {error && <div className="modal-error">{error}</div>}
    </form>
  );
}

/** What logs it in: one prompt, copied by one button, shown once. */
function Login({ agent, login, domain, now, copy, copied, onDone }: { agent: CloudAgent; login: CloudAgentLogin; domain: string; now: number; copy: (key: string, text: string) => void; copied: string | null; onDone: () => void }) {
  const prompt = buildAgentLoginPrompt({ domain, line: login.line, expiresAt: login.expiresAt, workspace: agent.memberId === null });
  return (
    <div className="cloud-card cloud-card--ok" data-testid="agent-login">
      <div className="cloud-card-title">Give this to {agent.name}</div>
      <p className="integ-note">Paste it into its chat and it logs itself in, or run the two commands on the machine it works from.</p>
      <pre className="cloud-prompt cloud-prompt--whole" data-testid="agent-prompt">
        {prompt}
      </pre>
      <p className="integ-note" data-testid="agent-login-terms">
        The code in it works once, on one machine, for {timeUntil(login.expiresAt, now)}. This is the only time it is shown: {domain} kept nothing but its fingerprint.
      </p>
      <div className="modal-buttons">
        <button className="modal-btn is-primary" data-testid="copy-agent-prompt" onClick={() => copy("agent-prompt", prompt)}>
          {copied === "agent-prompt" ? "Copied ✓" : "Copy prompt"}
        </button>
        <button className="modal-btn" data-testid="agent-login-done" onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  );
}
