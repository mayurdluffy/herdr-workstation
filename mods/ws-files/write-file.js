import { exec, readTextFile, writeTextFile } from "herdr";

// Writes text only if the file still holds `expected` (null: it must not exist yet).
// Herdr's writeTextFile is this machine's; on another machine it goes through sh in chunks
// (an argument is limited to 128 KiB), into the file itself so its mode stays.
export async function writeFile(path, text, expected, on) {
  if (!on) return writeTextFile(path, text, expected);
  if (await readTextFile(path, { on }) !== expected) throw new Error("stale");
  const sh = async (script, args) => {
    const r = await exec("sh", ["-c", script, "save", ...args], { on });
    if (r.code !== 0) throw new Error(r.stderr.trim() || "Cannot write this file");
  };
  const tmp = `${path}.ws-save-${Date.now()}`;
  try {
    await sh(': > "$1"', [tmp]);
    for (let i = 0; i < text.length;) {
      let end = Math.min(text.length, i + 30000);
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--; // not between a surrogate pair
      await sh('printf "%s" "$2" >> "$1"', [tmp, text.slice(i, end)]);
      i = end;
    }
    await sh('cat "$1" > "$2"', [tmp, path]);
  } finally {
    await exec("rm", ["-f", tmp], { on }).catch(() => {});
  }
}
