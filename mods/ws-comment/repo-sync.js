// @ts-check
// One repository, one answer, for every panel. Files, Changes, Graph, PRs, Comments and the status
// bar all follow the focused terminal's repository, each on its own timer; this is how they hear
// at once that it moved (a checkout, a pull, a commit) and which branch it is on.
//   HEAD_KEY: where the focused terminal is: { root, on, branch } (ws-status keeps it current).
//   SYNC_KEY: { at }, set when something changed the repository (ws-git, the Changes panel, or
//             ws-status when it sees the branch change under it, e.g. from a terminal).
// Edit lib/, then scripts/sync-lib.sh.
import { shared, setShared } from "herdr";

export const HEAD_KEY = "ws.repo.head";
export const SYNC_KEY = "ws.repo.changed";
const POLL = 400;

/** @typedef {{ root: string, on: string | null, branch: string }} RepoHead */

/** The repository and branch of the focused terminal, or null (not in one, or not read yet). @returns {RepoHead | null} */
export function repoHead() {
  const v = /** @type {any} */ (shared(HEAD_KEY));
  return v && typeof v === "object" && v.root ? v : null;
}

/** The branch name, or null when detached ("detached @ hash") or outside a repository. */
export function currentBranch() {
  const b = repoHead()?.branch ?? null;
  return b && !b.startsWith("detached @") ? b : null;
}

/** @param {RepoHead | null} head */
export function setRepoHead(head) {
  const was = repoHead();
  if ((was?.root ?? null) === (head?.root ?? null) && (was?.on ?? null) === (head?.on ?? null) && (was?.branch ?? null) === (head?.branch ?? null)) return;
  setShared(HEAD_KEY, head);
}

export function changedAt() {
  const v = /** @type {any} */ (shared(SYNC_KEY));
  return typeof v?.at === "number" ? v.at : 0;
}

/** Tells every panel the repository changed under them: they reload now, not on their next tick. */
export function announceChange() {
  setShared(SYNC_KEY, { at: Date.now() });
}

/**
 * Calls `fn(cx)` once each time a change is announced. Call it from `init`, not while rendering.
 * @param {any} cx @param {(cx: any) => void} fn
 */
export function watchChanges(cx, fn) {
  let seen = changedAt();
  cx.timer.every(POLL, (/** @type {any} */ cx) => {
    const at = changedAt();
    if (at === seen) return;
    seen = at;
    fn(cx);
  });
}

/**
 * Calls `fn(cx, head)` each time the focused repository or its branch is different from the last time.
 * @param {any} cx @param {(cx: any, head: RepoHead | null) => void} fn
 */
export function watchBranch(cx, fn) {
  const key = () => { const h = repoHead(); return h ? `${h.on ?? ""}|${h.root}|${h.branch}` : ""; };
  let seen = key();
  cx.timer.every(POLL, (/** @type {any} */ cx) => {
    const now = key();
    if (now === seen) return;
    seen = now;
    fn(cx, repoHead());
  });
}
