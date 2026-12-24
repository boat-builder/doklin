import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefCallback,
  type RefObject,
} from "react";
import Avatar from "./Avatar";
import { useDismiss } from "./dismiss";
import { atEnded, atHolds, atNone, atOpens, atRows, type AtRow, type AtSource } from "./atList";
import { AtListView } from "./atListView";
import { wordsParts, type LinkPart } from "./commentWords";
import type { CloudAgentTag } from "./cloud";
import type { CommentEntry } from "./criticMark";
import { agentsIn, byAgent, tagLines, tagTime, type Reach, type TagLine } from "./docAgents";
import { todayHere } from "./docDates";
import { wordsLink, type DocumentIndex, type ShareNamed, type WorkspaceDocument } from "./docLinks";
import type { Person } from "./docPeople";
import type { LinkRecord, PersonRecord } from "./metaFile";

// Mentions in comments (src/docPeople.ts). A comment's body keeps
// `@Maya Chen` as its words; whom it means is one of the document's person
// records. A body shows each mention as a pill with the person's name now,
// and a box being typed in opens the `@` list the note's text does
// (src/atList.ts): a date, then those who can open the document, a line,
// then everyone else, then documents.
export type RailPeople = {
  /** The workspace's people: never an agent. */
  list: Person[];
  /** Who can open the document, by member id; null when everyone can. */
  readers: ReadonlySet<string> | null;
  /** The document's person records, which its comments' mentions go by. */
  records: PersonRecord[];
  /** Somebody was picked in a box: the mention is theirs from now on, and
   *  the author is told when they cannot open the document. Absent where
   *  the comments are only read. */
  onPick?: (person: Person) => void;
  /** A box opened its list: the people may have changed. */
  asked?: () => void;
};

// Agents in comments (src/docAgents.ts). The box offers the reader's own
// that can be called, and a comment of theirs that tags one shows it as a
// pill, with a line under it only they see: what became of the call. An
// entry an agent wrote says so.
export type RailAgents = {
  /** Every agent of the workspace. */
  all: Person[];
  /** The reader's own that a tag here calls: none where comments are only
   *  read. */
  own: Person[];
  /** What became of the reader's tags on this document. */
  tags: CloudAgentTag[];
  /** Whether what is written here reaches the domain. */
  reach: Reach;
  /** A comment here tags one of them, and `tags` says nothing of it. */
  asked: () => void;
  /** Try a tag again, now. */
  onAgain: (thread: string, comment: number, agent: string) => void;
  /** Show an agent's webhook, to put its key right. */
  onKey: (agent: string) => void;
};

// Links to documents in comments (`linksInWords`, src/docLinks.ts). A
// comment's body keeps `[launch-plan](../GTM/launch-plan.md)` as its words,
// the way a note writes a link; which file it means is one of the
// document's link records. A body shows each link by its words, a named
// one's its document's name now, and a click follows it. Absent where the
// document has no place in a workspace: a link there would start nowhere.
export type RailLinks = {
  /** The document the comments are on, workspace-relative: what a link's
   *  destination starts from. */
  from: string;
  /** Its section; null for Library. */
  section: string | null;
  /** The document's link records, which its comments' links go by. */
  records: LinkRecord[];
  /** The workspace's documents; null until they are known. */
  docs: DocumentIndex | null;
  /** What changed lately, latest first: the order the list offers by. */
  recent: string[];
  /** The workspace's name and what is shared, for what a document's row
   *  says of who can open it. */
  workspace: string;
  shares?: ReadonlyMap<string, ShareNamed>;
  /** A link was clicked: with ⌘ or Ctrl (`newTab`), or without. What shows
   *  the rail says where its links go, as it does for the note's own. */
  onOpen?: (link: LinkPart, newTab: boolean) => void;
  /** A document was picked in a box: the link is to that file from now on,
   *  and the author is told when not everyone who reads the comment can
   *  open it. Absent where the comments are only read. */
  onPick?: (doc: WorkspaceDocument) => void;
};

// One thread as the rail renders it. `anchorTop` is the anchor's vertical
// offset in the host's coordinate space — the scroll container's content
// space for the markdown editor, the page's for the html view; either way
// the cards move with the document. `orphaned` marks a thread whose anchor
// no longer exists in the document (an html rendition regenerated out from
// under its comments); the card stays, labeled, instead of vanishing.
//
// `on` and `note` are the html view's: there a thread's place is not always
// marked in the text (a thread on a part has no words to tint), so its card
// says what it is on — the quoted words, or the kind of part and what it is
// called — and `note` says when that is no longer quite what was commented
// on.
export type RailThread = {
  id: string;
  comments: CommentEntry[];
  anchorTop: number;
  orphaned?: boolean;
  on?: { quote: string } | { kind: string; title: string };
  note?: string;
};

