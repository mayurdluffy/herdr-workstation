// @ts-check
// The Board: what an orchestrator's specs look like at a glance. It reads the files the orchestrator
// already keeps (it writes nothing, so it can't drift from them):
//   .scratch/<spec>/issues/NN-title.md  `# NN: Title`, `**Blocked by:** 01, 02`, `**Status:** in-progress`
//   .scratch/<spec>/progress.md         the table `| Ticket | Wave | Worker | Status | Commit |` and `## Resume`
//   .git/hc-workers/<name>.t            each worker's terminal, to say whether it is working now
// Everything here is pure: `GATHER` is the one shell script that reads those files, `parseGather`
// turns its output into specs, `buildSpec` into lanes.

/** Prints every spec's files, each part after a \001 marker. Run as `sh -c GATHER board <repo root>`. */
export const GATHER = String.raw`
cd "$1" 2>/dev/null || exit 0
g=$(git rev-parse --git-common-dir 2>/dev/null || echo .git)
printf '\001WORKERS\n'
for f in "$g"/hc-workers/*.t; do [ -f "$f" ] && printf '%s %s\n' "$(basename "$f" .t)" "$(head -c 40 "$f" | tr -d ' \n')"; done
for d in .scratch/*/; do
  [ -f "$d"progress.md ] || [ -d "$d"issues ] || continue
  new=$(ls -t "$d"progress.md "$d"issues/*.md 2>/dev/null | head -1)
  m=0; [ -n "$new" ] && m=$(stat -c %Y "$new" 2>/dev/null || stat -f %m "$new" 2>/dev/null || echo 0)
  printf '\001SPEC %s %s\n' "$(basename "$d")" "$m"
  printf '\001MTIMES\n'; stat -c '%Y %n' "$d"progress.md "$d"issues/*.md 2>/dev/null || stat -f '%m %N' "$d"progress.md "$d"issues/*.md 2>/dev/null
  printf '\001PROGRESS\n'; head -c 150000 "$d"progress.md 2>/dev/null; printf '\n'
  for f in "$d"issues/*.md; do [ -f "$f" ] || continue; printf '\001TICKET %s\n' "$(basename "$f")"; head -n 20 "$f"; done
done
true
`;

/**
 * @typedef {"done" | "working" | "review" | "reviewed" | "you" | "blocked" | "todo"} State
 * @typedef {{ name: string, mtime: number, progress: string, tickets: { file: string, head: string }[], mtimes?: Record<string, number> }} RawSpec
 * @typedef {{ id: string, key: string, title: string, file: string | null, state: State, raw: string, wave: number | null,
 *   workers: string[], worker: string, commit: string, blockedBy: string[], mtime: number }} Ticket
 * @typedef {Ticket & { lane: Lane, waitingOn: { id: string, state: State | null }[], outside: string[], unblocks: string[] }} Card
 * @typedef {"you" | "working" | "review" | "ready" | "blocked" | "done"} Lane
 */

/** "01" and "1" are the same ticket: leading zeros go, letters fold. */
export const keyOf = (/** @type {string} */ id) => id.replace(/^0+(?=\d)/, "").toLowerCase();

