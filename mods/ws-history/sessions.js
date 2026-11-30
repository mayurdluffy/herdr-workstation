// WS: past Claude Code and Codex sessions, by the folder they ran in, for a space's History.
// Read by a small Python script (python3 is the installer's own requirement), run through exec
// so it works the same on another machine. It reads only each file's start and end: one session
// can be tens of MB. Claude Code: ~/.claude/projects/<folder with every non-alphanumeric as ->/<id>.jsonl,
// titled by its last custom-title or ai-title line, else its first prompt. Codex:
// ~/.codex/sessions/**/rollout-*.jsonl, its folder in the first line (session_meta), titled
// from ~/.codex/session_index.jsonl, else its first prompt; sub-agent and review threads are left out.
// A Claude Code session running now (~/.claude/sessions/<pid>.json, its pid alive) is marked live:
// resuming it would run it twice.
import { exec } from "herdr";

export const MAX = 30; // per folder, newest first

export const SCRIPT = String.raw`
import json, os, re, sys, glob
HOME = os.path.expanduser("~")
# Each argument as given (the key it's answered under), "~" or "" for the home folder.
real = {a: (os.path.expanduser(a or "~")).rstrip("/") or "/" for a in sys.argv[1:]}
folders = sorted(set(real.values()))
want = set(folders)
out = {f: [] for f in folders}

def head_lines(path, limit=262144):
    with open(path, "rb") as fh:
        data = fh.read(limit)
    return data.split(b"\n")

def tail_lines(path, limit=262144):
    size = os.path.getsize(path)
    with open(path, "rb") as fh:
        fh.seek(max(0, size - limit))
        data = fh.read()
    lines = data.split(b"\n")
    return lines[1:] if size > limit else lines

def load(raw):
    try:
        return json.loads(raw)
    except Exception:
        return None

def text_of(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        for part in content:
            if isinstance(part, dict) and part.get("type") in ("text", "input_text") and isinstance(part.get("text"), str):
                return part["text"]
    return ""

def prompt(text):
    text = " ".join((text or "").split())
    if not text or text.startswith(("<", "[Request interrupted", "# AGENTS.md instructions")):
        return ""
    return text[:200]

def running():
    live = set()
    for path in glob.glob(os.path.join(HOME, ".claude", "sessions", "*.json")):
        try:
            with open(path, "rb") as fh:
                e = json.load(fh)
            os.kill(int(e["pid"]), 0)
            live.add(e["sessionId"])
        except PermissionError:
            live.add(e.get("sessionId"))
        except Exception:
            pass
    return live

LIVE = running()

def claude(folder):
    d = os.path.join(HOME, ".claude", "projects", re.sub(r"[^A-Za-z0-9]", "-", folder))
    for path in glob.glob(os.path.join(d, "*.jsonl")):
        try:
            st = os.stat(path)
            first, cwd = "", None
            for raw in head_lines(path):
                e = load(raw)
                if not isinstance(e, dict):
                    continue
                cwd = cwd or e.get("cwd")
                if e.get("type") == "user" and not e.get("isMeta") and not e.get("isSidechain") and not first:
                    first = prompt(text_of((e.get("message") or {}).get("content")))
                if first and cwd:
                    break
            # Another folder that encodes the same (a_b and a-b): not this one.
            if cwd and cwd.rstrip("/") != folder:
                continue
            title = ""
            for raw in reversed(tail_lines(path)):
                if b"-title" not in raw:
                    continue
                e = load(raw)
                if isinstance(e, dict) and e.get("type") == "custom-title" and e.get("customTitle"):
                    title = e["customTitle"]; break
                if isinstance(e, dict) and e.get("type") == "ai-title" and e.get("aiTitle") and not title:
                    title = e["aiTitle"]
            if not (title or first):
                continue
            sid = os.path.basename(path)[:-6]
            out[folder].append({"agent": "claude", "id": sid, "title": title or first, "at": int(st.st_mtime * 1000), "live": sid in LIVE})
        except Exception:
            pass

def codex():
    base = os.path.join(HOME, ".codex")
    names = {}
    try:
        with open(os.path.join(base, "session_index.jsonl"), "rb") as fh:
            for raw in fh:
                e = load(raw)
                if isinstance(e, dict) and e.get("id") and e.get("thread_name"):
                    names[e["id"]] = e["thread_name"]
    except Exception:
        pass
    for path in glob.glob(os.path.join(base, "sessions", "*", "*", "*", "rollout-*.jsonl")):
        try:
            lines = head_lines(path, 1048576)
            meta = load(lines[0])
            p = (meta or {}).get("payload") or {}
            if (meta or {}).get("type") != "session_meta":
                continue
            cwd = (p.get("cwd") or "").rstrip("/")
            if cwd not in want or p.get("thread_source", "user") != "user" or p.get("originator") == "probe":
                continue
            sid = p.get("id") or p.get("session_id")
            title = names.get(sid, "")
            if not title:
                for raw in lines[1:200]:
                    e = load(raw)
                    q = (e or {}).get("payload") or {}
                    if (e or {}).get("type") == "event_msg" and q.get("type") == "user_message":
                        title = prompt(q.get("message"))
                    elif (e or {}).get("type") == "response_item" and q.get("type") == "message" and q.get("role") == "user":
                        title = prompt(text_of(q.get("content")))
                    if title:
                        break
            if not (sid and title):
                continue
            out[cwd].append({"agent": "codex", "id": sid, "title": title, "at": int(os.stat(path).st_mtime * 1000), "live": False})
        except Exception:
            pass

for f in folders:
    claude(f)
codex()
for f in folders:
    out[f].sort(key=lambda s: -s["at"])
    del out[f][${MAX}:]
print(json.dumps({a: out[f] for a, f in real.items()}))
`;

// { folder: [{ agent: "claude" | "codex", id, title, at }] } for the folders on one machine.
export async function loadSessions(folders, on = null) {
  if (!folders.length) return {};
  const r = await exec("python3", ["-c", SCRIPT, ...folders], { on, timeout: 60000 });
  if (r.code !== 0) throw new Error(r.stderr || "couldn't read sessions");
  return JSON.parse(r.stdout);
}

// The folders a space's sessions can have run in: where it was made, and where its first
// terminal is now. `ps`: panes(), read once by the caller.
const trim = (f) => (f ?? "").replace(/(.)\/+$/, "$1");
export function spaceFolders(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  const now = ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
  return [...new Set([trim(s.folder), trim(now)])];
}

// A space's past sessions from what was read per [machine, folder], newest first, each once.
export function spaceHistory(s, ps, history) {
  const seen = new Set(), list = [];
  for (const folder of spaceFolders(s, ps)) for (const x of history[JSON.stringify([s.machine ?? null, folder])] ?? []) {
    const key = `${x.agent}:${x.id}`;
    if (!seen.has(key)) { seen.add(key); list.push({ ...x, folder }); }
  }
  return list.sort((a, b) => b.at - a.at);
}

// What resumes it, in a new tab in its folder.
export function resumeArgv(s) {
  return s.agent === "codex" ? ["codex", "resume", s.id] : ["claude", "--resume", s.id];
}