// Which entry is being edited: the thread + its index (0 = the opener).
export type EditTarget = { id: string; index: number } | null;

type Props = {
  threads: RailThread[];
  activeId: string | null;
  editing: EditTarget;
  // Who is looking at the rail — the same identity new entries are stamped
  // with (the Mac's device name).
  // Only entries whose author matches get an Edit affordance, so nobody
  // rewords someone else's comment by clicking on it in a rail other synced
  // Macs share. Display-name matching, not security — the document format has no identity stronger
  // than a name, and that's fine here.
  selfAuthor: string;
  // The thread whose place is under the pointer (its card lights with it),
  // and the card the pointer is over (so its place can light). The html
  // view's; a note's threads light in the text itself.
  hoverId?: string | null;
  onHover?: (id: string | null) => void;
  // Where what the cards sit beside ends, when nothing can scroll past it
  // (an html page's height): a card is kept above it, or its foot could
  // never be reached. A note's rail has none: it grows its own scroller.
  floor?: number;
  // The cards stand beside what they are on, not down the pane's edge (a
  // sheet's selected cell, sheetTools.ts): how far from the left of the
  // host's space the rail starts, and the floor the open card is kept
  // above (how far down the pane shows).
  beside?: { left: number; floor: number };
  // The cards lie over the document, which has no room beside it for them
  // (commentsRoom.ts): each thread is a marker in a lane at the pane's edge,
  // and only the open thread shows its card, over the text under its
  // marker. That card is a layer: its close button, Esc and a press outside
  // the markers and the card put it away (`onClose`), what is being written
  // in it kept as a press elsewhere keeps it. A press in `own` is the
  // document's, which opens and closes cards from its words itself (the
  // note's text, the page's frame). Absent, the cards stand down a column
  // beside the document.
  over?: { onClose: () => void; own: RefObject<HTMLElement | null> };
  // Whom the comments can mention; omit where nobody can be (a folder that
  // doesn't sync).
  people?: RailPeople;
  // The documents they can link; omit where the document is in no workspace.
  links?: RailLinks;
  // The agents they can tag; omit where a tag calls nobody.
  agents?: RailAgents;
  onActivate: (id: string) => void;
  onStartEdit: (id: string, index: number) => void;
  onCommitEdit: (id: string, index: number, body: string) => void;
  onCancelEdit: (id: string, index: number) => void;
  onReply: (id: string, body: string) => void;
  onDeleteThread: (id: string) => void;
  onDeleteReply: (id: string, index: number) => void;
};

const CARD_GAP = 12;
const TOP_MIN = 8;
const EST_HEIGHT = 76;
/** A thread's marker in the lane (`over`), square, and the room kept
 *  between two markers and between a marker and its card. */
const MARKER = 20;
const MARKER_GAP = 4;
const UNDER_MARKER = 6;

// Place cards without overlap. With no selection, cards flow top-down from
// their anchors. With a selection, the active card pins exactly to its
// anchor; cards below flow down from it and cards above stack tightly
// upward — the Google-Docs feel, with real measured heights.
//
// With a `floor`, cards that would run past it are pushed up from it the
// same way, and the active card is kept whole above it: cards below the
// active one may still run past, since it is the one being read.
function layoutCards(
  threads: RailThread[],
  heights: Map<string, number>,
  activeId: string | null,
  floor: number | null,
): Map<string, number> {
  const tops = new Map<string, number>();
  const h = (t: RailThread) => heights.get(t.id) ?? EST_HEIGHT;
  const ai = activeId ? threads.findIndex((t) => t.id === activeId) : -1;
  if (ai === -1) {
    let cursor = TOP_MIN;
    for (const t of threads) {
      const top = Math.max(t.anchorTop, cursor);
      tops.set(t.id, top);
      cursor = top + h(t) + CARD_GAP;
    }
    if (floor !== null) {
      let ceiling = floor - TOP_MIN;
      for (let i = threads.length - 1; i >= 0; i -= 1) {
        const at = tops.get(threads[i].id) ?? threads[i].anchorTop;
        if (at + h(threads[i]) <= ceiling) break;
        const top = Math.max(TOP_MIN, ceiling - h(threads[i]));
        tops.set(threads[i].id, top);
        ceiling = top - CARD_GAP;
      }
    }
    return tops;
  }
  const active = threads[ai];
  const lowest = floor === null ? Infinity : floor - TOP_MIN - h(active);
  const activeTop = Math.max(TOP_MIN, Math.min(active.anchorTop, lowest));
  tops.set(active.id, activeTop);
  let cursor = activeTop + h(active) + CARD_GAP;
  for (let i = ai + 1; i < threads.length; i += 1) {
    const top = Math.max(threads[i].anchorTop, cursor);
    tops.set(threads[i].id, top);
    cursor = top + h(threads[i]) + CARD_GAP;
  }
  let ceiling = activeTop - CARD_GAP;
  for (let i = ai - 1; i >= 0; i -= 1) {
    // Cards above the active one may be pushed up, never down past it. In a
    // pathological cram they clamp at the top; the active card wins z-order.
    const top = Math.max(TOP_MIN, Math.min(threads[i].anchorTop, ceiling - h(threads[i])));
    tops.set(threads[i].id, top);
    ceiling = top - CARD_GAP;
  }
  return tops;
}

