// The switch of a note with a custom view (docs/views.md), at the right of
// the tab bar and in each pane's header in a split: one tap between the
// view and the plain note, a dot while the view no longer fits the note,
// and a menu beside it that copies a prompt for an agent to change (or fix)
// the view, or removes it. Which way a note is shown is this device's
// choice (viewChoice.ts). The fit is `fitOf`, as every write of the note
// says it to an agent, read again whenever the note is saved.

import { useMemo, useRef, useState } from "react";
import ContextMenu, { type ContextMenuItem } from "./ContextMenu";
import { fitOf } from "./viewFit";
import * as words from "./viewWords";

type Props = {
  /** The view's file, as the note's view is read. */
  viewText: string;
  /** Whether the view is what the pane shows. */
  shown: boolean;
  onShow: (shown: boolean) => void;
  /** The note's text as it is now, frontmatter and all; read when `stamp`
   *  changes. */
  markdownOf: () => string;
  stamp: unknown;
  /** The document's name: the note's title. */
  title: string;
  /** The note as `doklin` names it; null where no agent can reach it, and
   *  then there is no prompt to copy. */
  agentPath: string | null;
  onCopy: (prompt: string) => void;
  /** Takes the view away, once asked; absent where it can't be. */
  onRemove?: () => void;
};

export default function NoteViewSwitch({ viewText, shown, onShow, markdownOf, stamp, title, agentPath, onCopy, onRemove }: Props) {
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `markdownOf` reads the note as it is when `stamp` says it changed
  const problems = useMemo(() => fitOf(viewText, markdownOf(), title), [viewText, stamp, title]);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const misfit = problems.length > 0;

  const groups: ContextMenuItem[][] = [
    agentPath
      ? [
          misfit
            ? { label: words.COPY_FIX_PROMPT, onClick: () => onCopy(words.viewPrompt("fix", title, agentPath, problems)) }
            : { label: words.COPY_CHANGE_PROMPT, onClick: () => onCopy(words.viewPrompt("change", title, agentPath)) },
        ]
      : [],
    onRemove ? [{ label: words.REMOVE_VIEW, danger: true, onClick: onRemove }] : [],
  ];
  const hasMenu = groups.some((g) => g.length > 0);

  return (
    <div className="note-view-switch" data-testid="note-view-switch">
      <button
        className={`note-view-toggle ${shown ? "" : "is-off"}`}
        aria-pressed={shown}
        title={[shown ? words.SHOW_PLAIN : words.SHOW_VIEW, misfit ? `${words.VIEW_MISFIT} ${problems[0]}` : ""].filter(Boolean).join("\n")}
        onClick={() => onShow(!shown)}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <line x1="3" y1="10" x2="21" y2="10" />
          <line x1="10" y1="10" x2="10" y2="20" />
        </svg>
        {misfit && <span className="note-view-dot" data-testid="note-view-dot" aria-label={words.VIEW_MISFIT} />}
      </button>
      {hasMenu && (
        <button
          ref={moreRef}
          className="note-view-more"
          aria-label={words.VIEW_MENU}
          title={words.VIEW_MENU}
          aria-haspopup="menu"
          aria-expanded={menu !== null}
          onClick={() => {
            if (menu) return setMenu(null);
            const r = moreRef.current!.getBoundingClientRect();
            setMenu({ x: r.right - 220, y: r.bottom + 4 });
          }}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
            <path d="M2.5 4l2.5 2.5L7.5 4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} groups={groups} trigger={moreRef} onClose={() => setMenu(null)} />}
    </div>
  );
}
