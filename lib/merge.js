// @ts-check
// The merge editor's model, with no host calls (tests run it as is). Edit lib/, then scripts/sync-lib.sh. A conflicted file is
// read as `git merge-file --diff3` prints it: runs of lines both sides agree on, and
// conflicts holding Current (ours), Base and Incoming (theirs). Each conflict's resolution:
//   { cur, inc, first, custom }  cur/inc: that side is taken; first: "cur" | "inc" when both
//   are; custom: lines typed in place of all that (or null).
// Nothing taken means the conflict is unresolved, and the result shows Base there.

export const MARKER = 15;

/** Text → { lines, eol } (eol: it ended with a newline). */
export function splitLines(text) {
  const eol = text.endsWith("\n");
  const lines = text.length ? (eol ? text.slice(0, -1) : text).split("\n") : [];
  return { lines, eol };
}

/**
 * `git merge-file -p --diff3 --marker-size=N` output → { segments, eol }:
 * segments [{ kind: "same", lines } | { kind: "conflict", ours, base, theirs }].
 */
export function parseMerge(text, size = MARKER) {
  const { lines, eol } = splitLines(text);
  const mark = (ch) => new RegExp(`^${ch === "|" ? "\\|" : ch}{${size}}(?: |$)`);
  const OPEN = mark("<"), BASE = mark("|"), SEP = mark("="), CLOSE = mark(">");
  const segments = [];
  let same = [], conflict = null, part = "ours";
  for (const line of lines) {
    if (!conflict && OPEN.test(line)) {
      if (same.length) segments.push({ kind: "same", lines: same });
      same = []; conflict = { kind: "conflict", ours: [], base: [], theirs: [] }; part = "ours";
      continue;
    }
    if (conflict) {
      if (part === "ours" && BASE.test(line)) { part = "base"; continue; }
      if ((part === "ours" || part === "base") && SEP.test(line)) { part = "theirs"; continue; }
      if (part === "theirs" && CLOSE.test(line)) { segments.push(conflict); conflict = null; continue; }
      conflict[part].push(line);
      continue;
    }
    same.push(line);
  }
  if (conflict) segments.push(conflict); // unterminated: keep what was read
  if (same.length) segments.push({ kind: "same", lines: same });
  return { segments, eol };
}

export const fresh = () => ({ cur: false, inc: false, first: "cur", custom: null });
export const isResolved = (st) => st.custom != null || st.cur || st.inc;

/** What a conflict puts in the result. */
export function chosen(seg, st) {
  if (st.custom != null) return st.custom === "" ? [] : st.custom.replace(/\n$/, "").split("\n");
  if (st.cur && st.inc) return st.first === "inc" ? [...seg.theirs, ...seg.ours] : [...seg.ours, ...seg.theirs];
  if (st.cur) return seg.ours;
  if (st.inc) return seg.theirs;
  return seg.base;
}

/** How a conflict's resolution reads. */
export function label(st) {
  if (st.custom != null) return "Edited";
  if (st.cur && st.inc) return st.first === "inc" ? "Incoming + Current" : "Current + Incoming";
  if (st.cur) return "Current";
  if (st.inc) return "Incoming";
  return "No changes accepted";
}

/** The merged file's text. */
export function result(segments, states, eol) {
  const out = [];
  let k = 0;
  for (const seg of segments) {
    if (seg.kind === "same") out.push(...seg.lines);
    else out.push(...chosen(seg, states[k++] ?? fresh()));
  }
  return out.join("\n") + (eol && out.length ? "\n" : "");
}

/**
 * Accept a side ("cur" | "inc"), add it after the other ("both"), or drop it ("ignore").
 * VS Code's side actions: Accept X, Accept Combination (X First), Ignore.
 */
export function apply(st, side, action) {
  const other = side === "cur" ? "inc" : "cur";
  if (action === "accept") return { ...st, custom: null, [side]: true, [other]: false };
  if (action === "both") return { ...st, custom: null, cur: true, inc: true, first: side };
  if (action === "ignore") return { ...st, custom: null, [side]: false };
  return st;
}

/**
 * Rows for the side-by-side top: unchanged runs (long ones folded to their ends unless
 * `open` has their index) and conflicts, Incoming on the left and Current on the right,
 * the shorter side padded so both line up. Each row: { kind: "line", left, right, ln, rn,
 * conflict } | { kind: "fold", seg, hidden } | { kind: "head", conflict }.
 */
export function sideRows(segments, open = new Set(), keep = 3) {
  const rows = [];
  let ln = 1, rn = 1, k = 0;
  segments.forEach((seg, si) => {
    if (seg.kind === "same") {
      const n = seg.lines.length;
      const fold = n > keep * 2 + 2 && !open.has(si);
      seg.lines.forEach((line, i) => {
        if (fold && i === keep) rows.push({ kind: "fold", seg: si, hidden: n - keep * 2 });
        if (!fold || i < keep || i >= n - keep) rows.push({ kind: "line", left: line, right: line, ln: ln + i, rn: rn + i, conflict: null });
      });
      ln += n; rn += n;
      return;
    }
    rows.push({ kind: "head", conflict: k });
    const h = Math.max(seg.theirs.length, seg.ours.length, 1);
    for (let i = 0; i < h; i++) {
      rows.push({ kind: "line", left: seg.theirs[i] ?? null, right: seg.ours[i] ?? null,
        ln: i < seg.theirs.length ? ln + i : null, rn: i < seg.ours.length ? rn + i : null, conflict: k });
    }
    ln += seg.theirs.length; rn += seg.ours.length; k++;
  });
  return rows;
}

/** Rows for the result: { kind: "line", text, n, conflict } | { kind: "fold", seg, hidden } | { kind: "head", conflict }. */
export function resultRows(segments, states, open = new Set(), keep = 3) {
  const rows = [];
  let n = 1, k = 0;
  segments.forEach((seg, si) => {
    if (seg.kind === "same") {
      const len = seg.lines.length, fold = len > keep * 2 + 2 && !open.has(si);
      seg.lines.forEach((line, i) => {
        if (fold && i === keep) rows.push({ kind: "fold", seg: si, hidden: len - keep * 2 });
        if (!fold || i < keep || i >= len - keep) rows.push({ kind: "line", text: line, n: n + i, conflict: null });
      });
      n += len;
      return;
    }
    const lines = chosen(seg, states[k] ?? fresh());
    rows.push({ kind: "head", conflict: k });
    lines.forEach((line, i) => rows.push({ kind: "line", text: line, n: n + i, conflict: k }));
    if (!lines.length) rows.push({ kind: "line", text: null, n: null, conflict: k });
    n += lines.length; k++;
  });
  return rows;
}
