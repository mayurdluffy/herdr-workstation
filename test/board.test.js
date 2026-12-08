// Board: the orchestrator's files (.scratch/<spec>/issues, progress.md, .git/hc-workers) read into lanes.
// The fixtures are the shapes real specs have: ready-for-agent, "done (user verified …)", `13 (Title), 14`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stub } from "./stubs/herdr.js";
import Board from "../mods/ws-board/main.js";
import { GATHER, parseGather, parseBlockers, parseTicket, parseTable, parseResume, stateOf, workerNames, sortWorkers, staleNotes, buildSpec, buildSpecs, workerLive, ago, workerTickets, followUp } from "../mods/ws-board/board.js";

const ticket = (n, title, blocked, status, extra = "") =>
  `# ${n}: ${title}\n\nSpec: \`../spec.md\`\n\n**What to build:** something.\n\n**Blocked by:** ${blocked}\n\n**Status:** ${status}\n${extra}\n- [ ] a box\n`;

const PROGRESS = `# Progress: demo

| Ticket | Wave | Worker (model, effort) | Status | Commit |
| --- | --- | --- | --- | --- |
| 01 calculator schema | 1 | alpha (gpt-6-luna, high) | in-progress | |
| 02 seed | 2 | | ready-for-agent | |
| 03 pricing module | 3 | | ready-for-agent | |
| 04 kitchen funnel | 4 | | ready-for-agent | |
| 05 wardrobe funnel | 4 | | ready-for-agent | |
| 06 whole-suite check | 5 | | ready-for-agent | |

## Resume
- State (2026-12-05): spec and tickets ready.
- Next action: wait for alpha (watcher), then review ticket 01.
- Workers: alpha -> 01; others idle; tab built: yes
- Waiting on user: whether to commit the baseline first.

## Resume (orchestrator-2)
- Next action: this second one is ignored.
`;

/** A repository with one spec in flight, one finished, and two workers' terminals. */
function fakeRepo() {
  const root = mkdtempSync(join(tmpdir(), "ws-board-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  const spec = join(root, ".scratch", "demo", "issues");
  mkdirSync(spec, { recursive: true });
  const t = [
    ["01-schema.md", ticket("01", "Calculator schema", "None (can start immediately)", "in-progress")],
    ["02-seed.md", ticket("02", "Seed", "01", "ready-for-agent")],
    ["03-pricing.md", ticket("03", "Pricing module", "01, 02", "ready-for-agent")],
    ["04-kitchen.md", ticket("04", "Kitchen funnel", "03", "ready-for-agent")],
    ["05-wardrobe.md", ticket("05", "Wardrobe funnel", "03", "ready-for-agent")],
    ["06-suite.md", ticket("06", "Whole-suite check", "04, 05", "ready-for-agent")],
  ];
  for (const [f, text] of t) writeFileSync(join(spec, f), text);
  writeFileSync(join(root, ".scratch", "demo", "progress.md"), PROGRESS);
  const old = join(root, ".scratch", "old", "issues");
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, "01-x.md"), ticket("01", "Old", "None", "done (user verified 2026-11-23)"));
  const past = new Date(Date.now() - 30 * 86400000);
  utimesSync(join(old, "01-x.md"), past, past);
  mkdirSync(join(root, ".git", "hc-workers"), { recursive: true });
  writeFileSync(join(root, ".git", "hc-workers", "alpha.t"), "t10d\n");
  writeFileSync(join(root, ".git", "hc-workers", "beta.t"), "t10f");
  return root;
}
const gather = (root) => parseGather(execFileSync("sh", ["-c", GATHER, "board", root], { encoding: "utf8" }));

