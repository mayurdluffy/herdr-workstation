import { View, div } from "gpui-kit";
import { Button, Editor, EditorState, ScrollHandle, TextView, h_flex, v_flex } from "gpui-base";
import { agents, checking, closeOverlay, exec, focused, panes, props, run, settings, spaces, theme } from "herdr";
import { promptArgs, promptTarget } from "./prompt.js";
import { completionAt, completionRows, completionText } from "./completion.js";
import { LISTERS, parseList } from "./files.js";
import { agentFamily, CATALOG_RUNNER } from "./catalog.js";

// Drafts are kept for this app session and keyed to their original recipient.
const drafts = new Map();
const sending = new Set();
const ready = agent => agent?.status === "idle" || agent?.status === "done";
const completionKeys = { down: "ws_prompt::Next", up: "ws_prompt::Previous", enter: "ws_prompt::Accept", tab: "ws_prompt::Complete", escape: "ws_prompt::Dismiss" };
const submitAction = "ws_prompt::Send";

export default class PromptComposer extends View {
  init(_props, cx) {
    this.overlay = props()?.overlay;
    this.target = promptTarget(focused(), agents());
    this.family = agentFamily(this.target);
    const address = this.target?.address;
    this.text = drafts.get(address) ?? "";
    this.preview = false;
    this.error = "";
    this.files = null;
    this.completion = null;
    this.rows = [];
    this.at = 0;
    this.suggestionsScroll = ScrollHandle.new();
    if (!globalThis.__wsPromptCompletionKeys) {
      cx.bind_keys([
        ...Object.entries(completionKeys).map(([keystroke, action]) => ({ keystroke, action, context: "WsPromptCompletion > Input" })),
        ...["WsPromptEditor", "WsPromptCompletion"].flatMap(context =>
          ["cmd-enter", "ctrl-enter"].map(keystroke => ({ keystroke, action: submitAction, context: `${context} > Input` }))),
      ]);
      globalThis.__wsPromptCompletionKeys = true;
    }
    this.editor = EditorState.new({ language: "markdown", value: this.text, soft_wrap: true, line_numbers: false, folding: false });
    this.editor.on("change", (_event, cx) => {
      this.text = this.editor.value();
      this.error = "";
      if (address && this.text) drafts.set(address, this.text);
      else if (address) drafts.delete(address);
      this.updateCompletion(cx);
      cx.notify();
    });
    cx.timer.after(50, () => { if (this.editor && !this.preview) this.editor.focus(); });
  }

  liveTarget() {
    return agents().find(agent => agent.address === this.target?.address);
  }

  close() {
    this.editor?.release();
    this.editor = null;
    this.suggestionsScroll?.release();
    if (this.overlay) closeOverlay(this.overlay);
  }

  takeFocus(preview, cx) {
    this.preview = preview;
    cx.notify();
    if (!preview) cx.timer.after(0, cx => {
      if (!this.preview && this.editor) {
        this.editor.focus();
        this.updateCompletion(cx, true);
      }
    });
  }

  location() {
    const pane = panes().find(pane => pane.pane === this.target?.pane);
    const space = spaces().find(space => space.id === this.target?.space);
    return { cwd: pane?.cwd || space?.folder, on: space?.machine ?? null };
  }

  loadFiles(cx) {
    if (this.files !== null || this.loadingFiles || checking()) return;
    const { cwd, on } = this.location();
    if (!cwd) { this.files = []; this.fileError = "No working folder for this chat."; return; }
    this.loadingFiles = true;
    cx.spawn(async cx => {
      for (const [command, args] of LISTERS) {
        const result = await exec(command, args, { cwd, on, timeout: 6000 }).catch(() => null);
        if (!this.editor) return;
        if (result?.code !== 0) continue;
        this.files = parseList(result.stdout).filter(path => !/[\x00-\x1f\x7f-\x9f]/.test(path));
        break;
      }
      this.loadingFiles = false;
      if (this.files === null) {
        this.files = [];
        this.fileError = "Couldn’t list files in this chat’s folder.";
      }
      this.updateCompletion(cx, true);
    });
  }

  loadCatalog(cx) {
    if (this.catalog || this.loadingCatalog || !this.family || checking()) return;
    const { cwd, on } = this.location();
    if (!cwd) return;
    this.loadingCatalog = true;
    cx.spawn(async cx => {
      const result = await exec("node", ["-e", CATALOG_RUNNER, this.family], { cwd, on, timeout: 10000 }).catch(() => null);
      if (!this.editor) return;
      this.loadingCatalog = false;
      try {
        if (result?.code !== 0) throw new Error("Catalog unavailable");
        const data = JSON.parse(result.stdout);
        this.catalog = data.entries;
        this.catalogError = data.errors[0];
      } catch {
        this.catalog = [];
        this.catalogError = "Couldn’t load this chat’s skill catalog.";
      }
      this.updateCompletion(cx, true);
    });
  }

