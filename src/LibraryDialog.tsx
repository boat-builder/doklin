// A private library's two dialogs: *New private library…*, which makes one
// from a name and the people picked, and *People…* on a library's heading —
// who is in it, adding somebody, taking somebody out, leaving it.
//
// A private library is a section of its own beside Library, for the people
// in it and nobody else: to everyone outside it, it does not exist. It is
// nobody's in particular. Anyone in it adds people, takes them out, renames
// it and deletes it; and it always has somebody in it, so its last person
// cannot leave — the domain says so in a sentence, which is shown as it is.
//
// A workspace agent — a bot that is nobody's (CloudAgents.tsx) — is put on
// a library here by its people, as a person is, and only after the dialog
// says that everyone who uses the bot can then read the library. It is not
// one of the library's people: the count leaves it out, it never keeps a
// library from being its last person's, and it is never on a share.
//
// What it shows comes from the workspace's status, as the Share dialog's
// does: a person added or taken out shows the moment the command answers,
// and when the library leaves this device — left, deleted, or this person
// taken out of it — the status stops listing it and the dialog closes.
//
// The iPhone's two sheets say the same words by the same rules
// (`LibraryWords`, `NewLibraryModel`, `LibraryModel`,
// ios/DoklinKit/Sources/DoklinKit/Models/Libraries.swift) — change both.

import { useCallback, useEffect, useRef, useState } from "react";
import { libraryOf, type CloudMember, type CloudSpace, type CloudStatus, type DirectoryPerson } from "./cloud";
import Avatar from "./Avatar";
import { useDismiss } from "./dismiss";
import { backend, type CloudAccess, type CloudShares } from "./backend";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Which of the two it is: a library to make, or the people of one this
 *  person is in, by its id. */
export type LibraryTarget = { kind: "new" } | { kind: "people"; id: string };

/** What *New private library…* says of what it makes. */
export const NEW_LIBRARY_HINT = "Only the people you pick can open it. To everyone else it does not exist.";

/** "A, B and C". */
const listed = (names: string[]) =>
  names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/** What is said before a workspace agent goes on a library: everyone who
 *  uses it can read what is in it. `library` null: the one being made. */
export const workspaceAgentWarning = (agents: string[], library: string | null) =>
  library === null
    ? `Everyone who uses ${listed(agents)} will be able to read what is in it.`
    : `Add ${agents[0]} to “${library}”? Everyone who uses ${agents[0]} will be able to read what is in it.`;

function CloseIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden>
      <line x1="5" y1="5" x2="19" y2="19" />
      <line x1="19" y1="5" x2="5" y2="19" />
    </svg>
  );
}