// Place the markers of `over` without overlap: each level with its thread's
// place, flowing down from the one above where two are on one line.
function layoutMarkers(threads: RailThread[]): Map<string, number> {
  const tops = new Map<string, number>();
  let cursor = TOP_MIN;
  for (const t of threads) {
    const top = Math.max(t.anchorTop, cursor);
    tops.set(t.id, top);
    cursor = top + MARKER + MARKER_GAP;
  }
  return tops;
}

// What a marker says of its thread, to the pointer and to a screen reader.
function markerLabel(thread: RailThread): string {
  const by = thread.comments[0]?.author || "Unknown";
  const replies = thread.comments.length - 1;
  return replies > 0 ? `Comment by ${by}, ${replies === 1 ? "1 reply" : `${replies} replies`}` : `Comment by ${by}`;
}

// The rail of comment cards: down a column beside the document (the editor
// reserves the gutter via the `.has-comments` class), beside a sheet's cell
// (`beside`), or over the document from markers at its edge (`over`). Cards
// are absolutely positioned. An inactive card shows the opening comment
// (plus a reply count); selecting it expands the full thread with a reply
// composer.
export default function CommentsRail({
  threads,
  activeId,
  editing,
  selfAuthor,
  hoverId = null,
  onHover,
  floor: ownFloor,
  beside,
  over,
  people,
  links,
  agents,
  onActivate,
  onStartEdit,
  onCommitEdit,
  onCancelEdit,
  onReply,
  onDeleteThread,
  onDeleteReply,
}: Props) {
  // The reader's comments that tag an agent and have no line yet: what
  // became of each is asked for once, when one shows.
  const unsaid = useMemo(() => {
    if (!agents || agents.own.length === 0 || selfAuthor.trim() === "") return "";
    const { own, tags } = agents;
    return threads
      .flatMap((t) =>
        t.comments
          .filter((c) => c.author === selfAuthor && agentsIn(c.body, people?.records ?? [], people?.list ?? [], own).some((id) => !tags.some((tag) => tag.agent === id && tag.thread === t.id && tag.comment === tagTime(c.at))))
          .map((c) => `${t.id} ${tagTime(c.at)}`),
      )
      .join("\n");
  }, [threads, agents, people, selfAuthor]);
  const asked = agents?.asked;
  useEffect(() => {
    if (unsaid !== "") asked?.();
  }, [unsaid, asked]);

  // Real card heights: the stacking layout needs them, and they change as
  // threads grow or cards expand. Read after every render, before the
  // browser paints, so a card that opened in that render is stacked by the
  // height it has now; and by a shared ResizeObserver, for a change no render
  // of the rail brings (a reply box growing as it is typed in).
  const heightsRef = useRef<Map<string, number>>(new Map());
  const nodesRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const [measureTick, setMeasureTick] = useState(0);
  const measure = useCallback(() => {
    let changed = false;
    for (const [id, node] of nodesRef.current) {
      const height = node.offsetHeight;
      if (Math.abs((heightsRef.current.get(id) ?? 0) - height) > 0.5) {
        heightsRef.current.set(id, height);
        changed = true;
      }
    }
    if (changed) setMeasureTick((t) => t + 1);
  }, []);
  const observerRef = useRef<ResizeObserver | null>(null);
  if (!observerRef.current && typeof ResizeObserver !== "undefined") {
    observerRef.current = new ResizeObserver(measure);
  }
  useEffect(() => () => observerRef.current?.disconnect(), []);
  useLayoutEffect(measure);

  // One ref per thread, the same function every render: a card is watched
  // from the moment it is on the page until the moment it leaves, and only
  // then. A card that left and were still watched would be told it shrank
  // to nothing; when that happens while the page answers its observers (the
  // cards going over the text as the pane narrows), it is a change the page
  // cannot deliver that round, and WebKit and Chromium report a loop.
  const refsRef = useRef<Map<string, RefCallback<HTMLDivElement>>>(new Map());
  const cardRef = useCallback((id: string) => {
    let ref = refsRef.current.get(id);
    if (!ref) {
      ref = (node) => {
        if (node) {
          nodesRef.current.set(id, node);
          observerRef.current?.observe(node);
        }
        return () => {
          if (!node) return;
          observerRef.current?.unobserve(node);
          if (nodesRef.current.get(id) === node) nodesRef.current.delete(id);
        };
      };
      refsRef.current.set(id, ref);
    }
    return ref;
  }, []);
  // The refs of threads that are gone go with them.
  useEffect(() => {
    const ids = new Set(threads.map((t) => t.id));
    for (const id of refsRef.current.keys()) if (!ids.has(id)) refsRef.current.delete(id);
  }, [threads]);

  const floor = beside?.floor ?? ownFloor;
  const tops = useMemo(
    () => layoutCards(threads, heightsRef.current, activeId, floor ?? null),
    // measureTick invalidates when observed card heights change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [threads, activeId, floor, measureTick],
  );

  // Over the document: the markers, and the open thread's card under its
  // own. Put away, what is being written in the card is let go as a press
  // elsewhere lets it go (its box's blur keeps it, or drops a draft never
  // written), before the card goes.
  const railRef = useRef<HTMLDivElement | null>(null);
  const isOver = over !== undefined;
  const markerTops = useMemo(() => (isOver ? layoutMarkers(threads) : null), [isOver, threads]);
  const open = over && activeId !== null ? (threads.find((t) => t.id === activeId) ?? null) : null;
  const close = () => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && railRef.current?.contains(focused)) focused.blur();
    over?.onClose();
  };
  useDismiss(close, railRef, open !== null, over?.own ?? null);

  if (threads.length === 0) return null;
  if (markerTops) {
    let openTop = 0;
    if (open) {
      const under = (markerTops.get(open.id) ?? open.anchorTop) + MARKER + UNDER_MARKER;
      const height = heightsRef.current.get(open.id) ?? EST_HEIGHT;
      openTop = floor === undefined ? under : Math.max(TOP_MIN, Math.min(under, floor - TOP_MIN - height));
    }
    return (
      <div ref={railRef} className="comments-rail is-over" aria-label="Comments">
        {threads.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`comment-marker ${t.id === activeId ? "is-active" : ""} ${t.id === hoverId ? "is-lit" : ""}`}
            style={{ top: `${markerTops.get(t.id) ?? t.anchorTop}px` }}
            title={markerLabel(t)}
            aria-label={markerLabel(t)}
            aria-expanded={t.id === activeId}
            // The focus stays where it is: in the text, or in a card.
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={onHover && (() => onHover(t.id))}
            onMouseLeave={onHover && (() => onHover(null))}
            onClick={() => (t.id === activeId ? close() : onActivate(t.id))}
          >
            <BubbleIcon size={11} />
          </button>
        ))}
        {open && (
          <ThreadCard
            key={open.id}
            setRef={cardRef(open.id)}
            thread={open}
            top={openTop}
            active
            lit={false}
            editing={editing && editing.id === open.id ? editing.index : null}
            selfAuthor={selfAuthor}
            people={people} links={links} agents={agents}
            onClose={close}
            onActivate={onActivate}
            onStartEdit={onStartEdit}
            onCommitEdit={onCommitEdit}
            onCancelEdit={onCancelEdit}
            onReply={onReply}
            onDeleteThread={onDeleteThread}
            onDeleteReply={onDeleteReply}
          />
        )}
      </div>
    );
  }
  return (
    <div className={beside ? "comments-rail is-beside" : "comments-rail"} style={beside && { left: `${beside.left}px` }} aria-label="Comments">
      {threads.map((t) => (
        <ThreadCard
          key={t.id}
          setRef={cardRef(t.id)}
          thread={t}
          top={tops.get(t.id) ?? t.anchorTop}
          active={t.id === activeId}
          lit={t.id === hoverId}
          editing={editing && editing.id === t.id ? editing.index : null}
          selfAuthor={selfAuthor}
          people={people} links={links} agents={agents}
          onHover={onHover}
          onActivate={onActivate}
          onStartEdit={onStartEdit}
          onCommitEdit={onCommitEdit}
          onCancelEdit={onCancelEdit}
          onReply={onReply}
          onDeleteThread={onDeleteThread}
          onDeleteReply={onDeleteReply}
        />
      ))}
    </div>
  );
}

