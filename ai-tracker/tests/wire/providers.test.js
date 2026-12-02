import { describe, expect, it } from "vitest";
import { gzipSync } from "node:zlib";
import { applyMeterUpdate } from "../../utils/meter-account.js";
import { extractPromptInput, extractReply, geminiFrameDebug, utf8Length } from "../../utils/reply-text.js";
import { submissionBody } from "../../utils/share.js";
import { countsAsPrompt, emptyStats, looksLikePrompt } from "../../utils/stats-lib.js";
import { bodyShape } from "../../utils/wire-shape.js";
import { textFromWire } from "../../utils/wire-text.js";

const PROMPT = "prompt text " + "x".repeat(12);
const REPLY = "reply text " + "y".repeat(5);
const THOUGHT = "thought text ".repeat(12);
const SECRET = "QUINCE_PROMPT_TEXT";

describe("ChatGPT fixtures", () => {
  it("counts the user part and the appended reply, not the JSON wrapper", () => {
    expect(utf8Length(PROMPT)).toBe(24);
    expect(utf8Length(REPLY)).toBe(16);
    const body = JSON.stringify({
      action: "next",
      messages: [{ author: { role: "user" }, content: { content_type: "text", parts: [PROMPT] } }],
    });
    const input = extractPromptInput(body);
    expect(input.recognized).toBe(true);
    expect(input.bytes).toBe(24);
    expect(input.bytes).toBe(utf8Length(PROMPT));

    const raw = [
      `data: ${JSON.stringify({ p: "/message/content/parts/0", o: "append", v: REPLY.slice(0, 8) })}`,
      `data: ${JSON.stringify({ v: REPLY.slice(8) })}`,
    ].join("\n");
    const reply = extractReply(raw);
    expect(reply.recognized).toBe(true);
    expect(reply.text).toBe(REPLY);
    expect(utf8Length(reply.text)).toBe(16);
  });
});

describe("Claude fixtures", () => {
  it("reads a content-block prompt and ignores the previous assistant turn", () => {
    const body = JSON.stringify({
      messages: [
        { role: "user", content: [{ type: "text", text: PROMPT }] },
        { role: "assistant", content: [{ type: "text", text: "OLD" }] },
      ],
    });
    const input = extractPromptInput(body);
    expect(input.text).toBe(PROMPT);
    expect(input.bytes).toBe(24);
  });

  it("reads prompt text from message, input, and text fields", () => {
    expect(extractPromptInput(JSON.stringify({ message: PROMPT })).bytes).toBe(24);
    expect(extractPromptInput(JSON.stringify({ input: [{ type: "text", text: PROMPT }] })).bytes).toBe(24);
    expect(extractPromptInput(JSON.stringify({ text: PROMPT })).bytes).toBe(24);
  });

  it("joins SSE deltas that are wrapped in an event envelope", () => {
    const raw = [
      `data: ${JSON.stringify({
        event: "content_block_delta",
        data: { type: "content_block_delta", delta: { type: "text_delta", text: REPLY.slice(0, 8) } },
      })}`,
      `data: ${JSON.stringify({
        payload: { type: "content_block_delta", delta: { type: "text_delta", text: REPLY.slice(8) } },
      })}`,
    ].join("\n");
    const reply = extractReply(raw);
    expect(reply.text).toBe(REPLY);
    expect(utf8Length(reply.text)).toBe(16);
  });

  it("counts the visible text block and skips a thinking block", () => {
    const raw = JSON.stringify({
      type: "message",
      role: "assistant",
      content: [
        { type: "thinking", thinking: THOUGHT },
        { type: "text", text: REPLY },
      ],
    });
    const reply = extractReply(raw);
    expect(reply.text).toBe(REPLY);
    expect(utf8Length(reply.text)).toBe(16);
    expect(reply.text.includes("thought")).toBe(false);
  });

  it("treats conversation, session, cowork, and socket sends as prompts", () => {
    expect(looksLikePrompt("claude", "https://claude.ai/api/organizations/o/chat_conversations", "POST")).toBe(false);
    expect(looksLikePrompt("claude", "https://claude.ai/api/conversations/abc/messages", "POST")).toBe(true);
    expect(looksLikePrompt("claude", "https://claude.ai/api/sessions/abc/send", "POST")).toBe(true);
    expect(countsAsPrompt("claude", "wss://ws.claude.ai/api/ws", "POST", true)).toBe(true);
    expect(countsAsPrompt("claude", "wss://ws.claude.ai/api/ws", "POST", false)).toBe(false);
  });

  it("reads the prompt inside a gzip completion body and does not log that text", async () => {
    const json = JSON.stringify({
      prompt: PROMPT,
      timezone: "America/New_York",
      attachments: [],
      rendering_mode: "messages",
    });
    const gz = gzipSync(Buffer.from(json));
    const asString = Buffer.from(gz).toString("latin1");
    expect(extractPromptInput(asString).recognized).toBe(false);
    const text = await textFromWire(asString);
    const input = extractPromptInput(text);
    expect(input.text).toBe(PROMPT);
    expect(input.bytes).toBe(24);
    expect(extractPromptInput(await textFromWire(gz)).bytes).toBe(24);
    const shape = bodyShape(asString);
    expect(shape.startsWith("gzip(")).toBe(true);
    expect(shape.includes(PROMPT)).toBe(false);
    const jsonShape = bodyShape(json);
    expect(jsonShape.includes("prompt:str(24)")).toBe(true);
    expect(jsonShape.includes(PROMPT)).toBe(false);
  });
});

