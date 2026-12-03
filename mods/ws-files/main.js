// Workstation Files: Herdr's shipped `files` mod (Apache-2.0) plus, on an open file,
// Comment (selected lines go to the comment tray), a Markdown Preview/Code switch with
// comments on the preview, Annotate (plannotator) and Open beside; files are edited in place
// and saved (Save, cmd-s), and New File / New Folder create them. Marked "WS:" below.
// A lazy file browser for the focused pane's folder, with bounded previews.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, TextView, InputState, Input, v_virtual_list, VirtualListScrollHandle, Scrollbar } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, agents, openOverlay, notify, run, shared, setShared, props } from "herdr";
import { fileIcon } from "./file-icon.js";
import { writeFile } from "./write-file.js";
import { matcher, ranges } from "./matcher.js";
import { lineChanges } from "./git-changes.js";
import { watchChanges } from "./repo-sync.js"; // WS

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
const under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;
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

const CHANGE_COLORS = {
  dark: { added: "#50AD77", modified: "#579CE3", deleted: "#F07471" },
  light: { added: "#25834D", modified: "#1766B0", deleted: "#BC3B3B" },
};
const CHANGE_MARKER_OPACITY = 0.65;
const changeColors = () => CHANGE_COLORS[settings().dark === false ? "light" : "dark"];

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
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windowsDirectory();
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
    // WS: the find bar's inputs (cmd-f; cmd-alt-f with Replace; cmd-shift-l changes all occurrences).
    this.findQ = InputState.new({ placeholder: "Find" });
    this.findR = InputState.new({ placeholder: "Replace" });
    this.findQ.on("change", (_e, cx) => { if (!this.syncing && this.find && this.findQ.value() !== this.find.query) this.setQuery(this.findQ.value(), cx); });
    // Enter: into the editor, the cursor at the end of the current match (⇧Enter: the previous one).
    this.findQ.on("submit", (e, cx) => { if (e.shift) this.goMatch(-1, cx, false); else this.closeFind(cx, true); });
    this.findR.on("change", (_e, cx) => { if (!this.syncing && this.find?.live && this.findR.value() !== this.find.query) this.applyLive(cx); });
    this.findR.on("submit", (_e, cx) => { if (this.find?.live) this.closeFind(cx); else this.replaceOne(cx); });
    // The editor has a cmd-f of its own (a search with no box), and its keys come before a
    // key_down handler around it. Bindings in its own context, made after its, win instead.
    // Bound once per app run (the keymap is the app's); the name changes when the list does.
    if (!globalThis.__wsFilesKeys4) {
      const keys = [["cmd-f", "ws_files::Find"], ["cmd-alt-f", "ws_files::Replace"], ["cmd-shift-l", "ws_files::ChangeAll"],
        ["cmd-g", "ws_files::NextMatch"], ["cmd-shift-g", "ws_files::PrevMatch"], ["cmd-s", "ws_files::Save"]];
      const bind = (context) => cx.bind_keys(keys.map(([keystroke, action]) => ({ keystroke, action, context })));
      try { bind("WsFilesCode > Input"); } catch { try { bind("WsFilesCode"); } catch {} }
      globalThis.__wsFilesKeys4 = true;
    }
    this.wrap = localStorage.getItem("wrap") !== "off"; // WS: long lines wrap (the panel is narrow)
    this.drafts = new Map(); this.target = ""; this.creating = null; // WS
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
    watchChanges(cx, cx => { if (this.context) { this.context.catchUp = true; this.refreshIfDue(cx); } }); // WS: a checkout elsewhere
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
    const entries = await directory(path ? under(root, path) : root, on);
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
            marks[under(root, entry.slice(3))] = conflict ? "U" : xy === "??" || xy.includes("A") ? "A" : xy.includes("D") ? "D" : "M";
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks; this.folderMarks = folderMarks(marks); this.error = null; // WS: folders too
        await this.syncOpen(context); // WS
        if (this.current(context) && top?.code === 0) this.refreshChanges(cx);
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
    this.gitBase = null; this.changes = []; this.changesText = null;
    this.hitTarget = null; // WS
    // WS: from Search, the file opens as highlights (every match painted); Edit switches to the editor.
    this.find = find?.query ? this.makeFind(find.query, find.opts ?? {}, "hits") : null;
    if (!path || !cx) return;
    const context = this.context, root = this.root, on = this.on;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(under(root, path), { on });
        if (this.file !== path || !this.current(context)) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        // WS: editable unless truncated; an unsaved draft comes back, against the disk it was made on.
        const fileKey = this.draftKey(path), truncated = text.length > MAX_TEXT;
        const draft = truncated ? null : this.drafts.get(fileKey);
        this.fileKey = fileKey; this.truncated = truncated;
        // WS: Quick Open (cmd-e) lists these first: the 30 last opened, newest first.
        const recent = shared("ws.files.recent");
        setShared("ws.files.recent", [{ path: `${root}/${path}`, on }, ...(Array.isArray(recent) ? recent : [])
          .filter((r) => r.path !== `${root}/${path}` || r.on !== on)].slice(0, 30));
        this.disk = draft ? draft.disk : text;
        this.text = draft ? draft.value : truncated ? text.slice(0, MAX_TEXT) : text;
        this.conflict = Boolean(draft) && draft.disk !== text;
        const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
        const code = this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: truncated, soft_wrap: this.wrap,
          value: truncated ? this.text + "\n… (file truncated)" : this.text,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
        if (!truncated) {
          code.on("change", (_e, cx) => {
            if (this.code !== code) return;
            this.text = code.value();
            this.findAll();
            this.scheduleChanges(cx);
            cx.notify();
          });
          this.refreshChanges(cx);
        }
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

  refreshChanges(cx) {
    const { code, context, file, root, on } = this;
    if (!code || this.truncated) return;
    const request = this.baseRequest = {};
    const options = { cwd: root, on, timeout: 5000 };
    cx.spawn(async cx => {
      let base = null;
      try {
        const result = await exec("git", ["cat-file", "blob", `HEAD:./${file}`], options);
        if (result.code === 0) {
          if (result.stdout.length <= MAX_TEXT && !result.stdout.includes("\0")) base = result.stdout;
        } else if (request === this.baseRequest && this.code === code && this.current(context)) {
          // A new tracked or untracked file starts from an empty blob. Ignore excluded files.
          const listed = await exec("git", ["--literal-pathspecs", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", file], options);
          if (listed.code === 0 && listed.stdout.split("\0").includes(file)) base = "";
        }
      } catch { /* Git is optional in the Files panel. */ }
      if (request !== this.baseRequest || this.code !== code || !this.current(context)) return;
      if (base === this.gitBase && this.changesText === this.text) return;
      this.gitBase = base;
      this.updateChanges();
      cx.notify();
    });
  }

  scheduleChanges(cx) {
    if (this.gitBase === null || this.changesText === this.text) return;
    const code = this.code, text = this.text;
    cx.timer.after(160, cx => {
      if (this.code !== code || this.text !== text || this.changesText === text) return;
      this.updateChanges();
      cx.notify();
    });
  }

  updateChanges() {
    const { gitBase, text } = this;
    this.changesText = text;
    this.changes = gitBase === null || text.length > MAX_TEXT ? [] : lineChanges(gitBase, text);
    this.changeLineCount = this.changes.length ? lineOf(text, text.length) : 0;
  }

  changeRail(t) {
    // Scale by source line, independent of the editor's wrap and fold state.
    const height = this.changeRailHeight || 300;
    const slots = Math.max(1, Math.floor(height / 4));
    const colors = changeColors(), bins = new Map();
    for (const change of this.changes) {
      const from = Math.floor(change.start * slots / this.changeLineCount);
      const to = change.kind === "deleted" ? from : Math.ceil((change.start + change.count) * slots / this.changeLineCount) - 1;
      for (let slot = from; slot <= to; slot++) {
        if (change.kind === "deleted" || !bins.has(slot)) bins.set(slot, change);
      }
    }
    const runs = [];
    for (const [slot, change] of [...bins].sort(([a], [b]) => a - b)) {
      const last = runs.at(-1);
      if (last?.change === change && last.end === slot) last.end++;
      else runs.push({ start: slot, end: slot + 1, change });
    }
    return div().id("wf-change-rail").relative().w(13).h_full().flex_none().bg(t.background)
      .border_l(1).border_color(t.border)
      .on_size_change(({ height }, cx) => {
        const logical = height / (settings().zoom || 1);
        if (Math.abs(logical - (this.changeRailHeight || 0)) < 1) return;
        this.changeRailHeight = logical;
        cx.notify();
      })
      .children(runs.map(({ start, end, change }) => {
        const line = change.start + 1, { kind, count } = change;
        const label = `${count} ${kind} ${count === 1 ? "line" : "lines"} · Line ${line}`;
        const marker = div().id(`wf-change-${start}`).absolute().top(`${100 * start / slots}%`)
          .h(`${100 * (end - start) / slots}%`).w_full().cursor_pointer().tooltip(label)
          .accessibility_label(label)
          .on_click((_e, cx) => {
            if (this.changesText !== this.text) return;
            const code = this.code;
            cx.spawn(async cx => { if (this.code === code) await this.reveal(code, line, cx); });
          });
        return marker.child(div().absolute().left(2).top(0).w(kind === "deleted" ? 8 : 4)
          .h(kind === "deleted" ? 3 : "100%").bg(colors[kind]).opacity(CHANGE_MARKER_OPACITY));
      }));
  }

  changeAt(row) {
    if (this.changesText !== this.text) return null;
    let lo = 0, hi = this.changes.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.changes[mid].start <= row) lo = mid + 1;
      else hi = mid;
    }
    const change = this.changes[lo - 1];
    return change && row - change.start < (change.kind === "deleted" ? 1 : change.count) ? change.kind : null;
  }

  // WS: Search's line: selected, and scrolled to near the middle, as VS Code does. The editor has
  // no call that scrolls, but typing scrolls to the cursor: a line a little further down is typed
  // over with itself (the text doesn't change), and a frame later the line itself is selected.
  // Runs once the editor is laid out.
  async reveal(code, line, cx, range = null, focus = true) {
    const text = this.text, starts = [0];
    for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
    if (line > starts.length) return;
    const end = (n) => (n < starts.length ? starts[n] - 1 : text.length); // before its newline
    const below = Math.min(line + 12, starts.length);
    if (focus) code.focus();
    code.set_selected_range({ start: starts[below - 1], end: end(below) });
    if (end(below) > starts[below - 1]) code.replace(text.slice(starts[below - 1], end(below)));
    else code.replace("");
    cx.notify();
    await cx.sleep(50);
    if (this.code === code && this.text === text) code.set_selected_range(range ? { start: range[0], end: range[1] } : { start: starts[line - 1], end: end(line) });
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
    const weak = `${t.ansi3}55`, strong = `${t.ansi3}bb`;
    // The font's own advance, measured below (a guess until then): monospace, so a column is one.
    const charW = this.charW || size * 0.6, gutter = Math.round(digits * charW + 18), padL = 4, padR = 12;
    // Lines wrap between words, so each row's height is worked out ahead (the list draws only what
    // shows): the columns that fit, and the same greedy wrap the row's flex does. Each piece keeps
    // where it sits (visual line, column) and where it came from, for a click to find its place.
    const cols = Math.max(12, Math.floor(((this.hitsW || 320) - gutter - padL - padR) / charW));
    if (f.layout?.cols !== cols) {
      const tokens = [], heights = [], tops = [];
      let top = 0;
      for (let i = 0; i < f.lines.length; i++) {
        const text = f.lines[i].replace(/\r$/, ""), on = f.byLine.get(i), pieces = [];
        let at = 0;
        for (const k of on?.hits ?? []) {
          const s = f.list[k][0] - on.start, e = Math.min(f.list[k][1] - on.start, text.length);
          if (s > at) pieces.push({ from: at, text: text.slice(at, s) });
          if (e > s) pieces.push({ from: s, text: text.slice(s, e), k });
          at = Math.max(at, e);
        }
        if (at < text.length) pieces.push({ from: at, text: text.slice(at) });
        const row = [];
        for (const p of pieces) {
          let from = p.from;
          for (const w of p.text.match(/\s+|\S+/g) ?? []) {
            const shown = w.replace(/\t/g, "    ");
            // A word longer than a row breaks (tabs only come in runs of space, kept whole).
            if (shown === w) for (let c = 0; c < w.length; c += cols) row.push({ text: w.slice(c, c + cols), k: p.k, from: from + c, src: w.slice(c, c + cols) });
            else row.push({ text: shown, k: p.k, from, src: w });
            from += w.length;
          }
        }
        let vl = 0, x = 0;
        for (const w of row) { if (x > 0 && x + w.text.length > cols) { vl++; x = 0; } w.vl = vl; w.x = x; x += w.text.length; }
        tokens.push(row); tops.push(top); heights.push((vl + 1) * lineH); top += (vl + 1) * lineH;
      }
      f.layout = { cols, tokens, heights, tops, lineH, gutter };
    }
    const { tokens, heights } = f.layout;
    const colors = changeColors();
    const row = (i) => {
      const on = f.byLine.has(i), change = this.changeAt(i);
      return h_flex().h(heights[i]).items_start().overflow_hidden().cursor_text().when(on, el => el.bg(t.hover))
        .child(div().w(gutter).h(lineH).pr(12).flex_none().flex().items_center().justify_end().relative()
          .when(Boolean(change), el => el.child(div().absolute().right(3).top(0)
            .w(change === "deleted" ? 7 : 3).h(change === "deleted" ? 3 : lineH)
            .bg(colors[change]).opacity(CHANGE_MARKER_OPACITY)))
          .text_color(on ? t.foreground : t.dim).child(String(i + 1)))
        .child(h_flex().flex_1().min_w(0).flex_wrap().children((tokens[i].length ? tokens[i] : [{ text: " " }]).map((w) => div().h(lineH).flex().items_center().flex_none()
          .when(w.k !== undefined, el => el.bg(w.k === f.at ? strong : weak).text_color(t.foreground))
          .child(w.text))));
    };
    const zoom = () => settings().zoom || 1;
    return v_flex().id("wf-hits-box").flex_1().min_h(0).relative().font_family(font.font_family).text_size(size).text_color(t.muted)
      .on_size_change((box, cx) => { const w = box.width / zoom(); if (Math.abs(w - (this.hitsW ?? 0)) > 2) {
        this.hitsW = w;
        if (this.hitTarget != null) this.hitScroll.scroll_to_item(this.hitTarget, "center");
        cx.notify();
      } })
      // A click puts the editor's cursor where it landed.
      .on_mouse_down("left", (e, cx) => {
        if (!e.local_position) return;
        const x = e.local_position.x / zoom(), y = e.local_position.y / zoom() + this.hitScroll.offset().y;
        if (x > (this.hitsW ?? 0) - padR) return; // the scrollbar
        const at = this.hitOffset(x - padL, y);
        if (at === null) return;
        f.view = "edit";
        const code = this.code;
        cx.spawn(async (cx) => { await cx.sleep(50); if (this.code === code) await this.reveal(code, lineOf(this.text, at), cx, [at, at]); });
        cx.notify();
      })
      // 100 zeros: the font's advance, so columns line up with what's drawn.
      .child(div().id("wf-measure").absolute().top(0).left(0).opacity(0).whitespace_nowrap().child("0".repeat(100))
        .on_size_change((box, cx) => { const w = box.width / zoom() / 100; if (w > 0 && Math.abs(w - (this.charW ?? 0)) > 0.01) { this.charW = w; cx.notify(); } }))
      .child(v_virtual_list("wf-hits", f.lines.length, heights, (i) => String(i), (range) => {
        const out = [];
        for (let i = range.start; i < range.end; i++) out.push(row(i));
        return out;
      }).track_scroll(this.hitScroll).flex_1().pl(padL).pr(padR))
      .child(Scrollbar.vertical("wf-hits").absolute().inset_0());
  }

  // Where in the text a point of the highlights view is: x from the rows' left, y from the top of
  // all rows. The row by its top, the visual line by y, the column by x, then the piece there.
  hitOffset(x, y) {
    const f = this.find, L = f?.layout;
    if (!L || y < 0) return null;
    let lo = 0, hi = L.tops.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (L.tops[mid] <= y) lo = mid; else hi = mid - 1; }
    const i = lo, lineStart = f.lines.slice(0, i).reduce((n, l) => n + l.length + 1, 0);
    const text = f.lines[i].replace(/\r$/, ""), row = L.tokens[i];
    const vl = Math.floor((y - L.tops[i]) / L.lineH), col = Math.max(0, Math.round((x - L.gutter) / (this.charW || 8)));
    if (x < L.gutter) return lineStart; // the line number: its start
    const onLine = row.filter((w) => w.vl === vl);
    if (!onLine.length) return lineStart + text.length;
    for (const w of onLine) {
      if (col < w.x + w.text.length) {
        const into = Math.max(0, col - w.x);
        // Tabs were drawn as four spaces: back to the characters they came from.
        let shown = 0, k = 0;
        while (k < w.src.length && shown + (w.src[k] === "\t" ? 4 : 1) <= into) { shown += w.src[k] === "\t" ? 4 : 1; k++; }
        return lineStart + w.from + k;
      }
    }
    const last = onLine[onLine.length - 1];
    return lineStart + last.from + last.src.length;
  }



  // The next (1) or previous (-1) match, selected and scrolled to; in the preview, marked.
  goMatch(step, cx, focus = true) {
    const f = this.find, n = f?.list.length;
    if (!n) return;
    f.at = f.at < 0 ? (step >= 0 ? 0 : n - 1) : (f.at + step + n) % n;
    const range = f.list[f.at];
    if (f.view === "hits") this.centerHit(lineOf(this.text, range[0]) - 1);
    else if (this.code && !(this.preview && isMarkdown(this.file))) cx.spawn(async (cx) => this.reveal(this.code, lineOf(this.text, range[0]), cx, range, focus));
    cx.notify();
  }

  // WS: editing. A file is dirty while the editor's text differs from what was read from disk.
  draftKey(path) { return JSON.stringify([this.on, under(this.root, path)]); }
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
    const path = under(this.root, file), on = this.on, value = this.text;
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
      const text = await readTextFile(under(this.root, file), { on: this.on }).catch(() => null);
      if (this.code !== code) return;
      if (text === null || text.includes("\0") || text.length > MAX_TEXT) { this.drafts.delete(this.fileKey); this.show(file, cx); return; }
      this.disk = text; this.text = text; this.conflict = false; this.drafts.delete(this.fileKey);
      code.set_value(text);
      this.updateChanges();
      cx.notify();
    });
  }

  // An open file without edits follows the disk (an agent writing it, say).
  async syncOpen(context) {
    const code = this.code, file = this.file;
    if (!code || this.truncated || this.saving || this.dirty()) return;
    const text = await readTextFile(under(this.root, file), { on: this.on }).catch(() => undefined);
    if (this.code !== code || !this.current(context) || this.saving || this.dirty()) return;
    if (typeof text !== "string" || text === this.disk || text.includes("\0") || text.length > MAX_TEXT) return;
    this.disk = text; this.text = text;
    code.set_value(text);
    this.updateChanges();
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

  // WS: find in the file. A find: { query, opts, re, list (match ranges), at, view ("edit" or
  // "hits"), replace (its row shown), live (Change All: { starts, len, home }) }.
  makeFind(query, opts, view) {
    this.syncing = true; this.findQ.set_value(query); this.syncing = false;
    return { query, opts: { matchCase: false, word: false, regex: false, ...opts }, re: matcher(query, opts), list: [], at: -1, view, replace: false, live: null, lines: [], byLine: new Map() };
  }

  setQuery(query, cx) {
    const f = this.find;
    f.query = query; f.re = matcher(query, f.opts); f.at = -1; f.live = null;
    this.findAll();
    // The first match from the cursor on.
    const from = this.code ? Math.min(this.code.selected_range().start, this.code.selected_range().end) : 0;
    if (f.list.length) f.at = Math.max(0, f.list.findIndex(([s]) => s >= from));
    if (f.view === "hits" && f.at >= 0) this.centerHit(lineOf(this.text, f.list[f.at][0]) - 1);
    cx.notify();
  }

  toggleOpt(key, cx) {
    this.find.opts[key] = !this.find.opts[key];
    this.setQuery(this.find.query, cx);
  }

  // cmd-f: the selection (one line) becomes the query; the find box takes the keyboard.
  openFind(cx, replace = false) {
    if (!this.code || this.text === null) return;
    const r = this.code.selected_range(), a = Math.min(r.start, r.end), b = Math.max(r.start, r.end);
    const picked = b > a && !this.text.slice(a, b).includes("\n") ? this.text.slice(a, b) : null;
    // While finding, the file shows as Highlights (the editor paints neither the matches nor,
    // without the keyboard, its selection); Esc or a click on a line goes back to it.
    if (!this.find) this.find = this.makeFind(picked ?? "", {}, "hits");
    else {
      this.find.view = "hits";
      if (picked !== null) { this.syncing = true; this.findQ.set_value(picked); this.syncing = false; }
    }
    if (replace) this.find.replace = true;
    this.setQuery(this.findQ.value(), cx);
    this.findQ.set_selected_range({ start: 0, end: this.findQ.value().length });
    this.findQ.focus();
  }

  // Back to the editor, on the current match (selected; atEnd: the cursor after it), or after
  // Change All's word.
  closeFind(cx, atEnd = false) {
    const f = this.find, code = this.code;
    this.find = null;
    if (code && f?.live) {
      const home = f.live.starts[f.live.home] + f.live.len;
      cx.spawn(async (cx) => { await cx.sleep(50); if (this.code === code) await this.reveal(code, lineOf(this.text, home), cx, [home, home]); });
    } else if (code && f?.at >= 0 && f.list[f.at]) {
      const range = atEnd ? [f.list[f.at][1], f.list[f.at][1]] : f.list[f.at];
      cx.spawn(async (cx) => { await cx.sleep(50); if (this.code === code) await this.reveal(code, lineOf(this.text, range[0]), cx, range); });
    } else code?.focus();
    cx.notify();
  }

  // What a match becomes: the replacement as typed, or with $1-style groups for a regex.
  replacement(match) {
    const f = this.find, to = this.findR.value();
    if (!f.opts.regex) return to;
    return match.replace(new RegExp(f.re.source, f.re.flags.replace("g", "")), to);
  }

  // The current match replaced (one undo step), then the next one.
  replaceOne(cx) {
    const f = this.find;
    if (!f || !this.code || this.truncated || !f.list.length) return;
    if (f.at < 0) { this.goMatch(1, cx, false); return; }
    const [s, e] = f.list[f.at], to = this.replacement(this.text.slice(s, e));
    this.code.set_selected_range({ start: s, end: e });
    this.code.replace(to);
    this.text = this.code.value(); this.findAll();
    const k = f.list.findIndex(([a]) => a >= s + to.length);
    f.at = k; // -1: none left after it
    if (k >= 0) this.goMatch(0, cx, false); else cx.notify();
  }

  // Every match replaced in one step: the span from the first to the last, rewritten.
  replaceAll(cx) {
    const f = this.find;
    if (!f || !this.code || this.truncated || !f.list.length) return;
    const first = f.list[0][0], last = f.list[f.list.length - 1][1];
    let out = "", at = first;
    for (const [s, e] of f.list) { out += this.text.slice(at, s) + this.replacement(this.text.slice(s, e)); at = e; }
    this.code.set_selected_range({ start: first, end: last });
    this.code.replace(out);
    const n = f.list.length;
    this.text = this.code.value(); this.findAll(); f.at = -1;
    notify({ title: "Replace", body: `Replaced ${n} occurrence${n === 1 ? "" : "s"}.`, timeout: 2500 });
    cx.notify();
  }

  // cmd-shift-l: the selected word (or the one at the cursor) in every place it is, changed as you
  // type in the box: what multiple cursors would do (Herdr's editor has one cursor).
  changeAll(cx) {
    if (!this.code || this.truncated || this.text === null) return;
    const r = this.code.selected_range();
    let a = Math.min(r.start, r.end), b = Math.max(r.start, r.end);
    if (a === b) { // the word at the cursor
      while (a > 0 && /[\p{L}\p{N}_$]/u.test(this.text[a - 1])) a--;
      while (b < this.text.length && /[\p{L}\p{N}_$]/u.test(this.text[b])) b++;
    }
    const word = this.text.slice(a, b);
    if (!word || word.includes("\n")) { notify({ title: "Change All Occurrences", body: "Select a word, or put the cursor in one.", level: "warning", timeout: 2500 }); return; }
    this.find = this.makeFind(word, { matchCase: true, word: /^[\p{L}\p{N}_$]+$/u.test(word) }, "hits");
    this.findAll();
    const f = this.find;
    f.replace = true;
    f.at = Math.max(0, f.list.findIndex(([s]) => s === a));
    f.live = { starts: f.list.map(([s]) => s), len: word.length, home: f.at };
    if (f.list[f.at]) this.centerHit(lineOf(this.text, f.list[f.at][0]) - 1);
    this.syncing = true; this.findR.set_value(word); this.syncing = false;
    this.findR.set_selected_range({ start: word.length, end: word.length });
    this.findR.focus();
    cx.notify();
  }

  // Change All: every place the word was now holds what the box holds.
  applyLive(cx) {
    const f = this.find, live = f.live, to = this.findR.value();
    if (!this.code || !live.starts.length || to.includes("\n")) return;
    const first = live.starts[0], last = live.starts[live.starts.length - 1] + live.len;
    let out = "", at = first;
    for (const s of live.starts) { out += this.text.slice(at, s) + to; at = s + live.len; }
    this.syncing = true;
    this.code.set_selected_range({ start: first, end: last });
    this.code.replace(out);
    this.text = this.code.value();
    live.starts = live.starts.map((s, i) => s + i * (to.length - live.len)); live.len = to.length;
    const home = live.starts[live.home] + to.length;
    this.code.set_selected_range({ start: home, end: home });
    // The bar follows the word: its query is now the new one.
    f.query = to; f.re = to ? matcher(to, f.opts) : null;
    this.findQ.set_value(to);
    this.syncing = false;
    this.findAll(); f.at = live.home;
    if (f.view === "hits") this.centerHit(lineOf(this.text, home) - 1);
    cx.notify();
  }

  findBar(t) {
    const f = this.find, n = f.list.length, md = this.preview && isMarkdown(this.file);
    const icon = (id, name, tip, onClick, enabled = true) => div().id(id).size(22).flex().flex_none().items_center().justify_center().rounded(5)
      .text_color(enabled ? t.muted : t.dim).tooltip(tip)
      .when(enabled, el => el.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => onClick(cx)))
      .child(svg(name).size(14));
    const option = (id, label, tip, key) => div().id(id).h(20).px(4).flex().flex_none().items_center().justify_center().rounded(4)
      .text_size(11.5).font_medium().cursor_pointer().tooltip(tip)
      .text_color(f.opts[key] ? t.foreground : t.dim).when(f.opts[key], (el) => el.bg(t.selected).border_1().border_color(t.accent))
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => this.toggleOpt(key, cx)).child(label);
    const box = (input) => h_flex().h(28).flex_1().min_w(0).pl(8).pr(4).gap(2).items_center().rounded(6).border_1().border_color(t.border).bg(t.background)
      .child(Input.new(input).flex_1().min_w(0).h_full().text_size(12.5).text_color(t.foreground));
    const count = !f.query ? "" : !f.re ? "Bad pattern" : !n ? "No results" : f.at >= 0 ? `${f.at + 1} of ${n}${n >= 5000 ? "+" : ""}` : `${n} found`;
    return v_flex().flex_none().px(6).py(5).gap(4).border_b(1).border_color(t.border).text_size(12)
      .on_key_down((e, cx) => {
        if (e.keystroke === "escape") { cx.stop_propagation(); this.closeFind(cx); }
        else if (e.keystroke === "down" || e.keystroke === "up") { cx.stop_propagation(); this.goMatch(e.keystroke === "down" ? 1 : -1, cx, false); }
      })
      .child(h_flex().gap(3).items_center()
        .child(icon("wf-find-replace", `mods/files/chevron-${f.replace ? "down" : "right"}.svg`, "Toggle Replace", (cx) => { f.replace = !f.replace; f.live = null; cx.notify(); }, !this.truncated))
        .child(box(this.findQ)
          .child(option("wf-case", "Aa", "Match Case", "matchCase"))
          .child(option("wf-word", "ab", "Match Whole Word", "word"))
          .child(option("wf-regex", ".*", "Use Regular Expression", "regex")))
        .child(div().flex_none().min_w(54).text_right().text_color(n || !f.query ? t.dim : t.ansi1).child(count))
        .child(icon("wf-find-prev", "mods/ws-files/icons/arrow-up.svg", "Previous Match (↑, ⇧⌘G)", (cx) => this.goMatch(-1, cx), n > 0))
        .child(icon("wf-find-next", "mods/ws-files/icons/arrow-down.svg", "Next Match (↓, ⌘G)", (cx) => this.goMatch(1, cx), n > 0))
        .when(Boolean(f.re) && !md, el => el.child(this.wsButton("wf-view-hits", "Highlights", (cx) => this.setView(f.view === "hits" ? "edit" : "hits", cx), t, f.view === "hits")))
        .child(icon("wf-find-close", "mods/ws-search/icons/clear.svg", "Close (Esc)", (cx) => this.closeFind(cx))))
      .when(f.replace && !md, el => el.child(h_flex().gap(3).items_center().pl(25)
        .child(box(this.findR))
        .when(Boolean(f.live), el => el.child(div().flex_none().pr(4).text_color(t.dim).child(`Changing ${f.live.starts.length} · Enter when done`)))
        .when(!f.live, el => el
          .child(this.wsButton("wf-replace-one", "Replace", (cx) => this.replaceOne(cx), t))
          .child(this.wsButton("wf-replace-all", "All", (cx) => this.replaceAll(cx), t)))));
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
    const agent = tabAgent(), file = under(this.root, this.file);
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
      const mark = entry.dir ? this.folderMarks?.[under(this.root, path)] : this.marks[under(this.root, path)]; // WS: folders too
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
    const bare = props()?.bare === true;
    return v_flex().id("files").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .when(Boolean(this.file), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => { this.show(null); cx.notify(); }).child("←")))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Files"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(bare ? 12.5 : 12).text_color(t.dim).child(this.file ? (this.dirty() ? `● ${this.file}` : this.file) : "")) // WS: no folder name over the tree
        // WS: New File / New Folder, in the folder last clicked.
        .when(!this.file && Boolean(this.root), el => el.child(h_flex().flex_none().gap(0).items_center()
          .child(this.iconButton("files-new-file", "new-file", (cx) => this.startCreate("file", cx), t).tooltip("New File"))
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
          .child(this.wsButton("wf-beside", "Open beside", () => run("pane.split", { direction: "right", mod: "ws-md-preview", props: { file: under(this.root, this.file) } }), t)))))
      // WS: the file changed on disk under unsaved edits.
      .when(this.conflict && Boolean(this.code), el => el.child(h_flex().flex_none().px(12).py(6).gap(6).items_center().border_b(1).border_color(t.border).bg(t.selected)
        .child(div().flex_1().min_w(0).text_size(12).child("This file changed on disk since you opened it."))
        .child(this.wsButton("wf-overwrite", "Overwrite", (cx) => this.save(cx, true), t))
        .child(this.wsButton("wf-reload", "Reload from disk", (cx) => this.revert(cx), t))))
      // WS: the find bar (cmd-f, or Search's query): how many, which, ↑ ↓ (cmd-g, cmd-shift-g), Replace.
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
          : v_flex().id("wf-editor").flex_1().min_h(0).key_context("WsFilesCode")
            .on_action("ws_files::Find", (_e, cx) => this.openFind(cx))
            .on_action("ws_files::Replace", (_e, cx) => this.openFind(cx, true))
            .on_action("ws_files::ChangeAll", (_e, cx) => this.changeAll(cx))
            .on_action("ws_files::NextMatch", (_e, cx) => this.goMatch(1, cx))
            .on_action("ws_files::PrevMatch", (_e, cx) => this.goMatch(-1, cx))
            .on_action("ws_files::Save", (_e, cx) => this.save(cx))
            .on_key_down((e, cx) => {
              if (e.keystroke === "cmd-s") { cx.stop_propagation(); this.save(cx); }
              else if (e.keystroke === "cmd-f") { cx.stop_propagation(); this.openFind(cx); }
              else if (e.keystroke === "cmd-alt-f") { cx.stop_propagation(); this.openFind(cx, true); }
              else if (e.keystroke === "cmd-shift-l") { cx.stop_propagation(); this.changeAll(cx); }
              else if (this.find && e.keystroke === "escape") { cx.stop_propagation(); this.closeFind(cx); }
              else if (this.find && (e.keystroke === "cmd-g" || e.keystroke === "f3")) { cx.stop_propagation(); this.goMatch(1, cx); }
              else if (this.find && (e.keystroke === "cmd-shift-g" || e.keystroke === "shift-f3")) { cx.stop_propagation(); this.goMatch(-1, cx); }
            })
            .child(h_flex().flex_1().min_h(0)
              .child(Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().h_full().min_w(0).min_h(0))
              .when(this.changes.length > 0, el => el.child(this.changeRail(t)))))
        : div().p(12).text_color(t.dim).child(this.fileError || "Loading file…")));
  }
}
