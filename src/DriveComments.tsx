// The comments on a Drive file, in the viewer's side panel on the Mac and in
// a browser (docs/drive.md, *Comments*): its threads oldest first, each
// a card with its replies, "on version 4" once the file has moved on, Reply
// and Resolve; the resolved ones counted above the list, which opens to show
// them with Reopen; and the composer fixed at the bottom, "Comment, or @ to
// mention".
//
// A thread is on the whole file. Whom a comment's `@` names mean is the
// comment's own `people` (a Drive file has no sidecar): what the `@` list
// picked is sent with the comment, and a comment read back draws its pills
// by what its writer meant. The list, its box and the pills are the
// documents' own (`useAtBox` and `Said`, src/CommentsRail.tsx), never a
// second copy of them.
//
// Read when the panel shows and after what was done here (rule 9): no timer.
// The file's row says how many threads are open (`threads`), which the
// viewer's switch carries; every change here tells it.
//
// The viewer has the window's keys, and leaves a box being typed in its own
// (DriveViewer.tsx). Esc in a box puts the box away, never the viewer.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import Avatar from "./Avatar";
import { backend, type Drive } from "./backend";
import { Said, autoGrow, formatWhen, useAtBox, type RailPeople } from "./CommentsRail";
import { useDismiss } from "./dismiss";
import { canOpen, foldName, type Person } from "./docPeople";
import { DriveRefused, type DriveComment, type DriveCommented, type DriveFile, type DrivePerson, type DriveThread } from "./drive";
import type { DriveNames } from "./drivePeople";
import { DriveQuestion } from "./DriveQuestions";
import { readersOf, useDriveStore } from "./driveStore";
import {
  ALL_RESOLVED,
  CANCEL,
  COMMENTS_READING,
  COMMENT_PLACEHOLDER,
  COMMENT_SEND,
  DELETE,
  DELETE_THREAD,
  DELETE_THREAD_BODY,
  DELETE_THREAD_TITLE,
  HIDE_RESOLVED,
  NO_COMMENTS,
  NO_COMMENTS_HINT,
  REOPEN,
  REPLY,
  REPLY_PLACEHOLDER,
  RESOLVE,
  SHOW_RESOLVED,
  THREAD_MENU,
  TRY_AGAIN,
  cantOpenFile,
  mentionsTold,
  notMention,
  onVersion,
  resolvedBy,
  resolvedCount,
  sendHint,
  showVersion,
} from "./driveWords";
import { Ic, sentence } from "./DriveViewerParts";
// The `@` list and the pills are the documents' own, and so is their look.
import "./styles/docLinks.css";
import "./styles/driveComments.css";

export type DriveCommentsProps = {
  root: string;
  file: DriveFile;
  meId: string | null;
  names: DriveNames;
  /** Counts the asks to write a comment on this file (the viewer's C), 0
   *  for none: the composer takes the caret each time it moves. */
  write?: number;
  /** Opened from a mention: the thread that mentions this person is
   *  brought into view. */
  mention?: boolean;
  /** Show the version a thread was begun on. */
  onViewVersion: (version: number) => void;
  /** The file's row as it is now: how many threads are open. */
  onChanged: (file: DriveFile) => void;
};

/** What the panel just said: whom a comment told, or what went wrong. */
type Note = { lines: string[]; tone: "plain" | "error" };
const NOTE_MS = 9000;
/** How long a mention's thread stays lit once it is in view. */
const LIT_MS = 2400;

const openOf = (threads: DriveThread[]): number => threads.filter((t) => !t.resolved).length;

export default function DriveComments(props: DriveCommentsProps) {
  const drive = backend.drive;
  if (!drive) return null;
  // A file's comments are its own: nothing of one stays for the next.
  return <Panel key={props.file.id} {...props} drive={drive} />;
}