describe("Gemini answer path", () => {
  it("counts a verified 9 byte answer beside the static list", () => {
    const answer = "v".repeat(9);
    const reply = extractReply(geminiTree([
      answerChunk(answer),
      mirrorChunk(answer),
      ...staticList().map(staticChunk),
    ]));
    expect(reply.text).toBe(answer);
    expect(utf8Length(reply.text)).toBe(9);
  });

  it("counts a verified snapshot series once, including a repeated final frame", () => {
    const sizes = [14, 99, 223, 379, 512, 512];
    let raw = "";
    for (const size of sizes) {
      const text = "v".repeat(size);
      raw += geminiTree([
        answerChunk(text),
        mirrorChunk(text),
        ...staticList().map(staticChunk),
      ]);
    }
    const reply = extractReply(raw);
    expect(reply.text).toBe("v".repeat(512));
    expect(utf8Length(reply.text)).toBe(512);
  });

  it("counts a 2 byte answer instead of the static 41 byte list", () => {
    const answer = "Go";
    const reply = extractReply(geminiTree([
      answerChunk(answer),
      mirrorChunk(answer),
      ...staticList().map(staticChunk),
    ]));
    expect(reply.recognized).toBe(true);
    expect(reply.text).toBe(answer);
    expect(utf8Length(reply.text)).toBe(2);
  });

  it("keeps the final snapshot once when a mirror repeats it", () => {
    const sizes = [51, 191, 318, 474, 539];
    let raw = "";
    for (const size of sizes) {
      const text = "R".repeat(size);
      raw += geminiTree([
        answerChunk(text),
        mirrorChunk(text),
        ...staticList().map(staticChunk),
      ]);
    }
    const reply = extractReply(raw);
    expect(reply.text).toBe("R".repeat(539));
    expect(utf8Length(reply.text)).toBe(539);
  });

  it("returns the full answer when the text starts like a protobuf tag", () => {
    const samples = [
      "**" + "x".repeat(42) + "G",
      '"' + "H" + "x".repeat(72) + "G",
      "2." + "x".repeat(46) + "G",
      "Bu" + "x".repeat(117) + "G",
      "Zebra" + "x".repeat(98) + "G",
      "rd" + "x".repeat(100) + "G",
    ];
    for (const text of samples) {
      const reply = extractReply(geminiTree([
        answerChunk(text),
        ...staticList().map(staticChunk),
      ]));
      expect(reply.text).toBe(text);
      expect(utf8Length(reply.text)).toBe(Buffer.byteLength(text));
    }
  });

  it("returns nothing when the frame has no answer leaf", () => {
    const reply = extractReply(geminiTree(staticList().map(staticChunk)));
    expect(reply.text).toBe("");
    expect(reply.recognized).toBe(false);
  });

  it("counts only the new reply on a later turn", () => {
    const previous = "A".repeat(80);
    const next = "B".repeat(24);
    const turn1 = geminiTree([answerChunk(previous), ...staticList().map(staticChunk)]);
    const turn2 = geminiTree([
      answerChunk(next),
      mirrorChunk(next),
      historyChunk(previous),
      ...staticList().map(staticChunk),
    ]);
    expect(extractReply(turn1).text).toBe(previous);
    const second = extractReply(turn2);
    expect(second.text).toBe(next);
    expect(utf8Length(second.text)).toBe(24);
    expect(second.text.includes("A")).toBe(false);
  });

  it("uses the mirror only when the primary answer path is missing", () => {
    const text = "M".repeat(18);
    const reply = extractReply(geminiTree([mirrorChunk(text), ...staticList().map(staticChunk)]));
    expect(reply.text).toBe(text);
    expect(utf8Length(reply.text)).toBe(18);
  });

  it("keeps the same leaves with the debug flag on", () => {
    const chunks = [answerChunk("Go")];
    for (let i = 0; i < 400; i++) chunks.push(staticChunk("k".repeat(4)));
    const frame = geminiTree(chunks);
    const previous = globalThis.__aiTrafficDebug;
    const warnings = [];
    const orig = console.warn;
    console.warn = (message) => warnings.push(String(message));
    try {
      globalThis.__aiTrafficDebug = false;
      const off = extractReply(frame);
      const warningsOff = warnings.length;
      globalThis.__aiTrafficDebug = true;
      const on = extractReply(frame);
      expect(on).toEqual(off);
      expect(on.text).toBe("Go");
      expect(warnings.length).toBeGreaterThan(warningsOff);
      expect(warnings.every((line) => line.includes("leaf cap reached (400)"))).toBe(true);
      expect(warnings.some((line) => /Go|kkkk/.test(line))).toBe(false);
    } finally {
      console.warn = orig;
      if (previous === undefined) delete globalThis.__aiTrafficDebug;
      else globalThis.__aiTrafficDebug = previous;
    }
  });
});

