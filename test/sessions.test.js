// History: the session scanner (run against a made-up home) and how a space's list is put together.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SCRIPT, resumeArgv, spaceHistory, spaceFolders } from "../mods/ws-history/sessions.js";


const lines = (...xs) => xs.map((x) => JSON.stringify(x)).join("\n") + "\n";

function fakeHome() {
  const home = mkdtempSync(join(tmpdir(), "ws-sessions-"));
  const proj = join(home, ".claude", "projects", "-work-my-app");
  mkdirSync(proj, { recursive: true });
  // Titled by the AI, renamed later: the rename wins.
  writeFileSync(join(proj, "c1.jsonl"), lines(
    { type: "user", cwd: "/work/my_app", message: { content: "<command-name>/clear</command-name>" } },
    { type: "user", cwd: "/work/my_app", message: { content: [{ type: "text", text: "Fix the login bug" }] } },
    { type: "ai-title", aiTitle: "Login bug" },
    { type: "custom-title", customTitle: "Renamed" },
  ));
  // No title: its first real prompt.
  writeFileSync(join(proj, "c2.jsonl"), lines({ type: "user", cwd: "/work/my_app", message: { content: "Add dark mode" } }));
  // Nothing said in it: left out.
  writeFileSync(join(proj, "c3.jsonl"), lines({ type: "mode", mode: "normal" }));
  // Same encoded folder, another real one (my-app vs my_app): left out.
  writeFileSync(join(proj, "c4.jsonl"), lines({ type: "user", cwd: "/work/my-app", message: { content: "Elsewhere" } }));
  const day = join(home, ".codex", "sessions", "2026", "11", "30");
  mkdirSync(day, { recursive: true });
  const meta = (id, cwd, extra = {}) => ({ type: "session_meta", payload: { id, cwd, thread_source: "user", originator: "codex-tui", ...extra } });
  writeFileSync(join(day, "rollout-a.jsonl"), lines(meta("x1", "/work/my_app")));
  writeFileSync(join(day, "rollout-b.jsonl"), lines(meta("x2", "/work/my_app"),
    { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "# AGENTS.md instructions for /work" }] } },
    { type: "event_msg", payload: { type: "user_message", message: "Write the tests" } }));
  writeFileSync(join(day, "rollout-c.jsonl"), lines(meta("x3", "/work/my_app", { thread_source: "subagent" })));
  writeFileSync(join(day, "rollout-d.jsonl"), lines(meta("x4", "/elsewhere")));
  writeFileSync(join(home, ".codex", "session_index.jsonl"), lines({ id: "x1", thread_name: "Old name" }, { id: "x1", thread_name: "Codex thread" }));
  const at = (f, s) => utimesSync(f, s, s);
  at(join(proj, "c1.jsonl"), 3000); at(join(proj, "c2.jsonl"), 1000); at(join(day, "rollout-a.jsonl"), 2000); at(join(day, "rollout-b.jsonl"), 500);
  // c2 is running now (this test's own pid, so alive); a dead pid doesn't count.
  mkdirSync(join(home, ".claude", "sessions"));
  writeFileSync(join(home, ".claude", "sessions", "1.json"), JSON.stringify({ pid: process.pid, sessionId: "c2" }));
  writeFileSync(join(home, ".claude", "sessions", "2.json"), JSON.stringify({ pid: 999999, sessionId: "c1" }));
  return home;
}

test("the scanner finds a folder's Claude Code and Codex sessions, newest first", () => {
  const home = fakeHome();
  const out = JSON.parse(execFileSync("python3", ["-c", SCRIPT, "/work/my_app/", "/nowhere"], { env: { ...process.env, HOME: home } }).toString());
  assert.deepEqual(out["/nowhere"], []);
  assert.deepEqual(out["/work/my_app/"].map((s) => [s.agent, s.id, s.title, s.at, s.live]), [
    ["claude", "c1", "Renamed", 3000000, false],
    ["codex", "x1", "Codex thread", 2000000, false],
    ["claude", "c2", "Add dark mode", 1000000, true],
    ["codex", "x2", "Write the tests", 500000, false],
  ]);
});

test("resumeArgv", () => {
  assert.deepEqual(resumeArgv({ agent: "claude", id: "c1" }), ["claude", "--resume", "c1"]);
  assert.deepEqual(resumeArgv({ agent: "codex", id: "x1" }), ["codex", "resume", "x1"]);
});

test("a space's history: both its folders, each session once, newest first", () => {
  const space = { id: "s1", machine: null, folder: "/work/app/", tabs: [{ id: "t1" }] };
  const ps = [{ tab: "t1", cwd: "/work/app/web" }];
  assert.deepEqual(spaceFolders(space, ps), ["/work/app", "/work/app/web"]);
  const history = {
    '[null,"/work/app"]': [{ agent: "claude", id: "a", title: "A", at: 1 }, { agent: "codex", id: "b", title: "B", at: 5 }],
    '[null,"/work/app/web"]': [{ agent: "claude", id: "a", title: "A", at: 1 }, { agent: "claude", id: "c", title: "C", at: 3 }],
    '["box","/work/app"]': [{ agent: "claude", id: "z", title: "Z", at: 9 }],
  };
  assert.deepEqual(spaceHistory(space, ps, history).map((s) => [s.id, s.folder]), [["b", "/work/app"], ["c", "/work/app/web"], ["a", "/work/app"]]);
});

test("History's rows: the shown space first, empty spaces left out, a filter over title and space", async () => {
  const { historyRows } = await import("../mods/ws-history/main.js");
  const sp = [
    { id: "a", name: "api", machine: null, folder: "/a", active: false, tabs: [] },
    { id: "b", name: "web", machine: null, folder: "/b", active: true, tabs: [] },
    { id: "c", name: "docs", machine: null, folder: "/c", active: false, tabs: [] },
  ];
  const history = {
    '[null,"/a"]': [{ agent: "codex", id: "1", title: "Fix login", at: 2 }],
    '[null,"/b"]': [{ agent: "claude", id: "2", title: "Dark mode", at: 1 }, { agent: "claude", id: "3", title: "Fix nav", at: 3 }],
  };
  const shape = (rows) => rows.map((r) => (r.kind === "head" ? `# ${r.w.name} ${r.n}` : r.s.id));
  assert.deepEqual(shape(historyRows(sp, [], history, "")), ["# web 2", "3", "2", "# api 1", "1"]);
  assert.deepEqual(shape(historyRows(sp, [], history, "fix")), ["# web 1", "3", "# api 1", "1"]);
  assert.deepEqual(shape(historyRows(sp, [], history, "api codex")), ["# api 1", "1"]);
});