function Panel({ root, file, meId, names, write, mention, onViewVersion, onChanged, drive }: DriveCommentsProps & { drive: Drive }) {
  const held = useDriveStore();
  const readers = useMemo(() => readersOf(held, file.space, meId), [held, file.space, meId]);
  const mac = drive.openInApp !== undefined;

  const [threads, setThreads] = useState<DriveThread[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [asking, setAsking] = useState<DriveThread | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [note, setNote] = useState<Note | null>(null);
  const [lit, setLit] = useState<string | null>(null);

  const fileRef = useRef(file);
  fileRef.current = file;
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  /** The threads as they are now, and the file's count with them. */
  const settle = useCallback((next: DriveThread[]) => {
    setThreads(next);
    const f = fileRef.current;
    const open = openOf(next);
    if ((f.threads ?? 0) !== open) onChangedRef.current({ ...f, threads: open || undefined });
  }, []);
  const threadsRef = useRef(threads);
  threadsRef.current = threads;

  const turn = useRef(0);
  const wantMention = useRef(mention === true);
  const read = useCallback(async () => {
    const mine = ++turn.current;
    try {
      const got = await drive.comments(root, file.space, file.id);
      if (mine !== turn.current || !live.current) return;
      setError(null);
      settle(got);
      if (wantMention.current) {
        wantMention.current = false;
        // The newest thread that says this person's name.
        const about = [...got].reverse().find((t) => t.comments.some((c) => c.by !== meId && c.people?.some((p) => p.id === meId)));
        if (about) {
          if (about.resolved) setShowResolved(true);
          setLit(about.id);
        }
      }
    } catch (e) {
      if (mine !== turn.current || !live.current) return;
      setError(sentence(e));
    }
  }, [drive, root, file.space, file.id, meId, settle]);
  useEffect(() => {
    void read();
  }, [read]);

  // The file's row was read again somewhere and counts otherwise: somebody
  // else wrote or resolved. What this panel did itself it told already.
  const counted = useRef(file.threads ?? 0);
  useEffect(() => {
    const now = file.threads ?? 0;
    if (counted.current === now) return;
    counted.current = now;
    if (threadsRef.current && openOf(threadsRef.current) !== now) void read();
  }, [file.threads, read]);

  useEffect(() => {
    if (!note) return;
    const timer = window.setTimeout(() => setNote(null), NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [note]);

  const failed = useCallback(
    (e: unknown) => {
      setNote({ lines: [sentence(e)], tone: "error" });
      // A thread that is gone: somebody removed it. Show what is there now.
      if (e instanceof DriveRefused && e.code === "gone") void read();
    },
    [read],
  );

  /* ---------- Writing ---------- */

  const listRef = useRef<HTMLDivElement>(null);
  const toEnd = useRef(false);
  useLayoutEffect(() => {
    if (!toEnd.current) return;
    toEnd.current = false;
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  });

  /** Write a comment: a new thread, or a reply. It throws when it is not
   *  written: the box keeps what was typed and says why. */
  const send = async (body: string, picked: DrivePerson[], thread: string | null): Promise<void> => {
    setNote(null);
    const answer: DriveCommented = await drive.comment(root, file.space, file.id, body, {
      ...(thread ? { thread } : {}),
      ...(picked.length > 0 ? { people: picked } : {}),
    });
    if (!live.current) return;
    const was = threadsRef.current;
    if (meId === null || was === null || (thread !== null && !was.some((t) => t.id === answer.thread))) {
      await read();
    } else {
      const people = picked.map((p) => ({ name: foldName(p.name), id: p.id }));
      const said: DriveComment = { id: answer.comment, by: meId, at: Date.now(), body, ...(people.length > 0 ? { people } : {}) };
      if (was.some((t) => t.comments.some((c) => c.id === said.id))) {
        // Said twice in a moment, written once: it is there already.
      } else if (thread !== null) {
        settle(was.map((t) => (t.id === answer.thread ? { ...t, comments: [...t.comments, said] } : t)));
      } else {
        toEnd.current = true;
        settle([...was, { id: answer.thread, version: answer.version, comments: [said] }]);
      }
    }
    if (thread !== null) setReplyTo(null);
    const lines = [
      ...(answer.newMentions?.length ? [mentionsTold(answer.newMentions)] : []),
      ...(answer.notMentions ?? []).map((n) => notMention(n.name, n.why)),
    ];
    if (lines.length > 0) setNote({ lines, tone: "plain" });
  };

  const during = async (thread: string, work: () => Promise<void>) => {
    setBusy((was) => new Set(was).add(thread));
    setNote(null);
    try {
      await work();
    } catch (e) {
      if (live.current) failed(e);
    } finally {
      if (live.current) {
        setBusy((was) => {
          const next = new Set(was);
          next.delete(thread);
          return next;
        });
      }
    }
  };

  const resolve = (thread: DriveThread, resolved: boolean) =>
    during(thread.id, async () => {
      const now = await drive.resolveThread(root, file.space, thread.id, resolved);
      if (!live.current) return;
      if (replyTo === thread.id) setReplyTo(null);
      settle((threadsRef.current ?? []).map((t) => (t.id === now.id ? now : t)));
    });

  const remove = (thread: DriveThread) =>
    during(thread.id, async () => {
      await drive.removeThread(root, file.space, thread.id);
      if (!live.current) return;
      settle((threadsRef.current ?? []).filter((t) => t.id !== thread.id));
    });

  /* ---------- The composer's caret ---------- */

  const composer = useRef<HTMLTextAreaElement>(null);
  const asked = useRef(0);
  useEffect(() => {
    if (!write || write === asked.current) return;
    asked.current = write;
    composer.current?.focus({ preventScroll: true });
  }, [write]);

  /* ---------- A mention's thread, brought into view ---------- */

  const cards = useRef(new Map<string, HTMLElement>());
  useEffect(() => {
    if (lit === null) return;
    cards.current.get(lit)?.scrollIntoView({ block: "center" });
    const timer = window.setTimeout(() => setLit(null), LIT_MS);
    return () => window.clearTimeout(timer);
  }, [lit]);

  /* ---------- Drawn ---------- */

  const people = useMemo(
    (): Pick<RailPeople, "list" | "readers"> => ({ list: names.mentioned, readers }),
    [names.mentioned, readers],
  );
  const open = threads?.filter((t) => !t.resolved) ?? [];
  const done = threads?.filter((t) => t.resolved) ?? [];

  const card = (thread: DriveThread) => (
    <ThreadCard
      key={thread.id}
      thread={thread}
      file={file}
      names={names}
      people={people}
      mac={mac}
      busy={busy.has(thread.id)}
      lit={lit === thread.id}
      replying={replyTo === thread.id}
      setRef={(el) => {
        if (el) cards.current.set(thread.id, el);
        else cards.current.delete(thread.id);
      }}
      onReply={() => setReplyTo(thread.id)}
      onCancelReply={() => setReplyTo(null)}
      onSend={(body, picked) => send(body, picked, thread.id)}
      onResolve={(resolved) => void resolve(thread, resolved)}
      onDelete={() => setAsking(thread)}
      onViewVersion={onViewVersion}
    />
  );

  return (
    <div className="dc" data-testid="drive-comments">
      <div className="dc-list" ref={listRef}>
        {threads === null && !error && (
          <div className="dc-empty" role="status">
            <span className="dv-ring is-turning" aria-hidden />
            {COMMENTS_READING}
          </div>
        )}
        {error && (
          <div className="dc-empty" role="alert" data-testid="dc-error">
            <p>{error}</p>
            <button type="button" className="dv-btn" onClick={() => void read()}>
              {TRY_AGAIN}
            </button>
          </div>
        )}
        {threads !== null && !error && done.length > 0 && (
          <button
            type="button"
            className="dc-resolved"
            aria-expanded={showResolved}
            data-testid="dc-resolved"
            onClick={() => setShowResolved((was) => !was)}
          >
            <CheckIcon />
            <span className="dc-resolved-count">{resolvedCount(done.length)}</span>
            <span className="dc-resolved-do">{showResolved ? HIDE_RESOLVED : SHOW_RESOLVED}</span>
          </button>
        )}
        {threads !== null && !error && showResolved && done.map(card)}
        {threads !== null && !error && showResolved && done.length > 0 && open.length > 0 && <div className="dc-rule" role="separator" />}
        {threads !== null && !error && open.map(card)}
        {threads !== null && !error && open.length === 0 && (
          <div className="dc-empty" data-testid="dc-none">
            <Ic name="comments" size={28} />
            <strong>{done.length > 0 ? ALL_RESOLVED : NO_COMMENTS}</strong>
            {done.length === 0 && <p>{NO_COMMENTS_HINT}</p>}
          </div>
        )}
      </div>

      {note && (
        <div className={`dc-note is-${note.tone}`} role={note.tone === "error" ? "alert" : "status"} data-testid="dc-note">
          {note.lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      )}

      <div className="dc-foot">
        <Composer
          inputRef={composer}
          people={people}
          mac={mac}
          placeholder={COMMENT_PLACEHOLDER}
          label={COMMENT_SEND}
          onSend={(body, picked) => send(body, picked, null)}
          onNote={setNote}
        />
      </div>

      {asking &&
        createPortal(
          <DriveQuestion
            title={DELETE_THREAD_TITLE}
            lines={[DELETE_THREAD_BODY]}
            testid="dc-delete"
            actions={[
              { label: CANCEL, kind: "ghost", run: () => setAsking(null) },
              {
                label: DELETE,
                kind: "danger",
                run: () => {
                  const thread = asking;
                  setAsking(null);
                  void remove(thread);
                },
              },
            ]}
          />,
          document.body,
        )}
    </div>
  );
}

/* ---------- One thread ---------- */

function ThreadCard({
  thread,
  file,
  names,
  people,
  mac,
  busy,
  lit,
  replying,
  setRef,
  onReply,
  onCancelReply,
  onSend,
  onResolve,
  onDelete,
  onViewVersion,
}: {
  thread: DriveThread;
  file: DriveFile;
  names: DriveNames;
  people: Pick<RailPeople, "list" | "readers">;
  mac: boolean;
  busy: boolean;
  lit: boolean;
  replying: boolean;
  setRef: (el: HTMLElement | null) => void;
  onReply: () => void;
  onCancelReply: () => void;
  onSend: (body: string, picked: DrivePerson[]) => Promise<void>;
  onResolve: (resolved: boolean) => void;
  onDelete: () => void;
  onViewVersion: (version: number) => void;
}) {
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useDismiss(() => setMenu(false), menuRef, menu);
  const replyRef = useRef<HTMLTextAreaElement>(null);
  const resolved = thread.resolved;
  const older = thread.version < file.version;

  return (
    <article
      ref={setRef}
      className={`dc-card${resolved ? " is-resolved" : ""}${lit ? " is-lit" : ""}${busy ? " is-busy" : ""}`}
      data-testid="dc-thread"
      data-thread={thread.id}
      aria-busy={busy}
    >
      <div className="dc-more" ref={menuRef}>
        <button
          type="button"
          className="dc-icon"
          aria-label={THREAD_MENU}
          title={THREAD_MENU}
          aria-haspopup="menu"
          aria-expanded={menu}
          onClick={() => setMenu((was) => !was)}
        >
          <DotsIcon />
        </button>
        {menu && (
          <div className="dc-menu" role="menu">
            <button
              type="button"
              role="menuitem"
              className="is-danger"
              onClick={() => {
                setMenu(false);
                onDelete();
              }}
            >
              {DELETE_THREAD}
            </button>
          </div>
        )}
      </div>
      {(resolved || older) && (
        <div className="dc-card-top">
          {resolved ? (
            <span className="dc-done" title={new Date(resolved.at).toLocaleString()}>
              <CheckIcon />
              {resolvedBy(names.name(resolved.by))}
              <span className="dc-when"> · {formatWhen(resolved.at)}</span>
            </span>
          ) : (
            <button type="button" className="dc-version" title={showVersion(thread.version)} onClick={() => onViewVersion(thread.version)}>
              {onVersion(thread.version)}
            </button>
          )}
        </div>
      )}

      {thread.comments.map((comment, i) => (
        <Entry key={comment.id} comment={comment} reply={i > 0} names={names} people={people} />
      ))}

      {replying && !resolved ? (
        <div className="dc-reply">
          <Composer
            inputRef={replyRef}
            people={people}
            mac={mac}
            placeholder={REPLY_PLACEHOLDER}
            label={REPLY}
            focused
            onSend={onSend}
            onCancel={onCancelReply}
          />
        </div>
      ) : (
        <div className="dc-acts">
          {resolved ? (
            <button type="button" className="dc-act" disabled={busy} onClick={() => onResolve(false)}>
              {REOPEN}
            </button>
          ) : (
            <>
              <button type="button" className="dc-act" disabled={busy} onClick={onReply}>
                <ReplyIcon />
                {REPLY}
              </button>
              <button type="button" className="dc-act" disabled={busy} onClick={() => onResolve(true)}>
                <CheckIcon />
                {RESOLVE}
              </button>
            </>
          )}
        </div>
      )}
    </article>
  );
}

/** One comment: who, when, and what they said, its mentions as pills by
 *  what its writer meant. */
function Entry({
  comment,
  reply,
  names,
  people,
}: {
  comment: DriveComment;
  reply: boolean;
  names: DriveNames;
  people: Pick<RailPeople, "list" | "readers">;
}) {
  const said = useMemo(
    (): RailPeople => ({
      list: people.list,
      readers: null,
      // The worker folds the name it keeps; folded again here, a name from
      // anywhere else is found the same.
      records: (comment.people ?? []).map((p) => ({ id: foldName(p.name), member: p.id })),
    }),
    [people.list, comment.people],
  );
  return (
    <div className={`dc-entry${reply ? " is-reply" : ""}`} data-testid="dc-comment">
      <Avatar name={names.plain(comment.by)} size={reply ? 18 : 22} />
      <div className="dc-entry-main">
        <div className="dc-entry-head">
          <span className="dc-by">{names.name(comment.by)}</span>
          <span className="dc-when" title={new Date(comment.at).toLocaleString()}>
            {formatWhen(comment.at)}
          </span>
        </div>
        <div className="dc-body">
          <Said body={comment.body} people={said} />
        </div>
      </div>
    </div>
  );
}

/* ---------- The box a comment is written in ---------- */

/** A comment's box: it grows as it is typed in, `@` opens the documents'
 *  list, ⌘Enter (Ctrl in a browser elsewhere) or its button sends. What
 *  was typed stays until it is written. */
function Composer({
  inputRef,
  people,
  mac,
  placeholder,
  label,
  focused = false,
  onSend,
  onCancel,
  onNote,
}: {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  people: Pick<RailPeople, "list" | "readers">;
  mac: boolean;
  placeholder: string;
  label: string;
  /** The caret starts here. */
  focused?: boolean;
  onSend: (body: string, picked: DrivePerson[]) => Promise<void>;
  /** Esc and Cancel put the box away (a reply's). */
  onCancel?: () => void;
  /** What a pick has to say goes to the panel's line (the composer's own
   *  says it under itself when there is none). */
  onNote?: (note: Note | null) => void;
}) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [said, setSaid] = useState<Note | null>(null);
  // Whom the list picked, by id: sent with the comment while its name is
  // still in what was typed.
  const picked = useRef(new Map<string, Person>());
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const say = (note: Note | null) => (onNote ? onNote(note) : setSaid(note));

  const rail = useMemo(
    (): RailPeople => ({
      list: people.list,
      readers: people.readers,
      records: [],
      onPick: (person) => {
        picked.current.set(person.id, person);
        if (!canOpen(person, people.readers)) say({ lines: [cantOpenFile(person.name)], tone: "plain" });
      },
    }),
    // `say` is this render's own, and says the same thing every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [people],
  );
  const at = useAtBox(rail, undefined, undefined, inputRef, setDraft);

  useEffect(() => {
    if (focused) inputRef.current?.focus({ preventScroll: true });
  }, [focused, inputRef]);

  const blank = draft.trim() === "";
  const send = async () => {
    if (blank || sending) return;
    const body = draft;
    const folded = foldName(body);
    const people = [...picked.current.values()]
      .filter((p) => folded.includes(`@${foldName(p.name)}`))
      .map((p) => ({ name: p.name, id: p.id }));
    setSending(true);
    setSaid(null);
    try {
      await onSend(body, people);
      if (!live.current) return;
      picked.current.clear();
      setDraft("");
      const el = inputRef.current;
      if (el) {
        el.value = "";
        autoGrow(el);
      }
    } catch (e) {
      if (live.current) setSaid({ lines: [sentence(e)], tone: "error" });
    } finally {
      if (live.current) setSending(false);
    }
  };

  return (
    <div className={`dc-composer${sending ? " is-sending" : ""}`}>
      <textarea
        ref={inputRef}
        className="dc-input"
        rows={1}
        value={draft}
        placeholder={placeholder}
        aria-label={placeholder}
        readOnly={sending}
        data-testid="dc-input"
        onChange={(e) => {
          at.changed(e.target, draft);
          setDraft(e.target.value);
          autoGrow(e.target);
          if (said?.tone === "error") setSaid(null);
        }}
        onBlur={at.close}
        onKeyDown={(e) => {
          if (at.key(e)) return;
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void send();
          } else if (e.key === "Escape") {
            // The box's, never the viewer's: a reply's box goes away, the
            // composer gives the keys back to the viewer.
            e.preventDefault();
            if (onCancel) onCancel();
            else {
              e.currentTarget.blur();
              e.currentTarget.closest<HTMLElement>(".dv")?.focus({ preventScroll: true });
            }
          }
        }}
      />
      <div className="dc-composer-foot">
        {onCancel && (
          <button type="button" className="dv-btn is-ghost" onClick={onCancel}>
            {CANCEL}
          </button>
        )}
        <button
          type="button"
          className="dv-btn is-primary"
          disabled={blank || sending}
          title={sendHint(label, mac)}
          data-testid="dc-send"
          onClick={() => void send()}
        >
          {label}
        </button>
      </div>
      {said && (
        <div className={`dc-note is-inline is-${said.tone}`} role={said.tone === "error" ? "alert" : "status"}>
          {said.lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------- Icons ---------- */

const icon = (d: string, size = 14) => (
  <svg className="dv-ic" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
    <path d={d} />
  </svg>
);
const CheckIcon = () => icon("M3.5 8.5l3 3 6-7");
const ReplyIcon = () => icon("M6.5 4L3 7.5 6.5 11 M3 7.5h6a4 4 0 014 4v.5");
const DotsIcon = () => (
  <svg className="dv-ic is-filled" width={14} height={14} viewBox="0 0 16 16" aria-hidden>
    <path d="M3.5 6.75a1.25 1.25 0 110 2.5 1.25 1.25 0 010-2.5z M8 6.75a1.25 1.25 0 110 2.5 1.25 1.25 0 010-2.5z M12.5 6.75a1.25 1.25 0 110 2.5 1.25 1.25 0 010-2.5z" />
  </svg>
);