function ThreadCard({
  setRef,
  thread,
  top,
  active,
  lit,
  editing,
  selfAuthor,
  people,
  links,
  agents,
  onHover,
  onClose,
  onActivate,
  onStartEdit,
  onCommitEdit,
  onCancelEdit,
  onReply,
  onDeleteThread,
  onDeleteReply,
}: {
  setRef: RefCallback<HTMLDivElement>;
  thread: RailThread;
  top: number;
  active: boolean;
  lit: boolean; // its place is under the pointer
  editing: number | null; // index of the entry being edited, if in this card
  selfAuthor: string;
  people?: RailPeople;
  links?: RailLinks;
  agents?: RailAgents;
  onHover?: (id: string | null) => void;
  // The card lies over the document (`over`): its close button puts it away.
  onClose?: () => void;
  onActivate: (id: string) => void;
  onStartEdit: (id: string, index: number) => void;
  onCommitEdit: (id: string, index: number, body: string) => void;
  onCancelEdit: (id: string, index: number) => void;
  onReply: (id: string, body: string) => void;
  onDeleteThread: (id: string) => void;
  onDeleteReply: (id: string, index: number) => void;
}) {
  const { id, comments } = thread;
  const opener = comments[0];
  const replies = comments.slice(1);
  const mine = (entry: CommentEntry) =>
    selfAuthor.trim() !== "" && entry.author === selfAuthor;
  const lines = (index: number): TagLine[] =>
    agents && mine(comments[index]) ? tagLines(id, comments, index, agents.tags, agents.own, agents.reach) : [];

  // Clicking a card means "I want to respond": once the card is active the
  // caret goes to the reply composer. For an activating click the composer
  // doesn't exist yet — the flag hands the focus to the render that mounts
  // it (consumed-or-dropped there, so it can't fire later out of context).
  const replyInputRef = useRef<HTMLTextAreaElement | null>(null);
  const wantReplyFocusRef = useRef(false);
  useEffect(() => {
    if (!wantReplyFocusRef.current) return;
    wantReplyFocusRef.current = false;
    if (active && editing == null) replyInputRef.current?.focus({ preventScroll: true });
  });

  return (
    <div
      ref={setRef}
      className={`comment-card ${active ? "is-active" : ""} ${lit ? "is-lit" : ""} ${onClose ? "is-over" : ""}`}
      style={{ top: `${top}px` }}
      onMouseEnter={onHover && (() => onHover(id))}
      onMouseLeave={onHover && (() => onHover(null))}
      onMouseDown={(e) => {
        // Activate without stealing focus from a textarea inside the card
        // (or an editing textarea elsewhere).
        const t = e.target as HTMLElement;
        if (t.tagName !== "TEXTAREA") e.preventDefault();
        if (!active) {
          onActivate(id);
          wantReplyFocusRef.current = true;
        } else if (editing == null && t.tagName !== "TEXTAREA") {
          replyInputRef.current?.focus({ preventScroll: true });
        }
      }}
    >
      {onClose && (
        <button
          type="button"
          className="comment-card-close"
          title="Close"
          aria-label="Close"
          // Not a press on the card, which would put the caret in its reply box.
          onMouseDown={(e) => {
            e.stopPropagation();
            e.preventDefault();
          }}
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      )}
      {thread.orphaned && (
        <div className="comment-orphan-note">Commented spot no longer in the document</div>
      )}
      {thread.on &&
        ("quote" in thread.on ? (
          <blockquote className="comment-on-quote">{thread.on.quote}</blockquote>
        ) : (
          <div className="comment-on-part">
            {thread.on.kind}
            {thread.on.title && <span className="comment-on-title"> · {thread.on.title}</span>}
          </div>
        ))}
      {thread.note && <div className="comment-on-note">{thread.note}</div>}
      <EntryRow
        entry={opener}
        editing={editing === 0}
        canEdit={mine(opener)}
        people={people} links={links} agents={agents}
        tagged={lines(0)}
        onAgain={(agent) => agents?.onAgain(id, opener.at, agent)}
        placeholder="Comment…"
        onStartEdit={() => onStartEdit(id, 0)}
        onCommit={(body) => onCommitEdit(id, 0, body)}
        onCancel={() => onCancelEdit(id, 0)}
        onDelete={() => onDeleteThread(id)}
        deleteTitle="Delete comment"
      />
      {active
        ? replies.map((r, i) => (
            <EntryRow
              key={`${i}-${r.at}`}
              entry={r}
              isReply
              editing={editing === i + 1}
              canEdit={mine(r)}
              people={people} links={links} agents={agents}
              tagged={lines(i + 1)}
              onAgain={(agent) => agents?.onAgain(id, r.at, agent)}
              placeholder="Reply…"
              onStartEdit={() => onStartEdit(id, i + 1)}
              onCommit={(body) => onCommitEdit(id, i + 1, body)}
              onCancel={() => onCancelEdit(id, i + 1)}
              onDelete={() => onDeleteReply(id, i + 1)}
              deleteTitle="Delete reply"
            />
          ))
        : replies.length > 0 && (
            <div className="comment-replies-hint">
              {replies.length === 1 ? "1 reply" : `${replies.length} replies`}
            </div>
          )}
      {active && editing == null && (
        <ReplyComposer inputRef={replyInputRef} people={people} links={links} agents={agents} onSubmit={(body) => onReply(id, body)} />
      )}
    </div>
  );
}

