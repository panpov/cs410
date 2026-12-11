// Pins the current campus aggregate. The placeholder word must not survive the sum.

import assert from "node:assert/strict";
import test from "node:test";
import { rebuildAggregateNow } from "../../functions/aggregate.js";

const WORD = "abcd";

function bot(prompts, tokensIn, tokensOut) {
  return {
    prompts,
    tokensIn,
    tokensOut,
    totalTokens: tokensIn + tokensOut,
    environment: { wh: prompts, waterMl: 0, co2g: 0 },
  };
}

function period(name, prompts, tokensIn, tokensOut) {
  return { ai: { [name]: bot(prompts, tokensIn, tokensOut) } };
}

function fakeDb(records) {
  const written = [];
  return {
    written,
    ref(path) {
      return {
        once: async () => ({ val: () => records }),
        set: async (value) => {
          written.push({ path, value });
        },
      };
    },
  };
}

test("campus aggregate sums stored totals and drops message text", async () => {
  const db = fakeDb({
    "11111111-1111-4111-8111-111111111111": {
      since: 2_000,
      note: WORD,
      ai: { chatgpt: bot(2, 4, 8) },
      days: { "2026-12-02": period("chatgpt", 2, 4, 8) },
      hours: { "2026-12-02T01": period("chatgpt", 2, 4, 8) },
    },
    "22222222-2222-4222-8222-222222222222": {
      since: 500,
      ai: { claude: bot(1, 4, 0) },
      days: { "2026-12-02": period("claude", 1, 4, 0) },
      hours: { "2026-12-02T01": period("claude", 1, 4, 0) },
    },
    "": { since: 1, ai: { gemini: bot(9, 9, 9) } },
    skipped: null,
  });
  const agg = await rebuildAggregateNow(db);
  assert.deepEqual(db.written, [{ path: "/public/campusAggregate", value: agg }]);
  assert.equal(agg.participantCount, 2);
  assert.equal(agg.since, 500);
  assert.equal(agg.prompts, 3);
  assert.equal(agg.tokensIn, 8);
  assert.equal(agg.tokensOut, 8);
  assert.equal(agg.totalTokens, 16);
  assert.equal(agg.ai.chatgpt.prompts, 2);
  assert.equal(agg.ai.claude.prompts, 1);
  assert.equal(agg.ai.gemini.prompts, 0);
  assert.equal(agg.days["2026-12-02"].prompts, 3);
  assert.equal(agg.hours["2026-12-02T01"].tokensIn, 8);
  assert.equal(JSON.stringify(agg).includes(WORD), false);
  assert.equal(typeof agg.updatedAt, "number");
});

test("campus aggregate keeps the newest 30 day keys and 48 hour keys", async () => {
  const days = {};
  for (let i = 1; i <= 31; i += 1) {
    days["2026-01-" + String(i).padStart(2, "0")] = period("gemini", 1, 4, 0);
  }
  const hours = {};
  for (let i = 0; i < 49; i += 1) {
    hours["2026-03-" + String(i).padStart(2, "0") + "T00"] = period("gemini", 1, 4, 0);
  }
  const agg = await rebuildAggregateNow(fakeDb({
    "11111111-1111-4111-8111-111111111111": { since: 1, ai: {}, days, hours },
  }));
  const dayKeys = Object.keys(agg.days).sort();
  const hourKeys = Object.keys(agg.hours).sort();
  assert.equal(dayKeys[0], "2026-01-02");
  assert.equal(dayKeys.length, 30);
  assert.equal(hourKeys[0], "2026-03-01T00");
  assert.equal(hourKeys.length, 48);
});