test("blockers: ids only, from every shape specs write them", () => {
  assert.deepEqual(parseBlockers("None (can start immediately)"), []);
  assert.deepEqual(parseBlockers("None (53 is done; 5a is folded in: its code moved)"), []);
  assert.deepEqual(parseBlockers("13 (Inbox on the simulated channel)"), ["13"]);
  assert.deepEqual(parseBlockers("07 (Invites and roles), 13 (Inbox on the simulated channel)"), ["07", "13"]);
  assert.deepEqual(parseBlockers("01, 02, 03"), ["01", "02", "03"]);
  assert.deepEqual(parseBlockers("41 (done)"), ["41"]);
  assert.deepEqual(parseBlockers("40–43 (every other Part 2 ticket)"), ["40", "41", "42", "43"]);
  assert.deepEqual(parseBlockers("05a, 05b"), ["05a", "05b"]);
  assert.deepEqual(parseBlockers("**None**"), []);
});

test("status words become a handful of states", () => {
  const s = (x) => stateOf(x);
  assert.equal(s("done"), "done");
  assert.equal(s("done (user verified 2026-11-23)"), "done");
  assert.equal(s("**in-progress**"), "working");
  assert.equal(s("in-review"), "review");
  assert.equal(s("reviewed"), "reviewed");
  assert.equal(s("awaiting-user"), "you");
  assert.equal(s("ready-for-human"), "you");
  assert.equal(s("ready-for-agent"), "todo");
  assert.equal(s(""), "todo");
});

test("a ticket's title, blockers and status come from its first lines", () => {
  const p = parseTicket("16-conversation-statuses.md", ticket("16", "Conversation statuses", "13 (Inbox on the simulated channel)", "done"));
  assert.deepEqual(p, { id: "16", title: "Conversation statuses", status: "done", blockedBy: ["13"] });
  // `# 06 Profile settings` (no colon) and a title with no number at all
  assert.equal(parseTicket("06-profile.md", "# 06 Profile settings\n").title, "Profile settings");
  assert.deepEqual(parseTicket("07-x.md", "# Just a title\n"), { id: "07", title: "Just a title", status: null, blockedBy: null });
});

test("the progress table: wave, worker and status by column, rows without a ticket number skipped", () => {
  const rows = parseTable(`${PROGRESS}\n| lint fix FlowGroupNodeView | 1 | gamma | done | 5184ebe |\n| 08 | direct | orchestrator session (no worker) | done | abc |`);
  assert.equal(rows.size, 7);
  assert.deepEqual(rows.get("1"), { title: "calculator schema", wave: 1, worker: "alpha (gpt-6-luna, high)", status: "in-progress", commit: "" });
  assert.equal(rows.get("8").wave, null, "'direct' is no wave");
  assert.deepEqual(workerNames("alpha (gpt-6-luna, high)"), ["alpha"]);
  assert.deepEqual(workerNames("zeta (Node side), eta (Python service, compose)"), ["zeta", "eta"]);
  assert.deepEqual(workerNames("alpha (was w1)"), ["alpha"]);
  assert.deepEqual(workerNames(""), []);
});

test("Resume: the first Next action, Waiting on user and Workers", () => {
  const r = parseResume(PROGRESS);
  assert.equal(r.next, "wait for alpha (watcher), then review ticket 01.");
  assert.equal(r.waiting, "whether to commit the baseline first.");
  assert.equal(r.workers, "alpha -> 01; others idle; tab built: yes");
  assert.deepEqual(parseResume("- Next action: not under a Resume heading"), {});
  assert.equal(parseResume("## Resume\n- **Next action:** bold one\n").next, "bold one");
});

test("GATHER reads a repository, and buildSpec puts each ticket in its lane", () => {
  const root = fakeRepo();
  const { workers, specs } = gather(root);
  assert.deepEqual(workers, { alpha: "t10d", beta: "t10f" });
  assert.deepEqual(specs.map((s) => s.name).sort(), ["demo", "old"]);
  const demo = buildSpec(specs.find((s) => s.name === "demo"));
  const ids = (lane) => demo.lanes[lane].map((t) => t.id);
  assert.deepEqual(ids("working"), ["01"]);
  assert.deepEqual(ids("ready"), [], "02 waits on 01, which is still running");
});

