// Workstation Quick Open (cmd-e, Linux ctrl-alt-p): go to any file in the folder Files shows, as
// VS Code's Quick Open does. Type part of a name (letters in order: "oi" finds otp-input.tsx);
// "name:120" goes to that line. Recently opened files come first. ↑/↓ and Enter (or click) open
// the file in Files; Esc leaves.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { spaces, panes, focused, exec, theme, props, closeOverlay, shared, setShared, run, checking } from "herdr";
import { LISTERS, parseList, splitLine, rank, MAX_FILES } from "./files.js";
import { fileIcon } from "./file-icon.js";

// The folder Files shows: the focused pane's, else the space's.
function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { root: pane?.cwd || f?.cwd || space?.folder, on };
}

export default class QuickOpen extends View {
  init(_props, cx) {
    this.files = null; this.error = null; this.at = 0; this.query = "";
    const { root, on } = location();
    this.root = root; this.on = on;
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Search files by name (append :line to go to a line)" });
    this.input.on("change", (_e, cx) => { this.query = this.input.value(); this.at = 0; this.scroll.scroll_to_item(0); cx.notify(); });
    this.input.on("submit", (_e, _cx) => this.open(this.rows()[this.at]));
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
    if (checking() || !root) return;
    cx.spawn(async (cx) => {
      for (const [cmd, args] of LISTERS) {
        const r = await exec(cmd, args, { cwd: root, on, timeout: 30000 }).catch(() => null);
        if (!r || r.code !== 0) continue; // not installed, or (git) not a repository
        this.files = parseList(r.stdout);
        break;
      }
      if (!this.files) { this.files = []; this.error = "Can't list this folder's files."; }
      cx.notify();
    });
  }

  close() { closeOverlay(props().overlay); }

  // What shows: matches of the query, or (empty) the recently opened files here, then the rest.
  rows() {
    const files = this.files ?? [], { query, line } = splitLine(this.query);
    if (query) return rank(files, query).map((m) => ({ ...m, line }));
    const prefix = `${this.root}/`, have = new Set(files);
    const recent = (Array.isArray(shared("ws.files.recent")) ? shared("ws.files.recent") : [])
      .filter((r) => r.on === this.on && r.path.startsWith(prefix)).map((r) => r.path.slice(prefix.length)).filter((p) => have.has(p));
    const seen = new Set(recent);
    return [...recent.map((path) => ({ path, recent: true, nameAt: [], dirAt: [], line })),
      ...files.filter((p) => !seen.has(p)).slice(0, 60).map((path) => ({ path, nameAt: [], dirAt: [], line }))];
  }

  open(row) {
    if (!row) return;
    setShared("ws.files.open", { path: `${this.root}/${row.path}`, at: Date.now(), ...(row.line ? { line: row.line } : {}) });
    run("layout.select", { stack: "panel-body", child: "files" });
    run("layout.show", { id: "panel" });
    this.close();
  }

  render() {
    const t = theme(), rows = this.rows();
    this.at = Math.max(0, Math.min(this.at, rows.length - 1));
    // Text with the matched letters brighter.
    const marked = (text, at, base, hit) => {
      const set = new Set(at);
      if (!set.size) return [div().text_color(base).child(text)];
      const out = [];
      for (let i = 0; i < text.length;) {
        let j = i; const on = set.has(i);
        while (j < text.length && set.has(j) === on) j++;
        out.push(div().flex_none().text_color(on ? hit : base).when(on, (el) => el.font_semibold()).child(text.slice(i, j)));
        i = j;
      }
      return out;
    };
    const row = (r, i) => {
      const slash = r.path.lastIndexOf("/"), name = r.path.slice(slash + 1), dir = slash > 0 ? r.path.slice(0, slash) : "";
      const sel = i === this.at;
      return h_flex().id(`qo-${r.path}`).h(30).flex_none().px(10).gap(8).items_center().rounded(7).cursor_pointer()
        .bg(sel ? t.selected : t.popover).hover((s) => s.bg(sel ? t.selected : t.hover))
        .on_click(() => this.open(r))
        .child(fileIcon(name, 17))
        .child(h_flex().flex_none().max_w(320).overflow_hidden().whitespace_nowrap().children(marked(name, r.nameAt, t.foreground, t.accent)))
        .child(h_flex().flex_1().min_w(0).overflow_hidden().whitespace_nowrap().text_size(11.5).children(marked(dir, r.dirAt, t.dim, t.muted)))
        .when(Boolean(r.recent), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child("recently opened")));
    };
    const empty = this.error ?? (!this.root ? "No folder here." : this.files === null ? "Listing files…" : this.query ? "No file matches." : "No files.");
    return v_flex().id("quickopen").track_focus(this.handle).w_full().p(10).gap(8).bg(t.popover).text_size(13)
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") return this.close();
        if (!rows.length) return;
        if (k === "down") this.at = (this.at + 1) % rows.length;
        else if (k === "up") this.at = (this.at + rows.length - 1) % rows.length;
        else return;
        this.scroll.scroll_to_item(this.at);
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().h(36).flex_none().px(10).items_center().rounded(8).border_1().border_color(t.accent).bg(t.background)
        .child(Input.new(this.input).flex_1().h_full().text_size(13).text_color(t.foreground)))
      .child(rows.length
        // A height of its own: the popup takes the size of what's in it.
        ? v_flex().id("qo-list").h(Math.min(420, rows.length * 30)).flex_none().overflow_y_scrollbar().track_scroll(this.scroll).children(rows.map(row))
        : div().flex_none().px(10).py(8).text_size(12).text_color(t.dim).child(empty))
      .when(Boolean(this.files && this.files.length >= MAX_FILES), (el) => el.child(div().px(10).text_size(11).text_color(t.dim)
        .child(`The first ${MAX_FILES.toLocaleString()} files are searched.`)));
  }
}
