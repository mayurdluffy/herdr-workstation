// A file's icon as VS Code's default theme (Seti) draws it: picked by the whole name, then by the
// extensions longest first ("d.ts" before "ts"), in the icon's color for a dark or light theme.
// The table is lib/seti-icons.js (scripts/vscode-icons.mjs); the SVGs live in mods/ws-files/seti/.
import { svg } from "gpui-kit";
import { settings } from "herdr";
import SETI from "./seti-icons.js";

export function fileIcon(fileName, size = 18) {
  const lower = fileName.toLowerCase();
  let name = SETI.fileNames[lower];
  for (let at = lower.indexOf("."); !name && at >= 0; at = lower.indexOf(".", at + 1)) name = SETI.fileExtensions[lower.slice(at + 1)];
  const [icon, dark, light] = SETI.defs[name ?? SETI.file];
  return svg(`mods/ws-files/seti/${icon}.svg`).size(size).flex_none().text_color(settings().dark === false ? light : dark);
}
