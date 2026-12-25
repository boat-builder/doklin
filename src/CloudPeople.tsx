// The Cloud window's People page (CloudPanel.tsx draws the window, and the
// page's head with its button). Three kinds of access have a page each, and
// each thing is on one of them only:
//
//   People   who is in the workspace. Everybody here sees it; an owner also
//            lets people in, takes access away, and makes other owners. The
//            one superadmin nobody changes, removes or signs out but
//            themselves.
//   Devices  the Macs, iPhones and browsers people are signed in on
//            (CloudDevices.tsx).
//   Agents   bots that work through the `doklin` command line with no copy
//            of the folder (CloudAgents.tsx).
//
// Everybody has devices and agents of their own on the last two; an owner
// also sees other people's, on a list apart from theirs. A person is one row
// here: what can be done about them is behind the row's own menu, and that
// leads to their devices and agents.
//
// Everything comes from the backend's `people` in one answer, including who
// this device is here and what it may do, which the domain is asked every
// time one of the pages first opens: a role is the person's, and an owner can
// change it. What is offered is asked of `may(people, …)`, the same table the
// domain decides by (cloud-worker/src/roles.ts), so nothing is drawn that
// would be refused. No `fetch` here either; the backend makes every call.
// What the page says is src/accessPage.ts's. The iPhone has the same screen
// (ios/Doklin/PeopleView.swift): change both.

import { useCallback, useEffect, useRef, useState } from "react";
import Avatar from "./Avatar";
import type { ContextMenuItem } from "./ContextMenu";
import { ROLES, WITHDRAW_TEXT, codeOf, hasJoined, inviteNote, nameOf, personActions, personLine, removePersonText, roleText, rosterOf } from "./accessPage";
import type { CloudAccess } from "./backend";
import { revealSoon, timeUntil, type CloudInvited, type CloudMember, type CloudPeople as People } from "./cloud";
import { AccessRow, Confirm, MoreMenu } from "./cloudParts";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/* ---------- What the domain said ---------- */

export type PeopleHeld = {
  /** Null until the domain has answered. */
  people: People | null;
  error: string | null;
  /** Ask again: a change is done when the list says so. */
  load: () => Promise<void>;
  /** Moves while the window is open, so "runs out in 3 h" keeps counting. */
  now: number;
};

/** Who is on the workspace at `root` and what each is signed in on: the
 *  People and Devices pages both read it. Null: not asked for yet. */
export function usePeople(access: CloudAccess | undefined, root: string | null): PeopleHeld {
  const [people, setPeople] = useState<People | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const load = useCallback(async () => {
    if (!access || root === null) return;
    try {
      setPeople(await access.people(root));
      setNow(Date.now());
      setError(null);
    } catch (e) {
      setError(errText(e));
    }
  }, [access, root]);
  useEffect(() => void load(), [load]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, []);
  return { people, error, load, now };
}

/** While the domain is asked, or why it could not be: an empty list and a
 *  button would both be claims a page cannot make then. */
export function AskingWho({ held, domain }: { held: { error: string | null }; domain: string }) {
  return held.error ? (
    <div className="modal-error">{held.error}</div>
  ) : (
    <p className="cloud-hint">Asking {domain}…</p>
  );
}

/* ---------- The page ---------- */

/** How long a fresh code is good for. The engine clamps anything longer: a
 *  year of "pending" is not a pending invite, it is a credential nobody is
 *  watching (engine/src/cloud/invite.rs). */
const EXPIRY_CHOICES: { days: number; label: string }[] = [
  { days: 1, label: "1 day" },
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
];

/** An invite being filled in. */
export type InviteDraft = { email: string; name: string; days: number };
export const NEW_INVITE: InviteDraft = { email: "", name: "", days: 7 };

type Parts = {
  access: CloudAccess;
  /** The connected workspace's folder: every command is keyed by it. */
  root: string;
  /** What the workspace is called. */
  name: string;
  domain: string;
  held: PeopleHeld;
  /** The window's clipboard helper, so "Copied ✓" reads the same everywhere. */
  copy: (key: string, text: string) => void;
  copied: string | null;
};

/** What a row is asking "are you sure" about. */
type Asking = { id: string; about: "role" | "withdraw" | "remove" } | null;

