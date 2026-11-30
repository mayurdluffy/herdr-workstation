// What Search finds, as a JavaScript RegExp, and where it matches: Search marks its results
// with it, and Files the matches in a file it opens from Search.

/** A JavaScript RegExp that finds what the search finds (null when the pattern isn't one JS reads). */
export function matcher(query, { matchCase, word, regex }) {
  if (!query) return null;
  let source = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (word) source = `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`;
  try { return new RegExp(source, `gu${matchCase ? "" : "i"}`); } catch { return null; }
}

/** [start, end) of each match in `text` (at most `max`; empty matches skipped). */
export function ranges(text, re, max = 50) {
  if (!re) return [];
  const out = [];
  re.lastIndex = 0;
  for (let m; out.length < max && (m = re.exec(text));) {
    if (m[0] === "") { re.lastIndex++; continue; }
    out.push([m.index, m.index + m[0].length]);
  }
  return out;
}
