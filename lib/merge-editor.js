// @ts-check
// The merge editor, as VS Code has it, shown by Changes (ws-review) in place of a diff for a file
// in conflict: Incoming (theirs) on the left and Current (ours) on the right, lined up, each conflict
// with Accept Incoming / Accept Both / Ignore on its side; the Result below, where each conflict
// shows what it takes (Current, Incoming, both, Edited, or nothing yet: Base) with Accept, Both,
// Edit and Reset. Edit result switches the whole result to an editor. Complete Merge writes the
// result and stages the file (asks first while conflicts remain), then goes on to the next file in
// conflict (shared "ws.merge.current" { root, path, at } tells Changes which). A file deleted on one
// side, or binary, gets a choice of versions instead.
// A nested view: cx.new(MergeEditor, { root, path, on, height }); set_props shows another file
// (height: the space it has, from the parent, which knows it even while the editor is hidden).
// Commands come in props { cmd, cmdAt }: next, prev, current, incoming, reset, complete,
// keep-current, keep-incoming, delete. Choices are kept (localStorage) until completed.
// Edit lib/, then scripts/sync-lib.sh.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, Textarea, TextareaState, Editor, EditorState, ScrollHandle } from "gpui-base";
import { exec, theme, settings, notify, readTextFile, writeTextFile, shared, setShared } from "herdr";
import { parseMerge, fresh, isResolved, chosen, label, result, apply, sideRows, resultRows, MARKER } from "./merge.js";
import { wordDiff } from "./diff-words.js";

const ROW = 20;
export const CURRENT = "ws.merge.current";
const base = (p) => p.slice(p.lastIndexOf("/") + 1);

export class MergeEditor extends View {
  init(props, cx) {
    const p = props ?? {};
    this.acx = cx;            // kept: update() has none, and loads run as tasks
    this.root = p.root ?? null; this.path = p.path ?? null; this.on = p.on ?? null;
    this.cmdAt = p.cmdAt ?? 0; // the last command taken
    this.given = p.height ?? null; // the height the parent gives
    this.mode = "loading";    // loading | merge | choose | done | error
    this.error = null;
    this.segments = []; this.eol = true; this.states = [];
    this.stages = {};         // stage number → blob id
    this.disk = null;         // the file as read, so writing refuses if it changed meanwhile
    this.op = "";             // "Merging feat into main", …
    this.curLabel = "Current"; this.incLabel = "Incoming";
    this.openTop = new Set(); this.openRes = new Set(); // unfolded unchanged runs
    this.editing = null;      // a conflict whose result is being typed (index)
    this.whole = null;        // EditorState while editing the whole result
    this.confirm = false;     // Complete Merge asked once with conflicts left
    this.busy = false;
    this.at = null;           // the conflict last gone to
    this.headH = 80;          // the header's measured height
    this.height = 0;
    this.topScroll = ScrollHandle.new(); this.resScroll = ScrollHandle.new();
    this.box = TextareaState.new({ placeholder: "The lines this conflict should have", rows: 4 });
    this.box.set_auto_grow?.(3, 16);
    if (!this.root || !this.path) { this.mode = "error"; this.error = "Pick a file in conflict."; return; }
    this.load(cx);
  }

  /** Changes shows another file (or the same one again: then nothing changes). */
  update(props) {
    const p = props ?? {};
    if (p.root !== this.root || p.path !== this.path || (p.on ?? null) !== this.on) this.show(p, this.acx);
    if (p.cmdAt && p.cmdAt !== this.cmdAt) { this.cmdAt = p.cmdAt; this.command(p.cmd, this.acx); }
    if (p.height != null) this.given = p.height;
    this.acx.notify();
  }

  git(args) {
    return exec("git", args, { cwd: this.root, on: this.on, timeout: 60000 }).catch((e) => ({ code: -1, stdout: "", stderr: String(e?.message ?? e) }));
  }

  key() { return `ws-merge:${this.on ?? ""}:${this.root}:${this.path}:${this.stages[2] ?? ""}:${this.stages[3] ?? ""}`; }
  save() { localStorage.setItem(this.key(), JSON.stringify(this.states)); }

