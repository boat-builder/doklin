// What the Cloud window's pages with settings of their own are made of: the
// Integrations page (CloudIntegrations.tsx) and an agent's webhook
// (CloudWebhook.tsx). Their styles are App.css's `.integ-` rules.

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { backend, type TreeNode } from "./backend";
import type { CloudStatus } from "./cloud";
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
