// Workstation Search: find (and replace) in the focused pane's folder, as VS Code's Search view
// does. Match Case, Whole Word and Regular Expression; results by file, each line with its
// matches marked; a line opens in Files at that line. Only a key opens it: cmd-shift-f (Linux
// ctrl-alt-f) asks the tab bar to show this panel, which then focuses the query; × closes it. Runs ripgrep; else git grep in a repository; else grep.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, theme, shared, setShared, run, notify, window } from "herdr";
import { command, parse, matcher, ranges, preview, replaceLines, MAX_LINES, TOOLS } from "./find.js";
import { fileIcon } from "./file-icon.js";
import { writeFile } from "./write-file.js";

const ICON = (name) => `mods/ws-search/icons/${name}.svg`;

// The folder Files shows: the focused pane's, else the space's.
function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { root: pane?.cwd || f?.cwd || space?.folder, on };
}

export default class Search extends View {
  init(_props, cx) {
    this.query = InputState.new({ placeholder: "Search" });
    this.replacement = InputState.new({ placeholder: "Replace" });
    this.opts = { matchCase: false, word: false, regex: false };
    this.showReplace = false;
    this.result = null;     // { root, on, query, opts, files, count, limited }
    this.error = null;
    this.running = false;
    this.gen = 0;
    this.collapsed = new Set();
    this.confirm = false;   // Replace All waits for a second press
    this.scroll = ScrollHandle.new();
    this.query.on("change", (_e, cx) => this.later(cx));
    this.query.on("submit", (_e, cx) => this.search(cx));
    this.replacement.on("change", (_e, cx) => { this.confirm = false; cx.notify(); });
    this.replacement.on("submit", (_e, cx) => this.replaceAll(cx));
    // The tab bar's cmd-shift-f: the query, focused and selected (not from render: state can't change there).
    this.focusAt = null; // the first showing comes from the key: take it
    this.takeFocus();
    cx.timer.every(150, () => this.takeFocus());
  }

  takeFocus() {
    const ask = shared("ws.search.focus");
    if (!ask || ask === this.focusAt) return;
    this.focusAt = ask;
    this.query.set_selected_range({ start: 0, end: this.query.value().length });
    this.query.focus();
  }

  // As you type, a moment after the last key.
  later(cx) {
    const gen = ++this.gen;
    this.confirm = false;
    cx.timer.after(300, (cx) => { if (gen === this.gen) this.search(cx); });
  }

  search(cx) {
    const query = this.query.value(), opts = { ...this.opts }, { root, on } = location();
    const gen = ++this.gen;
    this.confirm = false;
    if (!query || !root) { this.result = null; this.error = null; this.running = false; cx.notify(); return; }
    this.running = true; cx.notify();
    cx.spawn(async (cx) => {
      try {
        // The first of ripgrep, git grep (in a repository), grep that runs there.
        let r, tool;
        for (tool of TOOLS) {
          const [cmd, args] = command(query, opts, tool);
          r = await exec(cmd, args, { cwd: root, on, timeout: 60000 }).catch((e) => ({ code: -1, stdout: "", stderr: String(e) }));
          const missing = r.code === -1 && /not found|cannot (start|run)|no such file/i.test(r.stderr);
          if (!missing && !(tool === "git" && r.code === 128)) break;
        }
        if (gen !== this.gen) return;
        if (r.code > 1 || r.code < 0) {
          // A bad pattern, or an unreadable file among good results: keep what came back.
          const parsed = parse(r.stdout ?? "");
          if (!parsed.count) { this.result = null; this.error = (r.stderr || `${tool} failed`).trim().split("\n")[0].slice(0, 200); return; }
          this.result = { root, on, query, opts, ...parsed };
        } else this.result = { root, on, query, opts, ...parse(r.stdout) };
        this.error = null;
        this.collapsed = new Set();
      } finally {
        if (gen === this.gen) { this.running = false; cx.notify(); }
      }
    });
  }

  toggle(key, cx) {
    this.opts[key] = !this.opts[key];
    this.search(cx);
  }

  clear(cx) {
    this.gen++;
    this.query.set_value(""); this.replacement.set_value("");
    this.result = null; this.error = null; this.running = false; this.confirm = false;
    cx.notify();
  }