export default function CloudPeople({
  draft,
  onDraft,
  toSend,
  agentsOf,
  onDevices,
  onAgents,
  ...parts
}: Parts & {
  /** The invite being filled in, which the head's button opens. */
  draft: InviteDraft | null;
  onDraft: (draft: InviteDraft | null) => void;
  /** An invite's line as it is sent (`inviteToSend`, cloud.ts). */
  toSend: (line: string) => string;
  /** How many agents of theirs the reader is shown. */
  agentsOf: (memberId: string) => number;
  /** Show somebody's devices, or their agents, on that page. */
  onDevices: (memberId: string) => void;
  onAgents: (memberId: string) => void;
}) {
  const { access, root, name, domain, held, copy, copied } = parts;
  const { people, load, now } = held;
  /** The code a fresh invite made: on screen once, and never again. */
  const [minted, setMinted] = useState<CloudInvited | null>(null);
  const [asking, setAsking] = useState<Asking>(null);
  /** The invite's form, and the code it makes. */
  const top = useRef<HTMLDivElement>(null);
  const opened = draft !== null;
  useEffect(() => {
    if (opened) revealSoon(top);
  }, [opened]);

  if (!people) return <AskingWho held={held} domain={domain} />;

  const act = async (change: () => Promise<unknown>) => {
    await change();
    setAsking(null);
    await load();
  };
  const { here, invited } = rosterOf(people);

  const row = (m: CloudMember) => {
    const can = personActions(people, m);
    const code = codeOf(people, m);
    const devices = people.devices.filter((d) => d.memberId === m.id).length;
    const agents = agentsOf(m.id);
    const other = m.role === "owner" ? "member" : "owner";
    const you = m.id === people.me;
    const again = { label: hasJoined(m) ? "Make a sign-in code…" : code ? "Make a new code…" : "Make a code…", onClick: () => onDraft({ email: m.email, name: m.name, days: 7 }) };
    const groups: ContextMenuItem[][] = [
      // Your own are the first list on both pages.
      you ? [] : [
        ...(devices > 0 ? [{ label: `See ${devices} device${devices === 1 ? "" : "s"}`, onClick: () => onDevices(m.id) }] : []),
        ...(agents > 0 ? [{ label: `See ${agents} agent${agents === 1 ? "" : "s"}`, onClick: () => onAgents(m.id) }] : []),
      ],
      [
        ...(can.role ? [{ label: other === "owner" ? "Make an owner…" : "Make a member…", onClick: () => setAsking({ id: m.id, about: "role" }) }] : []),
        ...(can.code ? [again] : []),
        ...(can.withdraw ? [{ label: "Withdraw the code…", onClick: () => setAsking({ id: m.id, about: "withdraw" }) }] : []),
      ],
      can.remove ? [{ label: `Remove from ${name}…`, danger: true, onClick: () => setAsking({ id: m.id, about: "remove" }) }] : [],
    ];
    const about = asking?.id === m.id && !draft ? asking.about : null;
    const no = () => setAsking(null);
    return (
      <AccessRow
        key={m.id}
        testid={`person-${m.id}`}
        mark={<Avatar name={nameOf(m)} size={30} />}
        name={nameOf(m)}
        tag={you ? "you" : null}
        line={personLine(people, m, now)}
        side={ROLES[m.role]}
        action={groups.some((g) => g.length > 0) ? <MoreMenu about={nameOf(m)} groups={groups} testid={`person-more-${m.id}`} /> : <span className="access-more-none" />}
        under={
          about === "role" ? (
            <Confirm testid={`set-role-${m.id}`} text={roleText(other)} yes={other === "owner" ? "Make an owner" : "Make a member"} danger={false} onNo={no} onYes={() => act(() => access.setRole(root, m.id, other))} />
          ) : about === "withdraw" && code ? (
            <Confirm testid={`withdraw-${m.id}`} text={WITHDRAW_TEXT} yes="Withdraw the code" onNo={no} onYes={() => act(() => access.withdrawInvite(root, code.id))} />
          ) : about === "remove" ? (
            <Confirm testid={`remove-person-${m.id}`} text={removePersonText(name, m.role)} yes={`Remove ${nameOf(m)}`} onNo={no} onYes={() => act(() => access.revokePerson(root, m.id))} />
          ) : null
        }
      />
    );
  };

  return (
    <>
      {(minted || draft) && (
        <div className="cloud-stack" ref={top}>
          {minted && !draft && (
            <Minted minted={minted} domain={domain} now={now} toSend={toSend} copy={copy} copied={copied} onDone={() => setMinted(null)} />
          )}
          {draft && (
            <InviteForm
              {...parts}
              people={people}
              draft={draft}
              onDraft={onDraft}
              onMade={(made) => {
                setMinted(made);
                setAsking(null);
                onDraft(null);
                revealSoon(top);
                void load();
              }}
            />
          )}
        </div>
      )}
      <section className="integ-section">
        <h3 data-testid="people-count">
          {here.length} {here.length === 1 ? "person" : "people"}
        </h3>
        <ul className="integ-rows access-list" data-testid="people-list">
          {here.map(row)}
        </ul>
      </section>
      {invited.length > 0 && (
        <section className="integ-section">
          <h3>Invited, not here yet</h3>
          <ul className="integ-rows access-list" data-testid="invited-list">
            {invited.map(row)}
          </ul>
        </section>
      )}
      {held.error && <div className="modal-error">{held.error}</div>}
      {people.members.length === 1 && <p className="integ-note">Nobody but you yet.</p>}
    </>
  );
}