  load(cx) {
    this.mode = "loading";
    cx.spawn(async (cx) => {
      try {
        const ls = await this.git(["ls-files", "-u", "-z", "--", this.path]);
        this.stages = {};
        for (const entry of ls.stdout.split("\0").filter(Boolean)) {
          const m = /^\d+ ([0-9a-f]+) (\d)\t/.exec(entry);
          if (m) this.stages[m[2]] = m[1];
        }
        await this.describe();
        if (!this.stages[2] && !this.stages[3]) { this.mode = "done"; return; }
        if (!this.stages[2] || !this.stages[3]) { this.mode = "choose"; this.why = !this.stages[2] ? "Deleted in Current, changed in Incoming." : "Changed in Current, deleted in Incoming."; return; }
        const empty = this.stages[1] ?? (await this.git(["hash-object", "-w", "/dev/null"])).stdout.trim();
        const r = await this.git(["merge-file", "-p", "--diff3", `--marker-size=${MARKER}`, "-L", "Current", "-L", "Base", "-L", "Incoming", "--object-id", this.stages[2], empty, this.stages[3]]);
        if (r.code < 0 || r.code > 127 || (r.code !== 0 && !r.stdout)) throw new Error(r.stderr.trim() || "git merge-file failed");
        if (r.stdout.includes("\0")) { this.mode = "choose"; this.why = "A binary file: take one side."; return; }
        const { segments, eol } = parseMerge(r.stdout);
        this.segments = segments; this.eol = eol;
        const n = segments.filter((s) => s.kind === "conflict").length;
        let saved = null;
        try { saved = JSON.parse(localStorage.getItem(this.key()) ?? "null"); } catch { saved = null; }
        this.states = Array.isArray(saved) && saved.length === n ? saved : Array.from({ length: n }, fresh);
        this.disk = this.on ? null : await readTextFile(`${this.root}/${this.path}`).catch(() => null);
        this.mode = "merge";
      } catch (e) {
        this.mode = "error"; this.error = String(e?.message ?? e);
      } finally {
        cx.notify();
      }
    });
  }

  /** What's being merged, and the two sides' names. */
  async describe() {
    const verify = async (ref) => ((await this.git(["rev-parse", "-q", "--verify", ref])).stdout.trim() || null);
    const short = async (ref) => (await this.git(["log", "-1", "--format=%h %s", ref])).stdout.trim();
    const branch = (await this.git(["branch", "--show-current"])).stdout.trim() || (await this.git(["rev-parse", "--short", "HEAD"])).stdout.trim();
    this.curLabel = branch;
    if (await verify("MERGE_HEAD")) {
      const name = (await this.git(["name-rev", "--name-only", "--exclude=tags/*", "MERGE_HEAD"])).stdout.trim();
      this.incLabel = name && name !== "undefined" ? name : (await short("MERGE_HEAD")).split(" ")[0];
      this.op = `Merging ${this.incLabel} into ${branch}`;
    } else if (await verify("REBASE_HEAD")) {
      const onto = (await this.git(["rev-parse", "--short", "HEAD"])).stdout.trim();
      this.curLabel = `${onto} (onto)`; this.incLabel = await short("REBASE_HEAD");
      this.op = `Rebasing: applying ${this.incLabel}`;
    } else if (await verify("CHERRY_PICK_HEAD")) {
      this.incLabel = await short("CHERRY_PICK_HEAD"); this.op = `Cherry-picking ${this.incLabel}`;
    } else if (await verify("REVERT_HEAD")) {
      this.incLabel = `revert of ${await short("REVERT_HEAD")}`; this.op = `Reverting into ${branch}`;
    } else { this.incLabel = "incoming"; this.op = "Resolving a conflict"; }
  }

  set(k, st, cx) {
    this.states = this.states.map((s, i) => (i === k ? st : s));
    this.confirm = false;
    this.save(); cx.notify();
  }

  all(side, cx) {
    this.states = this.states.map((s) => apply(s, side, "accept"));
    this.confirm = false; this.save(); cx.notify();
  }

  reset(cx) {
    this.states = this.states.map(fresh); this.editing = null; this.confirm = false;
    this.whole?.release?.(); this.whole = null;
    localStorage.removeItem(this.key()); cx.notify();
  }