/** The terminal addresses of the workers (`.git/hc-workers/*.t`) and the specs, from GATHER's output. */
export function parseGather(/** @type {string} */ out) {
  /** @type {Record<string, string>} */ const workers = {};
  /** @type {RawSpec[]} */ const specs = [];
  /** @type {RawSpec | null} */ let spec = null;
  let into = "";
  for (const part of out.split("\u0001")) {
    if (!part) continue;
    const nl = part.indexOf("\n");
    const head = nl < 0 ? part : part.slice(0, nl), body = nl < 0 ? "" : part.slice(nl + 1);
    const [kind, ...rest] = head.trim().split(/\s+/);
    if (kind === "WORKERS") {
      into = "workers";
      for (const line of body.split("\n")) { const m = /^(\S+)\s+(\S+)$/.exec(line.trim()); if (m) workers[m[1]] = m[2]; }
    } else if (kind === "SPEC") {
      spec = { name: rest[0] ?? "", mtime: Number(rest[1]) * 1000 || 0, progress: "", tickets: [] };
      specs.push(spec); into = "spec";
    } else if (kind === "MTIMES" && spec) {   // when each file last changed, in ms, by file name
      spec.mtimes = {};
      for (const line of body.split("\n")) { const m = /^(\d+)\s+(.+)$/.exec(line.trim()); if (m) spec.mtimes[m[2].split("/").pop() ?? m[2]] = Number(m[1]) * 1000; }
    } else if (kind === "PROGRESS" && spec) spec.progress = body;
    else if (kind === "TICKET" && spec) spec.tickets.push({ file: rest.join(" "), head: body });
  }
  return { workers, specs };
}

