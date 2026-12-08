// The tints a table's colours are picked from: None and the palette's
// eight (tableColour.ts), the one that holds now marked. Drawn in a
// table's menus (TableMenu.tsx) and under Fill in a sheet's bar
// (SheetBar.tsx); the styles are App.css's (`.table-tints`).

import type { TableColour } from "./tableColour";

/** A colour to give, or none of them (`colour` null). */
export type Tint = { name: string; label: string; colour: TableColour | null; chosen: boolean };

export default function TintGrid({
  title,
  tints,
  onPick,
}: {
  /** What the colours are given to. */
  title: string;
  tints: readonly Tint[];
  /** A tint was picked, by its name. */
  onPick: (name: string) => void;
}) {
  return (
    <>
      <div className="table-tints-title">{title}</div>
      <div className="table-tints-grid" role="group" aria-label={title}>
        {tints.map((tint) => (
          <button
            key={tint.name}
            type="button"
            className="table-tint"
            data-colour={tint.colour ?? undefined}
            aria-label={tint.label}
            title={tint.label}
            aria-pressed={tint.chosen}
            // The selection, and the keys, stay where they are.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onPick(tint.name)}
          >
            {tint.colour === null && (
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                <path d="M2 12L12 2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
            )}
          </button>
        ))}
      </div>
    </>
  );
}
