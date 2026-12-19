// Who did what in the Drive, in words: a `by` is a member's id (a person's or
// an agent's), and the Drive names it as the documents do. Read from the
// workspace's directory when the Drive is shown, never kept past it.

import { useEffect, useMemo, useState } from "react";
import { backend } from "./backend";
import type { DirectoryPerson } from "./cloud";
import { peopleOf, type Person } from "./docPeople";

export type DriveNames = {
  /** This person's own id: what "You" is said for. Null until the domain said. */
  me: string | null;
  /** A member id in words: "You", "Maya", or an agent as "Claude, Maya’s
   *  agent". An id nobody can name stays an id. */
  name: (id: string) => string;
  /** A member id as a name alone, never "You": "Maya". */
  plain: (id: string) => string;
  /** The people of the workspace (no agent), for sharing. */
  people: DirectoryPerson[];
  /** The agents here now, a person's and the workspace's: who else edits a
   *  file, for the filter bar's Person. */
  agents: DirectoryPerson[];
  /** Everybody a comment's mention can mean, somebody removed among them
   *  (their name stays on what was written): never an agent. */
  mentioned: Person[];
};

/** The names, from the directory's rows. */
export const named = (rows: DirectoryPerson[], me: string | null): DriveNames => {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const plain = (id: string): string => {
    const row = byId.get(id);
    if (!row) return id;
    if (row.person !== null) {
      const person = byId.get(row.person);
      if (person) return `${row.name}, ${person.id === me ? "your" : `${person.name}’s`} agent`;
    }
    return row.name;
  };
  return {
    me,
    plain,
    name: (id) => (id === me ? "You" : plain(id)),
    people: rows.filter((row) => row.person === null && !row.workspaceAgent && !row.gone),
    agents: rows.filter((row) => (row.person !== null || row.workspaceAgent) && !row.gone),
    mentioned: peopleOf(rows),
  };
};

/** The workspace's names, read when the Drive is shown. `me` is the
 *  domain's id for this person (`CloudStatus.meId`). */
export function useDriveNames(root: string, me: string | null): DriveNames {
  const [rows, setRows] = useState<DirectoryPerson[]>([]);
  useEffect(() => {
    let live = true;
    void backend.cloud
      .directory(root, false)
      .then((r) => live && setRows(r))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [root]);
  return useMemo(() => named(rows, me), [rows, me]);
}