/** Normalizes a status word to a State. "done (user verified)" is done; `ready-for-agent` and `open` are todo. */
export function stateOf(/** @type {string} */ raw) {
  const s = raw.toLowerCase().replace(/[*`_]/g, "").trim();
  if (/^(done|complete|completed|merged|closed|shipped)\b/.test(s)) return /** @type {State} */ ("done");
  if (/^(in[- ]?progress|working|started|running)\b/.test(s)) return "working";
  if (/^in[- ]?review\b/.test(s)) return "review";
  if (/^reviewed\b/.test(s)) return "reviewed";
  if (/^(awaiting|ready[- ]for[- ]human|needs[- ]you|waiting on (the )?user|user[- ]check)/.test(s)) return "you";
  if (/^blocked\b/.test(s)) return "blocked";
  return "todo";
}

const RANK = { todo: 0, blocked: 0, working: 1, review: 2, reviewed: 3, you: 4, done: 5 };

/** `13 (Inbox on the simulated channel), 14`, `None (…)`, `40–44 (every other Part 2 ticket)` → ids. */
export function parseBlockers(/** @type {string} */ text) {
  let s = text.replace(/\*\*|`/g, "");
  for (let prev = ""; prev !== s;) { prev = s; s = s.replace(/\([^()]*\)/g, ""); }   // drop (notes), innermost first
  if (/^\s*(none|n\/a|-|—)?\s*$/i.test(s)) return [];
  /** @type {string[]} */ const ids = [];
  for (const item of s.split(/\s*(?:,|;|\band\b|&)\s*/i)) {
    const m = /^\s*(?:tickets?\s+|#)?(\d+[a-z]?)(?:\s*[–—-]\s*(\d+[a-z]?))?\s*$/i.exec(item);
    if (!m) continue;
    const [lo, hi] = [parseInt(m[1], 10), m[2] ? parseInt(m[2], 10) : NaN];
    if (m[2] && /^\d+$/.test(m[1]) && /^\d+$/.test(m[2]) && hi >= lo && hi - lo <= 100) {
      for (let n = lo; n <= hi; n++) ids.push(String(n).padStart(m[1].length, "0"));
    } else { ids.push(m[1]); if (m[2]) ids.push(m[2]); }
  }
  return ids;
}

/** A ticket file's first lines: its title, `Blocked by:` and `Status:`. */
export function parseTicket(/** @type {string} */ file, /** @type {string} */ head) {
  const lines = head.split("\n").map((l) => l.replace(/\*\*/g, "").trim());
  const fromName = /^(\d+[a-z]?)[-_. ]/i.exec(file);
  let id = fromName?.[1] ?? "", title = file.replace(/\.md$/, "").replace(/^\d+[a-z]?[-_. ]/i, "").replace(/-/g, " ");
  const h1 = lines.find((l) => l.startsWith("# "));
  if (h1) {
    const m = /^#\s+(?:(\d+[a-z]?)\s*[:.)-]?\s+)?(.+)$/i.exec(h1);
    if (m) { if (!id && m[1]) id = m[1]; title = m[2].trim(); }
  }
  const field = (/** @type {string} */ name) => {
    for (const l of lines) { const m = new RegExp(`^${name}:\\s*(.*)$`, "i").exec(l); if (m) return m[1]; }
    return null;
  };
  const status = field("status"), blocked = field("blocked by");
  return { id, title, status, blockedBy: blocked === null ? null : parseBlockers(blocked) };
}

/** The progress table's rows: ticket id → { title, wave, worker, status, commit }. */
export function parseTable(/** @type {string} */ md) {
  /** @type {Map<string, { title: string, wave: number | null, worker: string, status: string, commit: string }>} */
  const rows = new Map();
  /** @type {string[] | null} */ let cols = null;
  for (const line of md.split("\n")) {
    if (!line.trimStart().startsWith("|")) continue;
    const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
    const names = cells.map((c) => c.toLowerCase());
    if (names.some((c) => c.startsWith("ticket")) && names.some((c) => c.startsWith("status"))) { cols = names; continue; }
    if (!cols) continue;
    const at = (/** @type {string} */ name) => cells[cols.findIndex((c) => c.startsWith(name))] ?? "";
    const m = /^(\d+[a-z]?)\b[:.\s-]*(.*)$/i.exec(at("ticket"));
    if (!m) continue;
    const wave = /\d+/.exec(at("wave"));
    rows.set(keyOf(m[1]), { title: m[2], wave: wave ? Number(wave[0]) : null, worker: at("worker"), status: at("status"), commit: at("commit") });
  }
  return rows;
}

/** `alpha (codex gpt-6-luna, high)` → ["alpha"]; `zeta (Node side), eta (Python)` → ["zeta", "eta"]. */
export function workerNames(/** @type {string} */ cell) {
  const named = [...cell.matchAll(/([a-z][a-z0-9_-]*)\s*\(/gi)].map((m) => m[1].toLowerCase());
  const first = /^[a-z][a-z0-9_-]*/i.exec(cell.trim())?.[0].toLowerCase();
  return [...new Set(named.length ? named : first ? [first] : [])].filter((n) => n !== "was" && n !== "none");
}

/** The orchestrator's `## Resume` notes: the first of each, whichever Resume section holds it. */
export function parseResume(/** @type {string} */ md) {
  /** @type {{ next?: string, waiting?: string, workers?: string, state?: string, uncommitted?: string, notes?: string }} */ const out = {};
  let inside = false;
  for (const line of md.split("\n")) {
    const h = /^#{1,6}\s+(.*)$/.exec(line);
    if (h) { inside = /^resume\b/i.test(h[1].replace(/\*/g, "").trim()); continue; }
    if (!inside) continue;
    const m = /^\s*[-*]\s*\**\s*(next action|waiting on (?:the )?user|workers|state|uncommitted on purpose|notes)\b[^:]*:\s*\**\s*(.*)$/i.exec(line);
    if (!m) continue;
    const word = m[1].toLowerCase();
    const key = /** @type {"next" | "waiting" | "workers" | "state" | "uncommitted" | "notes"} */ (word.startsWith("next") ? "next" : word.startsWith("waiting") ? "waiting" : word.startsWith("uncommitted") ? "uncommitted" : word);
    out[key] ??= m[2].replace(/\*\*/g, "").replace(/`/g, "").trim();
  }
  return out;
}

const order = (/** @type {Ticket} */ a, /** @type {Ticket} */ b) =>
  (a.wave ?? 1e9) - (b.wave ?? 1e9) || parseInt(a.id, 10) - parseInt(b.id, 10) || a.id.localeCompare(b.id);

/**
 * Why the orchestrator's notes (`## Resume`) look out of date, or null. It rewrites the table as work moves but not always the
 * notes, so they are checked against the table: a note that says to commit or start a ticket the table shows already
 * committed or started is behind.
 */
export function staleNotes(/** @type {{ next?: string, waiting?: string, state?: string }} */ resume, /** @type {Ticket[]} */ tickets) {
  const text = [resume.next, resume.waiting, resume.state].filter(Boolean).join(" . ");
  if (!text) return null;
  for (const t of tickets) {
    const num = `(?:tickets?\\s*)?0*${t.key.replace(/[^a-z0-9]/gi, "")}\\b`;
    // The ticket number comes right after the verb, so "commit ticket 02 and wave 1" is not about ticket 1.
    const to = (/** @type {string} */ verb) => new RegExp(`\\b${verb}\\s+(?:the\\s+)?${num}`, "i").test(text);
    const commit = /[0-9a-f]{6,}/i.exec(t.commit)?.[0].slice(0, 7);
    if (t.state === "done" && commit
      && (to("commit(?:ting)?") || new RegExp(`\\b${num}[^.;:]{0,60}?\\b(?:not committed|uncommitted|awaiting commit)\\b`, "i").test(text)))
      return `${t.id} is committed (${commit}), and they still say to commit it`;
    if (t.state !== "todo" && t.state !== "blocked" && to("start(?:ing)?"))
      return `${t.id} has already started, and they still say to start it`;
  }
  return null;
}

/**
 * The tickets each worker is on, from the lanes. A `reviewed` ticket is finished work that waits for the commit,
 * so its worker is not on it any more.
 */
export function workerTickets(/** @type {Record<Lane, Card[]>} */ lanes) {
  /** @type {Record<string, string[]>} */ const on = {};
  for (const l of /** @type {Lane[]} */ (["working", "review", "you"]))
    for (const c of lanes[l]) if (c.state !== "reviewed") for (const w of c.workers) (on[w] ??= []).push(c.id);
  return on;
}

/** A reviewed ticket that already has a commit was reopened: only its follow-up is left to commit. */
export const followUp = (/** @type {{ state: State, commit: string }} */ t) => t.state === "reviewed" && /[0-9a-f]{6,}/i.test(t.commit);

/** One spec as lanes: who needs you, what is in flight, what is ready, what waits on which ticket. */
export function buildSpec(/** @type {RawSpec} */ spec) {
  const rows = parseTable(spec.progress);
  /** @type {Map<string, Ticket>} */ const byKey = new Map();
  for (const f of spec.tickets) {
    const p = parseTicket(f.file, f.head);
    if (!p.id) continue;
    const row = rows.get(keyOf(p.id));
    let state = p.status === null ? stateOf(row?.status ?? "") : stateOf(p.status);
    // The ticket's own line decides, unless it still says "not started" while the table has moved on.
    if (state === "todo" && row && stateOf(row.status) !== "todo") state = stateOf(row.status);
    byKey.set(keyOf(p.id), { id: p.id, key: keyOf(p.id), title: p.title, file: f.file, state, raw: p.status ?? row?.status ?? "", wave: row?.wave ?? null,
      workers: workerNames(row?.worker ?? ""), worker: row?.worker ?? "", commit: row?.commit ?? "", blockedBy: p.blockedBy ?? [], mtime: spec.mtimes?.[f.file] ?? 0 });
  }
  for (const [key, row] of rows) {   // a table row with no ticket file (a spec that was only ever a table)
    if (byKey.has(key)) continue;
    const id = /^\d+[a-z]?/i.exec(key)?.[0] ?? key;
    byKey.set(key, { id, key, title: row.title, file: null, state: stateOf(row.status), raw: row.status, wave: row.wave,
      workers: workerNames(row.worker), worker: row.worker, commit: row.commit, blockedBy: [], mtime: 0 });
  }
  const tickets = [...byKey.values()].sort(order);
  /** @type {Record<Lane, Card[]>} */ const lanes = { you: [], working: [], review: [], ready: [], blocked: [], done: [] };
  for (const t of tickets) {
    const waitingOn = [], outside = [];
    for (const id of t.blockedBy) {
      const b = byKey.get(keyOf(id));
      if (!b) outside.push(id); else if (b.state !== "done") waitingOn.push({ id: b.id, state: b.state });
    }
    const lane = /** @type {Lane} */ (t.state === "done" ? "done" : t.state === "working" ? "working" : t.state === "review" || t.state === "reviewed" ? "review"
      : t.state === "you" ? "you" : t.state === "blocked" || waitingOn.length ? "blocked" : "ready");
    const unblocks = t.state === "done" ? [] : tickets.filter((o) => o.state !== "done" && o.blockedBy.some((id) => keyOf(id) === t.key)).map((o) => o.id);
    lanes[lane].push({ ...t, lane, waitingOn, outside, unblocks });
  }
  const live = [...lanes.working, ...lanes.review, ...lanes.you].filter((t) => t.wave !== null);
  const pool = live.length ? live : lanes.ready.filter((t) => t.wave !== null);
  // Among tickets in flight the latest wave is the one running (an earlier ticket can be reopened); else the first to start.
  const waves = pool.map((t) => /** @type {number} */ (t.wave));
  const wave = !waves.length ? null : live.length ? Math.max(...waves) : Math.min(...waves);
  const inWave = wave === null ? [] : tickets.filter((t) => t.wave === wave);
  return {
    name: spec.name, mtime: spec.mtime, progressAt: spec.mtimes?.["progress.md"] ?? 0, total: tickets.length, done: lanes.done.length, lanes,
    wave: wave === null ? null : { n: wave, done: inWave.filter((t) => t.state === "done").length, total: inWave.length },
    // What the orchestrator would start next: the lowest-numbered ready tickets, at most four.
    next: lanes.ready.slice(0, 4).map((t) => t.id),
    resume: parseResume(spec.progress),
    // What waits on the person, from the tickets themselves (so it can't go stale like the notes): tickets that
    // need a check or a decision, and reviewed ones waiting for the go-ahead to commit.
    needsYou: [...lanes.you, ...lanes.review.filter((t) => t.state === "reviewed")],
    // The table's states, to notice when it moves on while the notes don't.
    signature: tickets.map((t) => `${t.key}:${t.state}`).join("|"),
    stale: staleNotes(parseResume(spec.progress), tickets),
    finished: tickets.length > 0 && lanes.done.length === tickets.length,
  };
}

/** Every spec's lanes, the spec being worked on first (unfinished, most recently touched), then the finished ones. */
export function buildSpecs(/** @type {RawSpec[]} */ specs) {
  return specs.map(buildSpec).filter((b) => b.total > 0)
    .sort((a, b) => Number(a.finished) - Number(b.finished) || b.mtime - a.mtime);
}

/** The orchestrator names its workers after the Greek alphabet, in this order. */
const GREEK = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta", "iota", "kappa", "lambda", "mu", "nu", "xi", "omicron", "pi", "rho", "sigma", "tau", "upsilon", "phi", "chi", "psi", "omega"];

/** Worker names as the orchestrator lists them: alpha, beta, gamma, delta…; any other name after those, A to Z. */
export function sortWorkers(/** @type {string[]} */ names) {
  const at = (/** @type {string} */ n) => { const i = GREEK.indexOf(n.toLowerCase()); return i < 0 ? GREEK.length : i; };
  return [...names].sort((a, b) => at(a) - at(b) || a.localeCompare(b));
}

/** The worker's terminal shows working / idle, or `gone` when its terminal isn't there any more. */
export function workerLive(/** @type {string} */ address, /** @type {any[]} */ terminals) {
  const t = terminals.find((x) => x.address === address);
  return t ? (typeof t.status === "string" && t.status ? t.status : "idle") : "gone";
}

/** "5m", "3h", "2d": how long ago, for a spec's last change. */
export function ago(/** @type {number} */ at, now = Date.now()) {
  if (!at) return "";
  const m = Math.floor((now - at) / 60000);
  return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
}
