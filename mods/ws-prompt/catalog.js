export function agentFamily(agent) {
  const names = [agent?.app, agent?.program?.key].map(name => name?.toLowerCase());
  if (names.includes("claude-code") || names.includes("claude")) return "claude";
  if (names.includes("cursor-agent") || names.includes("cursor")) return "cursor";
  if (names.includes("gemini-cli") || names.includes("gemini")) return "gemini";
  return ["codex", "opencode", "pi"].find(name => names.includes(name)) ?? null;
}

// This runs on the chat's machine so HOME, the working tree, and agent configuration
// match the recipient. It indexes metadata only. It never loads skill code or opens a chat.
export const CATALOG_RUNNER = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {execFileSync, spawn} = require("node:child_process");
const {createInterface} = require("node:readline");
const [family] = process.argv.slice(1);
const cwd = process.cwd(), home = os.homedir();
const valid = /^[-\p{L}\p{N}_]+(?:[:/][-\p{L}\p{N}_]+)*$/u;
const entries = new Map();
const errors = [];
const add = (name, detail, kind, prefix, namespace = "") => {
  if (typeof name !== "string" || !valid.test(name) || name.length > 180) return;
  const qualified = namespace && !name.startsWith(namespace) ? namespace + name : name;
  const value = prefix + qualified;
  if (!entries.has(value) && entries.size < 2500) entries.set(value, {name: qualified, detail: String(detail || "").replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").slice(0, 180), kind, value});
};
const run = (program, args) => execFileSync(program, args, {encoding:"utf8", stdio:["ignore","pipe","ignore"], timeout:3000, maxBuffer:2 << 20});
const json = file => {
  try {
    const info = fs.statSync(file);
    if (info.isFile() && info.size <= 1 << 20) {
      let text = fs.readFileSync(file, "utf8");
      if (file.endsWith(".jsonc")) {
        const strings = /"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g;
        text = text.replace(strings, token => token[0] === '"' ? token : " ")
          .replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, token => token === "," ? "" : token);
      }
      return JSON.parse(text) ?? {};
    }
  } catch {}
  return {};
};
function metadata(file) {
  let fd;
  try {
    if (!fs.statSync(file).isFile()) return null;
    fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(8192);
    const text = buf.toString("utf8", 0, fs.readSync(fd, buf, 0, buf.length, 0));
    const header = text.replace(/^\uFEFF/, "").match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/)?.[1] ?? "";
    const field = key => {
      const value = header.match(new RegExp("^" + key + ":[ \\t]*([^\\r\\n]*)", "m"))?.[1].trim() ?? "";
      const plain = value.replace(/\s+#.*$/, "").trim();
      return /^['"]/.test(plain) && plain[0] === plain.at(-1) ? plain.slice(1,-1) : plain;
    };
    return { name:field("name"), detail:field("description"), hidden:field("user-invocable").toLowerCase() === "false" };
  } catch { return null; } finally { if (fd !== undefined) fs.closeSync(fd); }
}
function scan(root, visit, depth = 6, active = new Set(), skip = null) {
  if (depth < 0 || entries.size >= 2500) return;
  let real, names;
  try {
    real = fs.realpathSync(root);
    if (active.has(real)) return;
    names = fs.readdirSync(root).sort();
  } catch { return; }
  active.add(real);
  try {
    if (visit(root, names) === false) return;
    for (const name of names) {
      if (name.startsWith(".") || name === "node_modules" || (root === skip && name.toLowerCase() === "synced")) continue;
      const candidate = path.join(root, name);
      try { if (fs.statSync(candidate).isDirectory()) scan(candidate, visit, depth - 1, active, skip); } catch {}
    }
  } finally { active.delete(real); }
}
function skillRoot(root, prefix, namespace = "", {allowLoose = false, hidden = () => false, skipSynced = false, depth = 6, defaultName} = {}) {
  scan(root, (dir, names) => {
    if (names.includes("SKILL.md")) {
      const meta = metadata(path.join(dir, "SKILL.md"));
      const fallback = defaultName ?? path.basename(dir);
      const name = family !== "opencode" && valid.test(meta?.name ?? "") ? meta.name : fallback;
      if (meta && !meta.hidden && !hidden(name, fallback)) add(name, meta.detail, "Skill", prefix, namespace);
      return false;
    }
    if (allowLoose && dir === root) for (const file of names) {
      if (!file.endsWith(".md") || file.startsWith(".")) continue;
      const meta = metadata(path.join(dir, file));
      if (meta && !meta.hidden) add((family !== "opencode" && meta.name) || file.slice(0,-3), meta.detail, "Skill", prefix, namespace);
    }
  }, depth, new Set(), skipSynced ? root : null);
}
function commandRoot(root, extension, separator, namespace = "", hidden = () => false) {
  scan(root, (dir, names) => {
    for (const file of names) {
      if (!file.endsWith(extension) || file.startsWith(".")) continue;
      const full = path.join(dir, file), meta = metadata(full);
      const name = path.relative(root, full).slice(0, -extension.length).split(path.sep).join(separator);
      if (meta && !meta.hidden && !hidden(name)) add(name, meta.detail, "Command", "/", namespace);
    }
  });
}
function codexSkills() {
  return new Promise(resolve => {
    const child = spawn("codex", ["app-server", "--listen", "stdio://"], {stdio:["pipe","pipe","ignore"], windowsHide:true});
    const lines = createInterface({input:child.stdout});
    let finished = false;
    const finish = result => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child.kill();
      lines.close();
      resolve(result);
    };
    const timer = setTimeout(() => finish(null), 4200);
    child.once("error", () => finish(null));
    child.once("close", () => finish(null));
    child.stdin.on("error", () => finish(null));
    lines.on("line", line => {
      try {
        const msg = JSON.parse(line);
        if (msg.id === 1) finish(msg.result?.data?.flatMap(entry => entry.skills ?? []) ?? null);
      } catch {}
    });
    for (const req of [
      {id:0,method:"initialize",params:{clientInfo:{name:"herdr-workstation",version:"1"}}},
      {method:"initialized"},
      {id:1,method:"skills/list",params:{cwds:[cwd]}},
    ]) child.stdin.write(JSON.stringify(req) + "\n");
  });
}
async function main() {
  let top;
  try { top = path.resolve(run("git", ["rev-parse", "--show-toplevel"]).trim()); } catch { top = cwd; }
  const project = [cwd];
  while ((family === "opencode" || project.at(-1) !== top) && path.dirname(project.at(-1)) !== project.at(-1)) project.push(path.dirname(project.at(-1)));
  const roots = (projectPath, userPath) => [...project.map(dir => path.join(dir, projectPath)), path.join(home, userPath ?? projectPath)];
  if (family === "codex") {
    const native = await codexSkills();
    if (native) for (const skill of native) {
      if (skill.enabled === false) continue;
      add(skill.name, skill.description, "Skill", "$");
    }
    else errors.push("Codex’s catalog is unavailable.");
  } else if (family === "claude") {
    const user = process.env.CLAUDE_CONFIG_DIR || path.join(home, ".claude");
    const managed = process.platform === "darwin" ? "/Library/Application Support/ClaudeCode"
      : process.platform === "win32" ? path.join(process.env.ProgramFiles || "C:/Program Files", "ClaudeCode") : "/etc/claude-code";
    const scopes = [path.join(managed,".claude"), user, ...[...project].reverse().map(dir => path.join(dir, ".claude"))];
    const settingsFiles = [path.join(user,"settings.json"), ...[...project].reverse().flatMap(dir =>
      ["settings.json","settings.local.json"].map(file => path.join(dir,".claude",file))), path.join(managed,"managed-settings.json")];
    const overrides = Object.assign(Object.create(null), ...settingsFiles.map(file => json(file)?.skillOverrides));
    const hidden = (name, alias) => overrides[name] === "off" || overrides[alias] === "off";
    for (const root of scopes) skillRoot(path.join(root,"skills"), "/", "", {hidden, skipSynced:true});
    for (const root of scopes) commandRoot(path.join(root,"commands"), ".md", ":", "", hidden);
    if (![json(path.join(user,"settings.json")), json(path.join(managed,"managed-settings.json"))].some(config => config.syncClaudeAiSkills === false)) {
      skillRoot(path.join(user,"skills","synced"), "/", "anthropic-skills:", {hidden:name => hidden("anthropic-skills:" + name,name)});
    }
    try {
      for (const plugin of JSON.parse(run("claude", ["plugin","list","--json"]))) {
        const name = plugin.id?.split("@")[0];
        if (!(plugin.projectEnabled ?? plugin.enabled) || !valid.test(name ?? "") || typeof plugin.installPath !== "string" || !path.isAbsolute(plugin.installPath)) continue;
        skillRoot(plugin.installPath, "/", name + ":", {depth:0, defaultName:name});
        skillRoot(path.join(plugin.installPath,"skills"), "/", name + ":");
        commandRoot(path.join(plugin.installPath,"commands"), ".md", ":", name + ":");
      }
    } catch {}
  } else if (family === "pi") {
    const user = process.env.PI_CODING_AGENT_DIR || path.join(home,".pi","agent");
    const config = {...json(path.join(user,"settings.json")), ...json(path.join(top,".pi","settings.json"))};
    if (config.enableSkillCommands !== false) {
      for (const root of [...roots(".pi/skills", ".pi/agent/skills").slice(0,-1), ...roots(".agents/skills"), path.join(user,"skills")]) skillRoot(root,"/skill:", "", {allowLoose:true});
    }
    for (const root of [...roots(".pi/prompts", ".pi/agent/prompts").slice(0,-1), path.join(user,"prompts")]) commandRoot(root,".md",":");
  } else if (family === "opencode") {
    const config = path.join(process.env.XDG_CONFIG_HOME || path.join(home,".config"),"opencode");
    for (const root of [...roots(".opencode/skills").slice(0,-1), path.join(config,"skills"), ...roots(".agents/skills"), ...roots(".claude/skills")]) skillRoot(root,"@", "", {allowLoose:true});
    for (const dir of [...project.map(dir => path.join(dir,".opencode")),config]) {
      commandRoot(path.join(dir,"commands"),".md","/");
      commandRoot(path.join(dir,"command"),".md","/");
    }
    for (const file of [...project.flatMap(dir => [path.join(dir,"opencode.json"),path.join(dir,".opencode","opencode.json")]),path.join(config,"opencode.json")]) {
      for (const configFile of [file, file + "c"]) {
        const settings = json(configFile);
        if (Array.isArray(settings.skills)) for (const source of settings.skills) {
          if (typeof source !== "string" || !source || /^https?:/i.test(source)) continue;
          const dir = source.startsWith("~/") ? path.join(home, source.slice(2)) : path.resolve(cwd, source);
          skillRoot(dir, "@", "", {allowLoose:true});
        }
        for (const [name, meta] of Object.entries(settings.command ?? {})) add(name, meta?.description, "Command", "/");
      }
    }
  } else if (family === "gemini" || family === "cursor") {
    const folder = "." + family;
    const disabledSkills = base => {
      const config = json(path.join(base,folder,"settings.json"))?.skills?.disabled;
      return Array.isArray(config) ? config : [];
    };
    const disabled = family === "gemini" ? [
      ...disabledSkills(home), ...disabledSkills(top),
    ] : [];
    for (const root of [...roots(folder + "/skills"), ...roots(".agents/skills")]) skillRoot(root,"/", "", {hidden:name => disabled.includes(name)});
    for (const root of roots(folder + "/commands")) commandRoot(root, family === "gemini" ? ".toml" : ".md", ":");
  }
  process.stdout.write(JSON.stringify({entries:[...entries.values()], errors}));
}
main().catch(() => { process.exitCode = 1; });
`;
