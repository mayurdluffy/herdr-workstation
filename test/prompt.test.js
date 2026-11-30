import test from "node:test";
import assert from "node:assert/strict";
import { promptArgs, promptTarget } from "../mods/ws-prompt/prompt.js";
import { completionAt, completionRows, completionText } from "../mods/ws-prompt/completion.js";
import { CATALOG_RUNNER } from "../mods/ws-prompt/catalog.js";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

test("the composer targets the displayed chat in the current space and tab", () => {
  const focus = { space: "one", tab: "chat", terminal: "t1" };
  const first = { space: "one", tab: "chat", address: "t1" };
  const second = { ...first, address: "remote/t2" };
  const elsewhere = { ...first, space: "two", address: "t3" };
  assert.equal(promptTarget({ ...focus, shown: second.address }, [first, second, elsewhere]), second);
  assert.equal(promptTarget({ ...focus, terminal: null }, [first, second, elsewhere]), null);
  assert.equal(promptTarget({ ...focus, terminal: null }, [first, elsewhere]), first);
  assert.equal(promptTarget(focus, [elsewhere]), null);
});

test("file completion uses the caret and replaces the rest of the same token", () => {
  const text = "Review 😀 @src/old.js and test it.";
  const caret = text.indexOf("old") + 2;
  assert.deepEqual(completionAt(text, { start: caret, end: caret }), {
    kind: "file", start: text.indexOf("@"), end: text.indexOf(" and"), query: "src/ol",
  });
  assert.equal(completionAt("name@example", { start: 12, end: 12 }), null);
  assert.equal(completionAt("Review @src", { start: 8, end: 11 }), null);
  const results = completionRows({ kind: "file", query: "oi" }, ["README.md", "src/otp-input.tsx"], null);
  assert.deepEqual(results[0], { label: "otp-input.tsx", detail: "src", value: "src/otp-input.tsx" });
  assert.equal(completionText("file", "src/app.ts", ""), "@src/app.ts ");
  assert.equal(completionText("file", "docs/a b.md", " and"), "@`docs/a b.md`");
});

test("slash suggestions are offered at the start and fit the recipient", () => {
  assert.deepEqual(completionAt("/mod", { start: 4, end: 4 }), { kind: "command", start: 0, end: 4, query: "mod" });
  assert.equal(completionAt("read /tmp/file", { start: 14, end: 14 }), null);
  assert.deepEqual(completionRows({ kind: "command", query: "re" }, null, { app: "codex" }).map(row => row.value), ["/review", "/resume"]);
  assert.deepEqual(completionRows({ kind: "command", query: "re" }, null, { program: { key: "claude" } }).map(row => row.value), ["/resume"]);
  assert.deepEqual(completionRows({ kind: "command", query: "" }, null, null), []);
});

test("installed skills complete with the target agent's invocation", () => {
  const entries = [{ name: "grill-with-docs", kind: "Skill", value: "$grill-with-docs", detail: "Ask about a plan" }];
  const token = completionAt("/grill", { start: 6, end: 6 });
  const row = completionRows(token, [], { app: "codex" }, entries)[0];
  assert.equal(row.value, "$grill-with-docs");
  assert.equal(completionText(token.kind, row.value, "", row.kind), "$grill-with-docs ");
  assert.equal(completionAt("Use $grill", { start: 10, end: 10 }).kind, "skill");
  const opencode = [{ name: "grill-with-docs", kind: "Skill", value: "@grill-with-docs" }];
  const mention = completionRows({ kind: "file", query: "grill" }, [], { app: "opencode" }, opencode)[0];
  assert.equal(completionText("file", mention.value, "", mention.kind), "@grill-with-docs ");
});

test("Claude catalog finds personal and project skills, nested commands, and filters hidden entries", t => {
  const root = mkdtempSync(join(tmpdir(), "ws-prompt-catalog-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const user = join(root, "claude");
  const cwd = join(root, "project");
  const write = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
  write(join(user, "skills", "grill-with-docs", "SKILL.md"), "---\nname: grill-with-docs\ndescription: Review a plan\n---\nSKILL_BODY_SENTINEL");
  write(join(cwd, ".claude", "skills", "extra", "SKILL.md"), "---\nname: test-extra-skill\n---\n");
  write(join(cwd, ".claude", "commands", "team", "verify.md"), "Check the changes.");
  write(join(user, "skills", "hidden", "SKILL.md"), "---\nuser-invocable: false\n---\n");
  write(join(user, "skills", "off", "SKILL.md"), "---\nname: off\n---\n");
  write(join(cwd, ".claude", "settings.local.json"), JSON.stringify({ skillOverrides: { off: "off" } }));
  const output = execFileSync(process.execPath, ["-e", CATALOG_RUNNER, "claude"], {
    cwd, env: { ...process.env, HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: user, PATH: "" }, encoding: "utf8",
  });
  const rows = JSON.parse(output).entries;
  assert.equal(rows.find(row => row.value === "/grill-with-docs").detail, "Review a plan");
  assert.ok(rows.some(row => row.value === "/test-extra-skill"));
  assert.ok(rows.some(row => row.value === "/team:verify"));
  assert.ok(rows.every(row => !["/hidden", "/off"].includes(row.value)));
  assert.ok(!output.includes("SKILL_BODY_SENTINEL"));
});

test("the composer passes literal Markdown without excluding chats that just finished", () => {
  const text = "--heading\n\n- Café\n\t- `$(date)`\n";
  assert.deepEqual(promptArgs("remote/t2", text).args, ["send", "--", "remote/t2", text]);
  assert.ok(promptArgs("t1", " \n").error);
  assert.ok(promptArgs("t1", "! ").error);
  assert.deepEqual(promptArgs("t1", "!git status --short").args, ["send", "--", "t1", "!git status --short"]);
  assert.ok(promptArgs("t1", "text\u001b[201~").error);
  assert.ok(promptArgs("t1", "字".repeat(40000)).error);
  assert.ok(promptArgs("t1", "line\r\nline").args);
});

test("file picks preserve prose punctuation and leave Markdown code alone", () => {
  const token = completionAt("Read @app, please", { start: 9, end: 9 });
  assert.equal(token.end, 9);
  for (const text of ["Example `run @app", "~~~js\nuse @app"]) {
    assert.equal(completionAt(text, { start: text.length, end: text.length }), null);
  }
  const skills = Array.from({ length: 80 }, (_, i) => ({ name: "application" + i, value: "@application" + i }));
  const rows = completionRows(token, ["app"], { app: "opencode" }, skills);
  assert.equal(rows[0].value, "app");
});

test("OpenCode resolves path IDs from configured local JSONC sources", t => {
  const cwd = mkdtempSync(join(tmpdir(), "ws-opencode-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "custom", "release"), { recursive: true });
  writeFileSync(join(cwd, "opencode.jsonc"), '{ // local skills\n "skills": ["./custom",], }');
  writeFileSync(join(cwd, "custom", "release", "SKILL.md"), "---\nname: Publish\n---\n");
  const data = execFileSync(process.execPath, ["-e", CATALOG_RUNNER, "opencode"], {
    cwd, env: { HOME: cwd, PATH: "" }, encoding: "utf8",
  });
  assert.ok(JSON.parse(data).entries.some(row => row.value === "@release"));
  assert.equal(completionText("file", "docs/a b.md", "", null, "gemini"), "@docs/a\\ b.md ");
});