export default function LibraryDialog({
  access,
  shares,
  cloud,
  target,
  onMade,
  beforeLeaving,
  onLeaving,
  onClose,
}: {
  /** Who there is to put in it. */
  access: CloudAccess;
  shares: CloudShares;
  cloud: CloudStatus;
  target: LibraryTarget;
  /** A library was made: it is in the status, or will be in a moment. */
  onMade: (library: CloudSpace) => void;
  /** Land what is being typed in it before this device gives it up. */
  beforeLeaving: () => Promise<void>;
  /** Called just before this person leaves it, so the app knows its going
   *  is their own doing. */
  onLeaving: (library: CloudSpace) => void;
  onClose: () => void;
}) {
  const [everyone, setEveryone] = useState<CloudMember[] | null>(null);
  /** The workspace agents there are, from the directory. */
  const [bots, setBots] = useState<DirectoryPerson[] | null>(null);
  const [me, setMe] = useState<string | null>(cloud.meId);
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Which row is asking "are you sure": `out:<id>`, `add:<id>`, `leave`. */
  const [confirm, setConfirm] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void access
      .people(cloud.root)
      .then((people) => {
        if (!live) return;
        setEveryone(people.members);
        setMe(people.me);
      })
      .catch((e) => {
        if (live) setError(errText(e));
      });
    void backend.cloud
      .directory(cloud.root, true)
      .then((rows) => {
        if (live) setBots(rows.filter((row) => row.workspaceAgent && !row.gone));
      })
      .catch((e) => {
        if (live) setError(errText(e));
      });
    return () => {
      live = false;
    };
  }, [cloud.root, access]);

  const library = target.kind === "people" ? libraryOf(cloud, target.id) : null;
  // The library whose people these are is not listed any more: it is gone
  // from here.
  useEffect(() => {
    if (target.kind === "people" && !library && !busy) onClose();
  }, [target.kind, library, busy, onClose]);

  // Nothing closes while a change is on its way to the domain.
  const cardRef = useRef<HTMLDivElement>(null);
  useDismiss(() => {
    if (!busy) onClose();
  }, cardRef);

  const act = useCallback(async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
      setConfirm(null);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }, []);

  const nameOf = (person: string) => {
    const found = everyone?.find((m) => m.id === person);
    return found ? found.name || found.email : person === me ? cloud.me : person;
  };
  const botName = (agent: string) => bots?.find((b) => b.id === agent)?.name ?? agent;

  /* ---------- A new one ---------- */

  if (target.kind === "new") {
    const title = "New private library";
    const others = everyone?.filter((m) => m.id !== me) ?? null;
    const pickedBots = (bots ?? []).filter((b) => picked.has(b.id)).map((b) => b.name);
    const called = name.trim();
    const make = () =>
      act(async () => {
        const made = await shares.libraryNew(cloud.root, called, [...picked]);
        onMade(made);
        onClose();
      });
    const toggle = (person: string) =>
      setPicked((prev) => {
        const next = new Set(prev);
        if (next.has(person)) next.delete(person);
        else next.add(person);
        return next;
      });
    return (
      <div className="modal-overlay">
        <div ref={cardRef} className="modal cloud-modal" role="dialog" aria-modal="true" aria-label={title} data-testid="library-dialog">
          <div className="modal-header">
            <div className="modal-title">{title}</div>
            <button className="modal-close" onClick={onClose} aria-label="Close" disabled={busy}>
              <CloseIcon />
            </button>
          </div>
          <form
            className="cloud-body"
            onSubmit={(e) => {
              e.preventDefault();
              if (called !== "" && !busy) void make();
            }}
          >
            <p className="cloud-hint" data-testid="library-hint">
              {NEW_LIBRARY_HINT}
            </p>
            <div className="modal-field">
              <div className="modal-field-label">Name</div>
              <input
                className="modal-field-input"
                data-testid="library-name"
                aria-label="Name"
                value={name}
                placeholder="Founders"
                spellCheck={false}
                autoFocus
                disabled={busy}
                onChange={(e) => {
                  setName(e.target.value);
                  setError(null);
                }}
              />
            </div>
            <div className="cloud-section-label">People</div>
            {others === null && !error && <p className="cloud-hint">Loading…</p>}
            {others !== null && others.length === 0 && (
              <p className="cloud-hint" data-testid="library-alone">
                Nobody else is in {cloud.name} yet. It starts with only you in it, and you add people as they join.
              </p>
            )}
            {others !== null && others.length > 0 && (
              <ul className="space-people" data-testid="library-people">
                {others.map((m) => (
                  <li className="space-person" key={m.id}>
                    <label>
                      <input
                        type="checkbox"
                        data-testid={`library-pick-${m.id}`}
                        checked={picked.has(m.id)}
                        disabled={busy}
                        onChange={() => toggle(m.id)}
                      />
                      <Avatar name={m.name || m.email} size={22} />
                      <span className="space-person-name">{m.name || m.email}</span>
                      <span className="space-person-email">{m.email}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
            {bots !== null && bots.length > 0 && (
              <>
                <div className="cloud-section-label">Workspace agents</div>
                <ul className="space-people" data-testid="library-bots">
                  {bots.map((b) => (
                    <li className="space-person" key={b.id}>
                      <label>
                        <input
                          type="checkbox"
                          data-testid={`library-pick-${b.id}`}
                          checked={picked.has(b.id)}
                          disabled={busy}
                          onChange={() => toggle(b.id)}
                        />
                        <Avatar name={b.name} size={22} />
                        <span className="space-person-name">{b.name}</span>
                        <span className="cloud-person-tag">workspace agent</span>
                      </label>
                    </li>
                  ))}
                </ul>
                {pickedBots.length > 0 && (
                  <p className="cloud-hint" data-testid="library-bot-warning">
                    {workspaceAgentWarning(pickedBots, null)}
                  </p>
                )}
              </>
            )}
            {error && (
              <div className="modal-error" data-testid="library-error">
                {error}
              </div>
            )}
            <div className="modal-buttons">
              <button type="submit" className="modal-btn is-primary" data-testid="library-submit" disabled={called === "" || busy}>
                {busy ? "Making it…" : "Create library"}
              </button>
              <button type="button" className="modal-btn" disabled={busy} onClick={onClose}>
                Cancel
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  /* ---------- The people of one ---------- */

  if (!library) return null;
  const title = `People in “${library.name}”`;
  const inIt = library.members;
  // This person first, then the others as the domain lists them.
  const ordered = [...inIt].sort((a, b) => Number(b === me) - Number(a === me));
  const addable = (everyone ?? []).filter((m) => !inIt.includes(m.id));
  const botsOn = library.agents;
  const botsAddable = (bots ?? []).filter((b) => !botsOn.includes(b.id));
  const alone = inIt.length <= 1;
  const leave = () =>
    act(async () => {
      if (!me) throw new Error(`This ${backend.device} does not know who you are here yet — try again in a moment.`);
      // Its last person does not leave: the domain says why, and nothing
      // here is given up for it.
      if (!alone) {
        await beforeLeaving();
        onLeaving(library);
      }
      await shares.shareMember(cloud.root, library.id, me, false);
    });

  return (
    <div className="modal-overlay">
      <div ref={cardRef} className="modal cloud-modal" role="dialog" aria-modal="true" aria-label={title} data-testid="library-dialog">
        <div className="modal-header">
          <div className="modal-title">{title}</div>
          <button className="modal-close" onClick={onClose} aria-label="Close" disabled={busy}>
            <CloseIcon />
          </button>
        </div>
        <div className="cloud-body">
          <p className="cloud-hint" data-testid="library-hint">
            Only the people here can open what is in “{library.name}”. To everyone else it does not exist. Anyone in it
            can add people, take them out, rename it and delete it.
          </p>

          <div className="cloud-section-label" data-testid="library-count">
            {inIt.length === 1 ? "1 person is in it" : `${inIt.length} people are in it`}
          </div>
          <ul className="space-people" data-testid="library-members">
            {ordered.map((person) => {
              const you = person === me;
              return (
                <li className="space-person" key={person} data-testid={`library-member-${person}`}>
                  <Avatar name={nameOf(person)} size={22} />
                  <span className="space-person-name">{nameOf(person)}</span>
                  {you && <span className="cloud-person-tag">you</span>}
                  <span className="space-person-gap" />
                  {!you &&
                    (confirm === `out:${person}` ? (
                      <span className="cloud-inline-confirm">
                        <span className="cloud-hint">Their devices delete their copy of it.</span>
                        <button
                          className="modal-btn is-danger-solid"
                          data-testid={`library-out-yes-${person}`}
                          disabled={busy}
                          onClick={() => void act(() => shares.shareMember(cloud.root, library.id, person, false))}
                        >
                          Take out
                        </button>
                        <button className="modal-btn" disabled={busy} onClick={() => setConfirm(null)}>
                          Cancel
                        </button>
                      </span>
                    ) : (
                      <button
                        className="modal-btn"
                        data-testid={`library-out-${person}`}
                        disabled={busy}
                        onClick={() => setConfirm(`out:${person}`)}
                      >
                        Take out
                      </button>
                    ))}
                </li>
              );
            })}
            {botsOn.map((agent) => (
              <li className="space-person" key={agent} data-testid={`library-member-${agent}`}>
                <Avatar name={botName(agent)} size={22} />
                <span className="space-person-name">{botName(agent)}</span>
                <span className="cloud-person-tag">workspace agent</span>
                <span className="space-person-gap" />
                {confirm === `out:${agent}` ? (
                  <span className="cloud-inline-confirm">
                    <span className="cloud-hint">It cannot open anything in it from its next command.</span>
                    <button
                      className="modal-btn is-danger-solid"
                      data-testid={`library-out-yes-${agent}`}
                      disabled={busy}
                      onClick={() => void act(() => shares.shareMember(cloud.root, library.id, agent, false))}
                    >
                      Take out
                    </button>
                    <button className="modal-btn" disabled={busy} onClick={() => setConfirm(null)}>
                      Cancel
                    </button>
                  </span>
                ) : (
                  <button
                    className="modal-btn"
                    data-testid={`library-out-${agent}`}
                    disabled={busy}
                    onClick={() => setConfirm(`out:${agent}`)}
                  >
                    Take out
                  </button>
                )}
              </li>
            ))}
          </ul>

          <div className="cloud-section-label">Add people</div>
          {everyone === null && !error && <p className="cloud-hint">Loading…</p>}
          {everyone !== null && addable.length === 0 && (
            <p className="cloud-hint" data-testid="library-everyone-in">
              Everyone in {cloud.name} is in it already.
            </p>
          )}
          {addable.length > 0 && (
            <ul className="space-people" data-testid="library-addable">
              {addable.map((m) => (
                <li className="space-person" key={m.id}>
                  <Avatar name={m.name || m.email} size={22} />
                  <span className="space-person-name">{m.name || m.email}</span>
                  <span className="space-person-email">{m.email}</span>
                  <span className="space-person-gap" />
                  <button
                    className="modal-btn"
                    data-testid={`library-add-${m.id}`}
                    disabled={busy}
                    onClick={() => void act(() => shares.shareMember(cloud.root, library.id, m.id, true))}
                  >
                    Add
                  </button>
                </li>
              ))}
            </ul>
          )}

          {botsAddable.length > 0 && (
            <>
              <div className="cloud-section-label">Add a workspace agent</div>
              <ul className="space-people" data-testid="library-bots-addable">
                {botsAddable.map((b) =>
                  confirm === `add:${b.id}` ? (
                    <li className="space-person" key={b.id}>
                      <span className="cloud-inline-confirm" data-testid={`library-add-confirm-${b.id}`}>
                        <span className="cloud-hint">{workspaceAgentWarning([b.name], library.name)}</span>
                        <button
                          className="modal-btn is-primary"
                          data-testid={`library-add-yes-${b.id}`}
                          disabled={busy}
                          onClick={() => void act(() => shares.shareMember(cloud.root, library.id, b.id, true))}
                        >
                          Add
                        </button>
                        <button className="modal-btn" disabled={busy} onClick={() => setConfirm(null)}>
                          Cancel
                        </button>
                      </span>
                    </li>
                  ) : (
                    <li className="space-person" key={b.id}>
                      <Avatar name={b.name} size={22} />
                      <span className="space-person-name">{b.name}</span>
                      <span className="cloud-person-tag">workspace agent</span>
                      <span className="space-person-gap" />
                      <button
                        className="modal-btn"
                        data-testid={`library-add-${b.id}`}
                        disabled={busy}
                        onClick={() => setConfirm(`add:${b.id}`)}
                      >
                        Add
                      </button>
                    </li>
                  ),
                )}
              </ul>
            </>
          )}

          <div className="cloud-section-label">You</div>
          {confirm === "leave" ? (
            <div className="cloud-inline-confirm" data-testid="library-leave-confirm">
              <span className="cloud-hint">
                It is removed from this {backend.device} and your other devices. The others keep theirs.
              </span>
              <button className="modal-btn is-danger-solid" data-testid="library-leave-yes" disabled={busy} onClick={() => void leave()}>
                Leave
              </button>
              <button className="modal-btn" disabled={busy} onClick={() => setConfirm(null)}>
                Cancel
              </button>
            </div>
          ) : (
            <div className="cloud-actions">
              <button
                className="modal-btn"
                data-testid="library-leave"
                disabled={busy}
                // Alone in it there is nothing to confirm: the domain's
                // sentence is the answer.
                onClick={() => (alone ? void leave() : setConfirm("leave"))}
              >
                Leave this library
              </button>
            </div>
          )}
          {error && (
            <div className="modal-error" data-testid="library-error">
              {error}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
