// Quick Open's working parts: the commands that list a folder's files, and VS Code-like fuzzy
// matching (letters in order, best in the file's name, at word starts and in runs).

export const MAX_FILES = 50000;

// Tried in turn: git (tracked and untracked, not ignored: exits 128 outside a repository),
// ripgrep, then find (skipping .git and node_modules). All print paths NUL-separated.
export const LISTERS = [
  ["git", ["--no-optional-locks", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate"]],
  ["rg", ["--files", "--hidden", "--null", "--glob", "!.git"]],
  ["find", [".", "(", "-name", ".git", "-o", "-name", "node_modules", ")", "-prune", "-o", "-type", "f", "-print0"]],
];

/** NUL-separated paths into a list, without "./", at most `max`. */
export function parseList(stdout, max = MAX_FILES) {
  const out = [];
  for (const p of stdout.split("\0")) {
    if (!p) continue;
    out.push(p.replace(/^\.\//, ""));
    if (out.length >= max) break;
  }
  return out;
}

/** "main.js:12" (or "main.js:12:4") into { query: "main.js", line: 12 }. */
export function splitLine(input) {
  const m = /^(.*?):(\d+)(?::\d+)?$/.exec(input.trim());
  return m ? { query: m[1].trim(), line: Number(m[2]) } : { query: input.trim(), line: 0 };
}

const isStart = (s, i) => i === 0 || "/._- ".includes(s[i - 1]) || (s[i] >= "A" && s[i] <= "Z" && s[i - 1] >= "a" && s[i - 1] <= "z");

// Whether q[j..] still appears in order in `low` from `from`.
function fits(low, q, j, from) {
  for (; j < q.length; j++) { from = low.indexOf(q[j], from); if (from < 0) return false; from++; }
  return true;
}

// Letters of `q` (lower case) in order in `s`; each found where it earns most. Returns the
// positions and a score, or null.
function subsequence(s, q) {
  const low = s.toLowerCase(), at = [];
  let score = 0, from = 0;
  for (let j = 0; j < q.length; j++) {
    // Prefer the next word start that has the letter and leaves room for the rest, else the
    // first place it is.
    let i = low.indexOf(q[j], from);
    if (i < 0) return null;
    for (let k = i; k >= 0; k = low.indexOf(q[j], k + 1)) if (isStart(s, k) && fits(low, q, j + 1, k + 1)) { i = k; break; }
    if (at.length && i === at[at.length - 1] + 1) score += 6;
    if (isStart(s, i)) score += 8;
    score += 1;
    at.push(i);
    from = i + 1;
  }
  return { at, score };
}

/**
 * How well `path` matches `query` (no spaces; case-insensitive), or null. Matches inside the file's
 * name beat matches across the path. `nameAt`/`dirAt`: matched positions, for marking.
 */
export function score(path, query) {
  const q = query.toLowerCase().replace(/\s+/g, "");
  if (!q) return { score: 0, nameAt: [], dirAt: [] };
  const slash = path.lastIndexOf("/"), name = path.slice(slash + 1);
  const inName = subsequence(name, q);
  if (inName) {
    let s = 1000 + inName.score;
    if (name.toLowerCase() === q) s += 200;
    else if (name.toLowerCase().startsWith(q)) s += 80;
    return { score: s - path.length * 0.01, nameAt: inName.at, dirAt: [] };
  }
  const inPath = subsequence(path, q);
  if (!inPath) return null;
  return {
    score: inPath.score - path.length * 0.01,
    nameAt: inPath.at.filter((i) => i > slash).map((i) => i - slash - 1),
    dirAt: inPath.at.filter((i) => i < slash),
  };
}

/** The best `limit` matches, best first: [{ path, nameAt, dirAt }]. */
export function rank(paths, query, limit = 60) {
  const out = [];
  for (const path of paths) {
    const m = score(path, query);
    if (m) out.push({ path, ...m });
  }
  out.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return out.slice(0, limit);
}
