#!/usr/bin/env node
// `npx @mayurdluffy/herdr-workstation` installs the Workstation into Herdr desktop, as the curl command does:
// it runs install.sh from the folder this package was unpacked into (install.sh uses its own folder when
// vendor.lock is beside it, so nothing is downloaded but the two tools it fetches itself).
//   herdr-workstation [--no-switch]     install, or update to this version
//   herdr-workstation uninstall         remove what it added
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

if (args[0] === "--version" || args[0] === "-v") {
  console.log(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version);
  process.exit(0);
}
if (args[0] === "--help" || args[0] === "-h") {
  console.log(`herdr-workstation: Herdr desktop as a full agent workstation (needs Herdr desktop, git, curl, python3; macOS or Linux)

Usage:
  npx @mayurdluffy/herdr-workstation [--no-switch]   install or update (--no-switch stays on your current layout)
  npx @mayurdluffy/herdr-workstation uninstall       remove what it added
  npx @mayurdluffy/herdr-workstation --version`);
  process.exit(0);
}

const uninstall = args[0] === "uninstall";
const r = spawnSync("bash", [join(root, uninstall ? "uninstall.sh" : "install.sh"), ...(uninstall ? args.slice(1) : args)], { stdio: "inherit" });
if (r.error) { console.error(`herdr-workstation: could not run bash (${r.error.message})`); process.exit(1); }
process.exit(r.status ?? 1);