  edit(k, cx) {
    this.editing = k;
    const seg = this.segments.filter((s) => s.kind === "conflict")[k];
    this.box.set_value(chosen(seg, this.states[k]).join("\n"));
    this.box.focus();
    cx.notify();
  }

  editWhole(cx) {
    if (this.whole) { this.whole.release?.(); this.whole = null; cx.notify(); return; }
    const ext = this.path.split(".").pop() ?? "";
    this.whole = EditorState.new({ language: ext, value: result(this.segments, this.states, this.eol) });
    cx.notify();
  }

  unresolved() { return this.whole ? 0 : this.states.filter((s) => !isResolved(s)).length; }

  /** Writes the result and stages the file (asks once while conflicts remain). */
  complete(cx) {
    if (this.busy) return;
    const left = this.unresolved();
    if (left && !this.confirm) { this.confirm = true; cx.notify(); return; }
    if (this.on) { notify({ title: "Merge editor", body: "Writing files on another machine isn't supported yet: resolve there, or take one side.", level: "warning" }); return; }
    const text = this.whole ? this.whole.value() : result(this.segments, this.states, this.eol);
    this.busy = true; cx.notify();
    cx.spawn(async (cx) => {
      try {
        await writeTextFile(`${this.root}/${this.path}`, text, this.disk).catch(() => { throw new Error("The file changed on disk since the merge editor opened it. Reopen it to start from the new version."); });
        const r = await this.git(["add", "--", this.path]);
        if (r.code !== 0) throw new Error(r.stderr.trim() || "git add failed");
        localStorage.removeItem(this.key());
        notify({ title: `Resolved ${base(this.path)}`, body: "Staged.", level: "success", timeout: 3000 });
        this.next(cx);
      } catch (e) {
        notify({ title: "Complete Merge failed", body: String(e?.message ?? e).slice(0, 300), level: "error" });
      } finally {
        this.busy = false; cx.notify();
      }
    });
  }

  /** Keeps one side's file whole (or deletes it): for binary files and delete/modify conflicts. */
  take(which, cx) {
    if (this.busy) return;
    this.busy = true; cx.notify();
    cx.spawn(async (cx) => {
      const steps = which === "delete" ? [["rm", "-q", "--", this.path]] : [["checkout", `--${which}`, "--", this.path], ["add", "--", this.path]];
      try {
        for (const s of steps) { const r = await this.git(s); if (r.code !== 0) throw new Error(r.stderr.trim()); }
        notify({ title: `Resolved ${base(this.path)}`, body: which === "delete" ? "Deleted and staged." : `Took ${which === "ours" ? "Current" : "Incoming"}; staged.`, level: "success", timeout: 3000 });
        this.next(cx);
      } catch (e) {
        notify({ title: "Resolve failed", body: String(e?.message ?? e).slice(0, 300), level: "error" });
      } finally { this.busy = false; cx.notify(); }
    });
  }

  /** Shows another file in conflict here, starting over. */
  show(target, cx) {
    this.root = target.root; this.path = target.path; this.on = target.on ?? null;
    this.segments = []; this.states = []; this.stages = {}; this.editing = null; this.confirm = false; this.at = null;
    this.whole?.release?.(); this.whole = null;
    this.openTop = new Set(); this.openRes = new Set();
    this.load(cx);
    cx.notify();
  }

  /** After a file is resolved: the next file in conflict, else close (the merge goes on in Changes). */
  next(cx) {
    cx.spawn(async (cx) => {
      const r = await this.git(["diff", "--name-only", "-z", "--diff-filter=U"]);
      const left = r.stdout.split("\0").filter(Boolean);
      if (!left.length) {
        notify({ title: "No conflicts left", body: "Continue (above) finishes it.", level: "success", timeout: 4000 });
        setShared(CURRENT, { root: this.root, path: null, at: Date.now() });
        this.mode = "done"; cx.notify();
        return;
      }
      setShared(CURRENT, { root: this.root, path: left[0], at: Date.now() });
      this.show({ root: this.root, path: left[0], on: this.on }, cx);
    });
  }

