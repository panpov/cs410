// Pins current outputs that the other suites do not already lock down.
// Placeholder text is "abcd" (4 bytes, 1 token at 4 bytes per token).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { MIN_SUBMIT_INTERVAL_MS } from "../../functions/cooldown.js";
import { applyMeterUpdate, createPromptSync } from "../../utils/meter-account.js";
import { extractPromptInput, extractReply } from "../../utils/reply-text.js";
import { DAY_MS, SHARE_MIN_INTERVAL_MS, postSubmission, submissionBody } from "../../utils/share.js";
import { bytesToTokens, emptyStats, ensureShape } from "../../utils/stats-lib.js";
import { textFromWire } from "../../utils/wire-text.js";

const WORD = "abcd";
const UUID = "11111111-1111-4111-8111-111111111111";

function chatgptPrompt(text) {
  return JSON.stringify({
    action: "next",
    messages: [{ author: { role: "user" }, content: { content_type: "text", parts: [text] } }],
  });
}

test("a 4 byte placeholder has the same counts on every parser", async () => {
  assert.equal(Buffer.byteLength(WORD), 4);
  assert.equal(bytesToTokens(4), 1);

  const chatgpt = extractPromptInput(chatgptPrompt(WORD));
  assert.equal(chatgpt.recognized, true);
  assert.equal(chatgpt.bytes, 4);
  const chatgptReply = extractReply('data: {"message":{"content":{"parts":["abcd"]}}}');
  assert.equal(chatgptReply.text, WORD);
  assert.equal(Buffer.byteLength(chatgptReply.text), 4);

  const claude = extractPromptInput(JSON.stringify({ prompt: WORD }));
  assert.equal(claude.recognized, true);
  assert.equal(claude.bytes, 4);
  const claudeReply = extractReply([
    'data: {"choices":[{"delta":{"content":"ab"}}]}',
    'data: {"choices":[{"delta":{"content":"cd"}}]}',
  ].join("\n"));
  assert.equal(claudeReply.text, WORD);

  const gzip = gzipSync(Buffer.from(JSON.stringify({ prompt: WORD })));
  const inflated = extractPromptInput(await textFromWire(gzip));
  assert.equal(inflated.bytes, 4);

  const inner = JSON.stringify([[WORD], null, null]);
  const gemini = extractPromptInput(new URLSearchParams({
    "f.req": JSON.stringify([null, inner]),
  }).toString());
  assert.equal(gemini.recognized, true);
  assert.equal(gemini.bytes, 4);
});

test("meter accounting stores byte totals and canary counts, not the text", () => {
  const stats = emptyStats();
  assert.equal(applyMeterUpdate(stats, "chatgpt", {
    promptInTextBytes: 4,
    promptOutTextBytes: 4,
  }), true);
  assert.equal(stats.ai.chatgpt.prompts, 1);
  assert.equal(stats.ai.chatgpt.promptInBytes, 4);
  assert.equal(stats.ai.chatgpt.promptOutBytes, 4);

  assert.equal(applyMeterUpdate(stats, "chatgpt", {
    receivedBody: 100,
    hasContentLength: true,
  }), false);
  assert.equal(stats.ai.chatgpt.bytesIn, 0);

  assert.equal(applyMeterUpdate(stats, "gemini", { promptInTextBytes: 9_000_000 }), true);
  assert.equal(stats.ai.gemini.promptInBytes, 8_000_000);

  assert.equal(applyMeterUpdate(stats, "claude", { unrecognizedReply: 1, unparsedPrompt: 1 }), true);
  assert.equal(applyMeterUpdate(stats, "claude", { unrecognizedReply: -1 }), true);
  assert.equal(stats.ai.claude.unrecognizedReplies, 0);
  assert.equal(stats.ai.claude.unparsedPrompts, 1);

  const body = submissionBody(stats, UUID, { reason: "manual", version: "1.3.0" });
  assert.equal(body.ai.chatgpt.tokensIn, 1);
  assert.equal(body.ai.chatgpt.tokensOut, 1);
  assert.equal(body.ai.chatgpt.prompts, 1);
  assert.equal(JSON.stringify(body).includes(WORD), false);
  assert.equal(JSON.stringify(body).includes("unrecognized"), false);
  assert.equal(JSON.stringify(body).includes("unparsed"), false);
});