function EntryRow({
  entry,
  isReply = false,
  editing,
  canEdit,
  people,
  links,
  agents,
  tagged,
  onAgain,
  placeholder,
  onStartEdit,
  onCommit,
  onCancel,
  onDelete,
  deleteTitle,
}: {
  entry: CommentEntry;
  isReply?: boolean;
  editing: boolean;
  // The reader wrote it.
  canEdit: boolean;
  people?: RailPeople;
  links?: RailLinks;
  agents?: RailAgents;
  // What became of the agents it tags.
  tagged: TagLine[];
  onAgain: (agent: string) => void;
  placeholder: string;
  onStartEdit: () => void;
  onCommit: (body: string) => void;
  onCancel: () => void;
  onDelete: () => void;
  deleteTitle: string;
}) {
  const agent = agents !== undefined && byAgent(entry.author, agents.all, people?.list ?? []);
  return (
    <div className={`comment-entry ${isReply ? "is-reply" : ""}`}>
      <div className="comment-entry-head">
        <Avatar name={entry.author} agent={agent} />
        <span className="comment-entry-author">{entry.author || "Unknown"}</span>
        {agent && <span className="comment-entry-agent">Agent</span>}
        <span className="comment-entry-when">{formatWhen(entry.at)}</span>
        <div className="comment-entry-actions">
          {canEdit && !editing && (
            <button
              className="comment-entry-edit"
              title="Edit"
              aria-label="Edit"
              onMouseDown={(e) => {
                e.stopPropagation();
                e.preventDefault();
                onStartEdit();
              }}
            >
              <PencilIcon />
            </button>
          )}
          <button
            className="comment-entry-delete"
            title={deleteTitle}
            aria-label={deleteTitle}
            onMouseDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
              onDelete();
            }}
          >
            <TrashIcon />
          </button>
        </div>
      </div>
      {editing ? (
        <EntryEditor
          initial={entry.body}
          placeholder={placeholder}
          people={people} links={links} agents={agents}
          onCommit={onCommit}
          onCancel={onCancel}
        />
      ) : (
        // Deliberately inert: the body is what someone SAID — clicking it
        // activates the thread (bubbles to the card) rather than opening it
        // for rewriting. Editing your own words is the pencil above.
        <div className="comment-entry-body">
          {entry.body ? (
            <Said body={entry.body} people={people} links={links} agents={canEdit ? agents?.own : undefined} />
          ) : (
            <span className="comment-entry-empty">Empty comment</span>
          )}
        </div>
      )}
      {!editing && tagged.map((line) => <TaggedLine key={line.agent} line={line} onAct={() => (line.act?.does === "key" ? agents?.onKey(line.agent) : onAgain(line.agent))} />)}
    </div>
  );
}