test("blocked means a blocker that is not done; ready means none is", () => {
  const root = fakeRepo();
  const demo = buildSpec(gather(root).specs.find((s) => s.name === "demo"));
  assert.deepEqual(demo.lanes.ready.map((t) => t.id), [], "everything else waits on 01");
  assert.deepEqual(demo.lanes.blocked.map((t) => t.id), ["02", "03", "04", "05", "06"]);
  const three = demo.lanes.blocked.find((t) => t.id === "03");
  assert.deepEqual(three.waitingOn, [{ id: "01", state: "working" }, { id: "02", state: "todo" }]);
  assert.equal(demo.lanes.working[0].workers[0], "alpha");
  assert.deepEqual(demo.lanes.working[0].unblocks, ["02", "03"], "01 holds up 02 and 03 directly");
  assert.equal(demo.lanes.working[0].wave, 1);
  assert.deepEqual(demo.wave, { n: 1, done: 0, total: 1 });
  assert.equal(demo.done, 0); assert.equal(demo.total, 6);
});

test("when a ticket finishes, what it blocked becomes ready (the next wave: at most four)", () => {
  const raw = { name: "x", mtime: 0, progress: "", tickets: [
    { file: "01-a.md", head: ticket("01", "A", "None", "done") },
    ...["02", "03", "04", "05", "06"].map((n) => ({ file: `${n}-t.md`, head: ticket(n, `T${n}`, "01", "ready-for-agent") })),
    { file: "07-z.md", head: ticket("07", "Z", "02, 99", "ready-for-agent") },
  ] };
  const b = buildSpec(raw);
  assert.deepEqual(b.lanes.ready.map((t) => t.id), ["02", "03", "04", "05", "06"]);
  assert.deepEqual(b.next, ["02", "03", "04", "05"]);
  const z = b.lanes.blocked[0];
  assert.deepEqual(z.waitingOn, [{ id: "02", state: "todo" }]);
  assert.deepEqual(z.outside, ["99"], "a blocker from another spec is shown, not waited on");
});

test("awaiting-user and reviewed tickets are their own lanes; the table wins over a stale ticket line", () => {
  const raw = { name: "x", mtime: 0, tickets: [
    { file: "01-a.md", head: ticket("01", "A", "None", "awaiting-user") },
    { file: "02-b.md", head: ticket("02", "B", "None", "reviewed") },
    { file: "03-c.md", head: ticket("03", "C", "None", "ready-for-agent") },
    { file: "04-d.md", head: ticket("04", "D", "None", "done") },
  ], progress: "| Ticket | Wave | Worker | Status | Commit |\n|---|---|---|---|---|\n| 03 c | 2 | beta (x) | in-progress | |\n| 04 d | 2 | | in-progress | |\n" };
  const b = buildSpec(raw);
  assert.deepEqual(b.lanes.you.map((t) => t.id), ["01"]);
  assert.deepEqual(b.lanes.review.map((t) => t.id), ["02"]);
  assert.deepEqual(b.lanes.working.map((t) => t.id), ["03"], "the table says it is running");
  assert.deepEqual(b.lanes.done.map((t) => t.id), ["04"], "the ticket's own done stands");
});

test("a spec that is only a table still gets its lanes; unfinished, newest spec first", () => {
  const only = buildSpec({ name: "journal", mtime: 5, tickets: [], progress: "| Ticket | Wave | Worker | Status | Commit |\n|--|--|--|--|--|\n| 01 first | 1 | alpha | done | abc |\n| 02 second | 2 | beta | in-progress | |\n" });
  assert.equal(only.total, 2);
  assert.deepEqual(only.lanes.working.map((t) => t.title), ["second"]);
  const { specs } = gather(fakeRepo());
  assert.deepEqual(buildSpecs(specs).map((b) => b.name), ["demo", "old"], "the finished spec goes last");
});