test("a partial saved record gains the current stats fields without resetting counts", () => {
  const saved = { ai: { chatgpt: { prompts: 3, promptInBytes: 4 } }, since: 1_700_000_000_000 };
  const shaped = ensureShape(saved);
  assert.equal(shaped, saved);
  assert.equal(shaped.since, 1_700_000_000_000);
  assert.equal(shaped.ai.chatgpt.prompts, 3);
  assert.equal(shaped.ai.chatgpt.promptInBytes, 4);
  assert.equal(shaped.ai.chatgpt.promptOutBytes, 0);
  assert.equal(shaped.ai.chatgpt.unrecognizedReplies, 0);
  assert.equal(shaped.ai.chatgpt.unparsedPrompts, 0);
  assert.equal(shaped.ai.claude.prompts, 0);
  assert.equal(shaped.ai.gemini.prompts, 0);
  assert.deepEqual(shaped.nonAi, { bytes: 0, bytesIn: 0, requests: 0 });
  assert.deepEqual(shaped.days, {});
  assert.deepEqual(shaped.hours, {});
});

test("share HTTP statuses keep their current mapping", async () => {
  const body = submissionBody(emptyStats(), UUID);
  const previous = globalThis.fetch;

  globalThis.fetch = async () => new Response(JSON.stringify({ error: "conflict" }), { status: 409 });
  await assert.rejects(postSubmission(body), /conflict/);

  globalThis.fetch = async () => new Response(JSON.stringify({ error: "rate_limited" }), {
    status: 429,
    headers: { "retry-after": "12" },
  });
  assert.deepEqual(await postSubmission(body), { ok: false, reason: "rate_limited", retryAfterSec: 12 });

  globalThis.fetch = async () => new Response(JSON.stringify({ error: "forbidden" }), { status: 403 });
  await assert.rejects(postSubmission(body), /forbidden/);

  globalThis.fetch = previous;
});

test("the page hook and webRequest stay paired for 5 seconds and 40 pending sends", () => {
  const realNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  try {
    const inside = createPromptSync();
    inside.onMeter(1, "claude");
    now += 4999;
    assert.equal(inside.onRequest(1, "claude", "inside", () => {}), false);

    const expired = createPromptSync();
    now = 1_000_000;
    expired.onMeter(1, "claude");
    now += 5000;
    assert.equal(expired.onRequest(1, "claude", "expired", () => {}), true);

    const overflow = createPromptSync();
    now = 1_000_000;
    for (let tab = 0; tab < 41; tab += 1) overflow.onMeter(tab, "chatgpt");
    assert.equal(overflow.onRequest(0, "chatgpt", "old", () => {}), true);
    assert.equal(overflow.onRequest(1, "chatgpt", "kept", () => {}), false);
  } finally {
    Date.now = realNow;
  }
});

test("client and server cooldowns match, and a daily retry waits a full day", () => {
  assert.equal(SHARE_MIN_INTERVAL_MS, 5 * 60 * 1000);
  assert.equal(SHARE_MIN_INTERVAL_MS, MIN_SUBMIT_INTERVAL_MS);
  assert.equal(DAY_MS, 24 * 60 * 60 * 1000);

  const due = (autoShare, lastShareAt, now) => {
    if (!autoShare) return false;
    return !lastShareAt || now - lastShareAt >= DAY_MS;
  };
  assert.equal(due(false, null, 0), false);
  assert.equal(due(true, null, 0), true);
  assert.equal(due(true, 1_000, 1_000 + DAY_MS - 1), false);
  assert.equal(due(true, 1_000, 1_000 + DAY_MS), true);

  const background = readFileSync(new URL("../../entrypoints/background.js", import.meta.url), "utf8");
  assert.match(background, /if \(!stored\.autoShare\) return;/);
  assert.match(background, /if \(!stored\.lastShareAt \|\| Date\.now\(\) - stored\.lastShareAt >= DAY_MS\)/);
});