describe("Gemini WebChannel fixtures", () => {
  it("counts the user slot and the visible answer, not thoughts or a longer leaf", () => {
    const packet = protoMessage(2, Buffer.concat([
      protoVarint(1, 1),
      protoMessage(9, protoString(1, PROMPT)),
      protoMessage(4, protoString(1, THOUGHT)),
    ]));
    const body = new URLSearchParams({
      count: "1",
      req0___data__: packet.toString("base64"),
    }).toString();
    const input = extractPromptInput(body);
    expect(input.text).toBe(PROMPT);
    expect(input.bytes).toBe(24);

    const first = channelFrame(replyProto(REPLY.slice(0, 8)));
    const grown = channelFrame(replyProto(REPLY));
    const reply = extractReply(first + grown);
    expect(reply.recognized).toBe(true);
    expect(reply.text).toBe(REPLY);
    expect(utf8Length(reply.text)).toBe(16);
    expect(utf8Length(reply.text)).toBeLessThan(THOUGHT.length);
  });

  it("does not treat a long leaf as the answer when the known path is missing", () => {
    const onlyThought = protoMessage(2, protoMessage(9, protoString(1, THOUGHT)));
    const reply = extractReply(channelFrame(onlyThought));
    expect(reply.text).toBe("");
    expect(reply.recognized).toBe(false);
  });
});

