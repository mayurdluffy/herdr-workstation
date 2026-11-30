// Search: the command, reading real ripgrep/grep output, the marks on a line, and replacing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { command, parse, matcher, ranges, preview, replaceLines, TOOLS } from "../mods/ws-search/find.js";

function tree() {
  const root = mkdtempSync(join(tmpdir(), "ws-search-"));
  mkdirSync(join(root, "src"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  mkdirSync(join(root, "node_modules"));
  writeFileSync(join(root, "node_modules", "dep.js"), "claude\n");
  writeFileSync(join(root, ".gitignore"), "node_modules\n");
  writeFileSync(join(root, "src", "a.js"), "const Claude = 1;\n  // claude here, claude there\nnothing\n");
  writeFileSync(join(root, "b:odd.md"), "# Claude\n");
  return root;
}
const run = (root, [cmd, args]) => {
  try { return execFileSync(cmd, args, { cwd: root, encoding: "utf8" }); }
  catch (e) { if (e.status === 1) return ""; throw e; }
};
const has = (cmd) => { try { execFileSync(cmd, ["--version"], { stdio: "ignore" }); return true; } catch { return false; } };

for (const tool of TOOLS) {
  test(`${tool}: finds lines by file, skips .git and node_modules, keeps odd names`, { skip: !has(tool) }, () => {
    const root = tree();
    const { files, count } = parse(run(root, command("claude", {}, tool)));
    const byPath = Object.fromEntries(files.map((f) => [f.path, f.lines.map((l) => l.line)]));
    assert.deepEqual(byPath, { "b:odd.md": [1], "src/a.js": [1, 2] });
    assert.equal(count, 3);
    assert.deepEqual(parse(run(root, command("Claude", { matchCase: true }, tool))).count, 2);
    assert.equal(parse(run(root, command("laude", { word: true }, tool))).count, 0);
    assert.equal(parse(run(root, command("laude", {}, tool))).count, 3);
    assert.deepEqual(parse(run(root, command("cl.ude", { regex: true }, tool))).count, 3);
    assert.deepEqual(parse(run(root, command("cl.ude", {}, tool))).count, 0);
  });
}

test("parse stops at the limit and says so", () => {
  const out = Array.from({ length: 10 }, (_, i) => `f.txt\0${i + 1}:x`).join("\n");
  const r = parse(out, 4);
  assert.equal(r.count, 4);
  assert.equal(r.limited, true);
});

test("marks: case, whole words, plain text with regex characters", () => {
  assert.deepEqual(ranges("Claude claude", matcher("claude", {})), [[0, 6], [7, 13]]);
  assert.deepEqual(ranges("Claude claude", matcher("claude", { matchCase: true })), [[7, 13]]);
  assert.deepEqual(ranges("cat category cat_x cat", matcher("cat", { word: true })), [[0, 3], [19, 22]]);
  assert.deepEqual(ranges("a.b axb", matcher("a.b", {})), [[0, 3]]);
  assert.equal(matcher("(", { regex: true }), null);
});

test("preview drops the indent and leads up to a far match", () => {
  const text = "    " + "x".repeat(80) + "HIT" + " tail";
  const pieces = preview(text, ranges(text, matcher("hit", {})));
  assert.equal(pieces[0].text, "…");
  assert.equal(pieces.find((p) => p.hit).text, "HIT");
  assert.deepEqual(preview("  ab", ranges("  ab", matcher("b", {}))), [{ text: "a", hit: false }, { text: "b", hit: true }]);
});

test("replace: only the found lines, CRLF kept, $ groups in regex mode only", () => {
  const re = matcher("foo", {});
  assert.deepEqual(replaceLines("foo\r\nfoo Foo\r\nfoo\r\n", [2], re, "$1bar", false), { text: "foo\r\n$1bar $1bar\r\nfoo\r\n", count: 2 });
  const rx = matcher("(\\w+)@(\\w+)", { regex: true });
  assert.deepEqual(replaceLines("a@b c@d\n", [1], rx, "$2@$1 $$", true), { text: "b@a $ d@c $\n", count: 2 });
});
