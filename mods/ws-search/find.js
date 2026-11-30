// Search's working parts, free of the view: the command a search runs (ripgrep, else grep),
// reading its output into files and lines, the parts of a line to mark, and replacing.
import { matcher, ranges } from "./matcher.js";

export { matcher, ranges };

export const MAX_LINES = 2000; // matching lines kept from one search
const PER_FILE = 500;

// Tried in turn: ripgrep; else git grep, which, as ripgrep, leaves out what .gitignore does
// (exits 128 outside a repository); else grep.
export const TOOLS = ["rg", "git", "grep"];

/** The program and arguments that search `query` under the current folder. */
export function command(query, { matchCase, word, regex }, tool = "rg") {
  if (tool === "rg") {
    return ["rg", ["--line-number", "--no-heading", "--color", "never", "--null", "--hidden", "--glob", "!.git",
      "--sort", "path", "--max-columns", "300", "--max-columns-preview", "--max-count", String(PER_FILE),
      matchCase ? "--case-sensitive" : "--ignore-case", ...(word ? ["--word-regexp"] : []),
      ...(regex ? [] : ["--fixed-strings"]), "-e", query, "."]];
  }
  if (tool === "git") {
    return ["git", ["--no-optional-locks", "grep", "-n", "-I", "-z", "--untracked", ...(matchCase ? [] : ["-i"]),
      ...(word ? ["-w"] : []), regex ? "-E" : "-F", "-e", query]];
  }
  return ["grep", ["-rnI", "--null", "--exclude-dir=.git", "--exclude-dir=node_modules", ...(matchCase ? [] : ["-i"]), ...(word ? ["-w"] : []),
    regex ? "-E" : "-F", "-e", query, "."]];
}

/**
 * `path NUL line:text` lines (rg --null, grep --null; git grep -z: `path NUL line NUL text`) into [{ path, lines: [{ line, text }] }],
 * in order, at most `max` lines in all. `limited` says some were left out.
 */
export function parse(stdout, max = MAX_LINES) {
  const files = [], byPath = new Map();
  let count = 0, limited = false;
  for (const row of stdout.split("\n")) {
    const z = row.indexOf("\0");
    if (z < 0) continue;
    const m = /^(\d+)[:\0](.*)$/s.exec(row.slice(z + 1));
    if (!m) continue;
    if (count >= max) { limited = true; break; }
    const path = row.slice(0, z).replace(/^\.\//, "");
    let file = byPath.get(path);
    if (!file) { file = { path, lines: [] }; byPath.set(path, file); files.push(file); }
    file.lines.push({ line: Number(m[1]), text: m[2].replace(/\r$/, "") });
    count++;
  }
  return { files, count, limited };
}

/**
 * A line as a result shows it: without its indent, and starting a little before the first match
 * when that is far in. Pieces: [{ text, hit }].
 */
export function preview(text, marks, lead = 24) {
  let from = text.length - text.trimStart().length, prefix = "";
  if (marks.length && marks[0][0] - from > lead + 16) { from = marks[0][0] - lead; prefix = "…"; }
  const pieces = prefix ? [{ text: prefix, hit: false }] : [];
  let at = from;
  for (const [s, e] of marks) {
    if (e <= at) continue;
    if (s > at) pieces.push({ text: text.slice(at, s), hit: false });
    pieces.push({ text: text.slice(Math.max(s, at), e), hit: true });
    at = e;
  }
  if (at < text.length) pieces.push({ text: text.slice(at), hit: false });
  return pieces.filter((p) => p.text);
}

/**
 * `content` with every match on the given (1-based) lines replaced. The pattern is applied a line
 * at a time, as the search found them. Regular expressions take $1-style groups; plain text is
 * inserted as it is. Returns { text, count }.
 */
export function replaceLines(content, lines, re, replacement, regex) {
  const rows = content.split("\n");
  let count = 0;
  for (const n of new Set(lines)) {
    const i = n - 1;
    if (i < 0 || i >= rows.length) continue;
    const cr = rows[i].endsWith("\r") ? "\r" : "", row = cr ? rows[i].slice(0, -1) : rows[i];
    re.lastIndex = 0;
    rows[i] = row.replace(re, (...args) => {
      count++;
      if (!regex) return replacement;
      const groups = args.slice(1, args.findIndex((a) => typeof a === "number"));
      return replacement.replace(/\$(\$|&|\d{1,2})/g, (all, k) => k === "$" ? "$" : k === "&" ? args[0] : groups[Number(k) - 1] ?? all);
    }) + cr;
  }
  return { text: rows.join("\n"), count };
}
