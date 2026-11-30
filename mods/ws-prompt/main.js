import { View, div } from "gpui-kit";
import { Button, Editor, EditorState, TextView, h_flex, v_flex } from "gpui-base";
import { agents, closeOverlay, exec, focused, props, settings, theme } from "herdr";
import { promptArgs, promptTarget } from "./prompt.js";

// Drafts are kept for this app session and keyed to their original recipient.
const drafts = new Map();
const sending = new Set();
const ready = agent => agent?.status === "idle" || agent?.status === "done";

export default class PromptComposer extends View {
  init(_props, cx) {
    this.overlay = props()?.overlay;
    this.target = promptTarget(focused(), agents());
    const address = this.target?.address;
    this.text = drafts.get(address) ?? "";
    this.preview = false;
    this.error = "";
    this.editor = EditorState.new({ language: "markdown", value: this.text, soft_wrap: true, line_numbers: false, folding: false });
    this.editor.on("change", (_event, cx) => {
      this.text = this.editor.value();
      this.error = "";
      if (address && this.text) drafts.set(address, this.text);
      else if (address) drafts.delete(address);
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
    if (this.overlay) closeOverlay(this.overlay);
  }

  takeFocus(preview, cx) {
    this.preview = preview;
    cx.notify();
    if (!preview) cx.timer.after(0, () => { if (!this.preview) this.editor?.focus(); });
  }

  send(cx) {
    const agent = this.liveTarget();
    if (!ready(agent) || sending.has(agent.address)) return;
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
    const disabled = busy || !ready(agent) || !hasText;
    const edit = Button.new("ws-prompt-edit").selected(!this.preview).disabled(busy).h(28).px(10).rounded(5)
      .bg(this.preview ? t.popover : t.selected).text_color(this.preview ? t.muted : t.foreground)
      .on_click((_e, cx) => this.takeFocus(false, cx)).child("Edit");
    const preview = Button.new("ws-prompt-preview").selected(this.preview).disabled(busy).h(28).px(10).rounded(5)
      .bg(this.preview ? t.selected : t.popover).text_color(this.preview ? t.foreground : t.muted)
      .on_click((_e, cx) => this.takeFocus(true, cx)).child("Preview");
    return v_flex().id("ws-prompt").w_full().p(18).gap(12).bg(t.popover).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "escape") { cx.stop_propagation(); if (!busy) this.close(); }
      })
      .child(h_flex().gap(12).items_center()
        .child(v_flex().flex_1().min_w(0).gap(3)
          .child(div().text_size(16).font_semibold().child("Compose prompt"))
          .child(div().truncate().text_color(t.muted).text_size(12).tooltip(label).child(label)))
        .child(h_flex().flex_none().gap(2).rounded(7).p(2).border_1().border_color(t.border).child(edit).child(preview)))
      .child(v_flex().id("ws-prompt-body").h(324).min_w(0).rounded(8).overflow_hidden().border_1().border_color(t.border).bg(t.background)
        .when(!this.preview && !busy && Boolean(this.editor), el => el.child(Editor.new(this.editor).flex_1().min_h(0)
          .font_family(settings().font_family ?? "JetBrains Mono").text_size(13).accessibility_label("Markdown prompt")))
        .when(this.preview || busy, el => el.child(div().id("ws-prompt-rendered").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(10)
          .child(hasText
            ? TextView.markdown("ws-prompt-markdown", this.text).raw_html(false).selectable(true)
            : div().text_color(t.muted).child("Write a prompt to see its Markdown preview.")))))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).text_size(12).text_color(this.error ? t.ansi1 : t.muted).child(status || ""))
        .child(Button.new("ws-prompt-cancel").disabled(busy).h(32).px(12).rounded(6).border_1().border_color(t.border)
          .bg(t.raised).text_color(t.foreground).on_click(() => this.close()).child("Cancel"))
        .child(Button.new("ws-prompt-send").disabled(disabled).h(32).px(12).rounded(6)
          .bg(disabled ? t.raised : t.solid).text_color(disabled ? t.muted : t.solid_foreground)
          .on_click((_e, cx) => this.send(cx)).child(busy ? "Sending…" : "Send prompt")));
  }
}
