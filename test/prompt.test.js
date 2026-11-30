import test from "node:test";
import assert from "node:assert/strict";
import { promptArgs, promptTarget } from "../mods/ws-prompt/prompt.js";

test("the composer targets the displayed chat in the current space and tab", () => {
  const focus = { space: "one", tab: "chat", terminal: "t1" };
  const first = { space: "one", tab: "chat", address: "t1" };
  const second = { ...first, address: "remote/t2" };
  const elsewhere = { ...first, space: "two", address: "t3" };
  assert.equal(promptTarget({ ...focus, shown: second.address }, [first, second, elsewhere]), second);
  assert.equal(promptTarget({ ...focus, terminal: null }, [first, second, elsewhere]), null);
  assert.equal(promptTarget({ ...focus, terminal: null }, [first, elsewhere]), first);
  assert.equal(promptTarget(focus, [elsewhere]), null);
});

test("the composer passes literal Markdown as one argument and requires an idle chat", () => {
  const text = "--heading\n\n- Café\n\t- `$(date)`\n";
  assert.deepEqual(promptArgs("remote/t2", text).args, ["send", "--if", "idle", "--", "remote/t2", text]);
  assert.ok(promptArgs("t1", " \n").error);
  assert.ok(promptArgs("t1", "text\u001b[201~").error);
  assert.ok(promptArgs("t1", "字".repeat(40000)).error);
  assert.ok(promptArgs("t1", "line\r\nline").args);
});
