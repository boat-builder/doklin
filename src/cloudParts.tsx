// What the Cloud window's pages are made of where more than one has the same
// part: the Integrations page (CloudIntegrations.tsx), who has access and how
// (CloudPeople.tsx, CloudDevices.tsx, CloudAgents.tsx) and an agent's webhook
// (CloudWebhook.tsx). Their styles are App.css's `.integ-` and `.access-`
// rules.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Avatar from "./Avatar";
import ContextMenu, { type ContextMenuItem } from "./ContextMenu";
import { WHOSE, nameOf, type Whose } from "./accessPage";
import { backend, type TreeNode } from "./backend";
import type { CloudMember, CloudStatus } from "./cloud";
import { folderChoices, folderIcon, folderWords, whoOpens } from "./cloudFolders";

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
  next: "M9 5l7 7-7 7",
  check: "M5 12.5l4.5 4.5L19 7.5",
  close: "M6 6l12 12M18 6L6 18",
  plus: "M12 5v14M5 12h14",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  mac: "M4 5h16v11H4zM2 19h20",
  phone: "M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 18h2",
  tablet: "M6 3h12a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 18h2",
  browser: "M4 5h16v14H4zM4 9h16M7 7h.01M10 7h.01",
  at: "M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8",
};

export function Icon({ name, size = 15 }: { name: keyof typeof ICONS; size?: number }) {
  return (
    <svg className="integ-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={ICONS[name]} />
    </svg>
  );
}

/** A setting's row: its name, what it is, and what changes it. */
export function Row({ title, children, action, testid }: { title: ReactNode; children?: ReactNode; action?: ReactNode; testid?: string }) {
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

/** Which list of the Devices or the Agents page shows, and whose part of
 *  other people's was asked for on the People page. */
export type ListAt = { whose: Whose; person: string | null };
export const YOURS: ListAt = { whose: "mine", person: null };

/** One list of a page's at a time: the reader's own, and for an owner the
 *  workspace's and other people's, never one under another. `counts` says
 *  which there are; with the reader's own alone there is nothing to choose. */
export function WhoseLists({ what, at, onAt, counts, testid, children }: { what: string; at: ListAt; onAt: (at: ListAt) => void; counts: Partial<Record<Whose, number>>; testid: string; children: (whose: Whose) => ReactNode }) {
  const lists = (Object.keys(WHOSE) as Whose[]).filter((w) => counts[w] !== undefined);
  const whose = lists.includes(at.whose) ? at.whose : "mine";
  return (
    <>
      {lists.length > 1 && (
        <div className="access-segs" role="group" aria-label={what} data-testid={testid}>
          {lists.map((w) => (
            <button key={w} className={`access-seg${w === whose ? " is-active" : ""}`} aria-pressed={w === whose} data-testid={`${testid}-${w}`} onClick={() => onAt({ whose: w, person: null })}>
              {WHOSE[w]}
              <span className="access-seg-count">{counts[w]}</span>
            </button>
          ))}
        </div>
      )}
      {children(whose)}
    </>
  );
}

/** Whose the rows under it are. `asked`: the People page led here for them,
 *  so they are brought into view. */
export function PersonHeading({ person, asked }: { person: CloudMember; asked: boolean }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (asked) heading.current?.scrollIntoView({ block: "start" });
  }, [asked]);
  return (
    <h3 className="access-person" ref={heading} data-testid={`of-${person.id}`}>
      <Avatar name={nameOf(person)} size={22} />
      {nameOf(person)}
    </h3>
  );
}

/** Somebody or something with access: its picture, its name and what is said
 *  under it, how it stands at the row's end, and what can be done with it.
 *  `under`: what the row opens, its own width. `onOpen`: the row leads to a
 *  page of its own. */
