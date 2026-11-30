// Builds VS Code's default file icons (its Seti theme): one-color SVGs in mods/ws-files/seti/ and
// their table in lib/seti-icons.js (lib/file-icon.js picks from it; scripts/sync-lib.sh copies both).
//   curl -fsSLO https://raw.githubusercontent.com/microsoft/vscode/main/extensions/theme-seti/icons/vs-seti-icon-theme.json
//   git clone --depth 1 https://github.com/jesseweed/seti-ui <seti>
//   node scripts/vscode-icons.mjs vs-seti-icon-theme.json <seti>
// VS Code draws these from a font built from seti-ui's SVGs; a definition `_name` or `_name_2` is
// seti-ui's icons/name.svg in that definition's color. Both inputs are read as data, never run.
import { existsSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const [themeFile, seti] = process.argv.slice(2);
if (!themeFile || !seti || !existsSync(join(seti, "icons/default.svg"))) {
  console.error("usage: node scripts/vscode-icons.mjs <vs-seti-icon-theme.json> <seti-ui checkout>");
  process.exit(2);
}
const theme = JSON.parse(readFileSync(themeFile, "utf8"));

// VS Code finds most languages by their language id, not an extension: the common ones.
const LANGUAGE_EXTENSIONS = {
  typescript: ["ts", "mts", "cts"], typescriptreact: ["tsx"], javascript: ["js", "mjs", "cjs"], javascriptreact: ["jsx"],
  python: ["py", "pyi", "pyw"], java: ["java"], go: ["go"], rust: ["rs"], ruby: ["rb"], php: ["php"], c: ["c", "h"],
  cpp: ["cpp", "cc", "cxx", "hpp", "hh", "hxx"], csharp: ["cs"], swift: ["swift"], kotlin: ["kt", "kts"],
  scala: ["scala"], lua: ["lua"], perl: ["pl", "pm"], r: ["r"], dart: ["dart"], shellscript: ["sh", "bash", "zsh"],
  powershell: ["ps1", "psm1"], html: ["html", "htm"], css: ["css"], scss: ["scss"], less: ["less"],
  json: ["json"], jsonc: ["jsonc"], json5: ["json5"], yaml: ["yaml", "yml"], toml: ["toml"], xml: ["xml"],
  markdown: ["md", "markdown"], sql: ["sql"], dockerfile: ["dockerfile"], makefile: ["mk"], ini: ["ini"],
  properties: ["properties"], diff: ["diff", "patch"], vue: ["vue"], svelte: ["svelte"], elixir: ["ex", "exs"],
  erlang: ["erl"], haskell: ["hs"], clojure: ["clj", "cljs"], fsharp: ["fs", "fsx"], groovy: ["groovy"],
  zig: ["zig"], julia: ["jl"], ocaml: ["ml"], graphql: ["graphql", "gql"], terraform: ["tf"], nix: ["nix"],
  plaintext: ["txt"], bat: ["bat", "cmd"], coffeescript: ["coffee"], "objective-cpp": ["mm"],
  handlebars: ["hbs", "handlebars"], jade: ["pug", "jade"], razor: ["cshtml"], "objective-c": ["m"],
  "cuda-cpp": ["cu", "cuh"], tex: ["sty", "cls"], latex: ["tex", "latex"], sass: ["sass"], stylus: ["styl"],
  postcss: ["pcss", "postcss"], erb: ["erb"], haml: ["haml"], jinja: ["j2", "jinja"], mustache: ["mustache"],
  nunjucks: ["njk", "nunjucks"], rescript: ["res", "resi"], vala: ["vala"], jsonl: ["jsonl"], elm: ["elm"],
  bicep: ["bicep"], argdown: ["ad", "argdown"], godot: ["gd"], gradle: ["gradle"], "django-html": ["djhtml"],
  blade: ["blade.php"], dotenv: ["env"], prompt: ["prompt.md"], instructions: ["instructions.md"], chatagent: ["agent.md"],
};
// ... and some by their whole name.
const LANGUAGE_FILENAMES = {
  ignore: [".gitignore", ".dockerignore", ".eslintignore", ".prettierignore", ".npmignore", ".vscodeignore"],
  dockerfile: ["dockerfile", "containerfile"], dockercompose: ["docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml"],
  makefile: ["makefile", "gnumakefile"], dotenv: [".env"], "git-commit": ["commit_editmsg", "merge_msg"], skill: ["skill.md"],
  shellscript: [".bashrc", ".zshrc", ".profile", ".bash_profile", ".zprofile"], ruby: ["gemfile", "rakefile"],
};

const defs = {}; // definition -> [svg name, dark color, light color]
const svgs = new Set();
const def = (name) => {
  if (!name || defs[name]) return name;
  const icon = name.slice(1).replace(/_\d+$/, "");
  if (!/^[\w.-]+$/.test(icon) || !existsSync(join(seti, "icons", `${icon}.svg`))) throw new Error(`no seti icon for ${name}`);
  svgs.add(icon);
  defs[name] = [icon, theme.iconDefinitions[name].fontColor, theme.iconDefinitions[`${name}_light`]?.fontColor ?? theme.iconDefinitions[name].fontColor];
  return name;
};
const out = { file: def(theme.file), fileNames: {}, fileExtensions: {}, defs };
for (const [n, d] of Object.entries(theme.fileNames)) out.fileNames[n.toLowerCase()] = def(d);
for (const [e, d] of Object.entries(theme.fileExtensions)) out.fileExtensions[e.toLowerCase()] = def(d);
for (const [id, d] of Object.entries(theme.languageIds)) {
  for (const e of LANGUAGE_EXTENSIONS[id] ?? []) out.fileExtensions[e] ??= def(d);
  for (const n of LANGUAGE_FILENAMES[id] ?? []) out.fileNames[n] ??= def(d);
}

// One color, drawn in the row's color: the fills come out.
const dest = join(dirname(fileURLToPath(import.meta.url)), "../mods/ws-files/seti");
rmSync(dest, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });
for (const icon of svgs) {
  const text = readFileSync(join(seti, "icons", `${icon}.svg`), "utf8").replace(/\s(fill|style)="[^"]*"/g, "");
  writeFileSync(join(dest, `${icon}.svg`), text);
}
copyFileSync(join(seti, "LICENSE.md"), join(dest, "LICENSE.md"));
writeFileSync(join(dest, "../../../lib/seti-icons.js"), "// Generated by scripts/vscode-icons.mjs: VS Code's Seti file icons\n"
  + "// (seti-ui, MIT, see mods/ws-files/seti/LICENSE.md). Drawn from mods/ws-files/seti/.\n"
  + `export default ${JSON.stringify(out)};\n`);
console.log(`${svgs.size} icons, ${Object.keys(out.fileNames).length} file names, ${Object.keys(out.fileExtensions).length} extensions`);
