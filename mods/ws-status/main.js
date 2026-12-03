// Workstation status bar, left half: Herdr's shipped `workspace-status` (Apache-2.0). Only the
// parts marked WS: differ: the branch is a button that opens the Checkout dialog (ws-git), as
// VS Code's status bar does: switch to a branch or tag, or create one.
import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, agents, theme, run, window, keys, focused, panes, exec, openOverlay, notify, checking } from "herdr";
import { setRepoHead, announceChange, changedAt, watchChanges } from "./repo-sync.js";

// WS: the width ws-git gives its "pick" dialogs (lib/git-actions.js SIZES.pick).
const PICK_WIDTH = 600;

function formatShortcut(keys, mac) {
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"], ["alt", "alt"], ["shift", "shift"], ["fn", "function"],
    ["cmd", "platform"], ["super", "platform"], ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([...Object.entries(labels), ["escape", "Esc"], ["pageup", "Page Up"], ["pagedown", "Page Down"]]);
  const lowerAscii = text => text.replace(/[A-Z]/g, letter => letter.toLowerCase());

  return (keys ?? "").split(/\p{White_Space}+/u).filter(Boolean).map(stroke => {
    const parts = stroke.split("-");
    const held = new Set();
    let key;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const lower = lowerAscii(part);
      const mod = modifier.get(lower);
      if (mod) {
        held.add(mod);
      } else if (i === parts.length - 1) {
        if (/^[A-Z]$/.test(part)) held.add("shift");
        key = lower;
      } else if (parts[i + 1] === "" && stroke.endsWith("-")) {
        key = "-";
        break;
      } else if (parts[i + 1].length > 1 && parts[i + 1].startsWith(">")) {
        key = part;
        i++;
      } else {
        return stroke;
      }
    }
    // A modifier-only stroke presses the first held key in GPUI's priority order.
    if (key === undefined) {
      key = ["shift", "control", "alt", "platform", "function"].find(mod => held.has(mod));
      if (key === undefined) return stroke;
      held.delete(key);
    }
    const first = [...key][0] ?? "";
    const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
    return [...Object.keys(labels).filter(mod => held.has(mod)).map(mod => labels[mod]), label].join(mac ? "" : " ");
  }).join(", ");
}

export default class WorkspaceStatus extends View {
  // WS: the folder of the terminal in focus (else the space's), and the machine it is on.
  location() {
    const space = spaces().find((s) => s.active), f = focused();
    const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
    return { cwd: (pane?.terminal ? pane.cwd : null) ?? (f?.terminal ? f.cwd : null) ?? space?.folder ?? null, on: space?.machine ?? null };
  }

  // WS: Herdr's own branch (space.branch) follows a terminal slowly, so after a checkout the bar
  // kept the old name. This reads it from git: the branch, or "detached @ hash". It also tells the
  // other panels where the focused terminal is (repo-sync), and when its branch changed.
  init(_props, cx) {
    this.branch = undefined; // undefined: not read yet; null: not a repository
    this.seen = "";
    this.was = null;         // { where, branch } at the last read
    if (checking()) return;
    this.poll(cx);
    cx.timer.every(1500, (cx) => this.poll(cx));
    watchChanges(cx, (cx) => this.poll(cx));
  }

  poll(cx) {
    if (this.polling) { this.again = true; return; }
    const { cwd, on } = this.location();
    if (!cwd) return;
    this.polling = true;
    cx.spawn(async (cx) => {
      try {
        const script = 'r=$(git rev-parse --show-toplevel) || exit 1; b=$(git symbolic-ref --short -q HEAD) || b="detached @ $(git rev-parse --short HEAD)"; printf "%s\\n%s\\n" "$r" "$b"';
        const r = await exec("sh", ["-c", script], { cwd, on, timeout: 5000 }).catch(() => null);
        const [root, name] = r && r.code === 0 ? r.stdout.split("\n") : [];
        this.branch = root && name ? name : null;
        setRepoHead(this.branch ? { root, on, branch: name } : null);
        const where = `${on ?? ""}|${root ?? ""}`;
        // The branch changed in the repository we were already looking at (a terminal did it, or a
        // dialog that has told them already: then there's nothing to add).
        if (this.was && this.was.where === where && this.was.branch !== this.branch && Date.now() - changedAt() > 3000) announceChange();
        this.was = { where, branch: this.branch };
        const key = `${cwd}\n${on}\n${this.branch}`;
        if (key !== this.seen) { this.seen = key; cx.notify(); }
      } finally {
        this.polling = false;
        if (this.again) { this.again = false; this.poll(cx); }
      }
    });
  }

  // WS: opens ws-git's checkout dialog for the repository of the terminal in focus. No Changes
  // panel needs to be open, so the dialog runs the git steps itself (`run`).
  async checkout() {
    const { cwd, on } = this.location();
    if (!cwd) return;
    const r = await exec("git", ["rev-parse", "--show-toplevel", "--abbrev-ref", "HEAD"], { cwd, on }).catch(() => null);
    const [root, head] = (r?.stdout ?? "").split("\n");
    if (r?.code !== 0 || !root) { notify({ title: "Checkout", body: "This terminal isn't in a git repository.", level: "warning" }); return; }
    const ctx = { root, on, branch: head && head !== "HEAD" ? head : null, upstream: null, ahead: 0, behind: 0, remotes: [], staged: 0, changes: 0, message: "", view: { mode: "list", sort: "path" } };
    openOverlay({ mod: "ws-git", kind: "dialog", width: PICK_WIDTH, props: { mode: "dialog", flow: "checkout", ctx, run: true } });
  }

  // The palette key as actually bound, not a hardcoded one; without a
  // binding the hint stays useful ("commands") instead of lying.
  hint(t) {
    const b = keys().find((k) => k.section === "global" && k.action === "app.palette");
    const key = formatShortcut(b?.keys, window()?.platform === "macos");
    return key ? `${key}  commands` : "commands";
  }

  render() {
    const t = theme();
    const space = spaces().find(s => s.active);
    const branch = this.branch === undefined ? space?.branch : this.branch; // WS: git's own answer
    const list = agents();
    const needs = list.filter(a => a.status === "blocked").length;
    const label = (icon, text) => h_flex().gap(6).items_center().child(svg(`mods/workspace-chrome/${icon}.svg`).size(13)).child(text);
    return h_flex().size_full().px(14).gap(16).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted)
      .child(label(space?.machine ? "server" : "monitor", space?.machine ?? "This computer"))
      // WS: the branch opens Checkout.
      .when(Boolean(branch), el => el.child(h_flex().id("branch").px(6).py(2).rounded(4).cursor_pointer().tooltip("Checkout to…")
        .hover(s => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.checkout()).child(label("branch", branch))))
      .child(h_flex().gap(6).items_center().child(div().size(6).rounded(3).bg(t.dim)).child(`${list.length} ${list.length === 1 ? "agent" : "agents"}`)
        .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`· ${needs} ${needs === 1 ? "needs" : "need"} you`))))
      .child(div().flex_1())
      .child(div().id("palette").text_color(t.dim).on_click(() => run("app.palette")).child(this.hint(t)));
  }
}