test("workers are listed as the orchestrator names them: alpha, beta, gamma, delta…", () => {
  assert.deepEqual(sortWorkers(["zeta", "alpha", "gamma", "eta", "beta", "iota", "delta", "theta", "epsilon"]),
    ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta", "iota"]);
  assert.deepEqual(sortWorkers(["orch-a", "gamma", "Alpha", "helper"]), ["Alpha", "gamma", "helper", "orch-a"], "other names follow, A to Z");
});

const done = (id, commit = "4201d80") => ({ id, key: id.replace(/^0+/, ""), state: "done", commit });
const started = (id) => ({ id, key: id.replace(/^0+/, ""), state: "working", commit: "" });

test("the orchestrator's notes are called out of date when the table has moved past them", () => {
  // The real case: the table says 01 is committed and 02 running; the notes still ask for the go-ahead.
  const notes = { next: "on the user's go-ahead, commit ticket 01 (commit skill), set it to done, then start wave 2", waiting: "go-ahead to commit ticket 01 and start ticket 02; whether to commit the baseline first." };
  assert.equal(staleNotes(notes, [done("01"), started("02")]), "01 is committed (4201d80), and they still say to commit it");
  assert.equal(staleNotes({ waiting: "go-ahead to start ticket 02" }, [started("02")]), "02 has already started, and they still say to start it");
  assert.equal(staleNotes({ state: "ticket 01 reviewed; passed. Not committed." }, [done("01")]), null, "a period ends the sentence: Not committed is not about 01");
  assert.equal(staleNotes({ state: "ticket 01 is not committed" }, [done("01")]), "01 is committed (4201d80), and they still say to commit it");
  // Not stale: nothing contradicts the table.
  assert.equal(staleNotes({ next: "go-ahead to commit ticket 01" }, [{ ...done("01"), commit: "" }]), null, "no commit recorded yet: the notes may be right");
  assert.equal(staleNotes({ next: "commit ticket 02 and wave 1 work" }, [done("01")]), null, "the number must follow the verb");
  assert.equal(staleNotes({ next: "wait for alpha, then review ticket 01" }, [started("01")]), null);
  assert.equal(staleNotes({}, [done("01")]), null);
});

test("what waits on you comes from the tickets: awaiting-user and reviewed ones, not the notes", () => {
  const raw = { name: "x", mtime: 0, tickets: [
    { file: "01-a.md", head: ticket("01", "A", "None", "awaiting-user") },
    { file: "02-b.md", head: ticket("02", "B", "None", "reviewed") },
    { file: "03-c.md", head: ticket("03", "C", "None", "in-review") },
    { file: "04-d.md", head: ticket("04", "D", "None", "done") },
  ], progress: "| Ticket | Wave | Worker | Status | Commit |\n|--|--|--|--|--|\n| 04 d | 1 | | done | abc1234 |\n\n## Resume\n- Waiting on user: go-ahead to commit ticket 04\n" };
  const b = buildSpec(raw);
  assert.deepEqual(b.needsYou.map((c) => c.id), ["01", "02"], "in-review is the orchestrator's, not yours");
  assert.equal(b.stale, "04 is committed (abc1234), and they still say to commit it");
  assert.deepEqual(b.signature.split("|").sort(), ["1:you", "2:reviewed", "3:review", "4:done"], "every ticket's state, in the table's order");
});

// An approved follow-up reopens a committed ticket of an earlier wave while the next wave runs.
const reopened = () => buildSpec({ name: "x", mtime: 0, tickets: [
  { file: "02-b.md", head: ticket("02", "B", "None", "in-progress") },
  { file: "06-f.md", head: ticket("06", "F", "None", "reviewed") },
], progress: "| Ticket | Wave | Worker | Status | Commit |\n|--|--|--|--|--|\n| 01 a | 1 | alpha (m) | done | f35fce0 |\n| 02 b | 2 | alpha (m) | in-progress | |\n| 06 f | 1 | beta (m) | reviewed | a4896e4 |\n" });

test("a reviewed ticket is finished work: its worker is not on it any more", () => {
  assert.deepEqual(workerTickets(reopened().lanes), { alpha: ["02"] });
});

test("the wave shown is the one running, not the one a reopened ticket came from", () => {
  assert.deepEqual(reopened().wave, { n: 2, done: 0, total: 1 });
});

test("a reviewed ticket that already has a commit waits only for its follow-up", () => {
  const b = reopened();
  assert.equal(followUp(b.needsYou[0]), true);
  assert.equal(followUp({ state: "reviewed", commit: "" }), false);
  assert.equal(followUp({ state: "done", commit: "a4896e4" }), false);
});

test("a worker is working, idle (its pane waits), or gone", () => {
  const terminals = [{ address: "t10d", status: "working" }, { address: "t10f" }];
  assert.equal(workerLive("t10d", terminals), "working");
  assert.equal(workerLive("t10f", terminals), "idle");
  assert.equal(workerLive("t99", terminals), "gone");
  assert.equal(ago(Date.now() - 3 * 3600000), "3h");
});

// ---------- the panel, following the files live ----------

const until = async (fn, ms = 4000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (fn()) return true; await new Promise((r) => setTimeout(r, 15)); } return false; };
const panelCx = () => { const cx = { notified: 0, notify() { cx.notified++; }, spawn: (fn) => fn(cx), sleep: () => new Promise(() => {}), timer: { every() {} } }; return cx; };

