// The Notifications list: what was shared with this person, the private
// libraries they were added to and where they were mentioned, newest first, in the sidebar's own column, behind the bell
// beside the workspace's name. A row opens what it is about and is read from
// then on (a mention on a Drive file opens the file in the Drive's viewer,
// with its comments: `drive`, src/cloud.ts); *Mark all as read* reads the lot. Read is the person's: a row read
// on a phone is read here at the next poll. The iPhone lists the same
// (`NotificationsModel`, ios/DoklinKit/Sources/DoklinKit/Models/Notifications.swift:
// change both).
//
// The domain's rows hold ids alone, and the backend names each as this
// device has it (`CloudNotification`, src/cloud.ts). How many are unread is
// the status's, so the bell costs no request. The list is never blank: it
// shows the newest page this device last read the moment it opens
// (`notificationsHeld`), reads the newest page at once and puts it in place,
// the page after on *Show older*, and the newest again when the status says
// something moved that this list did not move itself. A page that cannot be
// read says so above what is held.

import { useCallback, useEffect, useRef, useState } from "react";
import Avatar from "./Avatar";
import { backend } from "./backend";
import { isAgentId, notificationPlace, timeAgo, type CloudNotification, type CloudUnread } from "./cloud";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export default function Notifications({
  root,
  unread,
  banners,
  onBackToFiles,
  onOpen,
}: {
  /** The workspace whose list this is. */
  root: string;
  /** Its status's count: what says there is something this list has not read. */
  unread: CloudUnread;
  /** Whether this device shows banners at all (Settings): the device's own
   *  are only offered while it does. */
  banners: boolean;
  onBackToFiles: () => void;
  /** Open what a row is about. The app marks it read. */
  onOpen: (item: CloudNotification) => void;
}) {
  const [items, setItems] = useState<CloudNotification[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"older" | "all" | null>(null);
  // What this list knows of: how many the status will say are unread once
  // it has heard what was last read or done here, and when the newest row
  // held was written. A status that says otherwise has news from somewhere
  // else, and the newest page is read again.
  const known = useRef<{ unread: number; newest: number } | null>(null);
  const asked = useRef(0);
  // The workspace whose newest page this list has read: what is held is
  // shown only until then.
  const read = useRef<string | null>(null);

  const load = useCallback(async () => {
    asked.current += 1;
    const mine = asked.current;
    try {
      const page = await backend.cloud.notifications(root);
      if (mine !== asked.current) return;
      read.current = root;
      known.current = { unread: page.unread, newest: page.items[0]?.at ?? 0 };
      setItems(page.items);
      setNext(page.next);
      setError(null);
    } catch (e) {
      if (mine !== asked.current) return;
      setError(errText(e));
    }
  }, [root]);

  useEffect(() => {
    let gone = false;
    backend.cloud.notificationsHeld(root).then(
      (page) => {
        if (gone || page === null || read.current === root) return;
        setItems(page.items);
        setNext(page.next);
      },
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [root]);

  useEffect(() => {
    const held = known.current;
    if (held && held.unread === unread.unread && held.newest >= unread.latest) return;
    void load();
  }, [load, unread.unread, unread.latest]);

  const older = async () => {
    if (next === null || busy) return;
    setBusy("older");
    try {
      const page = await backend.cloud.notifications(root, next);
      setItems((held) => [...(held ?? []), ...page.items]);
      setNext(page.next);
      setError(null);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const markAll = async () => {
    if (busy) return;
    setBusy("all");
    // The status says none are unread before the answer is back: known
    // first, so that is no news.
    const before = known.current?.unread;
    if (known.current) known.current.unread = 0;
    try {
      const left = await backend.cloud.notificationsRead(root, null);
      if (known.current) known.current.unread = left;
      setItems((held) => held?.map((n) => ({ ...n, read: true })) ?? null);
      setError(null);
    } catch (e) {
      if (known.current && before !== undefined) known.current.unread = before;
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const open = (item: CloudNotification) => {
    if (!item.read) {
      if (known.current) known.current.unread = Math.max(0, known.current.unread - 1);
      setItems((held) => held?.map((n) => (n.id === item.id ? { ...n, read: true } : n)) ?? null);
    }
    onOpen(item);
  };

  // A browser has to be asked before it shows a banner of its own.
  const ask = backend.bannerAsk;
  const [askOpen, setAskOpen] = useState(() => ask?.open() ?? false);

  return (
    <aside className="sidebar ws-notifications" aria-label="Notifications" data-testid="notifications">
      <div className="sidebar-header ws-search-header">
        <button className="sidebar-header-button" onClick={onBackToFiles} title="Back to files">
          <BackIcon />
          <span className="sidebar-header-name">Notifications</span>
        </button>
        <button
          className="notif-all"
          data-testid="notifications-read-all"
          disabled={unread.unread === 0 || busy === "all"}
          onClick={() => void markAll()}
        >
          Mark all as read
        </button>
      </div>

      <div className="sidebar-body ws-notifications-body">
        {ask && askOpen && banners && (
          <button
            className="notif-ask"
            data-testid="notifications-ask"
            title={`This ${backend.device} asks you to allow them, once`}
            onClick={() => void ask.ask().then(() => setAskOpen(ask.open()), () => setAskOpen(ask.open()))}
          >
            Show notifications on this computer
          </button>
        )}
        {error && (
          <div className="sidebar-message sidebar-message-error" data-testid="notifications-error">
            {error}{" "}
            <button className="notif-link" onClick={() => void load()}>
              Try again
            </button>
          </div>
        )}
        {!error && items === null && <div className="sidebar-message">Loading…</div>}
        {items !== null && items.length === 0 && !error && (
          <div className="sidebar-message" data-testid="notifications-empty">
            Nothing yet. What people share with you, and where they mention you, shows here.
          </div>
        )}
        {items !== null && items.length > 0 && (
          <ul className="notif-list">
            {items.map((item) => (
              <li key={item.id}>
                <button
                  className={`notif-row${item.read ? "" : " is-unread"}`}
                  data-testid="notification"
                  data-kind={item.kind}
                  data-read={item.read}
                  data-drive={item.drive ? (item.drive.file ?? item.drive.space) : undefined}
                  onClick={() => open(item)}
                >
                  <Avatar name={item.by} size={22} agent={isAgentId(item.actor)} />
                  <span className="notif-main">
                    <span className="notif-text">{item.text}</span>
                    <span className="notif-sub">
                      {[notificationPlace(item), timeAgo(item.at)].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  {!item.read && <span className="notif-dot" role="img" aria-label="Unread" />}
                </button>
              </li>
            ))}
          </ul>
        )}
        {items !== null && next !== null && (
          <button className="notif-older" data-testid="notifications-older" disabled={busy === "older"} onClick={() => void older()}>
            {busy === "older" ? "Loading…" : "Show older"}
          </button>
        )}
      </div>
    </aside>
  );
}

function BackIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <polyline points="15 18 9 12 15 6" />
    </svg>
  );
}
