// Quick Open: listing a folder's files (git, ripgrep, find) and the fuzzy ranking.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LISTERS, parseList, splitLine, score, rank } from "../mods/ws-quickopen/files.js";

const has = (cmd) => { try { execFileSync("sh", ["-c", `command -v ${cmd}`], { stdio: "ignore" }); return true; } catch { return false; } };

function tree() {
  const root = mkdtempSync(join(tmpdir(), "ws-quickopen-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  for (const d of ["src/auth", "node_modules/dep"]) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, "src/auth/otp-input.tsx"), "");
  writeFileSync(join(root, "README.md"), "");
  writeFileSync(join(root, ".gitignore"), "node_modules\n");
  writeFileSync(join(root, "node_modules/dep/index.js"), "");
  return root;
}

for (const [cmd, args] of LISTERS) {
  test(`${cmd} lists the files, without .git and node_modules`, { skip: !has(cmd) }, () => {
    const root = tree();
    const files = parseList(execFileSync(cmd, args, { cwd: root, encoding: "utf8" })).sort();
    assert.deepEqual(files, [".gitignore", "README.md", "src/auth/otp-input.tsx"]);
  });
}

test("a line after a colon", () => {
  assert.deepEqual(splitLine("main.js:120"), { query: "main.js", line: 120 });
  assert.deepEqual(splitLine("main.js:12:4"), { query: "main.js", line: 12 });
  assert.deepEqual(splitLine("main"), { query: "main", line: 0 });
});

test("ranking: the name first, exact and prefix names on top, word starts", () => {
  const paths = ["mods/ws-files/main.js", "mods/ws-search/main.js", "lib/merge-editor.js", "README.md", "docs/main-notes/x.txt", "src/auth/otp-input.tsx"];
  assert.deepEqual(rank(paths, "main.js").map((m) => m.path).slice(0, 2).sort(), ["mods/ws-files/main.js", "mods/ws-search/main.js"]);
  assert.equal(rank(paths, "readme")[0].path, "README.md");
  assert.equal(rank(paths, "otp")[0].path, "src/auth/otp-input.tsx");
  assert.equal(rank(paths, "oi")[0].path, "src/auth/otp-input.tsx"); // o-tp i-nput
  assert.equal(rank(paths, "wsfmain")[0].path, "mods/ws-files/main.js"); // across the path
  assert.equal(score("README.md", "zzz"), null);
  assert.deepEqual(score("src/auth/otp-input.tsx", "otp").nameAt, [0, 1, 2]);
});
