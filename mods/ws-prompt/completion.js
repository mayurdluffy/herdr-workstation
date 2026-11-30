import { rank, score } from "./files.js";
import { agentFamily } from "./catalog.js";

const COMMANDS = {
  codex: [
    ["/status", "Show session and context details"], ["/model", "Choose a model"],
    ["/review", "Review code changes"], ["/plan", "Enter plan mode"],
    ["/compact", "Condense the conversation"], ["/diff", "Show working tree changes"],
    ["/resume", "Open a previous session"], ["/new", "Start a new session"],
  ],
  claude: [
    ["/help", "Show available commands"], ["/model", "Choose a model"],
    ["/status", "Show session information"], ["/context", "Inspect context usage"],
    ["/compact", "Condense the conversation"], ["/diff", "Show working tree changes"],
    ["/resume", "Open a previous session"], ["/clear", "Start with a fresh context"],
  ],
  cursor: [["/help", "Show available commands"], ["/model", "Choose a model"], ["/plan", "Enter plan mode"],
    ["/ask", "Enter Ask mode"], ["/resume", "Open a previous session"]],
  gemini: [["/help", "Show available commands"], ["/model", "Choose a model"], ["/skills", "Manage skills"],
    ["/stats", "Show session statistics"], ["/compress", "Condense the conversation"]],
};

export function completionAt(text, { start, end }) {
  if (start !== end) return null;
  const before = text.slice(0, start), after = text.slice(start);
  const command = before.match(/(?:^|\s)([$/])([-\p{L}\p{N}_:/]*)$/u);
  if (command && !command[2].startsWith("/") && !after.startsWith("/")
    && (command[0] === before || !command[2].includes("/"))) {
    return { kind: command[1] === "$" ? "skill" : "command", start: start - command[2].length - 1,
      end: start + (after.match(/^[-\p{L}\p{N}_:/]*/u)?.[0].length ?? 0), query: command[2] };
  }
  // Space and opening punctuation can start a reference. An email address
  // or an existing Markdown code span must stay ordinary text.
  const file = before.match(/(?:^|[\s([{])@([^\s@`"'<>\])}]*)$/);
  if (!file) return null;
  // Leave examples inside Markdown fences and inline code alone.
  let fence = "", inline = 0;
  for (const line of before.split("\n")) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = "";
    } else if (marker && !inline) {
      fence = marker[1];
    } else {
      if (!line.trim()) inline = 0;
      for (const run of line.matchAll(/`+/g)) {
        if (!inline) inline = run[0].length;
        else if (inline === run[0].length) inline = 0;
      }
    }
  }
  if (fence || inline) return null;
  const query = file[1], tail = after.match(/^[^\s@`"'<>\])}]*/)?.[0] ?? "";
  return { kind: "file", start: start - query.length - 1, end: start + tail.replace(/[.,;:!?]+$/, "").length, query };
}

export function completionRows(token, files, agent, catalog = []) {
  const family = agentFamily(agent);
  if (token.kind !== "file") {
    const skills = catalog.filter(row => token.kind === "skill" ? row.value.startsWith("$")
      : token.start > 0 ? family === "claude" && row.kind === "Skill" : !row.value.startsWith("@"));
    const builtins = token.kind === "command" && !token.start ? COMMANDS[family] ?? [] : [];
    const candidates = new Map(skills.map(row => [row.value, row]));
    for (const [value, detail] of builtins) {
      if (!candidates.has(value)) candidates.set(value, { name: value.slice(1), detail, value });
    }
    return [...candidates.values()].flatMap(row => {
      const match = score(row.name, token.query);
      return match ? [{ ...row, label: row.value, score: match.score, kind: row.kind ?? "Builtin" }] : [];
    }).sort((a, b) => b.score - a.score).slice(0, 60);
  }
  const paths = rank(files ?? [], token.query, 60).map(({ path, score }) => {
    const slash = path.lastIndexOf("/");
    return { score, row: { label: path.slice(slash + 1), detail: slash >= 0 ? path.slice(0, slash) : "", value: path } };
  });
  const mentions = catalog.filter(row => row.value.startsWith("@")).flatMap(row => {
    const match = score(row.name, token.query);
    return match ? [{ score: match.score, row: { ...row, label: row.value, kind: "Mention" } }] : [];
  });
  return [...paths, ...mentions].sort((a, b) => b.score - a.score).slice(0, 60).map(item => item.row);
}

export function completionText(kind, value, following, rowKind, family) {
  const space = following && /^[\s,.;:!?)]/.test(following) ? "" : " ";
  if (kind !== "file" || rowKind === "Mention") return value + (rowKind === "Builtin" ? "" : space);
  // Use a Markdown code span when a path needs quoting. The agent receives
  // a path reference in the prompt, without reading or attaching the file.
  if (family === "gemini") return "@" + value.replace(/[\\ ]/g, "\\$&") + space;
  const simple = /^[\p{L}\p{N}._/+-]+$/u.test(value);
  const ticks = "`".repeat(1 + Math.max(0, ...(value.match(/`+/g) ?? []).map(run => run.length)));
  const pad = /^ | $|^`|`$/.test(value) ? " " : "";
  const reference = simple ? `@${value}` : `@${ticks}${pad}${value}${pad}${ticks}`;
  return reference + space;
}
