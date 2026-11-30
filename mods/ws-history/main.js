// Workstation History: every space's past Claude Code and Codex sessions, grouped by space (the
// shown one first), newest first in each. Opened by the clock in the sidebar's header. Type to
// filter by title or space, ↑/↓ and Enter (or click) to resume one in a new tab in its space,
// Esc to leave. A Claude Code session running now says so and isn't opened a second time.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { spaces, panes, run, theme, props, closeOverlay, checking } from "herdr";
import { spaceFace, duration } from "./space-look.js";
import { loadSessions, spaceFolders, spaceHistory, resumeArgv } from "./sessions.js";

const AGENT = {
  claude: { name: "Claude Code", icon: "icons/claude.svg", tint: "#D97757" },
  codex: { name: "Codex", icon: "icons/codex.svg", tint: false },
};

// The rows: a header per space with sessions (the shown space first), then its sessions.
// `filter`: lower-case words, each found in the title, the space's name or the agent's.
export function historyRows(sp, ps, history, filter) {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const order = [...sp.filter((w) => w.active), ...sp.filter((w) => !w.active)];
  const out = [];
  for (const w of order) {
    const list = spaceHistory(w, ps, history).filter((s) => {
      const hay = `${s.title} ${w.name} ${AGENT[s.agent]?.name ?? ""}`.toLowerCase();
      return words.every((x) => hay.includes(x));
    });
    if (!list.length) continue;
    out.push({ kind: "head", w, n: list.length });
    for (const s of list) out.push({ kind: "session", w, s });
  }
  return out;
}

export default class History extends View {
  init(_props, cx) {
    this.history = {}; // [machine, folder] -> sessions
    this.loading = true;
    this.filter = "";
    this.at = 0; // among the sessions that can be resumed
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Filter sessions by title or space…" });
    this.input.on("change", (_e, cx) => { this.filter = this.input.value(); this.at = 0; cx.notify(); });
    this.input.on("submit", (_e, _cx) => this.go(this.pickable()[this.at]));
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
    if (checking()) return;
    // Every space's folders, one run per machine.
    const ps = panes(), want = {};
    for (const s of spaces()) for (const f of spaceFolders(s, ps)) (want[s.machine ?? ""] ??= new Set()).add(f);
    cx.spawn(async (cx) => {
      await Promise.all(Object.entries(want).map(async ([m, folders]) => {
        try {
          const got = await loadSessions([...folders], m || null);
          for (const [f, list] of Object.entries(got)) this.history[JSON.stringify([m || null, f])] = list;
        } catch {} // a machine away, or no python3 there: its spaces show nothing
      }));
      this.loading = false;
      cx.notify();
    });
  }

  close() {
    closeOverlay(props().overlay);
  }

  rows() {
    return historyRows(spaces(), panes(), this.history, this.filter);
  }

  pickable() {
    return this.rows().filter((r) => r.kind === "session" && !r.s.live);
  }

  go(r) {
    if (!r || r.s.live) return;
    this.close();
    run("tab.new", { space: r.w.id, folder: r.s.folder || undefined, argv: resumeArgv(r.s) });
  }

  render() {
    const t = theme();
    const rows = this.rows();
    const pickable = rows.filter((r) => r.kind === "session" && !r.s.live);
    this.at = Math.max(0, Math.min(this.at, pickable.length - 1));
    const sel = pickable[this.at];
    const now = Date.now();
    const row = (r) => {
      if (r.kind === "head") {
        return h_flex().px(10).pt(10).pb(3).gap(8).items_center().text_size(11).font_semibold().text_color(t.dim)
          .child(spaceFace(t, r.w, 16))
          .child(div().flex_1().min_w(0).truncate().child(r.w.name))
          .child(div().flex_none().font_normal().child(String(r.n)));
      }
      const { s } = r;
      const a = AGENT[s.agent];
      const pic = a.tint ? svg(a.icon).size(14).flex_none().text_color(a.tint) : image(a.icon).w(14).h(14).flex_none();
      return h_flex().id(`hs-${s.agent}-${s.id}`).mx(4).px(10).h(32).flex_none().rounded(7).gap(10).items_center()
        .when(!s.live, (el) => el.cursor_pointer().hover((x) => x.bg(t.hover)).on_click(() => this.go(r)))
        .when(r === sel, (el) => el.bg(t.hover))
        .tooltip(s.live ? `${s.title}\nRunning now` : `${s.title}\nResume in a new tab (${a.name})`)
        .child(pic)
        .child(div().flex_1().min_w(0).truncate().text_color(s.live ? t.muted : t.foreground).child(s.title))
        .child(s.live
          ? div().flex_none().text_size(11).text_color(t.ansi2).child("running")
          : div().flex_none().text_size(11).text_color(t.dim).child(duration(now - s.at)));
    };
    const empty = this.loading ? "Looking…" : this.filter ? "No session matches." : "No Claude Code or Codex sessions in these spaces yet.";
    return v_flex().id("history").track_focus(this.handle).w_full().min_h(0).p(18).gap(10).bg(t.popover).text_size(13)
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") return this.close();
        if (!pickable.length) return;
        if (k === "down") this.at = (this.at + 1) % pickable.length;
        else if (k === "up") this.at = (this.at + pickable.length - 1) % pickable.length;
        else return;
        this.scroll.scroll_to_item(rows.indexOf(pickable[this.at]));
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().items_center()
        .child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child("History"))
        .child(div().id("history-esc").px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.close()).child("Esc")))
      .child(h_flex().h(36).flex_none().px(10).gap(8).items_center().rounded(9).border_1().border_color(t.accent).bg(t.background)
        .child(svg("mods/workspace-chrome/search.svg").size(15).text_color(t.dim))
        .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground)))
      .child(rows.length
        ? v_flex().id("history-list").h(Math.min(420, rows.reduce((h, r) => h + (r.kind === "head" ? 29 : 32), 0))).min_h(0).mb(6)
          .overflow_y_scrollbar().track_scroll(this.scroll).children(rows.map(row))
        : div().px(10).py(12).text_size(12).text_color(t.dim).child(empty));
  }
}
