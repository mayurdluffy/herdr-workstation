// Workstation Files: Herdr's shipped `files` mod (Apache-2.0) plus, on an open file,
// Comment (selected lines go to the comment tray), a Markdown Preview/Code switch with
// comments on the preview, Annotate (plannotator) and Open beside; files are edited in place
// and saved (Save, cmd-s), and New File / New Folder create them. Marked "WS:" below.
// A lazy file browser for the focused pane's folder, with bounded previews.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, TextView, InputState, Input, v_virtual_list, VirtualListScrollHandle, Scrollbar } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, agents, openOverlay, notify, run, shared } from "herdr";
import { fileIcon } from "./file-icon.js";
import { writeFile } from "./write-file.js";
import { matcher, ranges } from "./matcher.js";

// WS: the agent comments go to, and line numbers of an offset range in a text.
function tabAgent() {
  const f = focused(), list = agents();
  return list.find((a) => a.address === f?.terminal) ?? list.filter((a) => a.tab === f?.tab).sort((a, b) => b.seq - a.seq)[0] ?? null;
}
const lineOf = (text, offset) => text.slice(0, offset).split("\n").length;
const isMarkdown = (path) => /\.(md|markdown|mdx)$/i.test(path ?? "");

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000;
const MAX_TEXT = 400000; // WS: longer files open truncated, and read-only
const ICON = (name) => `mods/ws-files/icons/${name}.svg`;



