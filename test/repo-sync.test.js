// One repository for every panel: the branch signal, comments that remember their branch, and the
// PRs list narrowed to the checked-out branch.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { stub } from "./stubs/herdr.js";
import { repoHead, currentBranch, setRepoHead, announceChange, changedAt, watchChanges, watchBranch } from "../lib/repo-sync.js";
import { addComment, fromOtherBranch } from "../lib/comments.js";
import Prs from "../mods/ws-prs/main.js";

beforeEach(() => stub.reset());

/** A stand-in for cx whose timer the test ticks by hand. */
const clock = () => { const cx = { tick: () => cx.fn(cx), timer: { every: (_ms, fn) => { cx.fn = fn; } } }; return cx; };
const head = (branch, root = "/repo") => ({ root, on: null, branch });

test("setRepoHead writes only a change; a detached HEAD has no branch", () => {
  setRepoHead(head("main"));
  const first = repoHead();
  setRepoHead(head("main"));
  assert.equal(repoHead(), first, "same repository and branch: nothing written");
  setRepoHead(head("test"));
  assert.equal(currentBranch(), "test");
  setRepoHead(head("detached @ 4d56180"));
  assert.equal(currentBranch(), null);
  setRepoHead(null);
  assert.equal(repoHead(), null);
});

test("watchChanges calls back once per announcement, not at start", () => {
  const cx = clock(); let n = 0;
  watchChanges(cx, () => n++);
  cx.tick(); assert.equal(n, 0);
  announceChange(); assert.ok(changedAt() > 0);
  cx.tick(); cx.tick(); assert.equal(n, 1);
});

test("watchBranch calls back when the repository or its branch differs", () => {
  setRepoHead(head("main"));
  const cx = clock(); const seen = [];
  watchBranch(cx, (_cx, h) => seen.push(h?.branch ?? null));
  cx.tick(); assert.deepEqual(seen, []);
  setRepoHead(head("test")); cx.tick(); cx.tick();
  setRepoHead(head("test", "/other")); cx.tick();
  setRepoHead(null); cx.tick();
  assert.deepEqual(seen, ["test", "test", null]);
});

test("a comment remembers its repository and branch (not a PR's), and says when it is from another branch", () => {
  setRepoHead(head("main"));
  const file = addComment({ agent: "a", source: "file", where: "x.js:1", quote: "", note: "n" });
  const commit = addComment({ agent: "a", source: "commit", where: "abc", quote: "", note: "n" });
  const pr = addComment({ agent: "a", source: "pr", where: "#1", quote: "", note: "n" });
  assert.deepEqual([file.repo, file.branch], ["/repo", "main"]);
  assert.equal(pr.branch, undefined);
  assert.equal(fromOtherBranch(file), false);
  setRepoHead(head("test"));
  assert.equal(fromOtherBranch(file), true, "a file comment from main, now on test");
  assert.equal(fromOtherBranch(commit), false, "a commit stands on its own");
  assert.equal(fromOtherBranch(pr), false);
  setRepoHead(head("main", "/other"));
  assert.equal(fromOtherBranch(file), false, "another repository: can't tell");
  assert.equal(fromOtherBranch({ ...file, branch: undefined, repo: undefined }), false, "written before comments knew their branch");
});

test("PRs: All narrows to the checked-out branch's PRs, and can be switched off", () => {
  const prs = Object.create(Prs.prototype);
  Object.assign(prs, { scope: "repo", byBranch: true, where: { root: "/repo", on: null }, list: [{ number: 1, head: "main" }, { number: 2, head: "feat" }, { number: 3, head: "feat" }] });
  assert.equal(prs.filtering(), false, "no repository read yet");
  setRepoHead(head("feat"));
  assert.equal(prs.filtering(), true);
  assert.deepEqual(prs.shownList().map((p) => p.number), [2, 3]);
  setRepoHead(head("none-has-this"));
  assert.deepEqual(prs.shownList(), []);
  prs.byBranch = false;
  assert.equal(prs.shownList().length, 3);
  prs.byBranch = true; prs.scope = "mine"; setRepoHead(head("feat"));
  assert.deepEqual(prs.shownList().map((p) => p.number), [2, 3], "the Mine and To review lists are of this repository too");
  prs.scope = "repo"; setRepoHead(head("feat", "/elsewhere"));
  assert.equal(prs.filtering(), false, "the focused terminal is in another repository than the list");
  setRepoHead(head("detached @ abc"));
  assert.equal(prs.filtering(), false);
});

test("PRs follow the focused space: another repository starts over, the same one keeps its list", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { execFileSync } = await import("node:child_process");
  const { tmpdir } = await import("node:os");
  const repo = (url) => {
    const dir = mkdtempSync(`${tmpdir()}/ws-prs-`);
    execFileSync("git", ["init", "-q", dir]);
    execFileSync("git", ["-C", dir, "remote", "add", "origin", url]);
    return dir;
  };
  const a = repo("https://github.com/o/a.git"), a2 = repo("git@github.com:o/a.git"), b = repo("https://github.com/o/b.git");
  const prs = Object.create(Prs.prototype);
  Object.assign(prs, { where: null, whereFor: null, locKey: null, locateSeq: 0, lastCwd: null, list: [], pr: null, scope: "repo", state: "open", shown: () => false, countWaiting: () => {} });
  const cx = { spawn: (fn) => (cx.done = fn(cx)), notify() {} };
  const go = async (id, folder) => { stub.spaces = [{ id, active: true, folder, machine: null }]; prs.follow(cx); await cx.done; };

  await go("s1", a);
  assert.equal(prs.repoId(), "github.com/o/a");
  prs.list = [{ head: "x" }]; prs.pr = { number: 1 };
  await go("s2", a2);
  assert.equal(prs.repoId(), "github.com/o/a", "same repository (another clone): kept");
  assert.equal(prs.list.length, 1);
  assert.deepEqual(prs.pr, { number: 1 });
  await go("s3", b);
  assert.equal(prs.repoId(), "github.com/o/b");
  assert.deepEqual(prs.list, [], "another repository: its PRs only");
  assert.equal(prs.pr, null, "and the other repository's PR page is gone");
});