  updateCompletion(cx, refresh = false) {
    if (!this.editor || this.preview) return;
    let token = this.text.startsWith("!") ? null : completionAt(this.text, this.editor.selected_range());
    if (token?.kind === "skill" && this.family !== "codex") token = null;
    if (token?.kind === "command" && token.start > 0 && (this.family !== "claude" || !token.query)) token = null;
    const key = token && `${token.kind}:${token.start}`;
    if (this.dismissed !== key) this.dismissed = null;
    const next = token && this.dismissed !== key ? token : null;
    const previous = this.completion;
    if (!refresh && previous?.kind === next?.kind && previous?.start === next?.start
      && previous?.end === next?.end && previous?.query === next?.query) return;
    this.completion = next;
    this.at = 0;
    this.suggestionsScroll.scroll_to_item(0);
    if (next?.kind === "file") this.loadFiles(cx);
    if (next && (next.kind !== "file" || this.family === "opencode")) this.loadCatalog(cx);
    this.rows = next ? completionRows(next, this.files, this.target, this.catalog) : [];
    cx.notify();
  }

  dismissCompletion(cx) {
    if (!this.completion) return;
    this.dismissed = `${this.completion.kind}:${this.completion.start}`;
    this.completion = null;
    this.rows = [];
    cx.notify();
  }

  choose(row, cx) {
    const token = this.completion;
    if (!row || !token || !this.editor) return;
    const current = completionAt(this.editor.value(), this.editor.selected_range());
    if (!current || current.kind !== token.kind || current.start !== token.start
      || current.end !== token.end || current.query !== token.query) {
      this.updateCompletion(cx, true);
      return;
    }
    this.dismissCompletion(cx);
    this.editor.focus();
    this.editor.set_selected_range({ start: token.start, end: token.end });
    this.editor.replace(completionText(token.kind, row.value, this.text.slice(token.end), row.kind, this.family));
  }

  completionKey(key, cx) {
    if (!this.completion) return;
    if (key === "escape") { cx.stop_propagation(); this.dismissCompletion(cx); return; }
    if (!this.rows.length) return;
    cx.stop_propagation();
    if (key === "enter" || key === "tab") { this.choose(this.rows[this.at], cx); return; }
    this.at = (this.at + (key === "down" ? 1 : -1) + this.rows.length) % this.rows.length;
    this.suggestionsScroll.scroll_to_item(this.at);
    cx.notify();
  }

