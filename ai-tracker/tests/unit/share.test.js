//// testing that the upload payload is being sent correctly to database

import assert from "node:assert/strict";
import test from "node:test";
import { emptyStats, record, recordReceived } from "../../utils/stats-lib.js";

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
  const body = share.submissionBody(stats, "install-1", { reason: "daily", version: "1.3.0" });
  const text = JSON.stringify(body);
  assert.equal(body.reason, "daily");
  assert.equal(body.version, "1.3.0");
  assert.equal(body.installId, "install-1");
  assert.equal(body.stats.ai.chatgpt.bytes, 20);
  assert.equal(body.stats.ai.chatgpt.bytesIn, 50);
  assert.equal(body.stats.nonAi.bytesIn, 0);
  assert.equal(text.includes("http://"), false);
  assert.equal(text.includes("https://"), false);
});

const canPost = Boolean(share && share.databaseUrl());

test("upload posts the record and does not contact the network when fetch is stubbed", { skip: !canPost }, async () => {
  const previous = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    calls += 1;
    assert.equal(String(url).endsWith("/submissions.json"), true);
    assert.equal(init.method, "POST");
    assert.equal(JSON.parse(init.body).reason, "manual");
    return new Response(JSON.stringify({ name: "-test" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const result = await share.postSubmission(share.submissionBody(emptyStats(), "install-1", { reason: "manual" }));
    assert.equal(result.name, "-test");
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = previous;
  }
});
