//// testing that a chatbot stream response can be turned back into a visible message

import assert from "node:assert/strict";
import test from "node:test";
import { extractPromptInput, extractReply } from "../../utils/reply-text.js";

test("Claude stream deltas become the reply text", () => {
  const raw = [
    'event: content_block_delta',
    'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hello"}}',
    'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":" world"}}',
  ].join("\n");
  assert.deepEqual(extractReply(raw), { text: "Hello world", recognized: true });
});

test("ChatGPT cumulative snapshots keep the latest full reply", () => {
  const raw = [
    'data: {"message":{"content":{"parts":["Hi"]}}}',
    'data: {"message":{"content":{"parts":["Hi there"]}}}',
  ].join("\n");
  assert.equal(extractReply(raw).text, "Hi there");
});

test("ChatGPT append events reconstruct a streamed reply", () => {
  const raw = [
    'data: {"v":{"message":{"content":{"parts":[""]}}}}',
    'data: {"p":"/message/content/parts/0","o":"append","v":"Hello"}',
    'data: {"v":" world"}',
    "data: [DONE]",
  ].join("\n");
  assert.equal(extractReply(raw).text, "Hello world");
});

test("Gemini chunks that grow are cumulative, and short chunks append", () => {
  const cumulative = [
    '{"candidates":[{"content":{"parts":[{"text":"Hi"}]}}]}',
    '{"candidates":[{"content":{"parts":[{"text":"Hi there"}]}}]}',
  ].join("\n");
  const deltas = [
    '{"candidates":[{"content":{"parts":[{"text":"Hi"}]}}]}',
    '{"candidates":[{"content":{"parts":[{"text":"!"}]}}]}',
  ].join("\n");
  assert.equal(extractReply(cumulative).text, "Hi there");
  assert.equal(extractReply(deltas).text, "Hi!");
});

test("prompt input counts message text, not the JSON wrapper", () => {
  const body = JSON.stringify({
    action: "next",
    messages: [{ author: { role: "user" }, content: { content_type: "text", parts: ["Hello there"] } }],
  });
  const extracted = extractPromptInput(body);
  assert.equal(extracted.recognized, true);
  assert.equal(extracted.bytes, Buffer.byteLength("Hello there"));
  assert.ok(extracted.bytes < Buffer.byteLength(body));
});

test("Gemini's form body counts the typed prompt", () => {
  const inner = JSON.stringify([["What is the capital of New Zealand?"], null, null]);
  const body = new URLSearchParams({ "f.req": JSON.stringify([null, inner]) }).toString();
  const extracted = extractPromptInput(body);
  assert.equal(extracted.recognized, true);
  assert.equal(extracted.bytes, Buffer.byteLength("What is the capital of New Zealand?"));
});

test("Gemini's batched request and wrb reply carry the message text", () => {
  const prompt = "What is the capital of New Zealand?";
  const turn = [prompt, 0, null, [], null, null, 0];
  const batched = JSON.stringify([[["PCck7e", JSON.stringify([turn]), null, "generic"]]]);
  const body = new URLSearchParams({ "f.req": batched }).toString();
  const extracted = extractPromptInput(body);
  assert.equal(extracted.recognized, true);
  assert.equal(extracted.bytes, Buffer.byteLength(prompt));

  const payload = [null, ["c_1", "r_1"], null, null, [["rc_1", ["Wellington."], null, null, null, null, null, null, [1], "en"]]];
  const raw = ")]}'\n120\n" + JSON.stringify([["wrb.fr", null, JSON.stringify(payload)]]);
  const reply = extractReply(raw);
  assert.equal(reply.recognized, true);
  assert.equal(reply.text, "Wellington.");
});

test("unrelated JSON is not treated as a prompt or a reply", () => {
  assert.equal(extractPromptInput(JSON.stringify({ ok: true, n: 1 })).recognized, false);
  assert.equal(extractReply("not an event stream").recognized, false);
});