  completionView(t) {
    const file = this.completion.kind === "file";
    const native = !file && this.target;
    const empty = file
      ? this.fileError ?? (this.loadingFiles ? "Listing files…" : "No matching files.")
      : this.catalogError ?? (this.loadingCatalog ? "Loading skills and commands…" : "No matching skills or commands.");
    return v_flex().id("ws-prompt-completions").flex_none().border_t(1).border_color(t.border).bg(t.popover).p(4)
      .when(this.rows.length > 0, el => el.child(v_flex().id("ws-prompt-suggestion-list")
        .h(Math.min(this.rows.length, native ? 5 : 6) * 24).overflow_y_scrollbar().track_scroll(this.suggestionsScroll)
        .children(this.rows.map((row, i) => Button.new(`ws-prompt-choice-${i}`).w_full().h(24).flex_none().px(8).rounded(4)
        .selected(i === this.at).bg(i === this.at ? t.selected : t.popover).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => this.choose(row, cx))
        .child(h_flex().w_full().gap(10).items_center()
          .child(div().min_w(0).truncate().text_color(t.foreground).font_medium().child(row.label))
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(row.detail || row.kind || "")))))))
      .when(this.rows.length === 0 || Boolean(native), el => el.child(h_flex().items_center().gap(8).px(8)
        .child(div().flex_1().min_w(0).text_size(12).text_color(t.muted).child(this.rows.length
          ? (this.catalogError ?? (this.loadingCatalog ? "Loading skills and commands…" : "")) : empty))
        .when(Boolean(native), row => row.child(Button.new("ws-prompt-native").h(24).px(6).text_size(12).text_color(t.muted)
          .tooltip("Return to this chat for commands provided by the running session. Your draft stays here.")
          .on_click(() => {
            const target = this.liveTarget();
            if (!target) return;
            this.close();
            run("agent.focus", { terminal: target.address });
          }).child("Open chat")))));
  }

  send(cx) {
    const agent = this.liveTarget();
    if (!this.editor || !ready(agent) || sending.has(agent.address)) return;
    const address = agent.address, text = this.editor.value();
    const { args, error } = promptArgs(address, text);
    if (error) { this.error = error; cx.notify(); return; }
    sending.add(address);
    this.error = "";
    cx.notify();
    cx.spawn(async cx => {
      try {
        const result = await exec("hc", args, { timeout: 120000 });
        if (result.code === 0) {
          if (drafts.get(address) === text) drafts.delete(address);
          this.close();
        } else {
          this.error = "Herdr couldn’t send the prompt. Check the chat before retrying.";
        }
      } catch {
        this.error = "Herdr couldn’t confirm delivery. Check the chat before retrying.";
      } finally {
        sending.delete(address);
        cx.notify();
      }
    });
  }

  render(_cx) {
    const t = theme();
    const agent = this.liveTarget(), busy = sending.has(this.target?.address);
    const label = this.target
      ? [this.target.program?.name ?? this.target.app ?? "Agent", this.target.space_name, this.target.tab_name, this.target.address].filter(Boolean).join(" · ")
      : "Focus an agent chat and reopen the composer.";
    const status = this.error || (this.target && !agent ? "This chat has ended." : agent && !ready(agent) ? "Send is available when the chat is ready." : "");
    const hasText = Boolean(this.text.trim());
    const bang = this.text.startsWith("!");
    const shell = bang && ["claude", "codex", "pi", "gemini"].includes(this.family);
    const disabled = busy || !ready(agent) || !hasText || (shell && !this.text.slice(1).trim());
    const edit = Button.new("ws-prompt-edit").selected(!this.preview).disabled(busy).h(28).px(10).rounded(5)
      .bg(this.preview ? t.popover : t.selected).text_color(this.preview ? t.muted : t.foreground)
      .on_click((_e, cx) => this.takeFocus(false, cx)).child("Edit");
    const preview = Button.new("ws-prompt-preview").selected(this.preview).disabled(busy).h(28).px(10).rounded(5)
      .bg(this.preview ? t.selected : t.popover).text_color(this.preview ? t.foreground : t.muted)
      .on_click((_e, cx) => this.takeFocus(true, cx)).child("Preview");
    return v_flex().id("ws-prompt").w_full().p(18).gap(12).bg(t.popover).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          cx.stop_propagation();
          if (!this.preview && this.completion) this.dismissCompletion(cx);
          else if (!busy) this.close();
        }
      })
      .child(h_flex().gap(12).items_center()
        .child(v_flex().flex_1().min_w(0).gap(3)
          .child(div().text_size(16).font_semibold().child("Compose prompt"))
          .child(div().truncate().text_color(t.muted).text_size(12).tooltip(label).child(label)))
        .child(h_flex().flex_none().gap(2).rounded(7).p(2).border_1().border_color(t.border).child(edit).child(preview)))
      .child(v_flex().id("ws-prompt-body").h(324).min_w(0).rounded(8).overflow_hidden().border_1().border_color(t.border).bg(t.background)
        .when(!this.preview && !busy && Boolean(this.editor), el => el
          .child(v_flex().id("ws-prompt-editor").flex_1().min_h(0).key_context("WsPromptEditor")
            .on_action(submitAction, (_e, cx) => {
              cx.stop_propagation();
              if (!bang && !disabled) this.send(cx);
            })
            .when(this.rows.length > 0, wrapper => Object.entries(completionKeys).reduce(
              (node, [key, action]) => node.on_action(action, (_e, cx) => this.completionKey(key, cx)),
              wrapper.key_context("WsPromptCompletion")))
            .on_key_up((_e, cx) => this.updateCompletion(cx))
            .on_mouse_up("left", (_e, cx) => this.updateCompletion(cx))
            .child(Editor.new(this.editor).flex_1().min_h(0)
              .font_family(settings().font_family ?? "JetBrains Mono").text_size(13).accessibility_label("Markdown prompt")))
          .when(Boolean(this.completion), el => el.child(this.completionView(t))))
        .when(this.preview || busy, el => el.child(div().id("ws-prompt-rendered").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(10)
          .child(hasText
            ? TextView.markdown("ws-prompt-markdown", this.text).raw_html(false).selectable(true)
            : div().text_color(t.muted).child("Write a prompt to see its Markdown preview.")))))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).text_size(12).text_color(this.error ? t.ansi1 : t.muted)
          .child(status || (shell ? "Shell command · Runs in the target chat" : (this.family === "codex"
            ? "@ Files  ·  / Commands  ·  $ Skills  ·  ! Shell" : "@ Files  ·  / Skills and commands"))))
        .child(Button.new("ws-prompt-cancel").disabled(busy).h(32).px(12).rounded(6).border_1().border_color(t.border)
          .bg(t.raised).text_color(t.foreground).on_click(() => this.close()).child("Cancel"))
        .child(Button.new("ws-prompt-send").disabled(disabled).h(32).px(12).rounded(6)
          .bg(disabled ? t.raised : t.solid).text_color(disabled ? t.muted : t.solid_foreground)
          .on_click((_e, cx) => this.send(cx)).child(busy ? "Sending…" : shell ? "Run command" : "Send prompt")));
  }
}
