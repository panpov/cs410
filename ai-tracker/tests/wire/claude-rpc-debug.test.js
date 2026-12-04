import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  debugClaudeRpcRequest,
  isClaudeRpc,
  openClaudeRpcStream,
  redactDebugPath,
} from "../../utils/claude-rpc-debug.js";
import { debugProtoLeafIndex, extractReply, utf8Length } from "../../utils/reply-text.js";

const MESSAGE = "The violet answer grows";
const PROBE = "violet";
const UUID = "123e4567-e89b-12d3-a456-426614174000";
const CSE = "cse_session99";
const ORG = "org_01HXYZ99";
const RPC = `https://claude.ai/api/organizations/${UUID}/${ORG}/claudeai-rpc/${CSE}/anthropic.bard.api.v1alpha.ConversationService/PerformAction`;
const STREAM = RPC.replace(/PerformAction$/, "StreamTimeline");

afterEach(() => {
  delete globalThis.__aiTrafficDebug;
  delete globalThis.__aiTrafficProbe;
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
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function protoString(field, value) {
  const tag = encodeVarint((field << 3) | 2);
  const text = new TextEncoder().encode(value);
  return concat([tag, encodeVarint(text.length), text]);
}

function protoMessage(field, inner) {
  const tag = encodeVarint((field << 3) | 2);
  return concat([tag, encodeVarint(inner.length), inner]);
}

function base64(bytes) {
  return Buffer.from(bytes).toString("base64");
}

function envelope(payload, flags = 0) {
  const out = new Uint8Array(5 + payload.length);
  out[0] = flags;
  const len = payload.length;
  out[1] = (len >>> 24) & 0xff;
  out[2] = (len >>> 16) & 0xff;
  out[3] = (len >>> 8) & 0xff;
  out[4] = len & 0xff;
  out.set(payload, 5);
  return out;
}

function forbid(text) {
  expect(text).not.toContain(PROBE);
  expect(text).not.toContain(MESSAGE);
  expect(text).not.toContain("answer");
  expect(text).not.toContain("grows");
  expect(text).not.toContain(UUID);
  expect(text).not.toContain(CSE);
  expect(text).not.toContain("session99");
  expect(text).not.toContain(ORG);
  expect(text).not.toContain("01HXYZ99");
}

describe("claude rpc debug", () => {
  it("does nothing when debug is off", async () => {
    globalThis.__aiTrafficProbe = [PROBE];
    const body = envelope(protoString(1, MESSAGE));
    expect(await debugClaudeRpcRequest({ url: RPC, contentType: "application/proto", body })).toEqual([]);
    expect(openClaudeRpcStream(STREAM)).toBeNull();
    expect(debugProtoLeafIndex(body)).toEqual([]);
  });

  it("redacts ids and describes a connect protobuf request without the text", async () => {
    globalThis.__aiTrafficDebug = true;
    globalThis.__aiTrafficProbe = [PROBE];
    const body = envelope(concat([protoString(1, PROBE), protoString(2, MESSAGE)]));
    const lines = await debugClaudeRpcRequest({
      url: RPC,
      contentType: "application/connect+proto",
      body,
    });
    const text = lines.join("\n");
    forbid(text);
    expect(text).toContain("method=PerformAction");
    expect(text).toContain("envelope=yes");
    expect(text).toContain("gzip=no");
    expect(text).toContain("kind=protobuf");
    expect(text).toContain(`bytes=${body.length}`);
    expect(text).toContain("1=6");
    expect(text).toContain(`2=${MESSAGE.length}`);
    expect(text).toContain(`path=${redactDebugPath(new URL(RPC).pathname)}`);
    expect(text).toContain(":id");
    expect(text).toMatch(/probe-hit method=PerformAction path=1 len=6 exact=true probe=0 direction=request/);
    expect(text).toMatch(/probe-hit method=PerformAction path=2 len=23 exact=false probe=0 direction=request/);
  });

  it("describes gzip connect payloads and json keys as lengths", async () => {
    globalThis.__aiTrafficDebug = true;
    globalThis.__aiTrafficProbe = [PROBE];
    const zipped = envelope(gzipSync(protoString(2, MESSAGE)), 1);
    const zippedLines = await debugClaudeRpcRequest({
      url: STREAM,
      contentType: "application/grpc-web+proto",
      body: zipped,
    });
    const zippedText = zippedLines.join("\n");
    forbid(zippedText);
    expect(zippedText).toContain("gzip=yes");
    expect(zippedText).toContain("envelope=yes");
    expect(zippedText).toContain(`2=${MESSAGE.length}`);
    expect(zippedText).toMatch(/probe-hit method=StreamTimeline path=2 len=23 exact=false probe=0 direction=request/);

    const json = new TextEncoder().encode(JSON.stringify({ text: MESSAGE, note: "quartz aside" }));
    const jsonLines = await debugClaudeRpcRequest({
      url: RPC,
      contentType: "application/json",
      body: json,
    });
    const jsonText = jsonLines.join("\n");
    forbid(jsonText);
    expect(jsonText).not.toContain("quartz");
    expect(jsonText).toContain("kind=json");
    expect(jsonText).toContain("envelope=no");
    expect(jsonText).toContain(`{text:str(${MESSAGE.length}),note:str(${"quartz aside".length})}`);
    expect(jsonText).toMatch(/probe-hit method=PerformAction path=text len=23 exact=false probe=0 direction=request/);
  });

  it("reads sse snapshots, ndjson deltas, and unchanged replays", async () => {
    globalThis.__aiTrafficDebug = true;
    globalThis.__aiTrafficProbe = [PROBE];
    const longer = MESSAGE + " onward";
    const snapshots = openClaudeRpcStream(STREAM);
    const first = await snapshots.push(new TextEncoder().encode(`data: ${JSON.stringify({ text: MESSAGE })}\n\n`), "text/event-stream");
    const second = await snapshots.push(new TextEncoder().encode(`data: ${JSON.stringify({ text: longer })}\n\n`), "text/event-stream");
    const done = await snapshots.finish();
    const text = [...snapshots.openLines, ...first, ...second, ...done].join("\n");
    forbid(text);
    expect(text).not.toContain("onward");
    expect(snapshots.openLines.join("\n")).toContain("stream#");
    expect(snapshots.openLines.join("\n")).toMatch(/stream#\d+ open/);
    expect(first.join("\n")).toContain("seq=1");
    expect(first.join("\n")).toContain("fields=data");
    expect(first.join("\n")).toContain("encoding=json");
    expect(first.join("\n")).toContain("text=new");
    expect(text).toContain(`shape {text:str(${MESSAGE.length})}`);
    expect(text).toContain(`shape {text:str(${longer.length})}`);
    expect(second.join("\n")).toContain("text=grew");
    expect(text).toMatch(/probe-hit method=StreamTimeline path=text len=23 exact=false probe=0 direction=response event=1/);
    expect(done.join("\n")).toContain("claude-rpc summary method=StreamTimeline events=2 replay=0");
    expect(done.join("\n")).toContain(`claude-rpc-total bytes=${utf8Length(longer)}`);
    expect(done.join("\n")).toMatch(/stream#\d+ close/);

    const deltas = openClaudeRpcStream(STREAM);
    await deltas.push(new TextEncoder().encode(`${JSON.stringify({ text: "quartz " })}\n`), "application/x-ndjson");
    const deltaHit = await deltas.push(new TextEncoder().encode(`${JSON.stringify({ text: PROBE })}\n`), "application/x-ndjson");
    const deltaDone = await deltas.finish();
    const deltaText = [...deltaHit, ...deltaDone].join("\n");
    forbid(deltaText);
    expect(deltaText).not.toContain("quartz");
    expect(deltaText).toContain("framing=ndjson");
    expect(deltaText).toMatch(/probe-hit method=StreamTimeline path=text len=6 exact=true probe=0 direction=response/);
    expect(deltaDone.join("\n")).toContain("growth=delta");
    expect(deltaDone.join("\n")).toContain(`claude-rpc-total bytes=${utf8Length(PROBE)}`);

    const replay = openClaudeRpcStream(STREAM);
    const same = new TextEncoder().encode(`data: ${JSON.stringify({ text: MESSAGE })}\n\n`);
    await replay.push(same, "text/event-stream");
    const replaySecond = await replay.push(same, "text/event-stream");
    const replayDone = await replay.finish();
    const replayText = [...replaySecond, ...replayDone].join("\n");
    forbid(replayText);
    expect(replaySecond.join("\n")).toContain("text=static");
    expect(replayDone.join("\n")).toContain("claude-rpc summary method=StreamTimeline events=2 replay=1");
  });

  it("raises the protobuf leaf cap only while debug is on", () => {
    const parts = [];
    for (let field = 1; field <= 401; field += 1) parts.push(protoString(field, "q"));
    const body = concat(parts);
    expect(debugProtoLeafIndex(body)).toEqual([]);
    globalThis.__aiTrafficDebug = true;
    const leaves = debugProtoLeafIndex(body);
    expect(leaves).toHaveLength(401);
    expect(leaves[400].path).toBe("401");
    expect(leaves.some((leaf) => leaf.text !== "q")).toBe(false);
  });

  it("decodes base64 protobuf sse events as they arrive", async () => {
    globalThis.__aiTrafficDebug = true;
    globalThis.__aiTrafficProbe = [PROBE];
    const payload = protoMessage(4, protoString(1, MESSAGE));
    const data = base64(payload);
    const stream = openClaudeRpcStream(STREAM);
    const head = await stream.push(
      new TextEncoder().encode(`event: timeline\nid: turn\ndata: ${data.slice(0, 12)}`),
      "text/event-stream"
    );
    expect(head).toEqual([]);
    const tail = await stream.push(
      new TextEncoder().encode(`${data.slice(12)}\nretry: 15\n\n`),
      "text/event-stream"
    );
    const text = [...stream.openLines, ...tail].join("\n");
    forbid(text);
    expect(text).not.toContain(data);
    expect(text).toContain("seq=1");
    expect(text).toContain("fields=event,id,data,retry");
    expect(text).toContain(`bytes=${utf8Length(data)}`);
    expect(text).toContain("encoding=base64");
    expect(text).toContain(`4.1=${MESSAGE.length}`);
    expect(text).toContain("4.1=new");
    expect(text).toMatch(/probe-hit method=StreamTimeline path=4\.1 len=23 exact=false probe=0 direction=response event=1/);

    const wrapped = base64(envelope(protoMessage(4, protoString(1, MESSAGE))));
    const connectHit = await stream.push(
      new TextEncoder().encode(`data: ${wrapped}\n\n`),
      "text/event-stream"
    );
    const connectText = connectHit.join("\n");
    forbid(connectText);
    expect(connectText).toContain("encoding=base64+connect-envelope");
    expect(connectText).toContain(`4.1=${MESSAGE.length}`);
    expect(connectText).toContain("4.1=static");
    expect(connectText).toMatch(/probe-hit method=StreamTimeline path=4\.1 len=23 exact=false probe=0 direction=response event=2/);

    const broken = await stream.push(new TextEncoder().encode("data: {not-json!!!\n\n"), "text/event-stream");
    const brokenText = broken.join("\n");
    forbid(brokenText);
    expect(brokenText).not.toContain("{not-json");
    expect(brokenText).toContain("encoding=other");
    expect(brokenText).toContain("reason=json-parse");
    expect(brokenText).toContain("hex=7b6e6f742d");
    expect(brokenText).toContain("startsWithBrace=yes");
    expect(brokenText).toContain("base64=no");
    await stream.finish();
  });

  it("keeps a stream open across a perform-action send and logs field 2.3", async () => {
    globalThis.__aiTrafficDebug = true;
    globalThis.__aiTrafficProbe = [PROBE];
    const timeline = openClaudeRpcStream(STREAM);
    const body = envelope(protoMessage(2, protoString(3, MESSAGE)));
    const send = await debugClaudeRpcRequest({
      url: RPC,
      contentType: "application/proto",
      body,
    });
    const sendText = send.join("\n");
    forbid(sendText);
    expect(timeline.openLines.join("\n")).toMatch(/stream#\d+ open/);
    const streamId = timeline.openLines[0].match(/stream#(\d+)/)[1];
    expect(sendText).toContain(`perform-action send hasText=true textLen=${utf8Length(MESSAGE)} open=stream#${streamId}`);
    const still = await debugClaudeRpcRequest({
      url: RPC,
      contentType: "application/json",
      body: new TextEncoder().encode(JSON.stringify({ note: "quartz aside" })),
    });
    const stillText = still.join("\n");
    forbid(stillText);
    expect(stillText).not.toContain("quartz");
    expect(stillText).toContain(`perform-action send hasText=false textLen=0 open=stream#${streamId}`);
    const response = openClaudeRpcStream(RPC);
    const responseLines = await response.push(protoMessage(2, protoString(3, MESSAGE)), "application/proto");
    const responseText = responseLines.join("\n");
    forbid(responseText);
    expect(responseText).toContain(`perform-action response leaves 2.3=${MESSAGE.length}`);
    const closed = await timeline.finish();
    expect(closed.join("\n")).toContain(`stream#${streamId} close`);
    const after = await debugClaudeRpcRequest({
      url: RPC,
      contentType: "application/proto",
      body,
    });
    const afterText = after.join("\n");
    forbid(afterText);
    expect(afterText).not.toContain(`open=stream#${streamId}`);
    await response.finish();
  });

  it("summarizes a long sse stream every 20 events", async () => {
    globalThis.__aiTrafficDebug = true;
    globalThis.__aiTrafficProbe = [PROBE];
    const stream = openClaudeRpcStream(STREAM);
    let body = "";
    for (let i = 0; i < 20; i += 1) body += `data: ${JSON.stringify({ text: MESSAGE })}\n\n`;
    const lines = await stream.push(new TextEncoder().encode(body), "text/event-stream");
    const text = lines.join("\n");
    forbid(text);
    expect(text).toContain("text=static");
    expect(text).toContain("claude-rpc summary method=StreamTimeline events=20 replay=1");
    const done = await stream.finish();
    expect(done.join("\n")).toMatch(/stream#\d+ close/);
    forbid(done.join("\n"));
  });

  it("leaves /completion parsing alone", () => {
    expect(isClaudeRpc("https://claude.ai/api/organizations/o/chat_conversations/1/completion")).toBe(false);
    const raw = `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "hello claude" } })}`;
    expect(extractReply(raw)).toEqual({ text: "hello claude", recognized: true });
  });
});
