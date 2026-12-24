// The Agents tab of the workspace's "People, devices and agents" view.
// An agent is an identity that is not a person: a bot on another computer
// that works with this workspace through the `doklin` command line, with no
// copy of the folder. It belongs to the person who adds it here, and sees
// what they see — Library, their My files, what is shared with them. They
// tick what it may do there, and are handed one short
// prompt to give it (cloudPrompts.ts): what Doklin is, the command that
// installs `doklin`, and `doklin login <address> <code>`. That is the whole
// of setting it up, and there is one button for it. Nothing on the bot's
// machine can widen what the boxes say.
//
// The order is the People tab's: the door, its form and the prompt it ends
// in at the top, the list under them.
//
// Everybody's own agents are theirs to add, change, log in and remove. An
// owner is also shown everyone else's, to remove and nothing more: a login
// code for somebody's agent is a way in as that person. The domain decides
// both (cloud-worker/src/agentApi.ts); this draws what it would allow. As
// everywhere in the view, no `fetch` here — the engine makes every call.
//
// One's own agent can be called by Doklin, when its person tags it in a
// comment or files change: its webhook, set up and kept on a page of its own
// (CloudWebhook.tsx), which its row leads to. An owner sees which of the
// others' are called, and where.
//
// An owner also keeps the workspace agents: bots that are nobody's, which
// see Library and the private libraries their people add them to, and no
// one's My files — for a bot many people use. Owners add, change, log in and
// remove them; a library's people put one on it (LibraryDialog.tsx). The
// section shows when the domain lists them, which it does to an owner only.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  revealSoon,
  timeAgo,
  timeUntil,
  type AgentScope,
  type CloudAgent,
  type CloudAgentLists,
  type CloudAgentLogin,
  type CloudMember,
} from "./cloud";
import { buildAgentLoginPrompt } from "./cloudPrompts";
import Avatar from "./Avatar";
import type { CloudAccess } from "./backend";
import { rowLine } from "./webhookPage";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The four permissions, in the order they are shown, with what each lets an
 *  agent do. `read` is not a choice — an agent that cannot read can do
 *  nothing else — so its box is ticked and fixed. */
const SCOPES: { scope: AgentScope; label: string; what: string }[] = [
  { scope: "read", label: "Read", what: "list, read and search documents, and read their comments" },
  { scope: "comment", label: "Comment", what: "start, answer and remove comment threads" },
  { scope: "edit", label: "Edit", what: "write, move and remove documents and files" },
  { scope: "publish", label: "Publish", what: "make anything it can open public, and stop publishing" },
];

/** What a new agent starts with. Publishing is off until its person says so:
 *  a remote agent cannot be asked to confirm, so the box is the whole gate. */
const DEFAULT_SCOPES: AgentScope[] = ["read", "comment", "edit"];

/** The form: a new agent (`id` null) or one being changed; `workspace`, a
 *  workspace agent. */
type Draft = { id: string | null; name: string; scopes: AgentScope[]; workspace: boolean };

const isWorkspace = (a: CloudAgent) => a.memberId === null;

/** What an agent is — the first thing on the tab, whatever else it shows. */
const INTRO = (
  <p className="cloud-hint" data-testid="agents-intro">
    Agents are bots. Each works with this workspace from another computer through the{" "}
    <code>doklin</code> command line, with no copy of the folder. An agent you add is yours: it
    sees what you see — Library, your My files, what is shared with you — and reads, writes,
    comments and publishes there within what you allow.
  </p>
);

const scopesOf = (a: CloudAgent) =>
  SCOPES.filter((s) => a.scopes.includes(s.scope))
    .map((s) => s.label.toLowerCase())
    .join(" · ");

