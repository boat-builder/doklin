// How one list differs from another: the runs of it that were replaced, in
// order. Lines of a text for a merge (src/web/merge.ts), blocks and words of
// a note for what an old version would change (src/versionChanges.ts). Pure.

/** Past this many entries put in and taken out nothing is compared: the
 *  search keeps a table that grows with their square. */
const MAX_EDITS = 3000;

/** A run of the base another list replaced: `len` of the base's from `at`,
 *  by `put` of the other's from `from`. */
export type Hunk = { at: number; len: number; from: number; put: number };

/**
 * How `side` differs from `base`; null when the two are too far apart to
 * compare (`MAX_EDITS`). The shortest edit script, found the way Myers finds
 * it: for each number of edits, how far along every diagonal a path can get.
 */
export function hunksOf(base: readonly string[], side: readonly string[]): Hunk[] | null {
  let head = 0;
  while (head < base.length && head < side.length && base[head] === side[head]) head += 1;
  let tail = 0;
  while (tail < base.length - head && tail < side.length - head && base[base.length - 1 - tail] === side[side.length - 1 - tail]) tail += 1;
  const a = base.slice(head, base.length - tail);
  const b = side.slice(head, side.length - tail);
  const n = a.length;
  const m = b.length;
  if (n === 0 && m === 0) return [];

  const reach: Int32Array[] = [];
  let found = -1;
  // `v[k + d]` is the furthest x on diagonal k (x - y) after d edits.
  let v = new Int32Array(1);
  for (let d = 0; d <= n + m && found < 0; d += 1) {
    if (d > MAX_EDITS) return null;
    const next = new Int32Array(2 * d + 1);
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (d === 0) x = 0;
      else if (k === -d || (k !== d && v[k - 1 + d - 1] < v[k + 1 + d - 1])) x = v[k + 1 + d - 1];
      else x = v[k - 1 + d - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      next[k + d] = x;
      if (x >= n && y >= m) found = d;
    }
    reach.push(next);
    v = next;
  }

  // Back along the path, collecting every edit: a base entry dropped, or a
  // side entry put in, at a place in each.
  const edits: { at: number; from: number; drop: boolean }[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d -= 1) {
    const prev = reach[d - 1];
    const k = x - y;
    const down = k === -d || (k !== d && prev[k - 1 + d - 1] < prev[k + 1 + d - 1]);
    const fromK = down ? k + 1 : k - 1;
    const fromX = prev[fromK + d - 1];
    const fromY = fromX - fromK;
    edits.push({ at: fromX, from: fromY, drop: !down });
    x = fromX;
    y = fromY;
  }
  edits.reverse();

  const hunks: Hunk[] = [];
  for (const e of edits) {
    let hunk = hunks[hunks.length - 1];
    if (!hunk || hunk.at + hunk.len !== e.at) {
      hunk = { at: e.at, len: 0, from: e.from, put: 0 };
      hunks.push(hunk);
    }
    if (e.drop) hunk.len += 1;
    else hunk.put += 1;
  }
  for (const h of hunks) {
    h.at += head;
    h.from += head;
  }
  return hunks;
}