function TaggedLine({ line, onAct }: { line: TagLine; onAct: () => void }) {
  return (
    <div className={`comment-tag-line is-${line.icon}`} role="status" data-testid="comment-tag-line">
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d={TAG_ICONS[line.icon]} />
      </svg>
      <div>
        {line.text}{" "}
        {line.act && (
          <button
            type="button"
            className="cloud-link"
            data-testid="comment-tag-act"
            // Not a press on the card, which would put the caret in its reply box.
            onMouseDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
            }}
            onClick={(e) => {
              e.stopPropagation();
              onAct();
            }}
          >
            {line.act.label}
          </button>
        )}
      </div>
    </div>
  );
}

const TAG_ICONS: Record<TagLine["icon"], string> = {
  sent: "M3.2 8.4l3 3 6.6-6.8",
  wait: "M8 4.8V8l2.2 1.4M8 2.2a5.8 5.8 0 1 0 0 11.6 5.8 5.8 0 0 0 0-11.6z",
  warn: "M8 5v3.6M8 11h.01M8 2.2a5.8 5.8 0 1 0 0 11.6 5.8 5.8 0 0 0 0-11.6z",
};

// What a comment says (src/commentWords.ts): each mention of a person as a
// pill with their name now (a removed person's greyed), each link to a
// document by its words, followed on a click (greyed when its file can't
// be opened here), and, in what the reader wrote, each of `agents` it tags.
// The Drive's comments are said by it too (src/DriveComments.tsx), and their
// boxes open the list below.
export function Said({ body, people, links, agents }: { body: string; people?: RailPeople; links?: RailLinks; agents?: Person[] }) {
  if (!people && !links) return <>{body}</>;
  return (
    <>
      {wordsParts(body, people ? { records: people.records, list: people.list, agents } : null, links ?? null).map((part, i) =>
        "text" in part ? (
          part.text
        ) : "link" in part ? (
          <a
            key={i}
            className={part.closed ? "comment-link doc-link-closed" : "comment-link"}
            href={part.link}
            // A link is followed, never the card activated or the page left.
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              links?.onOpen?.(part, e.metaKey || e.ctrlKey);
            }}
          >
            {part.words}
          </a>
        ) : "agent" in part ? (
          <span key={i} className="person-pill" data-agent={part.agent}>
            <span className="bot-mark" />@{part.name}
          </span>
        ) : (
          <span key={i} className={part.gone ? "person-pill is-gone" : "person-pill"} data-person={part.person}>
            @{part.name}
          </span>
        ),
      )}
    </>
  );
}

