import test from "node:test";
import assert from "node:assert/strict";
import { lineChanges } from "../mods/ws-files/git-changes.js";

test("file markers follow the current line positions after multiple edits", () => {
  assert.deepEqual(lineChanges(
    "keep\nold\nkeep too\nremove\nstay\n",
    "added first\nkeep\nnew\nkeep too\nstay\nadded last\n",
  ), [
    { kind: "added", start: 0, count: 1 },
    { kind: "modified", start: 2, count: 1 },
    { kind: "deleted", start: 4, count: 1 },
    { kind: "added", start: 5, count: 1 },
  ]);
});

test("deleted rows anchor at EOF and new rows are marked from an empty base", () => {
  assert.deepEqual(lineChanges("a\nb\nc\n", "a\n"), [
    { kind: "deleted", start: 1, count: 2 },
  ]);
  assert.deepEqual(lineChanges("a\nb", ""), [
    { kind: "deleted", start: 0, count: 2 },
  ]);
  assert.deepEqual(lineChanges("", "a\n\nb\n"), [
    { kind: "added", start: 0, count: 3 },
  ]);
});

test("line-ending conversion does not mark every line, but a final newline edit does", () => {
  assert.deepEqual(lineChanges("a\nb\n", "a\r\nb\r\n"), []);
  assert.deepEqual(lineChanges("a\nb\n", "a\nb"), [
    { kind: "modified", start: 1, count: 1 },
  ]);
});