test("the panel shows the spec being worked on and follows a change the watch heard", async () => {
  stub.reset();
  const root = fakeRepo();
  stub.spaces = [{ id: "s1", active: true, folder: root, machine: null }];
  const t = new Board(), cx = panelCx();
  t.init({}, cx);
  t.tick(cx);
  assert.ok(await until(() => t.data), "read once");
  assert.equal(t.current().name, "demo", "the unfinished spec, not the finished one");
  assert.deepEqual(t.current().lanes.working.map((c) => c.id), ["01"]);
  assert.deepEqual(stub.shared.get("ws.board"), { you: 0 });

  // The orchestrator marks 01 as waiting on the user. With nothing heard, a tick inside the poll interval reads nothing.
  const f = join(root, ".scratch", "demo", "issues", "01-schema.md");
  writeFileSync(f, ticket("01", "Calculator schema", "None", "awaiting-user"));
  t.tick(cx);
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(t.current().lanes.working.map((c) => c.id), ["01"], "not re-read without a change or the interval");

  // The watch hears it: the next tick (the throttle allows one a moment after the last read) reloads.
  t.dirty = true; t.at = Date.now() - 1000;
  t.tick(cx);
  assert.ok(await until(() => t.current().lanes.you.length === 1), "moved to Needs you");
  assert.deepEqual(stub.shared.get("ws.board"), { you: 1 }, "the tab's badge counts it");
  assert.equal(t.dirty, false);

  // 02 is still blocked by 01; finishing 01 frees it.
  writeFileSync(f, ticket("01", "Calculator schema", "None", "done"));
  t.dirty = true; t.at = 0;
  t.tick(cx);
  assert.ok(await until(() => t.current().lanes.done.length === 1));
  assert.deepEqual(t.current().lanes.ready.map((c) => c.id), ["02"], "02's only blocker is done: it is ready");
  assert.deepEqual(stub.shared.get("ws.board"), { you: 0 });
});