/* ---------- The `@` list in a box ---------- */

type BoxOpen = { at: number; query: string; index: number };

// The list a box opens on an `@`: the note's own (src/atList.ts,
// src/atListView.ts), under the box. ↑ ↓ choose, Enter or Tab picks, a
// click picks; Esc, or a space when nothing matches, leaves the text as
// typed. Picking somebody writes `@` and their name, and a space; a date
// is written as words in place of the `@`, as the note writes it; a
// document as a link to it (`wordsLink`), which is its words until the
// comment is posted.
export function useAtBox(
  people: RailPeople | undefined,
  links: RailLinks | undefined,
  agents: RailAgents | undefined,
  ref: RefObject<HTMLTextAreaElement | null>,
  setDraft: (text: string) => void,
): { changed: (el: HTMLTextAreaElement, before: string) => void; key: (e: KeyboardEvent<HTMLTextAreaElement>) => boolean; close: () => void } {
  const [open, setOpen] = useState<BoxOpen | null>(null);
  // Nothing is offered that a pick could not file: comments only read.
  const source = useMemo(
    (): AtSource => ({
      people: people?.onPick ? people.list : null,
      readers: people?.readers ?? null,
      agents: agents?.own,
      ...(links?.onPick ? { docs: { index: links.docs, from: links.from, recent: links.recent } } : {}),
    }),
    [people, links, agents],
  );
  const found = open ? atRows(open.query, source, todayHere()) : [];
  const none = open ? atNone(open.query, source) : null;
  const selected = open ? Math.min(open.index, Math.max(0, found.length - 1)) : 0;

  const changed = (el: HTMLTextAreaElement, before: string) => {
    const text = el.value;
    const caret = el.selectionStart;
    if (!open) {
      const at = caret - 1;
      if (text.length === before.length + 1 && text[at] === "@" && atOpens(text, at)) {
        setOpen({ at, query: "", index: 0 });
        people?.asked?.();
      }
      return;
    }
    const query = text.slice(open.at + 1, caret);
    const still = caret > open.at && text[open.at] === "@" && atHolds(query);
    setOpen(still && !atEnded(query, atRows(query, source, todayHere())) ? { at: open.at, query, index: query === open.query ? open.index : 0 } : null);
  };

  const pick = (row: AtRow) => {
    const el = ref.current;
    if (!el || !open || (row.kind === "doc" && !links)) return;
    const said = row.kind === "date" ? `${row.offer.words} ` : row.kind === "person" ? `@${row.person.name} ` : row.kind === "agent" ? `@${row.agent.name} ` : `${wordsLink(links!.from, row.doc)} `;
    const text = el.value.slice(0, open.at) + said + el.value.slice(el.selectionStart);
    const caret = open.at + said.length;
    setOpen(null);
    // The box's text first, and the caret after what was written, before
    // anything more is typed; then the draft, which is the same text and
    // moves nothing.
    el.value = text;
    el.setSelectionRange(caret, caret);
    autoGrow(el);
    setDraft(text);
    if (row.kind === "person") people?.onPick?.(row.person);
    else if (row.kind === "doc") links?.onPick?.(row.doc);
  };

  const key = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!open) return false;
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(null);
      return true;
    }
    if (found.length === 0) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : found.length - 1;
      setOpen({ ...open, index: (selected + step) % found.length });
      return true;
    }
    if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      pick(found[selected]);
      return true;
    }
    return false;
  };

  // The list on screen is drawn from what this render found; what it hears
  // (a click, the pointer moving) is answered by the render then current.
  const view = useRef<AtListView | null>(null);
  const heard = useRef({ pick, point: (_index: number) => {} });
  useEffect(() => {
    heard.current = { pick, point: (index) => setOpen((now) => (now && now.index !== index ? { ...now, index } : now)) };
    const shown = open !== null && (found.length > 0 || none !== null);
    if (!shown) {
      view.current?.destroy();
      view.current = null;
      return;
    }
    view.current ??= new AtListView({
      forComment: true,
      anchor: () => ref.current?.getBoundingClientRect() ?? null,
      pick: (row) => heard.current.pick(row),
      point: (index) => heard.current.point(index),
    });
    view.current.show(found, selected, none, links ? { section: links.section, workspace: links.workspace, shares: links.shares } : null);
  });
  useEffect(
    () => () => {
      view.current?.destroy();
      view.current = null;
    },
    [],
  );

  return { changed, key, close: () => setOpen(null) };
}

