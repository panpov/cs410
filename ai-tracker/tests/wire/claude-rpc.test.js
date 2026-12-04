import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { applyMeterUpdate } from "../../utils/meter-account.js";
import {
  ASSISTANT_ID_FROM_REQUEST,
  createClaudeRpcSession,
  extractPromptInputBytes,
  fieldByteLength,
  isPerformAction,
  isStreamTimeline,
  rpcTurnMissed,
} from "../../utils/claude-rpc.js";
import { extractReply } from "../../utils/reply-text.js";
import { submissionBody } from "../../utils/share.js";
import { countsAsPrompt, emptyStats, looksLikePrompt } from "../../utils/stats-lib.js";

const enc = new TextEncoder();
const PERFORM = "https://claude.ai/api/organizations/org/claudeai-rpc/cse_1/anthropic.bard.api.v1alpha.ConversationService/PerformAction";
const TIMELINE = PERFORM.replace(/PerformAction$/, "StreamTimeline");
const COMPLETION = "https://claude.ai/api/organizations/org/chat_conversations/1/completion";

afterEach(() => {
  delete globalThis.__aiTrafficDebug;
});

function encodeVarint(value) {
  const bytes = [];
  let n = value >>> 0;
  while (n > 127) {
    bytes.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  bytes.push(n);
  return Uint8Array.from(bytes);
}

function concat(parts) {
  const list = parts.filter((part) => part && part.length);
  const out = new Uint8Array(list.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of list) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function protoVarint(field, value) {
  return concat([encodeVarint((field << 3) | 0), encodeVarint(value)]);
}

function protoBytes(field, value) {
  const text = typeof value === "string" ? enc.encode(value) : value;
  return concat([encodeVarint((field << 3) | 2), encodeVarint(text.length), text]);
}

function protoMessage(field, inner) {
  return concat([encodeVarint((field << 3) | 2), encodeVarint(inner.length), inner]);
}

function envelope(payload, flag = 0) {
  const body = payload instanceof Uint8Array ? payload : enc.encode(payload);
  const out = new Uint8Array(5 + body.length);
  out[0] = flag;
  out[1] = (body.length >>> 24) & 0xff;
  out[2] = (body.length >>> 16) & 0xff;
  out[3] = (body.length >>> 8) & 0xff;
  out[4] = body.length & 0xff;
  out.set(body, 5);
  return out;
}

function sse(payload, flag = 0) {
  return `data: ${Buffer.from(envelope(payload, flag)).toString("base64")}\n\n`;
}

function timeline(parts) {
  return protoMessage(1, concat(parts));
}

function messagePart(id, role) {
  return protoMessage(1, protoMessage(3, concat([protoBytes(1, id), protoVarint(3, role)])));
}

function groupPart(group, message) {
  return protoMessage(1, protoMessage(4, concat([protoBytes(1, group), protoBytes(2, message)])));
}

function blockPart(id, group, text, counter, extra = []) {
  return protoMessage(1, protoMessage(5, concat([
    protoBytes(1, id),
    protoBytes(2, group),
    text == null ? null : protoBytes(9, text),
    counter == null ? null : protoVarint(24, counter),
    ...extra,
  ])));
}

function deltaPart(id, text) {
  return protoMessage(2, concat([protoBytes(1, id), protoBytes(2, text)]));
}

function cursorPart(cursor) {
  return protoMessage(10, protoBytes(1, cursor));
}

function snapshotPart(title, human, assistant) {
  return protoMessage(1, protoMessage(2, concat([
    protoBytes(2, title),
    protoBytes(23, human),
    protoBytes(24, assistant),
  ])));
}

function promptBody(text, human = "human-id", assistant = "assistant-id") {
  return protoMessage(2, concat([
    protoBytes(1, human),
    protoBytes(2, assistant),
    text == null ? null : protoBytes(3, text),
  ]));
}

async function feed(session, payload, flag = 0) {
  await session.push(enc.encode(sse(payload, flag)));
}

async function link(session, message, role, group) {
  await feed(session, timeline([messagePart(message, role), groupPart(group, message)]));
}

describe("claude rpc counting", () => {
  it("reads a PerformAction prompt from raw bytes and ignores housekeeping", () => {
    const prompt = promptBody("a".repeat(38));
    const read = extractPromptInputBytes(prompt);
    expect(read).toEqual({ recognized: true, bytes: 38, parsed: true });
    expect(JSON.stringify(read).includes("aaaa")).toBe(false);

    const house = extractPromptInputBytes(promptBody(null, "human-id", "assistant-id"));
    expect(house).toEqual({ recognized: false, bytes: 0, parsed: true });

    const word = "café";
    expect(word.length).toBe(4);
    expect(extractPromptInputBytes(promptBody(word)).bytes).toBe(enc.encode(word).length);

    const odd = protoMessage(2, protoBytes(3, Uint8Array.of(0xff, 0xfe, 0xfd)));
    expect(extractPromptInputBytes(odd)).toEqual({ recognized: true, bytes: 3, parsed: true });
    expect(extractPromptInputBytes(new Uint8Array([0x0a, 0x05, 0x01]))).toEqual({
      recognized: false,
      bytes: 0,
      parsed: false,
    });

    expect(looksLikePrompt("claude", PERFORM, "POST")).toBe(true);
    expect(countsAsPrompt("claude", PERFORM, "POST", false)).toBe(false);
    expect(countsAsPrompt("claude", PERFORM, "POST", true)).toBe(true);
    expect(looksLikePrompt("claude", COMPLETION, "POST")).toBe(true);
    expect(isPerformAction(PERFORM)).toBe(true);
    expect(isPerformAction(COMPLETION)).toBe(false);
    expect(isStreamTimeline(TIMELINE)).toBe(true);
    expect(ASSISTANT_ID_FROM_REQUEST).toBe(false);
  });

  it("accumulates block bytes without double counting snapshots", async () => {
    const created = createClaudeRpcSession();
    created.beginTurn(promptBody("a".repeat(38)));
    await link(created, "m-a", 2, "g1");
    await feed(created, timeline([blockPart("b1", "g1", "abc")]));
    await feed(created, timeline([deltaPart("b1", "d".repeat(24))]));
    await feed(created, timeline([deltaPart("b1", "d".repeat(94))]));
    await feed(created, timeline([deltaPart("b1", "d".repeat(121))]));
    expect(created.assistantBytes()).toBe(242);
    expect(created.reported()).toEqual([3, 27, 121, 242]);

    const grown = createClaudeRpcSession();
    grown.beginTurn(promptBody("prompt"));
    await link(grown, "m-a", 2, "g1");
    await feed(grown, timeline([deltaPart("b1", "d".repeat(27))]));
    await feed(grown, timeline([blockPart("b1", "g1", "s".repeat(85))]));
    await feed(grown, timeline([deltaPart("b1", "d".repeat(94))]));
    expect(grown.assistantBytes()).toBe(179);

    const behind = createClaudeRpcSession();
    behind.beginTurn(promptBody("prompt"));
    await link(behind, "m-a", 2, "g1");
    await feed(behind, timeline([deltaPart("b1", "d".repeat(100))]));
    await feed(behind, timeline([blockPart("b1", "g1", "s".repeat(40))]));
    expect(behind.assistantBytes()).toBe(100);

    const stale = createClaudeRpcSession();
    stale.beginTurn(promptBody("prompt"));
    await link(stale, "m-a", 2, "g1");
    await feed(stale, timeline([blockPart("b1", "g1", "s".repeat(50), 5)]));
    await feed(stale, timeline([blockPart("b1", "g1", "s".repeat(80), 4)]));
    expect(stale.assistantBytes()).toBe(50);

    const zebra = createClaudeRpcSession();
    zebra.beginTurn(promptBody("prompt"));
    await link(zebra, "m-a", 2, "g1");
    await feed(zebra, timeline([blockPart("same", "g1", "zebra")]));
    await feed(zebra, timeline([blockPart("same", "g1", "zebra")]));
    expect(zebra.assistantBytes()).toBe(5);
  });

  it("keeps cursor strings and odd reply prefixes as raw bytes", () => {
    const cursor = "1796360058002-0";
    const cursorPayload = timeline([cursorPart(cursor)]);
    expect(fieldByteLength(cursorPayload, "1.10.1", "timeline")).toBe(enc.encode(cursor).length);
    for (const text of ["**hello", '"hello', "2.hello"]) {
      const payload = timeline([blockPart("b", "g", text)]);
      expect(fieldByteLength(payload, "1.1.5.9", "timeline")).toBe(enc.encode(text).length);
    }
    expect(fieldByteLength(promptBody("a".repeat(38)), "2.3", "prompt")).toBe(38);
  });

  it("skips history, titles, heartbeats, and cadence frames", async () => {
    const session = createClaudeRpcSession();
    await link(session, "m-h", 1, "gh");
    await link(session, "m-a", 2, "ga");
    session.beginTurn(promptBody("prompt", "m-h", "m-a"));
    const title = "A long chat title that must not be counted";
    const payload = timeline([
      snapshotPart(title, "m-h", "m-a"),
      blockPart("bh", "gh", "h".repeat(40)),
      blockPart("ba", "ga", "a".repeat(50)),
    ]);
    await feed(session, gzipSync(payload), 1);
    await feed(session, timeline([protoMessage(6, protoBytes(1, "ping-heartbeat"))]));
    await feed(session, enc.encode('{"metadata":{"Stream-Close-Reason":["cadence"]}}'), 2);
    expect(session.assistantBytes()).toBe(0);
    expect(session.reported()).toEqual([]);
  });

  it("counts a block once its role arrives, and keeps turns and reconnects apart", async () => {
    const session = createClaudeRpcSession();
    session.beginTurn(promptBody("first"));
    await feed(session, timeline([blockPart("b1", "g1", "abc")]));
    expect(session.assistantBytes()).toBe(0);
    await link(session, "m-a", 2, "g1");
    expect(session.assistantBytes()).toBe(3);
    expect(session.reported()).toEqual([3]);

    session.beginTurn(promptBody("second"));
    expect(session.assistantBytes()).toBe(0);
    await link(session, "m-b", 2, "g2");
    await feed(session, timeline([blockPart("b2", "g2", "wxyz")]));
    expect(session.assistantBytes()).toBe(4);
    expect(session.reported()).toEqual([3, 4]);

    const cursor = "1796360058002-0";
    const frame = sse(timeline([cursorPart(cursor), deltaPart("b2", "d".repeat(8))]));
    await session.push(enc.encode(frame));
    expect(session.assistantBytes()).toBe(12);
    await session.push(enc.encode(frame));
    expect(session.assistantBytes()).toBe(12);

    const split = sse(timeline([deltaPart("b2", "d".repeat(6))]));
    await session.push(enc.encode(split.slice(0, 9)));
    expect(session.assistantBytes()).toBe(12);
    await session.push(enc.encode(split.slice(9)));
    expect(session.assistantBytes()).toBe(18);
  });

  it("does not count rpc replies during a completion turn", async () => {
    const session = createClaudeRpcSession();
    session.setSource("completion");
    await link(session, "m-a", 2, "g1");
    await feed(session, timeline([blockPart("b1", "g1", "d".repeat(20))]));
    expect(session.reported()).toEqual([]);
    expect(session.assistantBytes()).toBe(0);

    const raw = `data: ${JSON.stringify({
      type: "content_block_delta",
      delta: { type: "text_delta", text: "hello claude" },
    })}`;
    expect(extractReply(raw)).toEqual({ text: "hello claude", recognized: true });
    expect(rpcTurnMissed({ source: "rpc", awaiting: true, reported: 0, marked: false })).toBe(true);
    expect(rpcTurnMissed({ source: "completion", awaiting: true, reported: 0, marked: false })).toBe(false);
    expect(rpcTurnMissed({ source: "rpc", awaiting: true, reported: 4, marked: false })).toBe(false);
    expect(rpcTurnMissed({ source: "rpc", awaiting: true, reported: 0, marked: true })).toBe(false);
  });

  it("logs lengths and field types only while debug is on", async () => {
    const quiet = createClaudeRpcSession();
    quiet.beginTurn(promptBody("secret reply"));
    expect(quiet.debugLines()).toEqual([]);

    globalThis.__aiTrafficDebug = true;
    const human = "human-id-99";
    const assistant = "assistant-id-99";
    const secret = "violet secret answer";
    const session = createClaudeRpcSession();
    await link(session, human, 1, "gh");
    await link(session, assistant, 2, "ga-old");
    session.beginTurn(promptBody(secret, human, assistant));
    await link(session, "new-assistant", 2, "ga");
    await feed(session, timeline([deltaPart("b1", "d".repeat(27))]));
    await feed(session, timeline([
      blockPart("b1", "ga", "s".repeat(85), null, [protoVarint(7, 4), protoBytes(8, "thinking-tool")]),
    ]));
    const text = session.debugLines().join("\n");
    expect(text).toContain("humanMatch=true");
    expect(text).toContain("assistantMatch=true");
    expect(text).toContain(`textLen=${secret.length}`);
    expect(text).toContain("bytes=85");
    expect(text).toContain("snapshot=ahead");
    expect(text).toContain("1.1.5.7:varint");
    expect(text).toContain("1.1.5.8:bytes");
    expect(text).not.toContain(secret);
    expect(text).not.toContain(human);
    expect(text).not.toContain(assistant);
    expect(text).not.toContain("new-assistant");
    expect(text).not.toContain("thinking-tool");
    expect(text).not.toContain("violet");

    const stats = emptyStats();
    applyMeterUpdate(stats, "claude", { hasContentLength: true, unparsedPrompt: 1 });
    expect(stats.ai.claude.unparsedPrompts).toBe(1);
    const uploaded = JSON.stringify(submissionBody(stats, "11111111-1111-1111-1111-111111111111"));
    expect(uploaded.includes("unparsed")).toBe(false);
  });
});