export function AccessRow({
  mark,
  name,
  tag,
  line,
  side,
  action,
  under,
  onOpen,
  testid,
}: {
  mark: ReactNode;
  name: string;
  tag?: string | null;
  line: ReactNode;
  side?: string;
  action?: ReactNode;
  under?: ReactNode;
  onOpen?: () => void;
  testid: string;
}) {
  const inside = (
    <>
      <span className="access-mark">{mark}</span>
      <span className="access-words">
        <span className="access-name">
          <span className="access-name-text">{name}</span>
          {tag && <span className="cloud-person-tag">{tag}</span>}
        </span>
        {line && <span className="integ-note">{line}</span>}
      </span>
      {side && <span className="access-side">{side}</span>}
    </>
  );
  return (
    <li className="access-item" data-testid={testid}>
      {onOpen ? (
        <button className="access-row is-link" onClick={onOpen}>
          {inside}
          <Icon name="next" size={14} />
        </button>
      ) : (
        <div className="access-row">
          {inside}
          {action}
        </div>
      )}
      {under}
    </li>
  );
}

/** What can be done with a row, behind one button at its end. */
export function MoreMenu({ about, groups, testid }: { about: string; groups: ContextMenuItem[][]; testid: string }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={button}
        className={`access-more${at ? " is-open" : ""}`}
        aria-label={`What can be done with ${about}`}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        data-testid={testid}
        onClick={() => {
          const box = button.current?.getBoundingClientRect();
          setAt(at || !box ? null : { x: box.right, y: box.bottom + 4 });
        }}
      >
        <Icon name="more" size={16} />
      </button>
      {at && <ContextMenu x={at.x} y={at.y} fromRight groups={groups} trigger={button} onClose={() => setAt(null)} />}
    </>
  );
}

/** "Are you sure", under what asked: what will happen in words, and the
 *  button that does it. It says why where that was refused, and stays. */
export function Confirm({ text, yes, danger = true, onYes, onNo, testid }: { text: string; yes: string; danger?: boolean; onYes: () => Promise<void>; onNo: () => void; testid: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await onYes();
    } catch (e) {
      if (live.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (live.current) setBusy(false);
    }
  };
  return (
    <div className="access-confirm" data-testid={testid}>
      <p className="integ-note">{text}</p>
      <div className="access-confirm-buttons">
        <button className="modal-btn" disabled={busy} onClick={onNo}>
          Cancel
        </button>
        <button className={`modal-btn ${danger ? "is-danger-solid" : "is-primary"}`} data-testid={`${testid}-yes`} disabled={busy} onClick={() => void run()}>
          {yes}
        </button>
      </div>
      {error && (
        <div className="modal-error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

/** A step of setting something up: one open at a time, the ones before it
 *  done. */
export function Step({ n, open, done, title, change, testid, children }: { n: number; open: boolean; done: boolean; title: string; change?: ReactNode; testid: string; children: ReactNode }) {
  return (
    <li className={`integ-step${open ? " is-open" : ""}${done ? " is-done" : ""}`} aria-current={open ? "step" : undefined} data-testid={testid}>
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

/** Every folder under a tree's top, workspace-relative, in its order. */
function foldersOf(tree: TreeNode, root: string): string[] {
  if (tree.kind !== "dir") return [];
  return tree.children.flatMap((node) => (node.kind === "dir" ? [node.path.slice(root.length + 1), ...foldersOf(node, root)] : []));
}

/** The most folders a list draws: past it, typing finds the rest. */
const FOLDERS_SHOWN = 200;

/** Find a folder of the workspace, or name a new one, each with who can open
 *  it. `name`: what the folder offered first is called, there or not; null
 *  where only a folder that is there will do. */
export function FolderPicker({ cloud, name, chosen, onChoose }: { cloud: CloudStatus; name: string | null; chosen: string | null; onChoose: (path: string) => void }) {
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
  const find = name === null ? "Find a folder" : "Find a folder, or name a new one";
  const choices = useMemo(() => folderChoices(cloud, folders, name, typed), [cloud, folders, name, typed]);
  return (
    <div className="integ-folders">
      <label className="integ-find">
        <Icon name="search" size={14} />
        <input placeholder={find} aria-label={find} data-testid="folder-find" value={typed} onChange={(e) => setTyped(e.target.value)} />
      </label>
      <ul role="listbox" aria-label="Folders" data-testid="folders">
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
