// diff-speed: a faster drop-in for makefun-diff 1.0.0 (MIT, this file).
// Written fresh for the make.fun bounty diff-speed-01-run-20261126.
//
// It returns, for every input { old, new }, exactly the patch makefun-diff
// 1.0.0 returns: the same greedy Myers search, the same tie-break (when a
// deletion and an insertion reach the same point, the deletion's), the same
// first path to reach both ends, the same hunks. Only the bookkeeping is
// faster: lines are interned to small integers once, the search keeps its
// furthest points in flat Int32Arrays instead of one heap object per step,
// and the patch is built from the original line parts without re-creating
// every line string. Nothing is cached from one case to the next.

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** Run kinds. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/**
 * The runs of the edit script of a into b, [{ kind, count }] in order, by
 * the header's rule: Myers's greedy search from the first lines, keeping on
 * each diagonal the path reaching furthest into the old text, the deletion
 * when a deletion and an insertion reach the same point, never moving past
 * either text's end, pruning no edge diagonal, and following every run of
 * equal lines as far as it goes; the first path to reach both ends is the
 * script. a and b hold interned line ids; two lines are equal exactly when
 * their ids are equal.
 *
 * Bookkeeping: trace[d] is one Int32Array per depth, indexed by j = k + d + 2
 * (two zero pads at each end, so both diagonals either side of any k read
 * in bounds, a diagonal just outside the previous row reading as no path). It stores x + 1, the old lines consumed plus one, so 0 means
 * no path reached that diagonal and a fresh array needs no filling.
 */