export default function CloudAgents({
  access,
  root,
  domain,
  people,
  everyone,
  copy,
  copied,
  onWebhook,
  webhookOf,
}: {
  access: CloudAccess;
  root: string;
  domain: string;
  /** Everyone on the workspace: whose somebody else's agent is, by name. */
  people: CloudMember[];
  /** An owner: shown everybody's agents, not only their own. */
  everyone: boolean;
  copy: (key: string, text: string) => void;
  copied: string | null;
  /** Show an agent's webhook. Absent where there are none. */
  onWebhook?: (agent: { id: string; name: string }) => void;
  /** Whose webhook shows, over this page. */
  webhookOf: string | null;
}) {
  const [lists, setLists] = useState<CloudAgentLists | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  /** A login code just minted — on screen once, and never again. */
  const [login, setLogin] = useState<{ name: string; workspace: boolean; login: CloudAgentLogin } | null>(null);
  /** Which row is asking "are you sure": `agent:<id>` or `machine:<id>`. */
  const [confirm, setConfirm] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  /** The door, its form and the prompt it ends in. */
  const top = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      setLists(await access.agents(root));
    } catch (e) {
      setError(errText(e));
    }
  }, [root, access]);

  // Read again once a webhook's page is left: its row says what it is.
  useEffect(() => {
    if (webhookOf === null) void load();
  }, [load, webhookOf]);

  // "expires in 40 min" keeps counting while the view is open.
  useEffect(() => {
    const h = window.setInterval(() => setNow(Date.now()), 15000);
    return () => window.clearInterval(h);
  }, []);

  /** Do something to the domain, then read the list back. */
  const act = useCallback(
    async (f: () => Promise<unknown>) => {
      setBusy(true);
      setError(null);
      try {
        await f();
        setConfirm(null);
        await load();
      } catch (e) {
        setError(errText(e));
      } finally {
        setBusy(false);
      }
    },
    [load],
  );

  const save = useCallback(() => {
    if (!draft) return;
    const name = draft.name.trim();
    void act(async () => {
      if (draft.id === null) {
        const added = await access.agentAdd(root, name, draft.scopes, draft.workspace);
        // The one moment the code exists in the clear.
        setLogin({ name: added.agent.name, workspace: draft.workspace, login: added.login });
        revealSoon(top);
      } else {
        await access.agentUpdate(root, draft.id, name, draft.scopes);
      }
      setDraft(null);
    });
  }, [act, draft, root, access]);

  const newCode = useCallback(
    (agent: CloudAgent) => {
      setDraft(null);
      void act(async () => {
        setLogin({ name: agent.name, workspace: isWorkspace(agent), login: await access.agentCode(root, agent.id) });
        revealSoon(top);
      });
    },
    [act, root, access],
  );

  const toggle = (scope: AgentScope) => {
    if (!draft || scope === "read") return;
    const has = draft.scopes.includes(scope);
    setDraft({ ...draft, scopes: has ? draft.scopes.filter((s) => s !== scope) : [...draft.scopes, scope] });
  };

  if (!lists) {
    // Until the domain answers, or when it cannot, this says so under what an
    // agent is; the People tab is unaffected.
    return (
      <>
        {INTRO}
        <p className="cloud-hint" data-testid="agents-unavailable">
          {error ?? `Asking ${domain} about its agents…`}
        </p>
      </>
    );
  }

  const prompt = login
    ? buildAgentLoginPrompt({ domain, line: login.login.line, expiresAt: login.login.expiresAt, workspace: login.workspace })
    : "";
  const mine = lists.agents.filter((a) => a.mine);
  const others = everyone ? lists.agents.filter((a) => !a.mine) : [];
  const workspaceAgents = lists.workspaceAgents;
  const open = (d: Draft) => {
    setLogin(null);
    setDraft(d);
    revealSoon(top);
  };
  const whose = (a: CloudAgent) => {
    const person = people.find((m) => m.id === a.memberId);
    return person ? person.name || person.email : "somebody";
  };
  const machines = (a: CloudAgent) => (
    <ul className="cloud-macs">
      {a.machines.map((m) => (
        <li className="cloud-mac-row" key={m.id} data-testid={`agent-machine-${m.id}`}>
          <span className="cloud-mac-name">{m.host}</span>
          <span className="cloud-presence-what">logged in {timeAgo(m.createdAt, now)}</span>
          {confirm === `machine:${m.id}` ? (
            <span className="cloud-inline-confirm">
              <span className="cloud-hint">Its next command is refused.</span>
              <button
                className="modal-btn is-danger-solid"
                data-testid={`agent-logout-yes-${m.id}`}
                disabled={busy}
                onClick={() => void act(() => access.agentRevokeMachine(root, a.id, m.id))}
              >
                Log out
              </button>
              <button className="modal-btn" disabled={busy} onClick={() => setConfirm(null)}>
                Cancel
              </button>
            </span>
          ) : (
            <button className="modal-btn" data-testid={`agent-logout-${m.id}`} onClick={() => setConfirm(`machine:${m.id}`)}>
              Log out
            </button>
          )}
        </li>
      ))}
    </ul>
  );
  /** Where an agent is called, on its row. */
  const called = (a: CloudAgent) => {
    const line = rowLine(a.webhook);
    return line && (
      <div className={`cloud-called is-${line.tone}`} data-testid={`agent-webhook-line-${a.id}`}>
        <span className="cloud-called-dot" aria-hidden />
        {line.text}
      </div>
    );
  };
  const remove = (a: CloudAgent) =>
    confirm === `agent:${a.id}` ? (
      <span className="cloud-inline-confirm">
        <span className="cloud-hint">
          Every machine it is logged in on is refused from its next command
          {isWorkspace(a) && ", and it comes off every library it is on"}. What it wrote stays.
        </span>
        <button
          className="modal-btn is-danger-solid"
          data-testid={`agent-remove-yes-${a.id}`}
          disabled={busy}
          onClick={() => void act(() => access.agentRemove(root, a.id))}
        >
          Remove
        </button>
        <button className="modal-btn" disabled={busy} onClick={() => setConfirm(null)}>
          Cancel
        </button>
      </span>
    ) : (
      <button className="modal-btn is-danger-outline" data-testid={`agent-remove-${a.id}`} onClick={() => setConfirm(`agent:${a.id}`)}>
        Remove
      </button>
    );

  /** A row of an agent this person keeps: their own, or, to an owner, a
   *  workspace agent. */
  const kept = (a: CloudAgent) => (
    <li className="cloud-person" key={a.id} data-testid={`agent-${a.id}`}>
      <div className="cloud-person-head">
        <Avatar name={a.name} size={22} agent />
        <span className="cloud-person-name">{a.name}</span>
        {a.scopes.includes("publish") && <span className="cloud-person-tag">can publish</span>}
        <span className="cloud-person-email">{scopesOf(a)}</span>
      </div>
      <div className="cloud-hint">
        {a.machines.length === 0
          ? "Not logged in anywhere"
          : `Logged in on ${a.machines.length} machine${a.machines.length === 1 ? "" : "s"}`}
        {a.lastUsedAt != null && ` · last used ${timeAgo(a.lastUsedAt, now)}`}
        {a.code && a.code.expiresAt > now && ` · a login code is waiting, for ${timeUntil(a.code.expiresAt, now)} more`}
      </div>
      {called(a)}
      {a.machines.length > 0 && machines(a)}
      <div className="cloud-actions">
        {onWebhook && a.mine && (
          <button className="modal-btn" data-testid={`agent-webhook-${a.id}`} onClick={() => onWebhook({ id: a.id, name: a.name })}>
            {a.webhook ? "Webhook" : "Set up webhook"}
          </button>
        )}
        <button className="modal-btn" data-testid={`agent-code-${a.id}`} disabled={busy} onClick={() => newCode(a)}>
          New login code
        </button>
        <button
          className="modal-btn"
          data-testid={`agent-edit-${a.id}`}
          onClick={() => open({ id: a.id, name: a.name, scopes: a.scopes, workspace: isWorkspace(a) })}
        >
          Edit
        </button>
        {remove(a)}
      </div>
    </li>
  );

  return (
    <>
      {INTRO}

      <div className="cloud-stack" ref={top}>
        {login && (
          <div className="cloud-card cloud-card--ok" data-testid="agent-login">
            <div className="cloud-card-title">Log {login.name} in</div>
            <p className="cloud-hint">
              Give this to the agent — paste it into its chat and it sets itself up — or run the two
              commands in it on the machine the agent works from.
            </p>
            <pre className="cloud-prompt cloud-prompt--whole" data-testid="agent-prompt">
              {prompt}
            </pre>
            <p className="cloud-hint">
              The code in it works once, on one machine, and stops working in{" "}
              {timeUntil(login.login.expiresAt, now)}. This is the only time it is shown: {domain} kept
              nothing but its fingerprint. A second machine needs a code of its own —{" "}
              <em>New login code</em> on the agent’s row.
            </p>
            <div className="modal-buttons">
              <button
                className="modal-btn is-primary"
                data-testid="copy-agent-prompt"
                onClick={() => copy("agent-prompt", prompt)}
              >
                {copied === "agent-prompt" ? "Copied ✓" : "Copy prompt"}
              </button>
              <button className="modal-btn" data-testid="agent-login-done" onClick={() => setLogin(null)}>
                Done
              </button>
            </div>
          </div>
        )}

        {draft ? (
          <div className="cloud-card" data-testid="agent-form">
            <div className="cloud-card-title">
              {draft.id !== null ? "Edit this agent" : draft.workspace ? "Add a workspace agent" : "Add an agent of your own"}
            </div>
            <div className="modal-field">
              <div className="modal-field-label">Its name</div>
              <input
                className="modal-field-input"
                data-testid="agent-name"
                placeholder="Research bot"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </div>
            <div className="modal-field">
              <div className="modal-field-label">It may</div>
              <div className="cloud-scopes">
                {SCOPES.map((s) => (
                  <label className="cloud-scope" key={s.scope}>
                    <input
                      type="checkbox"
                      data-testid={`agent-scope-${s.scope}`}
                      checked={draft.scopes.includes(s.scope)}
                      disabled={s.scope === "read"}
                      onChange={() => toggle(s.scope)}
                    />
                    <span>
                      <strong>{s.label}</strong> — {s.what}
                    </span>
                  </label>
                ))}
              </div>
            </div>
            <p className="cloud-hint">
              The name is what its comments and changes are signed with.{" "}
              {draft.workspace
                ? "It sees Library and the private libraries their people add it to, and no one’s My files,"
                : "It sees what you see and no more,"}{" "}
              and the boxes are what it may do there: it cannot see or change who is on this workspace, its
              history or its settings, whatever is ticked. A change to the boxes reaches it on its next
              command.
            </p>
            <div className="modal-buttons">
              <button
                className="modal-btn is-primary"
                data-testid="agent-save"
                disabled={busy || !draft.name.trim()}
                onClick={save}
              >
                {draft.id === null ? (busy ? "Adding…" : "Add, and make a login code") : busy ? "Saving…" : "Save"}
              </button>
              <button className="modal-btn" disabled={busy} onClick={() => setDraft(null)}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="cloud-actions">
            <button
              className="modal-btn is-primary"
              data-testid="agent-open"
              onClick={() => open({ id: null, name: "", scopes: DEFAULT_SCOPES, workspace: false })}
            >
              Add an agent
            </button>
            {workspaceAgents !== null && (
              <button
                className="modal-btn"
                data-testid="workspace-agent-open"
                onClick={() => open({ id: null, name: "", scopes: DEFAULT_SCOPES, workspace: true })}
              >
                Add a workspace agent
              </button>
            )}
            <span className="cloud-hint">A bot gets an identity of its own, which you can take back.</span>
          </div>
        )}
      </div>

      <div className="cloud-section-label">
        Your agents · {mine.length}
      </div>
      {mine.length === 0 ? (
        <p className="cloud-hint" data-testid="agents-empty">
          None yet.
        </p>
      ) : (
        <ul className="cloud-people" data-testid="agent-list">
          {mine.map(kept)}
        </ul>
      )}

      {others.length > 0 && (
        <>
          <div className="cloud-section-label">Other people’s agents · {others.length}</div>
          <p className="cloud-hint">
            Each sees what its person sees. As an owner you can log one out or remove it; changing it, logging it in
            and its webhook are its person’s. The address and the key of a webhook stay hidden from you.
          </p>
          <ul className="cloud-people" data-testid="agent-others">
            {others.map((a) => (
              <li className="cloud-person" key={a.id} data-testid={`agent-${a.id}`}>
                <div className="cloud-person-head">
                  <Avatar name={a.name} size={22} agent />
                  <span className="cloud-person-name">{a.name}</span>
                  <span className="cloud-person-tag" data-testid={`agent-whose-${a.id}`}>
                    {whose(a)}
                  </span>
                  {a.scopes.includes("publish") && <span className="cloud-person-tag">can publish</span>}
                  <span className="cloud-person-email">{scopesOf(a)}</span>
                </div>
                <div className="cloud-hint">
                  {a.machines.length === 0
                    ? "Not logged in anywhere"
                    : `Logged in on ${a.machines.length} machine${a.machines.length === 1 ? "" : "s"}`}
                  {a.lastUsedAt != null && ` · last used ${timeAgo(a.lastUsedAt, now)}`}
                </div>
                {called(a)}
                {a.machines.length > 0 && machines(a)}
                <div className="cloud-actions">{remove(a)}</div>
              </li>
            ))}
          </ul>
        </>
      )}

      {workspaceAgents !== null && (
        <>
          <div className="cloud-section-label">Workspace agents · {workspaceAgents.length}</div>
          <p className="cloud-hint" data-testid="workspace-agents-hint">
            Bots that are nobody’s, for one many people use. Each sees Library and the private libraries their
            people add it to under <em>People…</em>, and no one’s My files. Owners add, change and remove them.
          </p>
          {workspaceAgents.length === 0 ? (
            <p className="cloud-hint" data-testid="workspace-agents-empty">
              None yet.
            </p>
          ) : (
            <ul className="cloud-people" data-testid="workspace-agent-list">
              {workspaceAgents.map(kept)}
            </ul>
          )}
        </>
      )}
      {error && <div className="modal-error">{error}</div>}
    </>
  );
}
