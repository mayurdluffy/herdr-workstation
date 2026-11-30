// Git blobs and the editor may differ only in their line endings.
function lines(text) {
  return text === "" ? [] : text.replace(/\r\n/g, "\n").match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

// Myers' shortest edit script, cropped to the region that actually differs.
// Bound the work for large generated files and edits that replace most of a file.
function matches(before, after, start, oldEnd, newEnd) {
  const n = oldEnd - start, m = newEnd - start;
  if (!n || !m) return [];
  let previous;
  const trace = [];
  let work = 0;
  for (let d = 0; d <= Math.min(n + m, 1000); d++) {
    const current = new Int32Array(d + 1);
    trace.push(current);
    for (let i = 0; i <= d; i++) {
      const k = 2 * i - d;
      const down = i === 0 || (i < d && previous[i - 1] < previous[i]);
      let x = d === 0 ? 0 : down ? previous[i] : previous[i - 1] + 1;
      let y = x - k;
      while (x < n && y < m && before[start + x] === after[start + y]) {
        x++; y++;
        if (++work > 2000000) return null;
      }
      current[i] = x;
      if (x < n || y < m) continue;

      const equal = [];
      for (let step = d; step > 0; step--) {
        const row = trace[step - 1], column = (x - y + step) / 2;
        const down = column === 0 || (column < step && row[column - 1] < row[column]);
        const oldX = row[down ? column : column - 1];
        const oldY = oldX - (x - y + (down ? 1 : -1));
        while (x > oldX && y > oldY) equal.push([start + --x, start + --y]);
        x = oldX; y = oldY;
      }
      while (x > 0 && y > 0) equal.push([start + --x, start + --y]);
      return equal.reverse();
    }
    previous = current;
  }
  return null;
}

// Zero-based display rows. A deletion attaches to the next row, or the last
// editor row at EOF. Replacements pair removed and inserted rows in order.
export function lineChanges(base, text) {
  if (base === text) return [];
  const before = lines(base), after = lines(text);
  let start = 0, oldEnd = before.length, newEnd = after.length;
  while (start < oldEnd && start < newEnd && before[start] === after[start]) start++;
  while (start < oldEnd && start < newEnd && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--; newEnd--;
  }
  const equal = matches(before, after, start, oldEnd, newEnd);
  if (!equal) {
    // A complete replacement needs no edit script when there are no common lines.
    const oldLines = new Set(before.slice(start, oldEnd));
    if (after.slice(start, newEnd).some(line => oldLines.has(line))) return [];
  }
  const out = [];
  const last = after.length ? after.length - Number(!text.endsWith("\n")) : 0;
  let oldAt = start, at = start;
  for (const [oldNext, next] of [...(equal ?? []), [oldEnd, newEnd]]) {
    const removed = oldNext - oldAt, inserted = next - at;
    const replaced = Math.min(removed, inserted);
    if (replaced) out.push({ kind: "modified", start: at, count: replaced });
    if (inserted > replaced) out.push({ kind: "added", start: at + replaced, count: inserted - replaced });
    if (removed > replaced) out.push({ kind: "deleted", start: Math.min(next, last), count: removed - replaced });
    oldAt = oldNext + 1; at = next + 1;
  }
  return out;
}