/* ---------- An invite ---------- */

function InviteForm({ access, root, name, people, draft, onDraft, onMade }: Parts & { people: People; draft: InviteDraft; onDraft: (draft: InviteDraft | null) => void; onMade: (invited: CloudInvited) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const note = inviteNote(people, name, draft.email);
  const setDraft = (change: Partial<InviteDraft>) => onDraft({ ...draft, ...change });
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      // The one moment the code exists in the clear: nothing here writes it
      // down, and the domain kept only its sha256.
      onMade(await access.invite(root, draft.email.trim(), draft.name.trim() || null, draft.days));
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  return (
    <form
      className="cloud-card access-form"
      data-testid="invite-form"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <div className="cloud-card-title">Invite someone to {name}</div>
      <div className="access-fields">
        <label className="modal-field">
          <span className="modal-field-label">Their email</span>
          <input
            className="modal-field-input"
            data-testid="invite-email"
            placeholder="them@example.com"
            value={draft.email}
            autoFocus
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(e) => setDraft({ email: e.target.value })}
          />
        </label>
        <label className="modal-field">
          <span className="modal-field-label">Their name (optional)</span>
          <input className="modal-field-input" data-testid="invite-name" value={draft.name} onChange={(e) => setDraft({ name: e.target.value })} />
        </label>
      </div>
      <p className="integ-note" data-testid="invite-note">
        {note.text}
      </p>
      <div className="access-form-foot">
        <label className="access-days">
          The code is good for
          <select className="modal-field-input" data-testid="invite-days" value={draft.days} onChange={(e) => setDraft({ days: Number(e.target.value) })}>
            {EXPIRY_CHOICES.map((c) => (
              <option key={c.days} value={c.days}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        <span className="access-confirm-buttons">
          <button type="button" className="modal-btn" disabled={busy} onClick={() => onDraft(null)}>
            Cancel
          </button>
          <button type="submit" className="modal-btn is-primary" data-testid="invite-send" disabled={busy || !draft.email.trim() || !note.may}>
            {busy ? "Making the line…" : "Make the line to send"}
          </button>
        </span>
      </div>
      {error && <div className="modal-error">{error}</div>}
    </form>
  );
}

/** The line a fresh invite is, shown once. */
function Minted({ minted, domain, now, toSend, copy, copied, onDone }: { minted: CloudInvited; domain: string; now: number; toSend: (line: string) => string; copy: (key: string, text: string) => void; copied: string | null; onDone: () => void }) {
  return (
    <div className="cloud-card cloud-card--ok" data-testid="minted-invite">
      <div className="cloud-card-title">Send this line to {minted.invite.name || minted.invite.email}</div>
      <pre className="cloud-code cloud-code--line" data-testid="invite-line">
        {minted.blob}
      </pre>
      <p className="integ-note" data-testid="invite-terms">
        They paste it whole in Doklin, under Join a workspace. It works once, for {timeUntil(minted.invite.expiresAt, now)}, and this is the only time it is shown: {domain} kept nothing
        but its fingerprint.
      </p>
      <div className="modal-buttons">
        <button className="modal-btn is-primary" data-testid="copy-invite-line" onClick={() => copy("invite-line", toSend(minted.blob))}>
          {copied === "invite-line" ? "Copied ✓" : "Copy the line"}
        </button>
        <button className="modal-btn" data-testid="copy-invite-code" onClick={() => copy("invite-code", minted.code)}>
          {copied === "invite-code" ? "Copied ✓" : "Copy the code alone"}
        </button>
        <button className="modal-btn" data-testid="minted-done" onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  );
}
