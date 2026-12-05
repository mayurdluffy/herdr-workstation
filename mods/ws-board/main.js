// @ts-check
// The Board (panel, id ws-board): the spec an orchestrator is working through, at a glance. Which
// spec, how many tickets are done, which are in the current wave and on which worker, which wait on
// you, which are ready next, and which are blocked and by what. It reads .scratch/<spec>/ (tickets,
// progress.md) and .git/hc-workers (the workers' terminals) of the focused repository and writes
// nothing: the orchestrator keeps those files, so the Board is always what they say.
// Click a ticket to open its file in Files; a worker to go to its terminal; progress.md to open it.
// It follows the files live: a watch on .scratch reloads within a second of any change (an orchestrator or a
// worker writing a ticket or progress.md); a slow poll backs that up, and is the only way on another machine.
// The tab bar's badge counts the tickets waiting on you (shared "ws.board").
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, settings, exec, spaces, agents, terminals, layout, window, run, setShared, shared, checking, watchFolder } from "herdr";
import { GATHER, parseGather, buildSpecs, sortWorkers, workerLive, ago } from "./board.js";
import { repoHead } from "./repo-sync.js";

const KEY = "ws.board";
const LANES = [
  { id: "you", label: "Needs you" },
  { id: "working", label: "In progress" },
  { id: "review", label: "In review" },
  { id: "ready", label: "Ready" },
  { id: "blocked", label: "Blocked" },
  { id: "done", label: "Done" },
];

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) { const f = find(child, id); if (f) return f; }
  return null;
}

export default class Board extends View {
  init(_props, cx) {
    this.data = null;      // { workers, boards }, once read
    this.error = null;
    this.loading = false;
    this.key = null;       // where it was last read: root|machine
    this.at = 0;
    this.dirty = false;    // a change was heard since the last read
    this.gen = 0;          // which watch is current
    this.watched = false;  // a watch on .scratch is running
    this.notes = {};       // root|spec -> { key, sig, sigAt }: when the orchestrator's notes last changed, and the tickets since
    this.root = null;
    this.picking = false;  // the list of specs shows
    this.showDone = false;
    this.showNotes = false;  // every line of the orchestrator's notes, in full
    this.pick = {};        // root -> the spec the person chose
    try { this.pick = JSON.parse(localStorage.getItem("board.pick") ?? "{}") ?? {}; } catch { this.pick = {}; }
    if (checking()) return;   // `herdr-app check` loads the mod for real: no reading, no timers
    cx.timer.every(1000, (cx) => this.tick(cx));
    this.tick(cx);
  }

  shown() {
    if (window()?.visible === false) return false;
    const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
    return Boolean(panel && !panel.hidden && body?.active === "ws-board");
  }

  /** The focused repository (or the space's folder), and the machine it is on. */
  location() {
    const space = spaces().find((s) => s.active);
    return { root: repoHead()?.root ?? space?.folder ?? null, on: space?.machine ?? null };
  }

  /**
   * Reads again when the repository changed, when the watch heard a change (at most about once a second), and, as a
   * backstop, every so often: seldom while the watch runs, every few seconds on a machine it can't watch.
   */
  tick(cx) {
    if (this.data) this.publish(this.data.boards);   // the orchestrator may have started or stopped working
    const { root, on } = this.location();
    const key = `${root ?? ""}|${on ?? ""}`;
    const now = Date.now(), shown = this.shown();
    const every = this.watched ? (shown ? 5000 : 15000) : shown ? 3000 : 20000;
    if (key === this.key && !(this.dirty && now - this.at >= 700) && now - this.at < every) return;
    if (key !== this.key) {
      this.key = key; this.data = null; this.error = null; this.picking = false; this.showDone = false; this.showNotes = false;
      this.watch(cx, root, on);
      cx.notify();
    }
    this.load(cx, root, on);
  }

  /** Watches the repository's .scratch for changes: each batch marks the data stale and reads it again. */
  watch(cx, root, on) {
    const gen = ++this.gen;
    this.watchHandle?.cancel();
    this.watchHandle = null; this.watched = false;
    if (!root || on) return;   // another machine: the poll alone
    const dir = `${root}/.scratch`;
    cx.spawn(async (cx) => {
      while (this.gen === gen) {
        const w = watchFolder(dir);
        this.watchHandle = w; this.watched = true;
        let paths;
        try { paths = await w; } catch { // no .scratch yet, or too big to watch: the poll covers it; look again later
          if (this.gen === gen) this.watched = false;
          await cx.sleep(10000); continue;
        }
        if (this.gen !== gen) return;
        // Listen again at once (no gap for a write to fall into); the reload is what's throttled, in tick().
        if (paths.length) { this.dirty = true; this.tick(cx); } else await cx.sleep(1000);   // empty: released, start again
      }
    });
  }