describe("privacy", () => {
  it("describes shape without copying message text", () => {
    const body = JSON.stringify({ messages: [{ role: "user", content: [{ type: "text", text: SECRET }] }] });
    const shape = bodyShape(body);
    expect(shape.includes(SECRET)).toBe(false);
    expect(shape.includes("str(")).toBe(true);
    expect(debugOffByDefault()).toBe(false);
  });

  it("keeps unrecognized replies on the device and out of the upload", () => {
    const stats = emptyStats();
    applyMeterUpdate(stats, "claude", {
      hasContentLength: true,
      unrecognizedReply: 1,
    });
    expect(stats.ai.claude.unrecognizedReplies).toBe(1);
    applyMeterUpdate(stats, "claude", {
      hasContentLength: true,
      unrecognizedReply: -1,
    });
    expect(stats.ai.claude.unrecognizedReplies).toBe(0);
    applyMeterUpdate(stats, "gemini", {
      hasContentLength: true,
      unrecognizedReply: 1,
    });
    const uploaded = JSON.stringify(submissionBody(stats, "11111111-1111-1111-1111-111111111111"));
    expect(uploaded.includes("unrecognized")).toBe(false);
    expect(uploaded.includes(SECRET)).toBe(false);
  });
});

describe("Gemini frame debug", () => {
  it("skips per-path length logs when debug is off", () => {
    const previous = globalThis.__aiTrafficDebug;
    globalThis.__aiTrafficDebug = false;
    try {
      const lines = geminiFrameDebug(repeatedAnswerFrame(["a".repeat(41), "b".repeat(33)]));
      expect(lines).toEqual([]);
    } finally {
      if (previous === undefined) delete globalThis.__aiTrafficDebug;
      else globalThis.__aiTrafficDebug = previous;
    }
  });

  it("reports paths and lengths without any of the message text", () => {
    const secret = "alphaquincebetazeta";
    const aside = "omeganovemberdelta";
    const channel = channelFrame(replyProto(secret + aside));
    const wrbPayload = JSON.stringify([["wrb.fr", null, JSON.stringify([null, [secret]])]]);
    const wrb = `${wrbPayload.length}\n${wrbPayload}`;
    const previous = globalThis.__aiTrafficDebug;
    globalThis.__aiTrafficDebug = true;
    let lines;
    try {
      lines = geminiFrameDebug(channel + wrb);
    } finally {
      if (previous === undefined) delete globalThis.__aiTrafficDebug;
      else globalThis.__aiTrafficDebug = previous;
    }
    const frames = lines.filter((line) => line.startsWith("size="));
    expect(frames.length).toBe(2);
    const joined = lines.join("\n");
    for (const line of frames) {
      expect(line).toMatch(/^size=\d+ wrb=\d+ leaves=(?:-|[\d.]+=\d+(?:,[\d.]+=\d+)*) hasAnswer=(?:yes|no)$/);
    }
    expect(frames[0]).toContain("hasAnswer=yes");
    expect(frames[1]).toContain("wrb=1");
    for (const sample of [secret, aside, THOUGHT]) {
      expect(joined.includes(sample)).toBe(false);
      for (let size = 4; size <= sample.length; size += 1) {
        for (let i = 0; i + size <= sample.length; i += 1) {
          expect(joined.includes(sample.slice(i, i + size))).toBe(false);
        }
      }
    }
  });

  it("shows a repeated 5.2.1 field and never prints leaf text or the probe", () => {
    const parts = ["a".repeat(41), "b".repeat(33), "c".repeat(29), "d".repeat(29), "e".repeat(29)];
    const probe = "b".repeat(10);
    const previousProbe = globalThis.__aiTrafficProbe;
    const previousDebug = globalThis.__aiTrafficDebug;
    globalThis.__aiTrafficProbe = [probe, parts[0]];
    globalThis.__aiTrafficDebug = true;
    try {
      const lines = geminiFrameDebug(repeatedAnswerFrame(parts));
      const joined = lines.join("\n");
      expect(lines.some((line) => line === "2.7.1.4.4.25.5.2.1 x5 lens=[41,33,29,29,29]")).toBe(true);
      expect(lines.some((line) => line === "2.7.1.4.4.25.5.2.1 x5 sum=161 lens=[41,33,29,29,29]")).toBe(true);
      expect(lines.some((line) => line.startsWith("sum "))).toBe(false);
      expect(lines.some((line) => line.startsWith("probe-hit path=2.7.1.4.4.25.5.2.1 len=33 exact=false probe=0"))).toBe(true);
      expect(lines.some((line) => line.startsWith("probe-hit path=2.7.1.4.4.25.5.2.1 len=41 exact=true probe=1"))).toBe(true);
      expect(lines.some((line) => line.includes("hasAnswer=yes"))).toBe(false);
      expect(lines.some((line) => line.includes("hasAnswer=no"))).toBe(true);
      for (const sample of [...parts, probe]) {
        expect(joined.includes(sample)).toBe(false);
        for (let size = 4; size <= sample.length; size += 1) {
          for (let i = 0; i + size <= sample.length; i += 1) {
            expect(joined.includes(sample.slice(i, i + size))).toBe(false);
          }
        }
      }
    } finally {
      globalThis.__aiTrafficProbe = previousProbe;
      if (previousDebug === undefined) delete globalThis.__aiTrafficDebug;
      else globalThis.__aiTrafficDebug = previousDebug;
    }
  });
});

