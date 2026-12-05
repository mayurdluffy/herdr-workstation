// The npm package: `npx @mayurdluffy/herdr-workstation` runs install.sh from the unpacked tarball, so the tarball must
// hold everything install.sh reads (and none of the generated or dev files), and the bin must start it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const packed = () => {
  const out = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  return { files: new Set(out[0].files.map((f) => f.path)), size: out[0].size, unpacked: out[0].unpackedSize };
};

test("the package is public, scoped and starts the installer through a bin", () => {
  assert.equal(pkg.name, "@mayurdluffy/herdr-workstation");
  assert.notEqual(pkg.private, true, "private would make npm refuse to publish");
  assert.equal(pkg.publishConfig?.access, "public");
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(pkg.bin["herdr-workstation"], "bin/herdr-workstation.js");
  assert.ok(statSync(join(root, pkg.bin["herdr-workstation"])).mode & 0o111, "the bin is executable");
  assert.equal(pkg.license, "Apache-2.0");
  assert.match(readFileSync(join(root, "LICENSE"), "utf8"), /Apache License/);
});

test("the bin reports its version and how to use it", () => {
  const run = (...a) => execFileSync("node", [join(root, "bin", "herdr-workstation.js"), ...a], { encoding: "utf8" });
  assert.equal(run("--version").trim(), pkg.version);
  const help = run("--help");
  assert.match(help, /--no-switch/);
  assert.match(help, /uninstall/);
});

test("the tarball holds everything install.sh and uninstall.sh read from their folder", () => {
  const { files } = packed();
  // Every fixed path install.sh names under $SRC...
  const install = readFileSync(join(root, "install.sh"), "utf8");
  const named = [...install.matchAll(/\$SRC\/((?:scripts|layouts)\/[A-Za-z0-9._-]+|keys\.json|vendor\.lock|uninstall\.sh)/g)].map((m) => m[1]);
  assert.ok(named.includes("scripts/merge-keys.py") && named.includes("vendor.lock"), "the pattern finds the references");
  for (const p of new Set(named)) if (!p.includes("$")) assert.ok(files.has(p), `${p} is read by install.sh but not packed`);
  // ...and the ones it builds: a theme, each layout file, and every mod (with the lib files synced into it).
  for (const p of ["install.sh", "uninstall.sh", "vendor.lock", "keys.json", "layouts/workstation.json", "layouts/workstation.svg", "themes/workstation-terracotta.json",
    "scripts/sync-lib.sh", "scripts/merge-keys.py", "scripts/forks.sh", "upstream/VERSION", "LICENSE", "README.md", "bin/herdr-workstation.js"]) assert.ok(files.has(p), `${p} is not packed`);
  const mods = readdirSync(join(root, "mods")).filter((m) => statSync(join(root, "mods", m)).isDirectory());
  assert.ok(mods.length >= 20);
  for (const m of mods) for (const f of ["main.js", "mod.json"]) assert.ok(files.has(`mods/${m}/${f}`), `mods/${m}/${f} is not packed`);
  for (const f of readdirSync(join(root, "mods", "ws-board")).filter((x) => x.endsWith(".js"))) assert.ok(files.has(`mods/ws-board/${f}`));
});

test("the tarball leaves out generated files, tests and tooling, and stays small", () => {
  const { files, size, unpacked } = packed();
  const bad = [...files].filter((p) => /gpui-kit\.d\.ts$|jsconfig\.json$|\.DS_Store$|^test\/|^\.git|^\.impeccable|^scripts\/(check\.sh|vscode-icons\.mjs)$|\.test\.js$/.test(p));
  assert.deepEqual(bad, [], "these should not be published");
  assert.ok(size < 1024 * 1024, `packed ${Math.round(size / 1024)} KB: the generated type files are back in?`);
  assert.ok(unpacked < 4 * 1024 * 1024);
  assert.ok(existsSync(join(root, "mods", "ws-board", "main.js")));
});
