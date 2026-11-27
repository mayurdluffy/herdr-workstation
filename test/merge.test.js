// The merge editor's model: reading git merge-file's diff3 output, resolving conflicts, the
// result text, and the rows the panes draw.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseMerge, fresh, isResolved, chosen, label, result, apply, sideRows, resultRows } from "../lib/merge.js";

const M = "<".repeat(15), B = "|".repeat(15), S = "=".repeat(15), E = ">".repeat(15);
const sample = ["a", "function f(x) {", `${M} Current`, "function f(x, msg) {", "  log(msg);", `${B} Base`, "function f(x) {", "  log(\"hi\");",
  S, "function f(x, v) {", "  log(\"hi\");", "  if (v) log(v);", `${E} Incoming`, "}", "z", ""].join("\n");

test("parseMerge reads diff3 output into runs and conflicts", () => {
  const { segments, eol } = parseMerge(sample);
  assert.equal(eol, true);
  assert.deepEqual(segments.map((s) => s.kind), ["same", "conflict", "same"]);
  assert.deepEqual(segments[1].ours, ["function f(x, msg) {", "  log(msg);"]);
  assert.deepEqual(segments[1].base, ["function f(x) {", "  log(\"hi\");"]);
  assert.equal(segments[1].theirs.length, 3);
  // A line of seven < in the file isn't a marker at size 15.
  assert.equal(parseMerge("<<<<<<< not a marker\nx\n").segments[0].kind, "same");
});

test("resolutions: accept, combine, ignore, edit, and the result text", () => {
  const { segments, eol } = parseMerge(sample);
  const c = segments[1];
  let st = fresh();
  assert.equal(isResolved(st), false);
  assert.deepEqual(chosen(c, st), c.base, "nothing taken shows Base");
  st = apply(st, "inc", "accept");
  assert.deepEqual([st.inc, st.cur, label(st)], [true, false, "Incoming"]);
  st = apply(st, "cur", "both");
  assert.equal(label(st), "Current + Incoming");
  assert.deepEqual(chosen(c, st), [...c.ours, ...c.theirs]);
  st = apply(st, "cur", "ignore");
  assert.equal(label(st), "Incoming");
  st = { ...st, custom: "function f(x, msg, v) {\n  log(msg);" };
  assert.equal(label(st), "Edited");
  assert.equal(result(segments, [st], eol), "a\nfunction f(x) {\nfunction f(x, msg, v) {\n  log(msg);\n}\nz\n");
  assert.deepEqual(chosen(c, { ...fresh(), custom: "" }), [], "an empty edit removes the lines");
});

test("sideRows line up both sides and fold long unchanged runs", () => {
  const long = Array.from({ length: 20 }, (_, i) => `l${i + 1}`);
  const segments = [{ kind: "same", lines: long }, { kind: "conflict", ours: ["o1"], base: ["b1"], theirs: ["t1", "t2"] }, { kind: "same", lines: ["end"] }];
  const rows = sideRows(segments);
  const fold = rows.find((r) => r.kind === "fold");
  assert.equal(fold.hidden, 14);
  const conflictRows = rows.filter((r) => r.kind === "line" && r.conflict === 0);
  assert.deepEqual(conflictRows.map((r) => [r.left, r.right, r.ln, r.rn]), [["t1", "o1", 21, 21], ["t2", null, 22, null]]);
  const last = rows[rows.length - 1];
  assert.deepEqual([last.left, last.ln, last.rn], ["end", 23, 22], "line numbers follow each side");
  assert.equal(sideRows(segments, new Set([0])).filter((r) => r.kind === "fold").length, 0, "an opened run shows whole");
  const res = resultRows(segments, [apply(fresh(), "inc", "accept")]);
  assert.deepEqual(res.filter((r) => r.conflict === 0 && r.kind === "line").map((r) => [r.text, r.n]), [["t1", 21], ["t2", 22]]);
});

test("against real git: merge-file --object-id on a conflicted merge", () => {
  const dir = mkdtempSync(join(tmpdir(), "ws-merge-"));
  const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@e", ...a], { cwd: dir, encoding: "utf8" });
  try {
    git("init", "-q", "-b", "main");
    writeFileSync(join(dir, "t.js"), "a\nfunction f(x) {\n  log(\"hi\");\n}\nz\n"); git("add", "-A"); git("commit", "-qm", "base");
    git("checkout", "-qb", "feat");
    writeFileSync(join(dir, "t.js"), "a\nfunction f(x, v) {\n  log(\"hi\");\n  if (v) log(v);\n}\nz\n"); git("commit", "-qam", "feat");
    git("checkout", "-q", "main");
    writeFileSync(join(dir, "t.js"), "a\nfunction f(x, msg) {\n  log(msg);\n}\nz\n"); git("commit", "-qam", "main");
    try { git("merge", "feat"); } catch { /* the conflict */ }
    const id = (n) => git("rev-parse", `:${n}:t.js`).trim();
    let out;
    try { out = git("merge-file", "-p", "--diff3", "--marker-size=15", "-L", "Current", "-L", "Base", "-L", "Incoming", "--object-id", id(2), id(1), id(3)); }
    catch (e) { out = e.stdout; }
    const { segments, eol } = parseMerge(out);
    assert.equal(segments.filter((s) => s.kind === "conflict").length, 1);
    const text = result(segments, [apply(fresh(), "cur", "accept")], eol);
    assert.equal(text, "a\nfunction f(x, msg) {\n  log(msg);\n}\nz\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