test("the panel marks the orchestrator's notes when the tickets change and they don't", async () => {
  stub.reset();
  const root = fakeRepo();
  stub.spaces = [{ id: "s1", active: true, folder: root, machine: null }];
  const t = new Board(), cx = panelCx();
  t.init({}, cx);
  t.tick(cx);
  assert.ok(await until(() => t.data));
  const b = () => t.current();
  assert.equal(t.behind(b()), null, "nothing has changed yet");
  // A ticket changes; the Resume text is the same as before.
  writeFileSync(join(root, ".scratch", "demo", "issues", "01-schema.md"), ticket("01", "Calculator schema", "None", "done"));
  t.dirty = true; t.at = 0; t.tick(cx);
  assert.ok(await until(() => b().lanes.done.length === 1));
  assert.equal(t.behind(b()), null, "not at once: the orchestrator may be about to write its notes");
  t.notes[`${root}|demo`].sigAt = Date.now() - 61000;
  assert.equal(t.behind(b()), "the tickets have changed since they were written");
  // It writes its notes: marked no more.
  const f = join(root, ".scratch", "demo", "progress.md");
  writeFileSync(f, PROGRESS.replace("then review ticket 01.", "then review ticket 02."));
  t.dirty = true; t.at = 0; t.tick(cx);
  assert.ok(await until(() => t.behind(b()) === null));
});

test("a ticket marked awaiting-user stops waiting on you once the orchestrator is working again", async () => {
  stub.reset();
  const root = fakeRepo();
  const f = join(root, ".scratch", "demo", "issues", "01-schema.md");
  writeFileSync(f, ticket("01", "Calculator schema", "None", "awaiting-user"));
  const asked = Date.now() - 60000;                                  // the ticket was marked a minute ago
  utimesSync(f, new Date(asked), new Date(asked));
  stub.spaces = [{ id: "s1", active: true, folder: root, machine: null }];
  const t = new Board(), cx = panelCx();
  t.init({}, cx);
  t.tick(cx);
  assert.ok(await until(() => t.data));
  const waiting = () => t.asks(t.current()).waiting.map((c) => c.id), answered = () => t.asks(t.current()).answered.map((c) => c.id);
  const agent = (over) => ({ space: "s1", address: "t3q", status: "working", since: asked + 30000, ...over });

  assert.deepEqual(waiting(), ["01"], "no orchestrator working: it waits on you");
  assert.deepEqual(stub.shared.get("ws.board"), { you: 1 });

  stub.agents = [agent()];                                            // it went back to work after the ask: you replied
  assert.deepEqual([waiting(), answered()], [[], ["01"]]);
  const lanes = t.lanesOf(t.current());
  assert.deepEqual([lanes.you.map((c) => c.id), lanes.working.map((c) => c.id)], [[], ["01"]], "shown In progress, not Needs you");
  t.tick(cx);
  assert.deepEqual(stub.shared.get("ws.board"), { you: 0 }, "the tab's dot goes out");

  stub.agents = [agent({ since: asked - 30000 })];                    // it was already working when it asked, and still is
  assert.deepEqual(waiting(), ["01"], "it asked and kept working: still waiting on you");
  stub.agents = [agent({ address: "t10d" })];                         // a worker working is not the orchestrator
  assert.deepEqual(waiting(), ["01"], "workers don't count");
  stub.agents = [agent({ space: "s2" })];                             // another space's agent
  assert.deepEqual(waiting(), ["01"]);
  stub.agents = [agent({ status: "idle" })];                          // stopped again: asking
  assert.deepEqual(waiting(), ["01"]);
  stub.agents = [agent({ since: null })];                             // no time to compare: don't hide an ask
  assert.deepEqual(waiting(), ["01"]);
  t.tick(cx);
  assert.deepEqual(stub.shared.get("ws.board"), { you: 1 }, "back on");
});

