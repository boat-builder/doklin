// Settings' *Tags*: the workspace's tags, each with its values and what they
// mean, *New tag*, and *Edit* on each. New and Edit are TagDialogs.tsx's
// forms, as pages of this card; Cancel and a save come back to the list.
// Below them, the four automatic tags every document has, each shown in the
// tags row once the list holds it — none, until somebody asks.
//
// The list is the status's (`CloudStatus.tags`), so a folder that isn't
// connected has none, and the page says so. The host changes it and the
// notes a rename changes (App.tsx), as it does for a note's own dialogs.

import { useState } from "react";
import { EditTagForm, NewTagForm, TagShell, type TagEdit } from "./TagDialogs";
import { AUTO_KINDS, AUTO_NAMES, isAutoTag, type TagDef } from "./tags";

type View = { kind: "list" } | { kind: "new" } | { kind: "edit"; def: TagDef };

export default function TagsSettings({
  list,
  connected,
  canEdit,
  onCreate,
  onEdit,
  onDelete,
  onClose,
}: {
  list: TagDef[];
  /** The folder is a connected workspace's: one that isn't has no tags. */
  connected: boolean;
  /** This person may change the list. */
  canEdit: boolean;
  onCreate: (def: TagDef) => Promise<string | null>;
  /** `saved` is called once the list is, before any note is changed. */
  onEdit: (edit: TagEdit, saved: () => void) => Promise<string | null>;
  onDelete: (name: string) => Promise<string | null>;
  onClose: () => void;
}) {
  const [view, setView] = useState<View>({ kind: "list" });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // The tags people set; the automatic ones are switches of their own.
  const set = list.filter((d) => !isAutoTag(d));
  // A form left is no longer busy, though a rename's notes are still being
  // changed after it (with a notice of their own).
  const back = () => {
    setBusy(false);
    setView({ kind: "list" });
  };
  const title = view.kind === "new" ? "New tag" : view.kind === "edit" ? `Edit ${view.def.name}` : "Tags";

  return (
    <TagShell title={title} busy={busy} onClose={onClose} testId="tags-settings">
      {!connected ? (
        <p className="cloud-hint" data-testid="tags-not-connected">
          Tags belong to a workspace connected to a domain, where everyone in it sees the same ones. This folder isn’t
          connected: connect it from Cloud… to use tags.
        </p>
      ) : view.kind === "new" ? (
        <NewTagForm
          list={list}
          forNote={false}
          onSubmit={async (def) => {
            const failed = await onCreate(def);
            if (!failed) back();
            return failed;
          }}
          onCancel={back}
          onBusy={setBusy}
        />
      ) : view.kind === "edit" ? (
        <EditTagForm
          key={view.def.name}
          def={view.def}
          list={list}
          onSave={(edit) => onEdit(edit, back)}
          onDelete={async () => {
            const failed = await onDelete(view.def.name);
            if (!failed) back();
            return failed;
          }}
          onCancel={back}
          onBusy={setBusy}
        />
      ) : (
        <>
          <p className="cloud-hint">
            Everyone in the workspace sees the same tags, and a note has one value of each: one of a tag's values, or a
            day. Agents read what they mean.
          </p>
          {set.length === 0 ? (
            <p className="cloud-hint" data-testid="tags-none">
              No tags yet.
            </p>
          ) : (
            <ul className="tags-page-list">
              {set.map((def) => (
                <li className="tags-page-row" key={def.name} data-testid={`tags-row-${def.name}`}>
                  <div className="tags-page-head">
                    <span className="tags-page-name">{def.name}</span>
                    {canEdit && (
                      <button
                        className="modal-btn"
                        data-testid={`tags-edit-${def.name}`}
                        onClick={() => setView({ kind: "edit", def })}
                      >
                        Edit
                      </button>
                    )}
                  </div>
                  <div className="tags-page-values">
                    {def.kind === "date" || def.kind === "person" ? (
                      <span className="tags-page-takes">{def.kind === "date" ? "A day" : "A person"}</span>
                    ) : (
                      def.values.map((v) => (
                        <span className="tag-chip is-value" key={v}>
                          <span className="tag-chip-value">{v}</span>
                        </span>
                      ))
                    )}
                  </div>
                  {def.desc && <p className="tags-page-desc">{def.desc}</p>}
                </li>
              ))}
            </ul>
          )}
          {canEdit && (
            <div className="modal-buttons">
              <button className="modal-btn is-primary" data-testid="tags-new" onClick={() => setView({ kind: "new" })}>
                New tag
              </button>
            </div>
          )}
          <div className="tags-auto" data-testid="tags-auto">
            <div className="tags-page-name">Automatic</div>
            <p className="cloud-hint">
              Every document has these: when it was made and last edited, and by whom. Nobody sets them. A note’s Info
              and search always say them; switched on, its tags row does too, for everyone.
            </p>
            {AUTO_KINDS.map((kind) => {
              const name = AUTO_NAMES[kind];
              const on = list.some((d) => d.kind === kind);
              return (
                <label className="tags-auto-row" key={kind}>
                  <input
                    type="checkbox"
                    data-testid={`tags-auto-${kind}`}
                    checked={on}
                    disabled={!canEdit || busy}
                    onChange={async () => {
                      setBusy(true);
                      setFailed(null);
                      const wrong = on ? await onDelete(name) : await onCreate({ name, values: [], kind });
                      setBusy(false);
                      setFailed(wrong);
                    }}
                  />
                  Show {name}
                </label>
              );
            })}
            {failed && <p className="modal-error">{failed}</p>}
          </div>
        </>
      )}
    </TagShell>
  );
}