function debugOffByDefault() {
  return globalThis.__aiTrafficDebug === true;
}

function staticList() {
  const texts = [];
  for (let i = 0; i < 47; i++) {
    const length = i === 0 ? 41 : 8 + (i % 20);
    texts.push(String.fromCharCode(97 + (i % 26)).repeat(length));
  }
  return texts;
}

function staticChunk(text) {
  let message = protoString(1, text);
  message = protoMessage(2, message);
  message = protoMessage(5, message);
  return protoMessage(25, message);
}

function answerChunk(text) {
  let message = protoString(1, text);
  return protoMessage(5, protoMessage(2, message));
}

function mirrorChunk(text) {
  let message = protoString(3, text);
  message = protoMessage(2, message);
  message = protoMessage(1, message);
  return protoMessage(27, message);
}

function historyChunk(text) {
  let message = protoString(5, text);
  message = protoMessage(1, message);
  message = protoMessage(1, message);
  return protoMessage(45, message);
}

function geminiTree(chunks) {
  let body = Buffer.concat(chunks);
  for (const field of [4, 4, 1, 7, 2]) body = protoMessage(field, body);
  const json = JSON.stringify([[5, [body.toString("base64")]]]);
  return `${json.length}\n${json}`;
}

function repeatedAnswerFrame(parts) {
  const chunks = parts.map((text) => {
    let message = protoString(1, text);
    message = protoMessage(2, message);
    message = protoMessage(5, message);
    return protoMessage(25, message);
  });
  let body = Buffer.concat(chunks);
  for (const field of [4, 4, 1, 7, 2]) body = protoMessage(field, body);
  const json = JSON.stringify([[5, [body.toString("base64")]]]);
  return `${json.length}\n${json}`;
}

function channelFrame(payload) {
  const encoded = protoMessage(2, Buffer.concat([
    replyWrap(payload),
    protoMessage(27, protoString(1, THOUGHT)),
  ])).toString("base64");
  const json = JSON.stringify([[5, [encoded]]]);
  return `${json.length}\n${json}`;
}

function replyProto(text) {
  return protoString(1, text);
}

function replyWrap(inner) {
  let message = inner;
  for (const field of [2, 5, 4, 4, 1, 7]) message = protoMessage(field, message);
  return message;
}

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
