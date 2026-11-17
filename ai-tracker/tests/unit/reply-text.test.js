//// testing that a chatbot stream response can be turned back into a visible message

import assert from "node:assert/strict";
import test from "node:test";
import { extractLatestAssistant, extractPromptInput, extractReply, takeStreamText } from "../../utils/reply-text.js";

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

test("ChatGPT replays of older turns are not the reply, and inherited deltas are", () => {
  const raw = [
    "event: delta_encoding",
    'data: "v1"',
    "event: delta",
    'data: {"p":"","o":"add","v":{"message":{"author":{"role":"user"},"content":{"content_type":"text","parts":["What is the capital of New Zealand?"]}}}}',
    'data: {"p":"","o":"add","v":{"message":{"author":{"role":"system"},"content":{"content_type":"text","parts":["You are a large language model."]}}}}',
    'data: {"p":"/message/content/parts/0","o":"append","v":"The capital"}',
    'data: {"v":" of New Zealand is Wellington."}',
    'data: {"p":"","o":"patch","v":[{"p":"/message/status","o":"replace","v":"finished_successfully"}]}',
    "data: [DONE]",
  ].join("\n");
  assert.equal(extractReply(raw).text, "The capital of New Zealand is Wellington.");
});

test("ChatGPT websocket handoff frames carry the reply in encoded_item", () => {
  const first = JSON.stringify([{
    type: "message",
    payload: { payload: { encoded_item: 'data: {"p":"/message/content/parts/0","o":"append","v":"The capital"}\n' } },
  }]);
  const second = JSON.stringify([{
    type: "message",
    payload: { payload: { encoded_item: 'data: {"v":" of New Zealand is Wellington."}\n' } },
  }]);
  const stream = takeStreamText(first) + "\n" + takeStreamText(second);
  assert.equal(extractReply(stream).text, "The capital of New Zealand is Wellington.");
});

test("a ChatGPT conversation fetch counts only the current assistant message", () => {
  const raw = JSON.stringify({
    current_node: "asst",
    mapping: {
      user: { message: { author: { role: "user" }, content: { parts: ["What is the capital of New Zealand?"] } } },
      old: { message: { author: { role: "assistant" }, content: { parts: ["An older and much longer answer that must not be counted as this turn."] } } },
      asst: { message: { author: { role: "assistant" }, content: { parts: ["Wellington."] } } },
    },
  });
  assert.equal(extractLatestAssistant(raw), "Wellington.");
});

test("Claude's current send is the prompt field, and chunk deltas are the reply", () => {
  const body = JSON.stringify({
    prompt: "What is the capital of New Zealand?",
    rendering_mode: "messages",
    attachments: [],
    files: [],
  });
  const extracted = extractPromptInput(body);
  assert.equal(extracted.recognized, true);
  assert.equal(extracted.bytes, Buffer.byteLength("What is the capital of New Zealand?"));
  const raw = [
    'data: {"choices":[{"delta":{"content":"Wellington"}}]}',
    'data: {"choices":[{"delta":{"content":"."}}]}',
  ].join("\n");
  assert.equal(extractReply(raw).text, "Wellington.");
});

test("Gemini processSession carries the prompt, and the reply is the first candidate text", () => {
  const prompt = "What is the capital of New Zealand?";
  const inner = JSON.stringify([[prompt, 0, null, null, null, null, 0], ["en"], [null, null, null]]);
  const encoded = protoString(1, inner);
  const body = new URLSearchParams({
    count: "1",
    ofs: "0",
    req0___data__: Buffer.from(encoded).toString("base64"),
  }).toString();
  const extracted = extractPromptInput(body);
  assert.equal(extracted.recognized, true);
  assert.equal(extracted.bytes, Buffer.byteLength(prompt));
  assert.equal(extractPromptInput("count=0&ofs=4").recognized, false);

  const payload = [null, ["c_1", "r_1"], null, null, [[
    "rc_1",
    ["Wellington.", "a longer citation that is not the answer"],
  ]]];
  const raw = ")]}'\n" + JSON.stringify([["wrb.fr", null, JSON.stringify(payload)]]);
  assert.equal(extractReply(raw).text, "Wellington.");
});

test("Gemini WebChannel user packet is the prompt, and the backchannel frame is the reply", () => {
  const prompt = "Say quince";
  const packet = protoMessage(2, Buffer.concat([
    protoVarint(1, 1),
    protoMessage(9, protoString(1, prompt)),
  ]));
  const body = new URLSearchParams({
    count: "1",
    ofs: "0",
    req0___data__: packet.toString("base64"),
  }).toString();
  const extracted = extractPromptInput(body);
  assert.equal(extracted.recognized, true);
  assert.equal(extracted.text, prompt);
  assert.equal(extracted.bytes, Buffer.byteLength(prompt));

  const ident = protoMessage(2, Buffer.concat([
    protoVarint(1, 1),
    protoMessage(9, protoString(1, "abcdef0123456789")),
  ]));
  const identBody = new URLSearchParams({
    count: "1",
    req0___data__: ident.toString("base64"),
  }).toString();
  assert.equal(extractPromptInput(identBody).recognized, false);

  let cold = protoString(1, "Hello there");
  cold = protoMessage(72, cold);
  cold = protoMessage(1, cold);
  const coldBody = new URLSearchParams({
    count: "1",
    req0___data__: cold.toString("base64"),
  }).toString();
  assert.equal(extractPromptInput(coldBody).text, "Hello there");

  let reply = protoString(1, "papaya");
  for (const field of [2, 5, 4, 4, 1, 7]) reply = protoMessage(field, reply);
  const encoded = protoMessage(2, Buffer.concat([
    reply,
    protoMessage(27, protoString(1, "a longer citation that is not the answer")),
  ])).toString("base64");
  const json = JSON.stringify([[5, [encoded]]]);
  const raw = `${json.length}\n${json}`;
  assert.equal(extractReply(raw).text, "papaya");

  let grown = protoString(1, "papaya split");
  for (const field of [2, 5, 4, 4, 1, 7]) grown = protoMessage(field, grown);
  const second = protoMessage(2, grown).toString("base64");
  const secondJson = JSON.stringify([[6, [second]]]);
  const both = raw + `${secondJson.length}\n${secondJson}`;
  assert.equal(extractReply(both).text, "papaya split");
});

function encodeVarint(value) {
  const bytes = [];
  let n = value >>> 0;
  while (n > 127) {
    bytes.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  bytes.push(n);
  return Buffer.from(bytes);
}

function protoString(field, value) {
  return protoMessage(field, Buffer.from(value));
}

function protoMessage(field, payload) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  return Buffer.concat([encodeVarint((field << 3) | 2), encodeVarint(body.length), body]);
}

function protoVarint(field, value) {
  return Buffer.concat([encodeVarint(field << 3), encodeVarint(value)]);
}
