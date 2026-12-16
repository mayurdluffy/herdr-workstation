# Herdr Workstation

One command turns [Herdr desktop](https://herdr.dev) into a full agent workstation: review your
agent's changes and send comments back to it, a git graph, live Markdown
preview, a Dock badge and system notifications when an agent needs you, and Claude Code / Codex usage
limits in the status bar.

![Workstation](layouts/workstation.svg)

## Install

```sh
npx @mayurdluffy/herdr-workstation
```

or, without npm:

```sh
curl -fsSL https://raw.githubusercontent.com/mayurdluffy/herdr-workstation/main/install.sh | bash
```

Needs Herdr desktop (started once), `git`, `curl` and `python3` (and Node 22.15+ for the npx route). macOS or Linux. The PRs panel uses
`gh` (GitHub) or `glab` (GitLab), signed in (`gh auth login`, `glab auth login`).
Run the same command again to update (`npx @mayurdluffy/herdr-workstation@latest` gets the newest). Options (after `bash -s --` for curl, or straight after the npx command):

| Option | Skips |
|---|---|
| `--no-switch` | switching to the Workstation layout at the end |

Uninstall: `npx @mayurdluffy/herdr-workstation uninstall`, or `bash ~/.local/share/herdr-workstation/uninstall.sh` (either also clears our `ws.*` shared state).

## What you get

The tab bar has six panels: **Files**, **Changes**, **Graph**, **PRs**, **Board** and **Comments**
(our Changes, Source Control with Stage/Unstage, replaces Herdr's own). Each remembers, per space, whether it was open.

### Comment on anything, send it as one message

Select something, press **Comment**, write a note. It waits in the **Comments** panel (the tab bar
shows how many) until you **Send all**: the agent gets one message with each comment's file and lines
(or commit, terminal), the quoted text and your note, like Claude Code desktop or T3. Send one
comment straight away with **Send now**, or **Copy** them instead. **Edit** changes a comment's note.

An agent that is working, or waiting on a question, isn't typed into: its comments are **queued**
and go by themselves when it stops (the status bar shows how many wait; **Send now** sends anyway).
If an agent's terminal is gone, **Move to…** gives its comments to another agent.

| Where | How |
|---|---|
| **Files** | open a file, select code (or put the cursor on a line), **Comment**. Markdown opens as a rendered **Preview** (switch to **Code**); select in it and Comment |
| **Changes** | click a diff line, shift-click another, **Comment** |
| **Graph** | click a commit; **Comment** on it, or select diff lines first |
| **Terminals** | select text: the pane header shows **Comment** (or `cmd-shift-m`) |
| **Markdown preview pane** | select text, **Comment** |

### Panels

- **Changes**: Source Control, as VS Code has it. The top has a commit message (`⌘Enter` commits), **Commit** (when there's nothing to commit it becomes **Sync Changes** or **Publish Branch**) with a drop-down (Amend, Commit & Push, Commit & Sync), the branch (click it to check out another) with ↓/↑ Sync, and **⋯**: View & Sort (list or tree; by name, path or status), Pull, Push, Clone, Checkout to, Fetch, and the Commit, Changes, Pull/Push, Branch, Remote, Stash and Tags submenus, plus **Show Git Output** (every command it ran, with its output). Below, **Staged Changes** (what the commit takes) and **Changes** (the rest; a partly staged file is in both, untracked files show `U`). Hover a file for **Open File** (in Files), **Discard Changes** (a new file is deleted after a second click), **Stage** (+) or **Unstage** (−); each list's header does it for all. A staged file's diff is what's staged; in a diff, **Stage hunk**, **Discard hunk** or **Unstage hunk**.
  During a merge, rebase, cherry-pick or revert, a banner offers **Abort** and **Continue**, and the files in
  conflict are on top, under **Merge Changes**.
- **Merge editor**, inside Changes: clicking a file under **Merge Changes** shows it in place of the diff,
  as VS Code has it: **Incoming** and **Current** side by side and lined up, the words that differ from the
  base marked, each conflict with Accept Incoming / Accept Both / Ignore on its side; the **Result** below,
  each conflict showing what it takes (Current, Incoming, both, Edited, or nothing yet) with Accept, Both,
  **Edit** and Reset, or **Edit result** for the whole file. ↑/↓ go to the next unresolved conflict;
  Accept all Current / Incoming. **Complete Merge** writes the file and stages it (it asks first while
  conflicts remain), then moves on to the next file in conflict; then **Continue** finishes the merge.
  A binary file, or one deleted on one side, offers Keep Current, Keep Incoming or Delete. Key commands:
  `ws-review:resolve|merge-next|merge-prev|merge-current|merge-incoming|merge-reset|merge-complete|continue|abort`.
- **PRs**: pull requests (GitHub, through `gh`) and merge requests (GitLab, through `glab`), handled
  start to merge without a browser. The list shows this repository's, those **To review** (waiting on you,
  everywhere; the PRs button's badge counts them) or **Mine**, open or closed, with checks and review state.
  A PR's page: **Conversation** (description, reviews, comments, unresolved threads, a comment box),
  **Files** (each diff with its review threads in place: Reply, Resolve, To agent; click a line, shift-click
  another, **Comment**: add it to your review, post it now, or give it to the agent) and **Checks** (open one,
  **Re-run failed**). Below: **Review** (Comment, Approve or Request changes, with your line comments),
  **Merge** (squash, merge commit or rebase, delete the branch; or **Merge when ready**), **Checkout** (in the
  focused clone) and **More…** (ask the agent to review it, unresolved threads to the agent, ready/draft,
  close/reopen, open in the browser, copy link). Key commands: `ws-prs:repo|review|mine|open|closed|first|back|conversation|files|checks`.
- **Board**: an orchestrator's work at a glance, for the repository you're in (so it follows the space). It
  reads `.scratch/<spec>/issues/*.md` (each ticket's `Blocked by:` and `Status:`), `.scratch/<spec>/progress.md`
  (wave, worker, commit, and the `## Resume` notes) and `.git/hc-workers/*.t` (each worker's terminal), and writes
  nothing: whatever the orchestrator keeps up to date is what you see. A watch on `.scratch` reloads it within about a
  second of any change, even with the panel closed (the tab shows a small dot while something waits on you); on another machine it polls.
  The top is the spec being worked on (unfinished, most recently touched; the drop-down switches), how many tickets are
  done, and the current wave. **Waiting on you** comes from the tickets themselves (`awaiting-user`, `ready-for-human`, and
  `reviewed` ones waiting for your go-ahead to commit), so it is never behind. An orchestrator stops to ask and goes back to
  work when you answer, so one that is working again since the ticket was marked has been answered: the ticket is shown
  In progress and no longer counts, even before the orchestrator changes its status. The orchestrator's own **notes**
  (State, Next action, what it waits for, Show all for the rest) are shown apart, and marked **out of date** when the table
  has moved past them (a note that still says to commit a ticket whose commit is recorded, or the tickets changed and the
  notes didn't for a minute); with ccwf's `tickets.sh check` the orchestrator can find and fix that itself.
  **Workers** lists them as the orchestrator names them (alpha, beta, gamma, delta…) with who is working or idle and on
  which ticket (a worker's live status shows only on the ticket it is on now; click one to go to its terminal; a worker whose terminal is gone hides unless a ticket is still on it).
  Then the lanes: **Needs you**, **In progress** (with its wave and worker), **In review** (`in-review`, `reviewed`),
  **Ready** (every blocker done; the next wave is the first four), **Blocked** (waits for which tickets, shown by state)
  and **Done**. A running ticket says which tickets it unblocks. Click a ticket to open its file in Files, **Open
  progress.md** to open the table.
- **Graph**: every branch's commits with refs; click one for its diff, **Review** it in plannotator.
  **Find** narrows it to commits by message, author, hash or branch. The checked-out branch has a ✓,
  and a branch and its remote twin on the same commit are one badge (`main ☁ origin`). It redraws when
  the repository's refs change.
- **Files**: Herdr's Files, plus Comment, Markdown Preview, **Annotate** (plannotator) and **Open beside** (a live preview pane).
  An open file is editable: **Save** (or `cmd-s`) writes it, **Revert** throws the edits away; a file left
  with unsaved edits keeps them (a dot in the tree) until you come back. If the file changed on disk
  meanwhile, it offers **Overwrite** or **Reload from disk**; without edits, it follows the disk.
  **New File** and **New Folder** (the header's icons) take a path, starting in the folder last clicked;
  folders on the way are made too. Files over 400 KB open read-only. Long lines wrap (the file's **Wrap**
  turns it off and on, and is remembered).
  In a file, **`cmd-f`** finds as VS Code's find widget does: the selection as the query, Aa / ab / .\*,
  "3 of 8", every match painted (the current one stronger, centered) and ↑ ↓ between them; Enter puts
  the cursor after the current one in the editor, Esc selects it, a click puts the cursor where you click.
  The chevron (or `cmd-alt-f`) shows **Replace** (one, or All in one undo step). **`cmd-shift-l`** (in
  a file's editor only; elsewhere it still switches layouts) changes all occurrences of the word at the cursor: type in the box and every
  one changes as you type, as with VS Code's cursors at each (Herdr's editor has one cursor); Enter when done.
  Files show VS Code's default icons (Seti, made by `scripts/vscode-icons.mjs`).
- **Search** (`cmd-shift-f`, Linux `ctrl-alt-f`; it has no tab bar button, × closes it): find in the
  focused pane's folder, as VS Code's Search does, as you type. **Aa** Match Case, **ab** Whole Word,
  **.\*** Regular Expression; results by file, each match marked; click a line to open it in Files there,
  centered. Files opens it as **Highlights**: the file with every match painted (the current one
  stronger), ↑ ↓ through them, and the query with which match of how many. **Edit** (or a click on a line)
  switches to the editor there, the match selected; ↑ ↓ (`cmd-g`, `cmd-shift-g`) still step through them.
  Markdown's Preview paints them too. (Herdr's editor can't paint ranges, so Highlights is drawn apart,
  without syntax colors; its lines always wrap.)
  The chevron shows **Replace**: Replace All asks first, changes only the lines found (`$1` groups with
  a regular expression) and won't write over a file that changed meanwhile. Uses ripgrep, else grep.
- **Sidebar**: one list. Each space has its own little blob character in its color. Its chevron shows its tabs, each with its agent, how long since it changed, and its state (working, needs you, done, idle); click one to go there. A folded space still shows its most urgent state. There's no separate Agents list. The Spaces **+** (and `cmd-n`) opens the system's folder picker and makes the space in the folder you choose (a space on another machine starts as before). Add machine is the machine icon beside it.
- **Pixel pet**: an orange tabby sits above Settings in the sidebar and reacts. Point at it or click it and it gets happy, double-click and it jumps, click fast or hold the button and it purrs. It watches your agents: a thought bubble fills with dots while one works, it perks up with a "!" while one is blocked on you (click it to go there) and cheers when one finishes. Left alone it blinks, flicks its tail, yawns and falls asleep, and every so often does something cute: glances about, winks, wiggles an ear, smiles, daydreams, or watches a butterfly go by.
- **Quick Open** (`cmd-e`, Linux `ctrl-alt-p`; `cmd-p` stays Go to…): any file in the folder Files shows,
  as VS Code's Quick Open finds it. Type part of a name, letters in order (`oi` finds `otp-input.tsx`), or
  a path's (`wsfmain`); `name:120` opens it at that line. Recently opened files come first; ↑/↓ and Enter
  open it in Files. Lists with git (so .gitignore holds), else ripgrep, else find.
- **History**: the clock beside the sidebar's search (`cmd-y`). Every space's past Claude Code and Codex
  sessions (those that ran in its folder), grouped by space with the one you're in first, newest
  first, up to 30 each: the title the agent or you gave it, else its first prompt. Type to filter;
  click one (or ↑/↓ and Enter) to resume it in a new tab in its space (`claude --resume` / `codex
  resume`). A Claude Code session that's running now says **running** and isn't opened twice.
- **Branch** (status bar): click the branch to check out another, as in VS Code: a search over branches, remote branches and tags (the current one marked), plus Create new branch…, Create new branch from… and Checkout detached…. It works in the focused terminal's repository, with or without the Changes panel open.
  **One repository, every panel**: when the branch changes (from here, the Changes panel, or a terminal) or a pull, commit or checkout finishes, Files, Changes, Graph, PRs, Comments and the status bar reload at once. **PRs** (This repo) shows only the checked-out branch's pull requests and opens its PR when there's exactly one; the `⎇ branch` chip turns that off. **Comments** remember the branch a file, Markdown or diff comment was written on: after you switch, the ones from another branch go below, marked, and an agent's main button sends only this branch's (**All** sends everything).
- **Activity** (status bar): the Dock badge counts agents that need you or finished while you weren't
  looking; **Next** goes to the one that needs you most. While Herdr isn't in front, an agent that needs
  you or finishes posts a system notification; the bell turns those off (Herdr's own sounds and toasts
  are in Settings > Alerts).
- **Usage**: the status bar's right half is [usage-limits](https://github.com/VladTemp27/herdr-mods): Claude Code and Codex 5-hour and weekly limits, reset times and plan. It asks the `claude` and `codex` CLIs themselves and never reads a token.

### Keys

| Key (macOS / Linux) | Does |
|---|---|
| `cmd-p` | Go to… (the sidebar's search too): spaces with their blobs, tabs by their agent's title and state |
| `cmd-shift-k` / `ctrl-alt-k` | Workstation menu: review, last reply, docs, approve a plan, pull requests, graph, Markdown, comments, usage, notifications |
| `cmd-shift-m` / `ctrl-alt-m` | Comment on the terminal selection |
| `cmd-m` | Compose a Markdown prompt for the current chat. Use `@` for files, `/` for skills and commands, `$` for Codex skills, and `!` for shell mode. |
| `cmd-y` / `ctrl-alt-h` | History: past Claude Code and Codex sessions, by space |
| `cmd-shift-f` / `ctrl-alt-f` | Search in the folder (find and replace) |
| `cmd-e` / `ctrl-alt-p` | Quick Open: go to a file by name (`name:120` for a line), recently opened first |
| `cmd-shift-g` / `ctrl-alt-g` | Git graph as a pane beside the focused one |
| Ctrl/Cmd-click a `.md` path | Live Markdown preview beside that pane |

## How it installs

Choose **workstation-terracotta** in Herdr’s theme picker for a neutral charcoal palette with orange accents.

Everything goes into Herdr's home (`~/.config/herdr-app`, or `$HERDR_APP_HOME`):

- `layouts/workstation.json`: Herdr's main layout plus the usage bar and the Markdown link handler.
- `mods/ws-*`: this repo's mods. `ws-tabs`, `ws-files`, `ws-pane`, `ws-spaces`, `ws-picker` and `ws-chrome` are copies of Herdr's `tabs`, `files`, `pane`, `spaces`, `picker` and `workspace-chrome` with our additions marked `WS:`; they don't pick up Herdr's later changes to those mods by themselves. The installer warns when Herdr has changed one since (see Develop).
- `mods/usage-limits`: third-party, pinned in [`vendor.lock`](vendor.lock).
- `keys.json`: our keys are added where the key is free. The stock `cmd-p` picker and `cmd-m` minimize bindings become Go to… and Compose prompt. Custom bindings are preserved, and uninstall restores the stock bindings.

A mod folder is only replaced when it carries our `.herdr-workstation` marker, so a mod of yours
with the same name is left alone. Each mod passes `herdr-app check` before the install reports success.
Tools: `plannotator-tui` (Homebrew, else cargo).

## Develop

Edit a mod in `mods/` (shared code lives in `lib/` and is copied into the mods that use it by `scripts/sync-lib.sh`), run `./install.sh` (it installs from the checkout it's in), and
Herdr reloads it live. Before a commit, `scripts/check.sh` must pass: lib copies in sync, `npm test`
(Node 22.15+; `test/register.js` stands in for Herdr's modules), and `herdr-app check` on every mod. CI runs the first two.

When Herdr updates its own mods, `scripts/forks.sh` says which of our copies are behind and
`scripts/forks.sh merge` merges Herdr's changes into them (three-way, against the base kept in
`upstream/`); resolve any conflicts it marks, then check and install. To bump a third-party pin, read its
diff first, then change the ref in `vendor.lock`.

## Credits

[usage-limits](https://github.com/VladTemp27/herdr-mods) (Apache-2.0, VladTemp27),
[plannotator-tui](https://github.com/plannotator/plannotator-tui) (MIT, plannotator). They are
downloaded from their own repositories at install time, with their licenses.
The layout starts from Herdr desktop's shipped `main` layout (Apache-2.0).