  // A line opens in Files, there.
  open(path, line) {
    const r = this.result;
    if (!r) return;
    setShared("ws.files.open", { path: `${r.root}/${path}`, at: Date.now(), line, find: { query: r.query, opts: r.opts } });
    run("layout.select", { stack: "panel-body", child: "files" });
    run("layout.show", { id: "panel" });
  }

  replaceAll(cx) {
    const r = this.result;
    if (!r?.count || this.replacing) return;
    if (!this.confirm) { this.confirm = true; cx.notify(); return; }
    const re = matcher(r.query, r.opts), replacement = this.replacement.value();
    if (!re) { notify({ title: "Replace", body: "This pattern can't be replaced here (not a JavaScript regular expression).", level: "warning" }); return; }
    this.confirm = false; this.replacing = true; cx.notify();
    cx.spawn(async (cx) => {
      let files = 0, count = 0;
      const failed = [];
      for (const f of r.files) {
        const path = `${r.root}/${f.path}`;
        try {
          const text = await readTextFile(path, { on: r.on });
          if (text === null) throw new Error("gone");
          const out = replaceLines(text, f.lines.map((l) => l.line), re, replacement, r.opts.regex);
          if (!out.count) continue;
          await writeFile(path, out.text, text, r.on);
          files++; count += out.count;
        } catch { failed.push(f.path); }
      }
      this.replacing = false;
      notify({ title: "Replace", level: failed.length ? "warning" : "info", timeout: 4000,
        body: `Replaced ${count} in ${files} file${files === 1 ? "" : "s"}.` + (failed.length ? ` Not changed: ${failed.slice(0, 3).join(", ")}${failed.length > 3 ? "…" : ""}` : "") });
      this.search(cx);
    });
  }