// The textarea for writing/editing an entry. Grows with its content; Enter
// commits, Esc cancels, clicking away commits.
function EntryEditor({
  initial,
  placeholder,
  people,
  links,
  agents,
  onCommit,
  onCancel,
}: {
  initial: string;
  placeholder: string;
  people?: RailPeople;
  links?: RailLinks;
  agents?: RailAgents;
  onCommit: (body: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  // Esc must cancel, not also commit through the blur it causes.
  const cancelledRef = useRef(false);
  const at = useAtBox(people, links, agents, ref, setDraft);

  useEffect(() => {
    const el = ref.current;
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
      autoGrow(el);
    }
  }, []);

  return (
    <textarea
      ref={ref}
      className="comment-input"
      rows={1}
      value={draft}
      placeholder={placeholder}
      onChange={(e) => {
        at.changed(e.target, draft);
        setDraft(e.target.value);
        autoGrow(e.target);
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onBlur={() => {
        at.close();
        if (!cancelledRef.current) onCommit(draft);
      }}
      onKeyDown={(e) => {
        if (at.key(e)) return;
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          onCommit(draft);
        } else if (e.key === "Escape") {
          e.preventDefault();
          cancelledRef.current = true;
          onCancel();
        }
      }}
    />
  );
}

function ReplyComposer({
  inputRef,
  people,
  links,
  agents,
  onSubmit,
}: {
  // Owned by the card so a click anywhere on it can focus the composer.
  inputRef: RefObject<HTMLTextAreaElement | null>;
  people?: RailPeople;
  links?: RailLinks;
  agents?: RailAgents;
  onSubmit: (body: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const ref = inputRef;
  const at = useAtBox(people, links, agents, ref, setDraft);

  const post = () => {
    if (!draft.trim()) return;
    onSubmit(draft);
    setDraft("");
    const el = ref.current;
    if (el) {
      el.style.height = "auto";
      el.focus();
    }
  };

  return (
    <div className="comment-reply-composer">
      <textarea
        ref={ref}
        className="comment-input"
        rows={1}
        value={draft}
        placeholder="Reply…"
        onChange={(e) => {
          at.changed(e.target, draft);
          setDraft(e.target.value);
          autoGrow(e.target);
        }}
        onMouseDown={(e) => e.stopPropagation()}
        onBlur={at.close}
        onKeyDown={(e) => {
          if (at.key(e)) return;
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            post();
          } else if (e.key === "Escape") {
            e.preventDefault();
            (e.target as HTMLTextAreaElement).blur();
          }
        }}
      />
    </div>
  );
}

export function autoGrow(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

/* ---------- Presentation helpers ---------- */

export function formatWhen(at: number): string {
  if (!at) return "";
  const now = Date.now();
  const delta = now - at;
  if (delta < 60_000) return "just now";
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)}m ago`;
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)}h ago`;
  if (delta < 7 * 86_400_000) return `${Math.floor(delta / 86_400_000)}d ago`;
  const date = new Date(at);
  const opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
  if (date.getFullYear() !== new Date(now).getFullYear()) opts.year = "numeric";
  return date.toLocaleDateString(undefined, opts);
}

function PencilIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}

/** A speech bubble: a comment, wherever one is marked or started. */
export function BubbleIcon({ size }: { size: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    </svg>
  );
}