function editRuns(a, b) {
  const n = a.length;
  const m = b.length;
  if (n === 0 && m === 0) return [];
  const maxEdit = n + m;
  // trace[d] is the furthest old-lines-consumed count per diagonal at depth
  // d, kept so the winning path can be walked back exactly.
  const trace = new Array(maxEdit + 1);
  let foundD = -1;
  let foundK = 0;

  // d = 0: the opening run of equal lines.
  {
    let x = 0;
    const row0 = new Int32Array(5);
    while (x < n && x < m && a[x] === b[x]) x++;
    row0[2] = x + 1;
    trace[0] = row0;
    if (x === n && x === m) {
      foundD = 0;
      foundK = 0;
    }
  }

  for (let d = 1; foundD < 0 && d <= maxEdit; d++) {
    const prev = trace[d - 1];
    const row = new Int32Array(2 * d + 5);
    for (let j = 2; j <= 2 * d + 2; j += 2) {
      const k = j - d - 2;
      // The (d-1)-paths one diagonal either side: the deletion's from k - 1
      // (stored at j - 2), the insertion's from k + 1 (stored at j).
      // A pad, or a diagonal no path reached, reads as 0: no candidate.
      const v = prev[j - 2];
      const w = prev[j];
      // A deletion needs an old line left to delete (v - 1 < n); an
      // insertion needs a new line left to insert (w - 2 - k < m).
      const canRemove = v !== 0 && v <= n;
      const canAdd = w !== 0 && w - k - 2 < m;
      if (!canRemove && !canAdd) continue;
      // The candidate further into the old text, the deletion on a tie:
      // byDeletion is the deletion's old position, byInsertion the
      // insertion's, each the stored value minus its offset.
      const byDeletion = canRemove ? v - 1 : -2;
      const byInsertion = canAdd ? w - 2 : -2;
      let x = byDeletion >= byInsertion ? v : w - 1;
      // Follow every run of equal lines as far as it goes. On diagonal k,
      // y = x - k, so the snake stops at x < min(n, m + k).
      const xLim = m + k < n ? m + k : n;
      let y = x - k;
      while (x < xLim && a[x] === b[y]) { x++; y++; }
      row[j] = x + 1;
      if (x === n && y === m) {
        foundD = d;
        foundK = k;
        break;
      }
    }
    trace[d] = row;
  }
  if (foundD < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Walk the winning path back, re-applying the same choice at each step, and
  // collect the runs in reverse: each step's run of kept lines (the snake
  // after its edit), then the edit itself; the opening snake last.
  const revKind = [];
  const revCount = [];
  let x = trace[foundD][foundK + foundD + 2] - 1;
  let k = foundK;
  for (let d = foundD; d >= 1; d--) {
    const prev = trace[d - 1];
    const j = k + d + 2;
    const v = prev[j - 2];
    const w = prev[j];
    const canRemove = v !== 0 && v <= n;
    const canAdd = w !== 0 && w - k - 2 < m;
    const byDeletion = canRemove ? v - 1 : -2;
    const byInsertion = canAdd ? w - 2 : -2;
    let preX;
    let kind;
    if (byDeletion >= byInsertion) {
      preX = v;
      kind = DELETE;
      k = k - 1;
    } else {
      preX = w - 1;
      kind = INSERT;
      k = k + 1;
    }
    // The snake this step followed: from just after its edit (preX) to this
    // step's furthest point (x, still the value before this step's move).
    const snake = x - preX;
    if (snake > 0) { revKind.push(KEEP); revCount.push(snake); }
    revKind.push(kind); revCount.push(1);
    x = preX - (kind === DELETE ? 1 : 0);
  }
  if (x > 0) { revKind.push(KEEP); revCount.push(x); }

  // Reverse, merging runs of one kind.
  const runs = [];
  for (let i = revKind.length - 1; i >= 0; i--) {
    const kind = revKind[i];
    const count = revCount[i];
    const last = runs.length ? runs[runs.length - 1] : null;
    if (last !== null && last[0] === kind) last[1] += count;
    else runs.push([kind, count]);
  }
  return runs;
}

/**
 * make.fun's own patch of oldText into newText, as one string, by the
 * header's rule. parts are the texts split on '\n'; line i of a text is
 * parts[i], with a '\n' when i is not the last part, and the last part is a
 * line only when it is not empty.
 */
function diffPatch(oldText, newText) {
  const aParts = oldText.split('\n');
  const bParts = newText.split('\n');
  const aLast = aParts.length - 1;
  const bLast = bParts.length - 1;
  const n = aLast + (aParts[aLast] !== '' ? 1 : 0);
  const m = bLast + (bParts[bLast] !== '' ? 1 : 0);

  // Intern each distinct line part once; a line's id is its part's id times
  // two plus one when the line ends in '\n', so two lines are equal exactly
  // when their ids are equal (same code units, newline or its absence
  // included). The shared map keeps ids equal across both texts.
  const ids = new Map();
  const aIds = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const part = aParts[i];
    let pid = ids.get(part);
    if (pid === undefined) { pid = ids.size; ids.set(part, pid); }
    aIds[i] = pid * 2 + (i < aLast ? 1 : 0);
  }
  const bIds = new Int32Array(m);
  for (let i = 0; i < m; i++) {
    const part = bParts[i];
    let pid = ids.get(part);
    if (pid === undefined) { pid = ids.size; ids.set(part, pid); }
    bIds[i] = pid * 2 + (i < bLast ? 1 : 0);
  }

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && aIds[prefix] === bIds[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aIds[n - 1 - suffix] === bIds[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  runs.push(...editRuns(aIds.subarray(prefix, n - suffix), bIds.subarray(prefix, m - suffix)));
  if (suffix > 0) runs.push([KEEP, suffix]);

  // The change runs: each a stretch of deletions and insertions between two
  // kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    const kind = r[0];
    const count = r[1];
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes.length ? changes[changes.length - 1] : undefined;
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DELETE) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks.length ? hunks[hunks.length - 1] : undefined;
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  // A line as the patch writes it: its op, the line, a newline, and "%" on a
  // line of its own when it had none.
  const written = (op, parts, i, last) => {
    const line = parts[i];
    return i < last ? `${op}${line}\n` : `${op}${line}\n%\n`;
  };

  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', aParts, at, aLast));
      for (let i = 0; i < c.dels; i++) out.push(written('-', aParts, c.o + i, aLast));
      for (let i = 0; i < c.ins; i++) out.push(written('+', bParts, c.p + i, bLast));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', aParts, at, aLast));
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  return diffPatch(input.old, input.new);
}