  /** Scrolls both panes to conflict `k` (or the next unresolved one). */
  go(k, cx) {
    const top = sideRows(this.segments, this.openTop).findIndex((r) => r.kind === "head" && r.conflict === k);
    const res = resultRows(this.segments, this.states, this.openRes).findIndex((r) => r.kind === "head" && r.conflict === k);
    this.at = k;
    // Revealing scrolls as little as it can: go to the end first, so the conflict lands at the top.
    this.topScroll.scroll_to_item(100000); this.resScroll.scroll_to_item(100000);
    cx.spawn(async (cx) => { await cx.sleep(32); if (top >= 0) this.topScroll.scroll_to_item(Math.max(0, top - 2)); if (res >= 0) this.resScroll.scroll_to_item(Math.max(0, res - 2)); cx.notify(); });
  }

  step(dir, cx) {
    const n = this.states.length;
    if (!n) return;
    const from = this.at ?? (dir > 0 ? -1 : n);
    let k = from;
    for (let i = 0; i < n; i++) { k = (k + dir + n) % n; if (!isResolved(this.states[k]) || i === n - 1) break; }
    this.go(k, cx);
  }

  // ---------- drawing ----------

  link(id, text, on, onClick, t, color, tip = null) {
    return div().id(id).flex_none().px(3).cursor_pointer().text_size(11.5).text_color(on ? color : t.muted)
      .when(on, (e) => e.font_semibold()).hover((s) => s.text_color(color)).when(Boolean(tip), (e) => e.tooltip(tip))
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); }).child(on ? `✓ ${text}` : text);
  }

  btn(id, label, onClick, t, solid = false, disabled = false) {
    return h_flex().id(id).h(26).px(10).flex_none().items_center().rounded(6).text_size(12)
      .bg(solid ? t.solid : t.raised).text_color(disabled ? t.dim : solid ? t.solid_foreground : t.foreground)
      .when(!disabled, (e) => e.cursor_pointer().hover((s) => s.opacity(0.85)).on_click((_e, cx) => onClick(cx))).child(label);
  }

  /** A line's text; with `against`, the words that differ from it (Base) are marked. */
  text(line, against, color, t, key) {
    if (line == null) return div().flex_1();
    const tabs = (s) => s.replace(/\t/g, "    ");
    const d = against != null ? wordDiff(against, line) : null;
    if (!d) return div().flex_1().min_w(0).whitespace_normal().child(tabs(line) || " ");
    const pieces = d.new.flatMap((w) => (w.text.match(/\s+|\S+/g) ?? []).map((text) => ({ text, changed: w.changed })));
    return h_flex().flex_1().min_w(0).flex_wrap().children(pieces.map((w, i) => div().id(`${key}-${i}`).flex_none().when(w.changed, (e) => e.bg(color + "55")).child(tabs(w.text))));
  }

  fold(id, hidden, onClick, t) {
    return div().id(id).w_full().h(22).flex_none().flex().items_center().px(46).text_size(11).text_color(t.dim).cursor_pointer().bg(t.surface)
      .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => onClick(cx)).child(`⋯ ${hidden} unchanged line${hidden === 1 ? "" : "s"}`);
  }

  topPane(t, h, mono, rows) {
    const conflicts = this.segments.filter((s) => s.kind === "conflict");
    const ui = settings().ui_font ?? "system-ui", x2 = 2;
    const inc = t.ansi4, cur = t.ansi2;
    const cell = (text, n, tint, filler, against, color, key) => h_flex().id(key).w_1_2().min_w(0).gap(8).items_start().overflow_hidden()
      .when(Boolean(tint), (e) => e.bg(tint)).when(filler, (e) => e.bg(t.raised).opacity(0.6))
      .child(div().w(38).flex_none().text_right().text_color(t.dim).child(n == null ? "" : String(n)))
      .child(this.text(text, against, color, t, `${key}-t`));
    const seen = new Map(); // conflict → its lines drawn so far (which Base line a row faces)
    const list = rows.map((r, i) => {
      if (r.kind === "fold") return this.fold(`tf-${i}`, r.hidden, (cx) => { this.openTop.add(r.seg); cx.notify(); }, t);
      if (r.kind === "head") {
        const st = this.states[r.conflict] ?? fresh();
        const name = (s) => (s === "inc" ? "Incoming" : "Current");
        const bar = () => div().text_color(t.dim).text_size(11).child("·");
        // Short labels that wrap rather than run into the other side; the full wording is in the tooltip.
        const side = (s, color) => h_flex().w_1_2().min_w(0).min_h(24).px(8).py(2).gap(x2).items_center().flex_wrap().overflow_hidden()
          .border_t(1).border_color(color + "aa").font_family(ui)
          .child(this.link(`ha-${s}-${i}`, `Accept ${name(s)}`, st[s] && !st[s === "inc" ? "cur" : "inc"] && st.custom == null, (cx) => this.set(r.conflict, apply(st, s, "accept"), cx), t, color, `Take ${name(s)}'s lines for this conflict`))
          .child(bar())
          .child(this.link(`hb-${s}-${i}`, "Accept Both", st.cur && st.inc && st.first === s && st.custom == null, (cx) => this.set(r.conflict, apply(st, s, "both"), cx), t, color, `Accept Combination (${name(s)} First): both sides, ${name(s)}'s lines first`))
          .child(bar())
          .child(this.link(`hi-${s}-${i}`, "Ignore", false, (cx) => this.set(r.conflict, apply(st, s, "ignore"), cx), t, color, `Leave ${name(s)}'s lines out`));
        return h_flex().id(`th-${i}`).w_full().flex_none().items_stretch().child(side("inc", inc)).child(div().w(1).flex_none().bg(t.border)).child(side("cur", cur));
      }
      const seg = r.conflict != null ? conflicts[r.conflict] : null;
      const st = r.conflict != null ? this.states[r.conflict] ?? fresh() : null;
      const at = r.conflict != null ? seen.get(r.conflict) ?? 0 : 0;
      if (r.conflict != null) seen.set(r.conflict, at + 1);
      return h_flex().id(`tr-${i}`).w_full().min_h(ROW).flex_none().items_stretch()
        .child(cell(r.left, r.ln, seg ? inc + (st.inc ? "30" : "14") : null, seg != null && r.left == null, seg?.base[at] ?? null, inc, `tl-${i}`))
        .child(div().w(1).flex_none().bg(t.border))
        .child(cell(r.right, r.rn, seg ? cur + (st.cur ? "30" : "14") : null, seg != null && r.right == null, seg?.base[at] ?? null, cur, `tr2-${i}`));
    });
    return v_flex().w_full().h(h).flex_none()
      .child(h_flex().h(28).flex_none().border_b(1).border_color(t.border).text_size(12)
        .child(h_flex().w_1_2().px(10).gap(6).items_center().child(div().font_semibold().text_color(inc).child("Incoming")).child(div().min_w(0).truncate().text_color(t.dim).child(this.incLabel)))
        .child(div().w(1).h_full().bg(t.border))
        .child(h_flex().w_1_2().px(10).gap(6).items_center().child(div().font_semibold().text_color(cur).child("Current")).child(div().min_w(0).truncate().text_color(t.dim).child(this.curLabel))))
      .child(v_flex().id("mg-top").w_full().h(Math.max(0, h - 29)).flex_none().overflow_y_scrollbar().track_scroll(this.topScroll).font_family(mono).text_size(12.5)
        .children(list));
  }

  resultPane(t, h, mono, rows) {
    const left = this.unresolved();
    const ui = settings().ui_font ?? "system-ui";
    const head = h_flex().h(30).flex_none().px(10).gap(8).items_center().border_b(1).border_t(1).border_color(t.border).text_size(12).font_family(ui)
      .child(div().font_semibold().child("Result"))
      .child(div().min_w(0).truncate().text_color(t.dim).child(this.path))
      .child(div().flex_1())
      .child(div().text_color(left ? t.ansi3 : t.ansi2).child(this.whole ? "editing the whole result" : left ? `${left} conflict${left === 1 ? "" : "s"} remaining` : "No conflicts remaining"))
      .child(this.btn("mg-edit-whole", this.whole ? "Back to conflicts" : "Edit result", (cx) => this.editWhole(cx), t));
    const bodyH = Math.max(0, h - 31);
    if (this.whole) {
      return v_flex().w_full().h(h).flex_none().child(head)
        .child(div().w_full().h(bodyH).flex_none().child(Editor.new(this.whole).font_family(mono).text_size(12.5).size_full()));
    }
    const list = [];
    for (const [i, r] of rows.entries()) {
      if (r.kind === "fold") { list.push(this.fold(`rf-${i}`, r.hidden, (cx) => { this.openRes.add(r.seg); cx.notify(); }, t)); continue; }
      if (r.kind === "head") {
        const k = r.conflict, st = this.states[k] ?? fresh(), done = isResolved(st);
        list.push(h_flex().id(`rh-${i}`).w_full().min_h(24).flex_none().px(8).gap(4).items_center().flex_wrap().font_family(ui).border_t(1).border_color(done ? t.ansi2 + "aa" : t.ansi3 + "cc")
          .bg(this.at === k ? t.selected : t.background)
          .child(div().pl(38).flex_1().min_w(0).truncate().text_size(11).text_color(done ? t.muted : t.ansi3).child(label(st)))
          .child(this.link(`rc-${i}`, "Current", st.cur && !st.inc && st.custom == null, (cx) => this.set(k, apply(st, "cur", "accept"), cx), t, t.ansi2))
          .child(this.link(`ri-${i}`, "Incoming", st.inc && !st.cur && st.custom == null, (cx) => this.set(k, apply(st, "inc", "accept"), cx), t, t.ansi4))
          .child(this.link(`rb-${i}`, "Both", st.cur && st.inc && st.custom == null, (cx) => this.set(k, apply(st, "cur", "both"), cx), t, t.foreground))
          .child(this.link(`re-${i}`, "Edit", st.custom != null, (cx) => this.edit(k, cx), t, t.accent))
          .child(this.link(`rr-${i}`, "Reset", false, (cx) => this.set(k, fresh(), cx), t, t.foreground)));
        if (this.editing === k) {
          list.push(v_flex().id(`red-${i}`).mx(46).my(4).gap(6)
            .child(div().px(8).py(6).rounded(6).border_1().border_color(t.accent).bg(t.surface).child(Textarea.new(this.box).w_full().font_family(mono).text_size(12.5)))
            .child(h_flex().gap(6).justify_end()
              .child(this.btn(`red-cancel-${i}`, "Cancel", (cx) => { this.editing = null; cx.notify(); }, t))
              .child(this.btn(`red-done-${i}`, "Use these lines", (cx) => { this.editing = null; this.set(k, { ...st, custom: this.box.value() }, cx); }, t, true))));
        }
        continue;
      }
      if (this.editing != null && r.conflict === this.editing) continue;
      const st = r.conflict != null ? this.states[r.conflict] ?? fresh() : null;
      list.push(h_flex().id(`rl-${i}`).w_full().min_h(ROW).flex_none().gap(8).items_start()
        .when(st != null, (e) => e.bg(isResolved(st) ? t.ansi2 + "14" : t.ansi3 + "14"))
        .child(div().w(38).flex_none().text_right().text_color(t.dim).child(r.n == null ? "" : String(r.n)))
        .child(r.text == null ? div().text_color(t.dim).child("(no lines)") : this.text(r.text, null, null, t, `rl-${i}-t`)));
    }
    return v_flex().w_full().h(h).flex_none().child(head)
      .child(v_flex().id("mg-res").w_full().h(bodyH).flex_none().overflow_y_scrollbar().track_scroll(this.resScroll).font_family(mono).text_size(12.5).children(list));
  }

  /** Two rows: the file and what's being merged, with Complete Merge; then the conflict tools. */
  header(t) {
    const n = this.states.length, left = this.unresolved();
    const top = h_flex().min_h(44).flex_none().px(12).py(4).gap(10).items_center()
      .child(v_flex().min_w(0).flex_1()
        .child(div().truncate().font_semibold().child(this.path ? `Merging ${this.path}` : "Merge editor"))
        .child(div().truncate().text_size(11.5).text_color(t.dim).child(this.op)))
      .when(this.mode === "merge", (e) => e.child(this.btn("mg-complete", this.busy ? "Completing…" : this.confirm ? `${left} unresolved keep Base: complete anyway?` : "Complete Merge", (cx) => this.complete(cx), t, true)));
    const tools = this.mode === "merge" && n > 0
      ? h_flex().min_h(36).flex_none().px(12).py(4).gap(6).items_center().flex_wrap().border_t(1).border_color(t.border)
        .child(div().flex_none().text_size(12).text_color(left ? t.ansi3 : t.ansi2).child(left ? `${left} of ${n} conflict${n === 1 ? "" : "s"} left` : `${n} conflict${n === 1 ? "" : "s"}, all resolved`))
        .child(this.btn("mg-prev", "↑", (cx) => this.step(-1, cx), t))
        .child(this.btn("mg-next", "↓", (cx) => this.step(1, cx), t))
        .child(div().flex_1())
        .child(this.btn("mg-all-cur", "Accept all Current", (cx) => this.all("cur", cx), t))
        .child(this.btn("mg-all-inc", "Accept all Incoming", (cx) => this.all("inc", cx), t))
        .child(this.btn("mg-reset", "Reset", (cx) => this.reset(cx), t))
      : null;
    return v_flex().id("mg-head").flex_none().border_b(1).border_color(t.border)
      .on_size_change((size, cx) => { const h = size.height / (Number(settings().zoom) || 1); if (Math.abs(h - this.headH) > 0.5) { this.headH = h; cx.notify(); } })
      .child(top).when(tools !== null, (e) => e.child(tools));
  }

  /** A command Changes passed on (its keys, ws-review:merge-<command>). */
  command(c, cx) {
    if (c === "next" || c === "prev") this.step(c === "next" ? 1 : -1, cx);
    else if (c === "current" || c === "incoming") this.all(c === "current" ? "cur" : "inc", cx);
    else if (c === "reset") this.reset(cx);
    else if (c === "complete") this.complete(cx);
    else if (this.mode === "choose" && (c === "keep-current" || c === "keep-incoming" || c === "delete")) this.take(c === "delete" ? "delete" : c === "keep-current" ? "ours" : "theirs", cx);
  }

  render(_cx) {
    const t = theme();
    const mono = settings().font_family ?? "JetBrains Mono";
    const root = v_flex().id("ws-merge").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(12.5)
      .on_size_change((size, cx) => { const h = size.height / (Number(settings().zoom) || 1); if (Math.abs(h - this.height) > 0.5) { this.height = h; cx.notify(); } })
      .child(this.header(t));
    if (this.mode === "loading") return root.child(div().p(16).text_color(t.dim).child("Reading the conflict…"));
    if (this.mode === "error") return root.child(div().p(16).text_color(t.ansi1).whitespace_normal().child(this.error));
    if (this.mode === "done") {
      return root.child(v_flex().p(16).gap(10).text_color(t.muted).whitespace_normal()
        .child(div().child(`No conflict left in ${this.path}.`))
        .child(div().child("When no file is in conflict, Continue (above) finishes the merge.")));
    }
    if (this.mode === "choose") {
      const ours = Boolean(this.stages[2]), theirs = Boolean(this.stages[3]);
      return root.child(v_flex().p(16).gap(12)
        .child(div().whitespace_normal().child(this.why))
        .child(h_flex().gap(8).flex_wrap()
          .when(ours, (e) => e.child(this.btn("mg-take-cur", `Keep Current (${this.curLabel})`, (cx) => this.take("ours", cx), t)))
          .when(theirs, (e) => e.child(this.btn("mg-take-inc", `Keep Incoming (${this.incLabel})`, (cx) => this.take("theirs", cx), t)))
          .when(!ours || !theirs, (e) => e.child(this.btn("mg-delete", "Delete the file", (cx) => this.take("delete", cx), t)))));
    }
    // Each pane as tall as its rows (about 21px each) when both fit; else they share the height,
    // the side-by-side getting up to 55%.
    const avail = Math.max(0, (this.given ?? this.height) - this.headH);
    const top = sideRows(this.segments, this.openTop), res = this.whole ? null : resultRows(this.segments, this.states, this.openRes);
    const topNat = 29 + top.length * 22 + 8, resNat = res ? 31 + res.length * 22 + (this.editing != null ? 140 : 8) : avail;
    let topH, resH;
    if (topNat + resNat <= avail) { topH = topNat; resH = resNat; }
    else {
      topH = Math.min(topNat, Math.max(Math.floor(avail * 0.55), avail - resNat));
      resH = avail - topH;
    }
    return root.child(this.topPane(t, topH, mono, top)).child(this.resultPane(t, resH, mono, res));
  }
}