// WS: a folder takes its most important change below it, as VS Code's explorer shows it:
// a conflict, then a deletion, then an edit, then a new file.
const MARK_RANK = { U: 4, D: 3, M: 2, A: 1 };
function folderMarks(marks) {
  const out = {};
  for (const [path, mark] of Object.entries(marks)) {
    for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) {
      const dir = path.slice(0, at);
      if ((MARK_RANK[out[dir]] ?? 0) >= MARK_RANK[mark]) break; // its parents already have it, or more
      out[dir] = mark;
    }
  }
  return out;
}
// VS Code's git decoration colors (its default dark and light themes).
const GIT_COLORS = {
  dark: { A: "#73C991", M: "#E2C08D", D: "#C74E39", U: "#E4676B" },
  light: { A: "#007100", M: "#895503", D: "#AD0707", U: "#AD0707" },
};
const markColor = (_t, mark) => GIT_COLORS[settings().dark === false ? "light" : "dark"][mark] ?? GIT_COLORS.dark.M;

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows") return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    this.saved = new Map();
    this.hitScroll = VirtualListScrollHandle.new(); // WS: the highlights view
    this.wrap = localStorage.getItem("wrap") !== "off"; // WS: long lines wrap (the panel is narrow)
    this.drafts = new Map(); this.target = ""; this.creating = null; // WS
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? `${root}/${path}` : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders, file: this.file });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0 }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.show(null); this.error = null; this.limited = false;
      this.target = ""; this.cancelCreate(); // WS
      this.loading = false;
      if (saved?.file) this.show(saved.file, cx);
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        const marks = {};
        let covered = dirtyAtListing;
        if (top?.code === 0) {
          const root = top.stdout.trim();
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            // WS: a conflict (UU, AA, DD, AU, UA, DU, UD) is U before anything else, as in Changes.
            const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
            marks[`${root}/${entry.slice(3)}`] = conflict ? "U" : xy === "??" || xy.includes("A") ? "A" : xy.includes("D") ? "D" : "M";
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks; this.folderMarks = folderMarks(marks); this.error = null; // WS: folders too
        await this.syncOpen(context); // WS
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  // line: select that line (1-based), as Search opens a result; find: Search's { query, opts },
  // whose matches in the file the find bar steps through (the one on `line` selected).
  show(path, cx, focus = false, line = 0, find = null) {
    this.stash(); // WS: unsaved edits wait for the file to be opened again
    this.code?.release(); this.code = null; this.file = path; this.fileError = null;
    this.text = null; this.mdSelection = null; this.preview = isMarkdown(path) && !(line > 0); // WS: a line opens as code
    this.disk = null; this.fileKey = null; this.truncated = false; this.conflict = false; this.saving = false; // WS
    this.hitTarget = null; // WS
    // WS: from Search, the file opens as highlights (every match painted); Edit switches to the editor.
    this.find = find?.query ? { query: find.query, re: matcher(find.query, find.opts ?? {}), list: [], at: -1, view: "hits", lines: [], byLine: new Map() } : null;
    if (!path || !cx) return;
    const context = this.context, root = this.root, on = this.on;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(`${root}/${path}`, { on });
        if (this.file !== path || !this.current(context)) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        // WS: editable unless truncated; an unsaved draft comes back, against the disk it was made on.
        const fileKey = this.draftKey(path), truncated = text.length > MAX_TEXT;
        const draft = truncated ? null : this.drafts.get(fileKey);
        this.fileKey = fileKey; this.truncated = truncated;
        this.disk = draft ? draft.disk : text;
        this.text = draft ? draft.value : truncated ? text.slice(0, MAX_TEXT) : text;
        this.conflict = Boolean(draft) && draft.disk !== text;
        const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
        const code = this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: truncated, soft_wrap: this.wrap,
          value: truncated ? this.text + "\n… (file truncated)" : this.text,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
        if (!truncated) code.on("change", (_e, cx) => { if (this.code === code) { this.text = code.value(); this.findAll(); cx.notify(); } });
        this.findAll();
        if (focus) code.focus();
        if (line > 0) {
          // On Search's line: its first match there, selected (else the whole line).
          const lineStart = this.text.split("\n", line - 1).reduce((n, l) => n + l.length + 1, 0);
          const f = this.find, k = f ? f.list.findIndex(([s]) => s >= lineStart) : -1;
          if (f && k >= 0 && lineOf(this.text, f.list[k][0]) === line) f.at = k;
          if (f?.view === "hits") { this.centerHit(line - 1); cx.notify(); }
          else {
            cx.notify(); await cx.sleep(80);
            if (this.code === code) await this.reveal(code, line, cx, f?.at >= 0 ? f.list[f.at] : null);
          }
        }
      } catch { if (this.file === path && this.current(context)) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  // WS: Search's line: selected, and scrolled to near the middle, as VS Code does. The editor has
  // no call that scrolls, but typing scrolls to the cursor: a line a little further down is typed
  // over with itself (the text doesn't change), and a frame later the line itself is selected.
  // Runs once the editor is laid out.
  async reveal(code, line, cx, range = null) {
    const text = this.text, starts = [0];
    for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
    if (line > starts.length) return;
    const end = (n) => (n < starts.length ? starts[n] - 1 : text.length); // before its newline
    const below = Math.min(line + 12, starts.length);
    code.focus();
    code.set_selected_range({ start: starts[below - 1], end: end(below) });
    if (end(below) > starts[below - 1]) code.replace(text.slice(starts[below - 1], end(below)));
    else code.replace("");
    cx.notify();
    await cx.sleep(50);
    if (this.code === code) code.set_selected_range(range ? { start: range[0], end: range[1] } : { start: starts[line - 1], end: end(line) });
  }

  // WS: the find bar's matches: where Search's query matches in the file (again after each edit).
  findAll() {
    const f = this.find;
    if (!f || this.text === null) return;
    f.list = ranges(this.text, f.re, 5000);
    if (f.at >= f.list.length) f.at = f.list.length - 1;
    // For the highlights view: the lines, and each line's matches (by index into the list).
    f.lines = this.text.split("\n");
    f.byLine = new Map();
    f.layout = null;
    let line = 0, lineStart = 0;
    f.list.forEach(([s], k) => {
      while (line < f.lines.length - 1 && s >= lineStart + f.lines[line].length + 1) { lineStart += f.lines[line].length + 1; line++; }
      if (!f.byLine.has(line)) f.byLine.set(line, { start: lineStart, hits: [] });
      f.byLine.get(line).hits.push(k);
    });
  }

  // Highlights or the editor; the editor opens on the current match (or `line`).
  setView(view, cx, line = 0) {
    const f = this.find;
    if (!f) return;
    f.view = view;
    if (view === "edit" && this.code) {
      const range = f.at >= 0 ? f.list[f.at] : null, at = line || (range ? lineOf(this.text, range[0]) : 0);
      const pick = range && lineOf(this.text, range[0]) === at ? range : null;
      if (at) cx.spawn(async (cx) => { await cx.sleep(80); if (this.code) await this.reveal(this.code, at, cx, pick); });
      else this.code.focus();
    } else if (f.at >= 0) this.centerHit(lineOf(this.text, f.list[f.at][0]) - 1);
    cx.notify();
  }

  // The highlights view's line to keep in the middle; asked again when the width (so the
  // wrapped rows' heights) changes, which the first layout does.
  centerHit(index) {
    this.hitTarget = index;
    this.hitScroll.scroll_to_item(index, "center");
  }

  // The highlights view: the file's lines with every match painted (the current one stronger),
  // drawn only where visible. A click on a line opens the editor there.
  hitsView(t, font) {
    const f = this.find, size = font.font_size, lineH = Math.round(size * 1.6), digits = String(f.lines.length).length;
    const weak = `${t.ansi3}55`, strong = `${t.ansi3}bb`, gutter = Math.round(digits * size * 0.62 + 18);
    // Lines wrap between words, so each row's height is worked out ahead (the list draws only what
    // shows): monospace columns that fit the width, and the same greedy wrap the row's flex does.
    const cols = Math.max(12, Math.floor(((this.hitsW || 320) - gutter - 16) / (size * 0.62)));
    if (f.layout?.cols !== cols) {
      const tokens = [], heights = [];
      for (let i = 0; i < f.lines.length; i++) {
        const text = f.lines[i].replace(/\r$/, ""), on = f.byLine.get(i), pieces = [];
        let at = 0;
        for (const k of on?.hits ?? []) {
          const s = f.list[k][0] - on.start, e = Math.min(f.list[k][1] - on.start, text.length);
          if (s > at) pieces.push({ text: text.slice(at, s) });
          if (e > s) pieces.push({ text: text.slice(s, e), k });
          at = Math.max(at, e);
        }
        if (at < text.length) pieces.push({ text: text.slice(at) });
        const row = [];
        for (const p of pieces) for (const w of p.text.replace(/\t/g, "    ").match(/\s+|\S+/g) ?? []) {
          for (let c = 0; c < w.length; c += cols) row.push({ text: w.slice(c, c + cols), k: p.k }); // a word longer than a row breaks
        }
        let lines = 1, x = 0;
        for (const w of row) { if (x > 0 && x + w.text.length > cols) { lines++; x = 0; } x += w.text.length; }
        tokens.push(row); heights.push(lines * lineH);
      }
      f.layout = { cols, tokens, heights };
    }
    const { tokens, heights } = f.layout;
    const row = (i) => {
      const on = f.byLine.has(i);
      return h_flex().h(heights[i]).items_start().overflow_hidden().cursor_text().when(on, el => el.bg(t.hover))
        .child(div().w(gutter).h(lineH).pr(12).flex_none().flex().items_center().justify_end().text_color(on ? t.foreground : t.dim).child(String(i + 1)))
        .child(h_flex().flex_1().min_w(0).flex_wrap().children((tokens[i].length ? tokens[i] : [{ text: " " }]).map((w) => div().h(lineH).flex().items_center().flex_none()
          .when(w.k !== undefined, el => el.bg(w.k === f.at ? strong : weak).text_color(t.foreground))
          .child(w.text))));
    };
    return v_flex().id("wf-hits-box").flex_1().min_h(0).relative().font_family(font.font_family).text_size(size).text_color(t.muted)
      .on_size_change((box, cx) => { const w = box.width / settings().zoom; if (Math.abs(w - (this.hitsW ?? 0)) > 2) {
        this.hitsW = w;
        if (this.hitTarget != null) this.hitScroll.scroll_to_item(this.hitTarget, "center");
        cx.notify();
      } })
      .child(v_virtual_list("wf-hits", f.lines.length, heights, (i) => String(i), (range) => {
        const out = [];
        for (let i = range.start; i < range.end; i++) out.push(row(i));
        return out;
      }).track_scroll(this.hitScroll).flex_1().pl(4).pr(12).on_item_click((key, cx) => this.setView("edit", cx, Number(key) + 1)))
      .child(Scrollbar.vertical("wf-hits").absolute().inset_0());
  }


  // The next (1) or previous (-1) match, selected and scrolled to; in the preview, marked.
  goMatch(step, cx) {
    const f = this.find, n = f?.list.length;
    if (!n) return;
    f.at = f.at < 0 ? (step > 0 ? 0 : n - 1) : (f.at + step + n) % n;
    const range = f.list[f.at];
    if (f.view === "hits") this.centerHit(lineOf(this.text, range[0]) - 1);
    else if (this.code && !(this.preview && isMarkdown(this.file))) cx.spawn(async (cx) => this.reveal(this.code, lineOf(this.text, range[0]), cx, range));
    cx.notify();
  }

  // WS: editing. A file is dirty while the editor's text differs from what was read from disk.
  draftKey(path) { return JSON.stringify([this.on, `${this.root}/${path}`]); }
  dirty() { return Boolean(this.code) && !this.truncated && this.text !== null && this.text !== this.disk; }
  draftFor(path) { return this.drafts.has(this.draftKey(path)); }

  stash() {
    if (!this.code || !this.fileKey || this.truncated) return;
    if (this.dirty()) this.drafts.set(this.fileKey, { disk: this.disk, value: this.text });
    else this.drafts.delete(this.fileKey);
  }

  // overwrite: write over whatever the disk holds now (after a conflict).
  save(cx, overwrite = false) {
    if (!this.code || this.truncated || this.saving || (!overwrite && !this.dirty())) return;
    const code = this.code, file = this.file, fileKey = this.fileKey, context = this.context;
    const path = `${this.root}/${file}`, on = this.on, value = this.text;
    this.saving = true; cx.notify();
    cx.spawn(async cx => {
      try {
        const expected = overwrite ? await readTextFile(path, { on }) : this.disk;
        await writeFile(path, value, expected, on);
        this.drafts.delete(fileKey);
        if (this.code === code) { this.disk = value; this.conflict = false; }
        context.catchUp = true; // the Git marks
      } catch (e) {
        const now = await readTextFile(path, { on }).catch(() => undefined);
        if (this.code === code && now !== this.disk) this.conflict = true;
        else notify({ title: "Save", body: `${file}: ${String(e?.message ?? e).slice(0, 200)}`, level: "error" });
      } finally {
        if (this.code === code) this.saving = false;
        cx.notify();
      }
    });
  }

  // Throws the edits away and shows what the disk holds.
  revert(cx) {
    const code = this.code, file = this.file;
    if (!code || this.truncated) return;
    cx.spawn(async cx => {
      const text = await readTextFile(`${this.root}/${file}`, { on: this.on }).catch(() => null);
      if (this.code !== code) return;
      if (text === null || text.includes("\0") || text.length > MAX_TEXT) { this.drafts.delete(this.fileKey); this.show(file, cx); return; }
      this.disk = text; this.text = text; this.conflict = false; this.drafts.delete(this.fileKey);
      code.set_value(text);
      cx.notify();
    });
  }

  // An open file without edits follows the disk (an agent writing it, say).
  async syncOpen(context) {
    const code = this.code, file = this.file;
    if (!code || this.truncated || this.saving || this.dirty()) return;
    const text = await readTextFile(`${this.root}/${file}`, { on: this.on }).catch(() => undefined);
    if (this.code !== code || !this.current(context) || this.saving || this.dirty()) return;
    if (typeof text !== "string" || text === this.disk || text.includes("\0") || text.length > MAX_TEXT) return;
    this.disk = text; this.text = text;
    code.set_value(text);
  }

  // WS: New File / New Folder: a path from the root, starting in the folder last clicked;
  // folders on the way are made too, as in VS Code.
  startCreate(kind, cx) {
    this.cancelCreate();
    const prefix = this.target ? `${this.target}/` : "";
    const input = InputState.new({ placeholder: kind === "folder" ? "Folder name" : "File name", value: prefix });
    input.set_selected_range({ start: prefix.length, end: prefix.length });
    input.on("submit", (_e, cx) => this.create(cx));
    this.creating = { kind, input };
    input.focus();
    cx.notify();
  }

  cancelCreate() {
    this.creating?.input.release();
    this.creating = null;
  }

  create(cx) {
    const creating = this.creating;
    if (!creating || creating.busy) return;
    const rel = creating.input.value().trim().replace(/^\/+|\/+$/g, "");
    const parts = rel.split("/");
    if (!rel || parts.some(p => !p || p === "." || p === "..")) {
      notify({ title: creating.kind === "folder" ? "New Folder" : "New File", body: "Give it a name (a path inside this folder).", level: "warning", timeout: 2500 });
      return;
    }
    const context = this.context, root = this.root, on = this.on;
    const script = '[ -e "$1" ] && { echo "$2 already exists" >&2; exit 1; }; '
      + (creating.kind === "folder" ? 'mkdir -p "$1"' : 'mkdir -p "$(dirname "$1")" && : > "$1"');
    creating.busy = true;
    cx.spawn(async cx => {
      try {
        const r = await exec("sh", ["-c", script, "create", `${root}/${rel}`, rel], { cwd: root, on })
          .catch(e => ({ code: 1, stderr: String(e) }));
        if (!this.current(context)) return;
        if (r.code !== 0) {
          notify({ title: creating.kind === "folder" ? "New Folder" : "New File", body: (r.stderr.trim() || "Cannot create it").slice(0, 200), level: "error" });
          return;
        }
        if (this.creating === creating) this.cancelCreate();
        // Show it: open the folders above it and list them again.
        for (let k = 1; k < parts.length; k++) this.folders.add(parts.slice(0, k).join("/"));
        for (let k = 0; k < parts.length; k++) {
          await this.loadFolder(parts.slice(0, k).join("/"), context).catch(() => {});
          if (!this.current(context)) return;
        }
        this.target = creating.kind === "folder" ? rel : parts.slice(0, -1).join("/");
        context.catchUp = true;
        if (creating.kind === "file") this.show(rel, cx, true);
      } finally {
        creating.busy = false;
        cx.notify();
      }
    });
  }

  findBar(t) {
    const f = this.find, n = f.list.length;
    const step = (id, icon, tip, dir) => div().id(id).size(22).flex().flex_none().items_center().justify_center().rounded(5)
      .text_color(n ? t.muted : t.dim).tooltip(tip)
      .when(n > 0, el => el.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => this.goMatch(dir, cx)))
      .child(svg(`mods/ws-files/icons/${icon}.svg`).size(14));
    return h_flex().h(32).flex_none().pl(12).pr(6).gap(6).items_center().border_b(1).border_color(t.border).text_size(12)
      .child(svg("mods/workspace-chrome/search.svg").size(13).flex_none().text_color(t.dim))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(`"${f.query}"`))
      .child(div().flex_none().text_color(t.dim).child(!f.re ? "Can't match this pattern here" : !n ? "No matches" : f.at >= 0 ? `${f.at + 1} of ${n}${n >= 5000 ? "+" : ""}` : `${n} match${n === 1 ? "" : "es"}`))
      .when(Boolean(f.re) && !(this.preview && isMarkdown(this.file)), el => el
        .child(this.wsButton("wf-view-hits", "Highlights", (cx) => this.setView("hits", cx), t, f.view === "hits"))
        .child(this.wsButton("wf-view-edit", "Edit", (cx) => this.setView("edit", cx), t, f.view === "edit")))
      .child(step("wf-find-prev", "arrow-up", "Previous Match (⇧⌘G)", -1))
      .child(step("wf-find-next", "arrow-down", "Next Match (⌘G)", 1))
      .child(div().id("wf-find-close").size(22).flex().flex_none().items_center().justify_center().rounded(5).cursor_pointer().text_color(t.muted)
        .tooltip("Close").hover(s => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => { this.find = null; cx.notify(); })
        .child(svg("mods/ws-search/icons/clear.svg").size(13)));
  }

  iconButton(id, icon, onClick, t) {
    return div().id(id).size(24).flex().flex_none().items_center().justify_center().rounded(6).cursor_pointer().text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => onClick(cx)).child(svg(ICON(icon)).size(15));
  }

  createRow(t) {
    const { kind, input } = this.creating;
    return h_flex().id("files-create").h(30).flex_none().px(8).gap(7).items_center().rounded(7).bg(t.selected)
      .on_key_down((e, cx) => { if (e.keystroke === "escape") { cx.stop_propagation(); this.cancelCreate(); cx.notify(); } })
      .child(div().w(18).flex_none().flex().justify_center().child(kind === "folder"
        ? svg("mods/files/chevron-right.svg").size(12).text_color(t.dim) : fileIcon("")))
      .child(Input.new(input).flex_1().min_w(0).text_size(12.5).text_color(t.foreground))
      .child(div().flex_none().text_size(11).text_color(t.dim).child("↵ create · esc"));
  }

  // WS: a comment on the selected code (or the cursor's line), or on the preview's selection.
  comment() {
    if (!this.file || this.text === null) return;
    let start, end;
    if (this.preview && isMarkdown(this.file)) {
      const r = this.mdSelection?.range;
      if (!r) { notify({ title: "Comment", body: "Select text in the preview first.", level: "warning", timeout: 2500 }); return; }
      start = r.start; end = r.end;
    } else if (this.code) {
      const r = this.code.selected_range();
      start = Math.min(r.start, r.end); end = Math.max(r.start, r.end);
      if (start === end) { // just a cursor: the whole line
        start = this.text.lastIndexOf("\n", start - 1) + 1;
        const nl = this.text.indexOf("\n", end);
        end = nl < 0 ? this.text.length : nl;
      }
    } else return;
    const first = lineOf(this.text, start), last = lineOf(this.text, Math.max(start, end - 1));
    const where = `${this.file}:${first === last ? first : `${first}-${last}`}`;
    openOverlay({ mod: "ws-comment", kind: "dialog", width: 560,
      props: { source: this.preview && isMarkdown(this.file) ? "markdown" : "file", where, quote: this.text.slice(start, end), agent: tabAgent()?.address } });
  }

  annotate(cx) {
    const agent = tabAgent(), file = `${this.root}/${this.file}`;
    cx.spawn(async (_cx) => {
      const r = await exec("plannotator-tui", ["hc", "open", file, ...(agent ? ["--terminal", agent.address] : [])], { timeout: 60000 }).catch((e) => ({ code: 127, stderr: String(e) }));
      if (r.code !== 0) notify({ title: "Annotate", body: String(r.stderr).trim().slice(0, 200) || "plannotator-tui failed", level: "error" });
    });
  }

  wsButton(id, label, onClick, t, on = false) {
    return div().id(id).h(24).px(7).flex().flex_none().items_center().rounded(6).text_size(11.5).cursor_pointer()
      .bg(on ? t.selected : t.background).text_color(on ? t.foreground : t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => onClick(cx)).child(label);
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path);
      const mark = entry.dir ? this.folderMarks?.[`${this.root}/${path}`] : this.marks[`${this.root}/${path}`]; // WS: folders too
      const draft = !entry.dir && this.draftFor(path); // WS: unsaved edits
      out.push(h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer()
        .when(entry.dir && path === this.target, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { if (entry.dir) { this.target = path; this.toggle(path, cx); } else this.show(path, cx); })
        // WS: a folder's chevron, or a file's icon, in one column, as VS Code has them.
        .child(div().w(18).flex_none().flex().justify_center().child(entry.dir
          ? svg(`mods/files/chevron-${open ? "down" : "right"}.svg`).size(12).text_color(t.dim) : fileIcon(entry.name)))
        // WS: the name in its change's color; a file's letter, or a folder's dot, at the end.
        .child(div().flex_1().min_w(0).truncate().when(Boolean(mark), el => el.text_color(markColor(t, mark))).child(entry.name))
        .when(draft, el => el.child(div().size(7).flex_none().rounded(4).bg(t.foreground).opacity(0.8)))
        .when(Boolean(mark) && !entry.dir, el => el.child(div().w(12).flex_none().text_center().text_size(11).font_medium().text_color(markColor(t, mark)).child(mark)))
        .when(Boolean(mark) && entry.dir, el => el.child(div().w(12).flex_none().flex().justify_center().child(div().size(6).rounded(3).bg(markColor(t, mark)).opacity(0.75)))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  // WS: Changes' Open File and Search ask with "ws.files.open" { path (absolute), at, line? }: open its folders, show it.
  openAsked(cx) {
    const ask = /** @type {any} */ (shared("ws.files.open"));
    if (!ask?.at || ask.at === this.openedAt || Date.now() - ask.at > 10000 || !this.root) return;
    if (!ask.path.startsWith(`${this.root}/`)) return;
    this.openedAt = ask.at;
    const rel = ask.path.slice(this.root.length + 1), parts = rel.split("/");
    cx.spawn(async (cx) => {
      // Asked from render: a task runs at once until it waits, and nothing may notify during
      // render (opening a folder does), so it waits first.
      await cx.sleep(0);
      for (let k = 1; k < parts.length; k++) { const dir = parts.slice(0, k).join("/"); if (!this.folders.has(dir)) this.toggle(dir, cx); }
      this.show(rel, cx, false, Number(ask.line) || 0, ask.find ?? null);
      cx.notify();
    });
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    this.openAsked(cx); // WS
    const t = theme();
    const font = this.code ? settings() : null;
    return v_flex().id("files").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .when(Boolean(this.file), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => { this.show(null); cx.notify(); }).child("←")))
        .child(div().font_semibold().child("Files"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(12).text_color(t.dim).child(this.file ? (this.dirty() ? `● ${this.file}` : this.file) : this.root?.split(/[\\/]/).pop() ?? ""))
        // WS: New File / New Folder, in the folder last clicked.
        .when(!this.file && Boolean(this.root), el => el.child(h_flex().flex_none().gap(0).items_center()
          .child(this.iconButton("files-new-file", "new-file", (cx) => this.startCreate("file", cx), t).tooltip("New File"))
          .child(div().w(1).h(14).mx(3).flex_none().bg(t.border)) // a divider, as between two tools
          .child(this.iconButton("files-new-folder", "new-folder", (cx) => this.startCreate("folder", cx), t).tooltip("New Folder")))))
      // WS: actions on the open file.
      .when(Boolean(this.file) && this.text !== null, el => el.child(h_flex().h(34).flex_none().px(10).gap(4).items_center().border_b(1).border_color(t.border)
        .when(isMarkdown(this.file), el => el
          .child(this.wsButton("wf-preview", "Preview", (cx) => { this.preview = true; cx.notify(); }, t, this.preview))
          .child(this.wsButton("wf-code", "Code", (cx) => { this.preview = false; cx.notify(); }, t, !this.preview)))
        .when(this.truncated, el => el.child(div().px(4).text_size(11).text_color(t.dim).child("Read-only: too large to edit")))
        .child(div().flex_1())
        .when(this.dirty() || this.saving, el => el
          .child(this.wsButton("wf-revert", "Revert", (cx) => this.revert(cx), t))
          .child(this.wsButton("wf-save", this.saving ? "Saving…" : "Save", (cx) => this.save(cx), t, true)))
        .when(!(this.preview && isMarkdown(this.file)), el => el.child(this.wsButton("wf-wrap", "Wrap", (cx) => {
          this.wrap = !this.wrap; localStorage.setItem("wrap", this.wrap ? "on" : "off");
          this.code?.set_soft_wrap(this.wrap); cx.notify();
        }, t, this.wrap)))
        .child(this.wsButton("wf-comment", "Comment", () => this.comment(), t))
        .when(isMarkdown(this.file), el => el
          .child(this.wsButton("wf-annotate", "Annotate", (cx) => this.annotate(cx), t))
          .child(this.wsButton("wf-beside", "Open beside", () => run("pane.split", { direction: "right", mod: "ws-md-preview", props: { file: `${this.root}/${this.file}` } }), t)))))
      // WS: the file changed on disk under unsaved edits.
      .when(this.conflict && Boolean(this.code), el => el.child(h_flex().flex_none().px(12).py(6).gap(6).items_center().border_b(1).border_color(t.border).bg(t.selected)
        .child(div().flex_1().min_w(0).text_size(12).child("This file changed on disk since you opened it."))
        .child(this.wsButton("wf-overwrite", "Overwrite", (cx) => this.save(cx, true), t))
        .child(this.wsButton("wf-reload", "Reload from disk", (cx) => this.revert(cx), t))))
      // WS: Search's query in this file: how many, which, and ↑ ↓ (cmd-g, cmd-shift-g) between them.
      .when(Boolean(this.file && this.find && this.text !== null), el => el.child(this.findBar(t)))
      .when(!this.file, el => el.child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().p(6)
        .when(Boolean(this.creating), el => el.child(this.createRow(t)))
        .children(this.rows("", 0, [], t))
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))))
      .when(Boolean(this.file), el => el.child(this.code
        ? (this.preview && isMarkdown(this.file) && this.text !== null
          // WS: rendered Markdown; select text, then Comment.
          ? div().id("wf-md").flex_1().min_h(0).overflow_y_scrollbar().px(18).py(12).text_size(13.5)
            .child((this.find?.list ?? []).slice(0, 500).reduce((view, [s, e], k) => view.highlight_range(s, e, k === this.find.at ? `${t.ansi3}aa` : `${t.ansi3}55`),
              TextView.markdown("wf-md-body", this.text).selectable(true).on_selection_change((sel, cx) => { this.mdSelection = sel; cx.notify(); })))
          // WS: Search's highlights, until Edit.
          : this.find?.view === "hits" && this.find.re ? this.hitsView(t, font)
          // WS: cmd-s saves.
          : v_flex().id("wf-editor").flex_1().min_h(0)
            .on_key_down((e, cx) => {
              if (e.keystroke === "cmd-s") { cx.stop_propagation(); this.save(cx); }
              else if (this.find && (e.keystroke === "cmd-g" || e.keystroke === "f3")) { cx.stop_propagation(); this.goMatch(1, cx); }
              else if (this.find && (e.keystroke === "cmd-shift-g" || e.keystroke === "shift-f3")) { cx.stop_propagation(); this.goMatch(-1, cx); }
            })
            .child(Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0)))
        : div().p(12).text_color(t.dim).child(this.fileError || "Loading file…")));
  }
}
