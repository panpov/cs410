import assert from "node:assert/strict";
import test from "node:test";
import { createPromptSync } from "../../utils/meter-account.js";

test("the page hook and webRequest count one send once, in either order", () => {
  const sync = createPromptSync();
  let cancelled = 0;
  sync.onMeter(4, "gemini");
  assert.equal(sync.onRequest(4, "gemini", "a", () => { cancelled += 1; }), false);

  const other = createPromptSync();
  let cleared = 0;
  assert.equal(other.onRequest(4, "chatgpt", "b", () => { cleared += 1; }), true);
  other.onMeter(4, "chatgpt");
  assert.equal(cleared, 1);
  other.drop("b");
  assert.equal(cleared, 1);
});