  load(cx, root, on) {
    if (this.loading) return;
    this.at = Date.now(); this.dirty = false;
    if (!root) { this.data = { workers: {}, boards: [] }; this.root = null; this.publish([]); cx.notify(); return; }
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("sh", ["-c", GATHER, "board", root], { on, timeout: 15000 });
        if (this.key === `${root}|${on ?? ""}`) {
          if (r.code === 0) { const { workers, specs } = parseGather(r.stdout); this.data = { workers, boards: buildSpecs(specs) }; this.error = null; }
          else this.error = r.stderr.trim() || `exit ${r.code}`;
          this.root = root;
          for (const b of this.data?.boards ?? []) this.watchNotes(b);
          this.publish(this.data?.boards ?? []);
        }
      } catch (e) { this.error = String(/** @type {any} */ (e)?.message ?? e); }
      this.loading = false;
      cx.notify();
      if (this.dirty) this.tick(cx);   // something changed while it was reading
    });
  }

  async close(_cx) {
    this.gen++;
    this.watchHandle?.cancel();
  }

  /** The tab bar's badge: tickets waiting on you, in the spec shown (written only when it changes). */
  publish(boards) {
    const b = this.current(boards);
    const you = b ? this.asks(b).waiting.length : 0;
    if (/** @type {any} */ (shared(KEY))?.you !== you) setShared(KEY, { you });
  }

  /**
   * Has the orchestrator started working since `at` (when a ticket was marked as waiting on you, or its notes were written)?
   * It stops to ask and goes back to work when you answer, so working again after that moment means you have replied,
   * even though it hasn't yet changed the ticket's status or rewritten its notes. The orchestrator is the agent in this
   * space that isn't one of the workers (their terminals are in .git/hc-workers).
   */
  answered(at) {
    if (!at) return false;
    const space = spaces().find((s) => s.active), workers = new Set(Object.values(this.data?.workers ?? {}));
    return agents().some((a) => a.space === space?.id && !workers.has(a.address) && a.status === "working" && a.since !== null && a.since > at);
  }

  /** `b`'s lanes as shown: a ticket marked as waiting on you that the orchestrator is working on again is In progress, not Needs you. */
  lanesOf(b) {
    const { answered } = this.asks(b), back = new Set(answered.map((c) => c.id));
    if (!back.size) return b.lanes;
    const lanes = { ...b.lanes };
    for (const l of ["you", "review"]) lanes[l] = b.lanes[l].filter((c) => !back.has(c.id));
    lanes.working = [...b.lanes.working, ...answered].sort((x, y) => (x.wave ?? 1e9) - (y.wave ?? 1e9) || parseInt(x.id, 10) - parseInt(y.id, 10));
    return lanes;
  }

  /** What waits on you in `b`: those still waiting, and those the orchestrator is already back to work on. */
  asks(b) {
    const waiting = [], answered = [];
    for (const c of b.needsYou) (this.answered(c.mtime) ? answered : waiting).push(c);
    return { waiting, answered };
  }

  /**
   * Notices an orchestrator whose notes fall behind: the tickets changed but its `## Resume` text did not (for a minute).
   * Called on every read; a note that contradicts the table outright is found by the reader (board.stale).
   */
  watchNotes(b) {
    const key = JSON.stringify([b.resume.next, b.resume.waiting, b.resume.state]), id = `${this.root}|${b.name}`;
    const was = this.notes[id];
    if (!was || was.key !== key) this.notes[id] = { key, sig: b.signature, sigAt: 0 };
    else if (was.sig !== b.signature) { was.sig = b.signature; was.sigAt ||= Date.now(); }
  }

  /** Why the orchestrator's notes look out of date, or null. */
  behind(b) {
    if (b.stale) return b.stale;
    const n = this.notes[`${this.root}|${b.name}`];
    return n?.sigAt && Date.now() - n.sigAt > 60000 ? "the tickets have changed since they were written" : null;
  }

  /** The spec shown: the person's choice here, else the one being worked on (unfinished, newest). */
  current(boards = this.data?.boards ?? []) {
    return boards.find((b) => b.name === this.pick[this.root ?? ""]) ?? boards[0] ?? null;
  }

  choose(name, cx) {
    this.pick[this.root ?? ""] = name;
    try { localStorage.setItem("board.pick", JSON.stringify(this.pick)); } catch {}
    this.picking = false; this.showDone = false; this.showNotes = false;
    this.publish(this.data?.boards ?? []);
    cx.notify();
  }

  /** A file of the spec opens in Files (the panel switches to it). */
  open(rel) {
    if (!this.root) return;
    setShared("ws.files.open", { path: `${this.root}/.scratch/${rel}`, at: Date.now() });
    run("layout.select", { stack: "panel-body", child: "files" });
    run("layout.show", { id: "panel" });
  }

  // ---------- drawing ----------

  /** The color a ticket's state is shown in. */
  tone(t, state) {
    return { done: t.done, working: t.working, review: t.accent, reviewed: t.accent, you: t.blocked, blocked: t.ansi3, todo: t.dim }[state] ?? t.dim;
  }

  chip(t, text, color, id) {
    return div().id(id).flex_none().px(5).h(16).flex().items_center().rounded(4).bg(t.raised).text_size(10.5).text_color(color ?? t.dim).child(text);
  }

  /** A worker's chip: its live state (working, idle, gone) and a click to its terminal; `plain` is just its name (a finished ticket's worker). */
  worker(t, name, address, id, plain = false) {
    if (plain) return h_flex().id(id).h(16).px(5).flex_none().items_center().rounded(4).bg(t.raised).text_size(10.5).text_color(t.dim).tooltip(`${name} worked on this`).child(name);
    const live = address ? workerLive(address, terminals()) : "gone";
    const dot = live === "working" ? svg("mods/workspace-chrome/spinner.svg").size(10).flex_none().text_color(t.working).spin(900)
      : div().size(6).rounded(3).flex_none().bg(live === "idle" ? t.dim : live === "blocked" ? t.blocked : live === "done" ? t.done : t.ansi1);
    const tip = { working: "working now", idle: "idle", blocked: "needs you", done: "finished", gone: address ? "its terminal is gone" : "no terminal known" }[live] ?? live;
    return h_flex().id(id).h(16).px(5).gap(4).flex_none().items_center().rounded(4).bg(t.raised).text_size(10.5).text_color(t.muted)
      .when(Boolean(address && live !== "gone"), (e) => e.cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => { cx.stop_propagation(); run("pane.focus", { terminal: address }); }))
      .tooltip(`${name}: ${tip}${address && live !== "gone" ? "\nClick to go to its terminal" : ""}`)
      .child(dot).child(name);
  }

  /** The ticket each worker is on now (its working one, else one in review or waiting on you): live status shows only there. */
  currentTickets(b) {
    const lanes = this.lanesOf(b), on = {};
    for (const l of ["working", "review", "you"]) for (const c of lanes[l]) for (const w of c.workers) on[w] ??= c.id;
    return on;
  }

  card(c, t, mono, spec, workers, on = {}) {
    const tone = this.tone(t, c.state);
    const back = (c.lane === "you" || c.state === "reviewed") && this.answered(c.mtime);   // marked as waiting on you, but the orchestrator is working again
    const status = c.lane === "you" || c.lane === "review" ? c.raw.replace(/\s*\(.*$/, "").trim() : "";
    return v_flex().id(`wb-${spec}-${c.id}`).px(9).py(7).gap(5).rounded(8).border_1().border_color(t.border).bg(t.surface)
      .when(Boolean(c.file), (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => this.open(`${spec}/issues/${c.file}`)))
      .tooltip(`${c.id} ${c.title}${c.raw ? `\n${c.raw}` : ""}${c.file ? "\nClick to open the ticket" : ""}`)
      .child(h_flex().gap(7).items_start()
        .child(div().flex_none().w(20).font_family(mono).text_size(11).text_color(tone).child(c.id))
        .child(div().flex_1().min_w(0).text_size(12.5).text_color(c.lane === "done" ? t.muted : t.foreground).child(c.title))
        .when(c.lane === "done" && Boolean(c.commit), (e) => e.child(div().flex_none().font_family(mono).text_size(10.5).text_color(t.dim).child(c.commit.split(/[\s,;(]/)[0]))))
      .child(h_flex().gap(5).items_center().flex_wrap()
        .when(c.wave !== null, (e) => e.child(this.chip(t, `W${c.wave}`, t.muted, `wb-w-${spec}-${c.id}`)))
        .when(Boolean(status) && status !== "reviewed", (e) => e.child(this.chip(t, back ? `${status}, orchestrator working` : status, back ? t.dim : tone, `wb-s-${spec}-${c.id}`)))
        .when(c.state === "reviewed", (e) => e.child(this.chip(t, back ? "reviewed, orchestrator working" : "reviewed, ready to commit", back ? t.dim : tone, `wb-s-${spec}-${c.id}`)))
        .children(c.workers.map((w) => this.worker(t, w, workers[w], `wb-k-${spec}-${c.id}-${w}`, on[w] !== c.id)))
        .when(c.waitingOn.length > 0, (e) => e.child(div().text_size(10.5).text_color(t.dim).child("waits for"))
          .children(c.waitingOn.map((b) => this.chip(t, b.id, this.tone(t, b.state ?? "todo"), `wb-b-${spec}-${c.id}-${b.id}`))))
        .when(c.waitingOn.length === 0 && c.outside.length > 0 && c.lane !== "done", (e) => e.child(div().text_size(10.5).text_color(t.dim).child(`also needs ${c.outside.join(", ")} (another spec)`)))
        .when(c.unblocks.length > 0 && c.lane !== "ready", (e) => e.child(div().text_size(10.5).text_color(t.dim).child(`unblocks ${c.unblocks.join(", ")}`))));
  }

  lane(lane, b, t, mono, workers) {
    const cards = this.lanesOf(b)[lane.id], on = this.currentTickets(b);
    if (!cards.length) return null;
    const done = lane.id === "done", folded = done && !this.showDone;
    const dot = lane.id === "ready" ? t.foreground : this.tone(t, lane.id === "review" ? "review" : lane.id);
    return v_flex().id(`wb-lane-${lane.id}`).gap(6)
      .child(h_flex().id(`wb-head-${lane.id}`).gap(7).items_center().h(20)
        .when(done, (e) => e.cursor_pointer().on_click((_e, cx) => { this.showDone = !this.showDone; cx.notify(); }))
        .child(div().size(7).rounded(4).flex_none().bg(dot))
        .child(div().text_size(11.5).font_semibold().text_color(t.foreground).child(lane.label))
        .child(div().text_size(11).text_color(t.dim).child(String(cards.length)))
        .when(lane.id === "ready" && b.next.length > 0, (e) => e.child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(`next wave: ${b.next.join(", ")}`)))
        .when(done, (e) => e.child(div().flex_1()).child(div().text_size(10.5).text_color(t.dim).child(folded ? "show" : "hide"))))
      .when(!folded, (e) => e.children(cards.map((c) => this.card(c, t, mono, b.name, workers, on))));
  }

  summary(b, t) {
    const L = this.lanesOf(b), n = (l) => L[l].length, pct = (k) => `${b.total ? (100 * k) / b.total : 0}%`;
    const counts = [["working", "in progress", t.working, n("working")], ["review", "in review", t.accent, n("review")], ["you", "need you", t.blocked, this.asks(b).waiting.length], ["ready", "ready", t.foreground, n("ready")], ["blocked", "blocked", t.ansi3, n("blocked")]]
      .filter(([, , , k]) => k > 0);
    return v_flex().gap(7)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(14).font_semibold().child(b.name))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(ago(b.mtime))))
      .child(h_flex().gap(8).items_center()
        .child(h_flex().flex_1().h(6).rounded(3).overflow_hidden().bg(t.raised)
          .child(div().h_full().w(pct(n("done"))).bg(t.done))
          .child(div().h_full().w(pct(n("working") + n("review") + n("you"))).bg(t.working)))
        .child(div().flex_none().text_size(12).text_color(t.muted).child(`${b.done} of ${b.total} done`)))
      .when(b.wave !== null || counts.length > 0, (e) => e.child(h_flex().gap(10).flex_wrap().text_size(11.5)
        .when(b.wave !== null, (x) => x.child(div().font_semibold().text_color(t.foreground).child(`Wave ${b.wave.n}: ${b.wave.done} of ${b.wave.total} done`)))
        .children(counts.map(([, text, color, k]) => div().text_color(color).child(`${k} ${text}`)))))
      .when(b.finished, (e) => e.child(div().text_size(11.5).text_color(t.done).child("Every ticket is done.")));
  }

  /** What waits on you, from the tickets themselves, then the orchestrator's own notes (marked when they've fallen behind). */
  resume(b, t, mono) {
    const r = b.resume, why = this.behind(b), { waiting, answered } = this.asks(b);
    const quiet = (s) => /^(none|nothing|n\/a)\b/i.test(s);
    // Written before the orchestrator went back to work: you have probably answered what it was waiting for.
    const replied = Boolean(r.waiting) && !quiet(r.waiting) && this.answered(b.progressAt);
    const clamp = (s) => (this.showNotes || s.length <= 220 ? s : `${s.slice(0, 220)}…`);
    const lines = [["State", r.state], ["Next action", r.next], [replied ? "What they were waiting for (written before you replied)" : "Their note on what they wait for", r.waiting && !quiet(r.waiting) ? r.waiting : ""],
      ["Uncommitted on purpose", r.uncommitted], ["Notes", r.notes]].filter(([, text]) => Boolean(text));
    const shown = lines.filter(([label]) => this.showNotes || label === "Next action" || label.startsWith("Their") || label.startsWith("What they"));
    const longer = lines.length > shown.length || shown.some(([, text]) => text.length > 220);
    const line = ([label, text]) => {
      const old = why || (replied && label.startsWith("What they"));
      return v_flex().gap(1)
        .child(div().text_size(10.5).text_color(t.dim).child(label))
        .child(div().text_size(12).text_color(old ? t.dim : label === "Next action" ? t.foreground : t.muted).child(clamp(text)));
    };
    const ask = (c, back) => h_flex().id(`wb-need-${b.name}-${c.id}`).gap(7).items_start().px(2).py(1).rounded(5)
      .when(Boolean(c.file), (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => this.open(`${b.name}/issues/${c.file}`)))
      .child(div().flex_none().w(20).font_family(mono).text_size(11).text_color(back ? t.dim : t.blocked).child(c.id))
      .child(div().flex_1().min_w(0).text_size(12).text_color(back ? t.muted : t.foreground).child(c.title))
      .child(div().flex_none().text_size(10.5).text_color(back ? t.dim : t.blocked)
        .child(back ? "orchestrator is working on it" : c.state === "reviewed" ? "go-ahead to commit" : c.raw.replace(/\s*\(.*$/, "").trim() || "your check"));
    return v_flex().gap(10)
      .child(v_flex().id("wb-waiting").p(10).gap(6).rounded(8).border_1().border_color(waiting.length ? t.blocked + "66" : t.border).bg(t.surface)
        .child(div().text_size(10.5).text_color(t.dim).child("Waiting on you"))
        .when(waiting.length === 0, (e) => e.child(div().text_size(12).text_color(t.muted).child("Nothing waiting on you.")))
        .children(waiting.map((c) => ask(c, false)))
        .when(answered.length > 0, (e) => e.child(div().text_size(10.5).text_color(t.dim).child("Marked as waiting on you, but the orchestrator is working again (you've replied?):"))
          .children(answered.map((c) => ask(c, true)))))
      .when(lines.length > 0 || Boolean(why), (e) => e.child(v_flex().id("wb-notes").p(10).gap(8).rounded(8).border_1().border_color(t.border).bg(t.surface)
        .child(h_flex().gap(6).items_center()
          .child(div().flex_1().text_size(10.5).text_color(t.dim).child("Orchestrator's notes (progress.md)"))
          .when(Boolean(why), (x) => x.child(div().id("wb-behind").flex_none().px(5).h(16).flex().items_center().rounded(4).bg(t.raised).text_size(10.5).text_color(t.ansi3)
            .tooltip(`Out of date: ${why}.\nThe tickets above are live; these notes are whatever the orchestrator last wrote.`).child("out of date"))))
        .children(shown.map(line))
        .when(Boolean(why), (x) => x.child(div().text_size(11).text_color(t.ansi3).child(`Out of date: ${why}.`)))
        .when(longer, (x) => x.child(div().id("wb-more").text_size(11).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => { this.showNotes = !this.showNotes; cx.notify(); }).child(this.showNotes ? "Show less" : "Show all")))))
      .child(h_flex().id("wb-open-progress").gap(4).items_center().cursor_pointer().text_size(11).text_color(t.dim).hover((s) => s.text_color(t.foreground))
        .on_click(() => this.open(`${b.name}/progress.md`)).child("Open progress.md"));
  }

  crew(b, t, workers) {
    const busy = new Map();
    for (const l of ["working", "review", "you"]) for (const c of b.lanes[l]) for (const w of c.workers) busy.set(w, [...(busy.get(w) ?? []), c.id]);
    // A worker whose terminal is gone (an old tab's) only shows while a ticket is still on it.
    const alive = (w) => workers[w] && workerLive(workers[w], terminals()) !== "gone";
    const names = sortWorkers([...new Set([...Object.keys(workers), ...busy.keys()])].filter((w) => busy.has(w) || (alive(w) && !/^orch/i.test(w))));
    if (!names.length) return null;
    return v_flex().gap(5)
      .child(div().text_size(11).font_semibold().text_color(t.dim).child("Workers"))
      .child(h_flex().gap(5).flex_wrap().children(names.map((w) => {
        const on = busy.get(w);
        return h_flex().gap(4).items_center().when(!on, (e) => e.opacity(0.7))
          .child(this.worker(t, w, workers[w], `wb-crew-${w}`))
          .when(Boolean(on), (e) => e.child(div().text_size(10.5).text_color(t.muted).child(`on ${on.join(", ")}`)));
      })));
  }

  specs(boards, current, t) {
    return v_flex().p(4).gap(1).rounded(8).border_1().border_color(t.border).bg(t.surface)
      .children(boards.map((b) => h_flex().id(`wb-spec-${b.name}`).h(28).px(8).gap(8).items_center().rounded(5).cursor_pointer()
        .when(b === current, (e) => e.bg(t.hover)).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.choose(b.name, cx))
        .child(div().size(6).rounded(3).flex_none().bg(b.finished ? t.done : t.working))
        .child(div().flex_1().min_w(0).truncate().text_size(12).child(b.name))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(`${b.done}/${b.total}`))
        .child(div().flex_none().w(26).text_size(11).text_color(t.dim).child(ago(b.mtime)))));
  }

  render(_cx) {
    const t = theme();
    const mono = settings().font_family ?? "JetBrains Mono";
    const boards = this.data?.boards ?? [];
    const b = this.current(boards);
    const workers = this.data?.workers ?? {};
    const waitingN = b ? this.asks(b).waiting.length : 0;
    const text = (s) => div().p(4).text_size(12.5).text_color(t.dim).child(s);
    let body;
    if (!this.data) body = text(this.error ?? "Reading the specs…");
    else if (!this.root) body = text("Open a space in a project folder: the Board reads its .scratch folder.");
    else if (!b) body = v_flex().gap(6).p(4).text_size(12.5).text_color(t.dim)
      .child(div().text_color(t.muted).child("No spec here."))
      .child(div().child("The Board shows an orchestrator's work: .scratch/<spec>/issues/*.md (each with Blocked by and Status lines) and .scratch/<spec>/progress.md in this repository."));
    else {
      const resume = this.resume(b, t, mono), crew = this.crew(b, t, workers);
      body = v_flex().gap(14)
        .child(this.summary(b, t))
        .when(this.error !== null, (e) => e.child(div().text_size(11.5).text_color(t.ansi1).child(this.error)))
        .when(resume !== null, (e) => e.child(resume))
        .when(crew !== null, (e) => e.child(crew))
        .children(LANES.map((lane) => this.lane(lane, b, t, mono, workers)).filter((x) => x !== null));
    }
    return v_flex().id("ws-board").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().child("Board"))
        .when(waitingN > 0, (e) => e.child(div().id("wb-dot").size(7).rounded(4).flex_none().bg(t.blocked).tooltip(`${waitingN} waiting on you`)))
        .child(div().flex_1())
        .when(boards.length > 1, (e) => e.child(h_flex().id("wb-pick").h(24).px(8).gap(5).items_center().rounded(5).max_w(190).cursor_pointer().text_size(11.5).text_color(t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => { this.picking = !this.picking; cx.notify(); })
          .child(div().min_w(0).truncate().child(b?.name ?? "Spec")).child(div().flex_none().child(this.picking ? "▴" : "▾")))))
      .child(div().id("wb-scroll").flex_1().min_h(0).overflow_y_scrollbar()
        .child(v_flex().p(12).gap(14)
          .when(this.picking && boards.length > 1, (e) => e.child(this.specs(boards, b, t)))
          .child(body)));
  }
}