test("the notes' wait line is written before you replied when the orchestrator has worked since", async () => {
  stub.reset();
  const root = fakeRepo();
  const f = join(root, ".scratch", "demo", "progress.md"), past = new Date(Date.now() - 60000);
  utimesSync(f, past, past);
  stub.spaces = [{ id: "s1", active: true, folder: root, machine: null }];
  const t = new Board(), cx = panelCx();
  t.init({}, cx);
  t.tick(cx);
  assert.ok(await until(() => t.data));
  assert.equal(t.current().resume.waiting, "whether to commit the baseline first.");
  assert.equal(t.answered(t.current().progressAt), false);
  stub.agents = [{ space: "s1", address: "t3q", status: "working", since: Date.now() - 10000 }];
  assert.equal(t.answered(t.current().progressAt), true, "it has worked since the notes were written");
});

test("the orchestrator's notes keep every line, and each file's time is read", () => {
  const r = parseResume(`## Resume
- State (2026-12-05): ticket 02 built.
- Next action: run the seed.
- Workers: all idle
- Waiting on user: who runs it.
- Uncommitted on purpose: scripts/seed.ts
- Notes: seed only against staging.
`);
  assert.deepEqual(r, { state: "ticket 02 built.", next: "run the seed.", workers: "all idle", waiting: "who runs it.", uncommitted: "scripts/seed.ts", notes: "seed only against staging." });
  const { specs } = gather(fakeRepo());
  const demo = specs.find((x) => x.name === "demo");
  assert.ok(demo.mtimes["progress.md"] > 0 && demo.mtimes["01-schema.md"] > 0);
  const b = buildSpec(demo);
  assert.equal(b.progressAt, demo.mtimes["progress.md"]);
  assert.equal(b.lanes.working[0].mtime, demo.mtimes["01-schema.md"]);
});

test("a worker's live status shows only on the ticket it is on now, not on ones it finished", async () => {
  stub.reset();
  const root = fakeRepo();
  writeFileSync(join(root, ".scratch", "demo", "issues", "02-seed.md"), ticket("02", "Seed", "01", "in-progress"));
  const dir = join(root, ".scratch", "demo");
  writeFileSync(join(dir, "progress.md"), `| Ticket | Wave | Worker | Status | Commit |\n|--|--|--|--|--|\n| 01 a | 1 | alpha (m) | done | abc1234 |\n| 02 seed | 2 | alpha (m) | in-progress | |\n| 03 c | 2 | beta (m) | in-review | |\n`);
  writeFileSync(join(dir, "issues", "03-c.md"), ticket("03", "C", "None", "in-review"));
  writeFileSync(join(dir, "issues", "01-schema.md"), ticket("01", "Calculator schema", "None", "done"));
  stub.spaces = [{ id: "s1", active: true, folder: root, machine: null }];
  const t = new Board(), cx = panelCx();
  t.init({}, cx);
  t.tick(cx);
  assert.ok(await until(() => t.data));
  const on = t.currentTickets(t.current());
  assert.deepEqual(on, { alpha: "02", beta: "03" }, "alpha's 01 is done: only 02 is hers now");
});

test("the panel starts over in another repository and keeps the person's choice of spec per repository", async () => {
  stub.reset();
  const a = fakeRepo(), b = mkdtempSync(join(tmpdir(), "ws-board-empty-"));
  stub.spaces = [{ id: "s1", active: true, folder: a, machine: null }];
  const t = new Board(), cx = panelCx();
  t.init({}, cx);
  t.tick(cx);
  assert.ok(await until(() => t.data));
  t.choose("old", cx);
  assert.equal(t.current().name, "old");
  assert.deepEqual(stub.shared.get("ws.board"), { you: 0 });
  stub.spaces = [{ id: "s2", active: true, folder: b, machine: null }];
  t.tick(cx);
  assert.equal(t.data, null, "the other repository's specs are gone at once");
  assert.ok(await until(() => t.data));
  assert.equal(t.current(), null, "no .scratch there: nothing to show");
  stub.spaces = [{ id: "s1", active: true, folder: a, machine: null }];
  t.tick(cx);
  assert.ok(await until(() => t.data?.boards.length === 2));
  assert.equal(t.current().name, "old", "back in the first one, its choice is still there");
});