  render(cx) {
    const t = theme();
    const r = this.result, mark = `${t.ansi3}55`;
    const icon = (id, name, tip, onClick, on = false, enabled = true) => div().id(id).size(22).flex().flex_none().items_center().justify_center().rounded(5)
      .text_color(enabled ? (on ? t.foreground : t.muted) : t.dim).when(on, (el) => el.bg(t.selected))
      .when(enabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => onClick(cx)))
      .tooltip(tip).child(svg(ICON(name)).size(15));
    const option = (id, label, tip, key) => div().id(id).h(20).px(4).flex().flex_none().items_center().justify_center().rounded(4)
      .text_size(11.5).font_medium().cursor_pointer().tooltip(tip)
      .text_color(this.opts[key] ? t.foreground : t.dim).when(this.opts[key], (el) => el.bg(t.selected).border_1().border_color(t.accent))
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => this.toggle(key, cx)).child(label);
    const box = (child) => h_flex().h(30).flex_1().min_w(0).pl(8).pr(4).gap(2).items_center().rounded(6).border_1().border_color(t.border).bg(t.background)
      .child(child);

    const summary = this.error ? this.error
      : this.running && !r ? "Searching…"
      : !r ? (location().root ? "" : "No folder")
      : !r.count ? "No results found."
      : `${r.count}${r.limited ? "+" : ""} result${r.count === 1 ? "" : "s"} in ${r.files.length} file${r.files.length === 1 ? "" : "s"}`
        + (r.limited ? ` · the first ${MAX_LINES} shown` : "");

    const rows = [];
    for (const f of r?.files ?? []) {
      const closed = this.collapsed.has(f.path), slash = f.path.lastIndexOf("/");
      rows.push(h_flex().id(`sf-${f.path}`).h(24).flex_none().pl(4).pr(8).gap(5).items_center().rounded(5).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { if (closed) this.collapsed.delete(f.path); else this.collapsed.add(f.path); cx.notify(); })
        .child(svg(`mods/files/chevron-${closed ? "right" : "down"}.svg`).size(12).flex_none().text_color(t.dim))
        .child(fileIcon(f.path.slice(slash + 1), 17))
        .child(div().flex_none().max_w(220).truncate().child(f.path.slice(slash + 1)))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(slash > 0 ? f.path.slice(0, slash) : ""))
        .child(div().flex_none().min_w(18).h(16).px(5).rounded(8).bg(t.selected).text_size(10.5).text_color(t.muted).flex().items_center().justify_center()
          .child(String(f.lines.length))));
      if (closed) continue;
      const re = matcher(r.query, r.opts);
      for (const l of f.lines) {
        const pieces = preview(l.text, ranges(l.text, re));
        rows.push(h_flex().id(`sl-${f.path}:${l.line}`).h(22).flex_none().pl(40).pr(8).items_center().rounded(5).overflow_hidden().whitespace_nowrap()
          .cursor_pointer().hover((s) => s.bg(t.hover)).tooltip(`${f.path}:${l.line}`)
          .on_click(() => this.open(f.path, l.line))
          .children(pieces.map((p, k) => div().id(`sp-${k}`).flex_none().when(p.hit, (el) => el.bg(mark).rounded(2).text_color(t.foreground))
            .child(p.text.replace(/\t/g, "  ")))));
      }
    }

    return v_flex().id("search").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border)
      .text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(2).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().font_semibold().child("Search"))
        .child(icon("s-refresh", "refresh", "Refresh", (cx) => this.search(cx), false, Boolean(this.query.value())))
        .child(icon("s-collapse", "collapse", "Collapse All", (cx) => { this.collapsed = new Set(r?.files.map((f) => f.path)); cx.notify(); }, false, Boolean(r?.count)))
        .child(icon("s-clear", "clear-all", "Clear Search Results", (cx) => this.clear(cx), false, Boolean(r || this.query.value())))
        // No tab bar button opens Search (cmd-shift-f does), so it closes itself.
        .child(div().w(1).h(14).mx(3).flex_none().bg(t.border))
        .child(icon("s-close", "clear", window()?.platform === "macos" ? "Close (⇧⌘F opens)" : "Close (Ctrl+Alt+F opens)", () => run("layout.hide", { id: "panel" }))))
      .child(h_flex().flex_none().px(8).pt(10).gap(4).items_start()
        .child(div().id("s-toggle-replace").w(18).h(30).flex().flex_none().items_center().justify_center().rounded(4).cursor_pointer()
          .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Toggle Replace")
          .on_click((_e, cx) => { this.showReplace = !this.showReplace; this.confirm = false; if (this.showReplace) this.replacement.focus(); cx.notify(); })
          .child(svg(`mods/files/chevron-${this.showReplace ? "down" : "right"}.svg`).size(12)))
        .child(v_flex().flex_1().min_w(0).gap(6)
          .child(box(Input.new(this.query).flex_1().min_w(0).h_full().text_size(12.8).text_color(t.foreground))
            .child(option("s-case", "Aa", "Match Case", "matchCase"))
            .child(option("s-word", "ab", "Match Whole Word", "word"))
            .child(option("s-regex", ".*", "Use Regular Expression", "regex")))
          .when(this.showReplace, (el) => el.child(h_flex().gap(4).items_center()
            .child(box(Input.new(this.replacement).flex_1().min_w(0).h_full().text_size(12.8).text_color(t.foreground)))
            .child(icon("s-replace-all", "replace-all", "Replace All", (cx) => this.replaceAll(cx), this.confirm, Boolean(r?.count) && !this.replacing))))))
      .when(this.confirm && Boolean(r?.count), (el) => el.child(h_flex().flex_none().mx(10).mt(8).px(10).py(6).gap(6).items_center().rounded(6).bg(t.selected).text_size(12)
        .child(div().flex_1().min_w(0).child(`Replace ${r.count}${r.limited ? "+" : ""} line${r.count === 1 ? "" : "s"} in ${r.files.length} file${r.files.length === 1 ? "" : "s"} with "${this.replacement.value()}"?`))
        .child(div().id("s-confirm").px(8).h(22).flex().items_center().rounded(5).bg(t.accent).text_color(t.accent_foreground).cursor_pointer()
          .on_click((_e, cx) => this.replaceAll(cx)).child("Replace"))
        .child(div().id("s-cancel").px(8).h(22).flex().items_center().rounded(5).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.confirm = false; cx.notify(); }).child("Cancel"))))
      .when(Boolean(summary), (el) => el.child(div().flex_none().px(14).pt(8).pb(4).text_size(12).text_color(this.error ? t.ansi1 : t.dim)
        .child(this.running && r ? `${summary} · searching…` : this.replacing ? "Replacing…" : summary)))
      .child(v_flex().id("search-results").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).px(6).pb(6).children(rows));
  }
}
