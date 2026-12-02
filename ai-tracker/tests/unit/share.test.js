//// testing that the upload payload is being sent correctly to database

import assert from "node:assert/strict";
import test from "node:test";
import { emptyStats, record, recordPromptIO, recordReceived } from "../../utils/stats-lib.js";

let share;
try {
  share = await import("../../utils/share.js");
} catch {
  share = null;
}

test("shared record is aggregate totals with a reason, and no addresses", { skip: !share }, () => {
  const stats = emptyStats();
  record(stats, "chatgpt", 20, true);
  recordReceived(stats, "chatgpt", 50);
  record(stats, null, 80, false);
  recordPromptIO(stats, "chatgpt", 8, 12);
  const body = share.submissionBody(stats, "install-1", { reason: "daily", version: "1.3.0" });
  const text = JSON.stringify(body);
  assert.equal(body.reason, "daily");
  assert.equal(body.version, "1.3.0");
  assert.equal(body.installId, "install-1");
  assert.equal(typeof body.since, "number");
  assert.equal(body.ai.chatgpt.tokensIn, 2);
  assert.equal(body.ai.chatgpt.tokensOut, 3);
  assert.equal(body.ai.chatgpt.totalTokens, 5);
  assert.equal(body.ai.chatgpt.prompts, 1);
  assert.equal(typeof body.ai.chatgpt.environment.wh, "number");
  assert.equal(body.tokensIn, 2);
  assert.equal(body.tokensOut, 3);
  assert.equal(body.totalTokens, 5);
  assert.equal(body.prompts, 1);
  assert.equal(typeof body.environment.co2g, "number");
  assert.equal(typeof body.environment.waterMl, "number");
  assert.equal(body.nonAi, undefined);
  assert.equal(body.bytesIn, undefined);
  assert.equal(body.bytesOut, undefined);
  assert.equal(body.totalBytes, undefined);
  assert.equal(body.ai.chatgpt.bytesIn, undefined);
  assert.equal(body.ai.chatgpt.bytesOut, undefined);
  assert.equal(body.ai.chatgpt.totalBytes, undefined);
  assert.equal(text.includes('"requests"'), false);
  assert.equal(text.includes('"nonAi"'), false);
  assert.equal(text.includes('"totalBytes"'), false);
  assert.equal(text.includes('"bytesIn"'), false);
  assert.equal(text.includes('"bytesOut"'), false);
  assert.equal(text.includes("unrecognized"), false);
  assert.equal(text.includes("http://"), false);
  assert.equal(text.includes("https://"), false);
  const day = Object.values(body.days)[0];
  assert.equal(day.nonAi, undefined);
  assert.equal(day.ai.chatgpt.tokensOut, 3);
  assert.equal(day.totalBytes, undefined);
  assert.equal(day.totalTokens, 5);
});

const canPost = Boolean(share && share.databaseUrl());

test("upload posts the record and does not contact the network when fetch is stubbed", { skip: !canPost }, async () => {
  const previous = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    calls += 1;
    assert.equal(String(url).endsWith("/submissions/install-1.json"), true);
    assert.equal(init.method, "PUT");
    assert.equal(JSON.parse(init.body).reason, "manual");
    return new Response(JSON.stringify({ installId: "install-1" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const result = await share.postSubmission(share.submissionBody(emptyStats(), "install-1", { reason: "manual" }));
    assert.equal(result.installId, "install-1");
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = previous;
  }
});
