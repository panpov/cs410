// Debug-only description of Claude's /claudeai-rpc/ calls.
// Callers must also skip the work when __aiTrafficDebug is not true.
// Lines name methods, lengths, and field paths. They never include message
// text, probe text, or ids.

import { debugProtoLeafIndex, utf8Length } from "./reply-text.js";

const CONNECT_FLAG = new Set([0x00, 0x01, 0x02, 0x03, 0x80, 0x81]);

export function debugClaudeEnabled() {
  return globalThis.__aiTrafficDebug === true;
}

function probeList() {
  const raw = globalThis.__aiTrafficProbe;
  if (typeof raw === "string") return raw ? [raw] : [];
  if (Array.isArray(raw)) return raw.filter((item) => typeof item === "string" && item);
  return [];
}

export function redactDebugText(value) {
  return String(value ?? "")
    .replace(/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g, ":id")
    .replace(/cse_[A-Za-z0-9_-]+/g, ":id")
    .replace(/org_[A-Za-z0-9_-]+/g, ":id");
}

export function redactDebugPath(path) {
  return redactDebugText(path).replace(/(\/(?:organizations|organization|orgs)\/)([^/]+)/g, (full, prefix, segment) => {
    if (segment === ":id") return full;
    if (segment.length >= 8 || /\d/.test(segment) || segment.includes("_")) return prefix + ":id";
    return full;
  });
}

export function isClaudeRpc(url) {
  try {
    return new URL(String(url || ""), "https://claude.ai").pathname.includes("/claudeai-rpc/");
  } catch {
    return String(url || "").includes("/claudeai-rpc/");
  }
}

function pathnameOf(url) {
  try {
    return new URL(String(url || ""), "https://claude.ai").pathname;
  } catch {
    return "";
  }
}

export function rpcMethod(url) {
  const parts = pathnameOf(url).split("/").filter(Boolean);
  const last = parts[parts.length - 1] || "";
  return /^[A-Za-z][A-Za-z0-9._]{0,79}$/.test(last) ? last : "-";
}

function safeType(value) {
  const text = String(value || "").split(";")[0].trim();
  if (/^[A-Za-z0-9!#$&^_.+-]{1,64}\/[A-Za-z0-9!#$&^_.+-]{1,80}$/.test(text)) return text;
  return "-";
}

function safeKey(key, probes) {
  const text = String(key);
  if (probes.some((probe) => text.includes(probe))) return `key(${text.length})`;
  if (/cse_|org_|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-/.test(text)) return `key(${text.length})`;
  if (!/^[A-Za-z0-9_.-]{1,40}$/.test(text)) return `key(${text.length})`;
  return text;
}

function hexPrefix(bytes) {
  if (!bytes || !bytes.length) return "-";
  const n = Math.min(5, bytes.length);
  let out = "";
  for (let i = 0; i < n; i += 1) out += bytes[i].toString(16).padStart(2, "0");
  return out;
}

function readUint32(bytes, offset) {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

// A Connect frame is one flag byte plus a 4-byte big-endian length. A buffer
// parses when one or more of those frames consume it, leaving only a partial
// trailer in `rest`.
export function splitConnect(bytes) {
  if (!bytes || !bytes.length || !CONNECT_FLAG.has(bytes[0])) return null;
  if (bytes.length < 5) return { frames: [], rest: bytes };
  const frames = [];
  let offset = 0;
  while (offset + 5 <= bytes.length) {
    const flags = bytes[offset];
    if (!CONNECT_FLAG.has(flags)) return frames.length ? { frames, rest: bytes.subarray(offset) } : null;
    const len = readUint32(bytes, offset + 1);
    if (len > 8_000_000) return null;
    if (offset + 5 + len > bytes.length) break;
    frames.push({ flags, payload: bytes.subarray(offset + 5, offset + 5 + len) });
    offset += 5 + len;
  }
  if (!frames.length) return { frames: [], rest: bytes };
  return { frames, rest: bytes.subarray(offset) };
}

function gzipMagic(bytes) {
  return bytes && bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

async function gunzip(bytes) {
  if (typeof DecompressionStream !== "function" || typeof Blob !== "function") return null;
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

function shapeJson(value, probes, depth) {
  if (depth > 6) return "…";
  if (value == null) return "null";
  if (typeof value === "number") return "num";
  if (typeof value === "boolean") return "bool";
  if (typeof value === "string") return `str(${value.length})`;
  if (Array.isArray(value)) {
    const shown = value.slice(0, 4).map((item) => shapeJson(item, probes, depth + 1));
    const more = value.length > shown.length ? ",…" : "";
    return `arr(${value.length})[${shown.join(",")}${more}]`;
  }
  if (typeof value === "object") {
    const keys = Object.keys(value);
    const shown = keys.slice(0, 12);
    const more = keys.length > shown.length ? ",…" : "";
    const body = shown.map((key) => `${safeKey(key, probes)}:${shapeJson(value[key], probes, depth + 1)}`).join(",");
    return `{${body}${more}}`;
  }
  return "other";
}

function eachString(value, path, probes, visit, depth) {
  if (depth > 8 || value == null) return;
  if (typeof value === "string") {
    visit(path || "value", value);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      const next = path ? `${path}.${index}` : String(index);
      eachString(item, next, probes, visit, depth + 1);
    });
    return;
  }
  if (typeof value === "object") {
    for (const key of Object.keys(value)) {
      const segment = safeKey(key, probes);
      const next = path ? `${path}.${segment}` : segment;
      eachString(value[key], next, probes, visit, depth + 1);
    }
  }
}

function printable(bytes) {
  if (!bytes || !bytes.length) return false;
  const n = Math.min(bytes.length, 64);
  let odd = 0;
  for (let i = 0; i < n; i += 1) {
    const c = bytes[i];
    if (c === 9 || c === 10 || c === 13) continue;
    if (c < 32 || c > 126) odd += 1;
  }
  return odd <= n * 0.08;
}

async function inspectPayload(bytes, compressed) {
  const probes = probeList();
  const gzip = compressed || gzipMagic(bytes);
  let payload = bytes;
  if (gzip) {
    const inflated = await gunzip(bytes);
    if (!inflated) return { gzip: true, kind: "bin", leaves: [], shape: "", strings: [] };
    payload = inflated;
  }
  const text = new TextDecoder().decode(payload);
  const trimmed = text.trim();
  const strings = [];
  if ((trimmed.startsWith("{") || trimmed.startsWith("[")) && trimmed.length > 1) {
    try {
      const parsed = JSON.parse(trimmed);
      eachString(parsed, "", probes, (path, value) => strings.push({ path, text: value }), 0);
      strings.push({ path: "bytes", text });
      return { gzip, kind: "json", leaves: [], shape: shapeJson(parsed, probes, 0), strings };
    } catch {
      /* not JSON */
    }
  }
  const found = debugProtoLeafIndex(payload);
  if (found.length) {
    const leaves = found.map((leaf) => ({ path: leaf.path, len: leaf.text.length }));
    for (const leaf of found) strings.push({ path: leaf.path, text: leaf.text });
    strings.push({ path: "bytes", text });
    return { gzip, kind: "protobuf", leaves, shape: "", strings };
  }
  strings.push({ path: "bytes", text });
  return { gzip, kind: printable(payload) ? "text" : "bin", leaves: [], shape: "", strings };
}

function probeLines(method, direction, strings, eventSeq) {
  const probes = probeList();
  const lines = [];
  const event = eventSeq == null ? "" : ` event=${eventSeq}`;
  for (const item of strings) {
    probes.forEach((probe, index) => {
      if (!item.text || !item.text.includes(probe)) return;
      lines.push(
        `probe-hit method=${method} path=${item.path} len=${item.text.length} exact=${item.text === probe} probe=${index} direction=${direction}${event}`
      );
    });
  }
  return lines;
}

function field23Len(strings) {
  let best = 0;
  for (const item of strings) {
    if (!item || item.path === "bytes" || !/(?:^|\.)2\.3$/.test(item.path)) continue;
    const size = utf8Length(item.text);
    if (size > best) best = size;
  }
  return best;
}

let nextStreamId = 0;
const openStreamIds = new Set();

function openStreamLabel() {
  if (!openStreamIds.size) return "none";
  return [...openStreamIds].sort((a, b) => a - b).map((id) => `stream#${id}`).join(",");
}

function compactBase64(text) {
  return String(text || "").replace(/\s/g, "");
}

function isBase64Charset(text) {
  const compact = compactBase64(text);
  if (!compact || !/^[A-Za-z0-9+/_-]+=*$/.test(compact)) return false;
  return compact.replace(/=+$/, "").length % 4 !== 1;
}

function decodeBase64(text) {
  const compact = String(text || "").replace(/\s/g, "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = compact.length % 4 === 0 ? compact : compact + "=".repeat((4 - (compact.length % 4)) % 4);
  if (!/^[A-Za-z0-9+/]+=*$/.test(pad)) return null;
  try {
    const bin = atob(pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i) & 0xff;
    return out;
  } catch {
    return null;
  }
}

function parseSseBlock(block) {
  const fields = { event: false, id: false, data: false, retry: false };
  const dataLines = [];
  for (const line of String(block || "").split(/\r?\n/)) {
    if (!line || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const name = (colon === -1 ? line : line.slice(0, colon)).trim().toLowerCase();
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (name === "data") {
      fields.data = true;
      dataLines.push(value);
    } else if (name === "event" || name === "id" || name === "retry") {
      fields[name] = true;
    }
  }
  return { fields, data: dataLines.join("\n") };
}

function takeSseEvents(text) {
  const events = [];
  let rest = text;
  while (rest) {
    const match = /\r?\n\r?\n/.exec(rest);
    if (!match) break;
    events.push(parseSseBlock(rest.slice(0, match.index)));
    rest = rest.slice(match.index + match[0].length);
  }
  return { events, rest };
}

async function classifyEventData(data) {
  const trimmed = String(data || "").trim();
  const rawBytes = new TextEncoder().encode(trimmed);
  const brace = trimmed.startsWith("{") ? "yes" : "no";
  const base64 = isBase64Charset(trimmed);
  const fail = (reason, hexBytes) => ({
    encoding: "other",
    reason,
    hex: hexPrefix(hexBytes || rawBytes),
    brace,
    base64: base64 ? "yes" : "no",
    leaves: [],
    shape: "",
    strings: [],
  });
  if (!trimmed) return fail("empty");
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      const probes = probeList();
      const strings = [];
      eachString(parsed, "", probes, (path, value) => strings.push({ path, text: value }), 0);
      return {
        encoding: "json",
        reason: "",
        hex: "",
        brace,
        base64: "no",
        leaves: [],
        shape: shapeJson(parsed, probes, 0),
        strings,
      };
    } catch {
      if (!base64) return fail("json-parse");
    }
  }
  if (base64 && compactBase64(trimmed).length >= 8) {
    const decoded = decodeBase64(trimmed);
    if (!decoded) return fail("base64-decode");
    const connect = splitConnect(decoded);
    const whole = !!(connect && connect.frames.length && connect.rest.length === 0);
    if (whole) {
      const inspected = [];
      for (const frame of connect.frames) {
        inspected.push(await inspectPayload(frame.payload, (frame.flags & 0x01) === 0x01));
      }
      return {
        encoding: "base64+connect-envelope",
        reason: inspected.some((item) => item.leaves.length) ? "" : "no-leaves",
        hex: inspected.some((item) => item.leaves.length) ? "" : hexPrefix(decoded),
        brace: "no",
        base64: "yes",
        leaves: inspected.flatMap((item) => item.leaves),
        shape: "",
        strings: inspected.flatMap((item) => item.strings),
      };
    }
    const info = await inspectPayload(decoded, gzipMagic(decoded));
    if (info.leaves.length) {
      return {
        encoding: "base64",
        reason: "",
        hex: "",
        brace: "no",
        base64: "yes",
        leaves: info.leaves,
        shape: "",
        strings: info.strings,
      };
    }
    return {
      encoding: "base64",
      reason: "no-leaves",
      hex: hexPrefix(decoded),
      brace: "no",
      base64: "yes",
      leaves: [],
      shape: info.shape,
      strings: info.strings,
    };
  }
  const raw = await inspectPayload(rawBytes, false);
  if (raw.kind === "protobuf" && raw.leaves.length) {
    return {
      encoding: "raw-proto",
      reason: "",
      hex: "",
      brace: "no",
      base64: "no",
      leaves: raw.leaves,
      shape: "",
      strings: raw.strings,
    };
  }
  return fail("unrecognized");
}

function leafText(leaves) {
  if (!leaves.length) return "";
  return leaves.map((leaf) => `${leaf.path}=${leaf.len}`).join(",");
}

function framingOf(bytes, contentType, connect) {
  const type = String(contentType || "").toLowerCase();
  if (type.includes("event-stream")) return "sse";
  if (connect) return "connect";
  if (type.includes("connect") || type.includes("grpc")) return "connect";
  const head = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 80)));
  if (/(^|\n)\s*data:/.test(head)) return "sse";
  const trimmed = head.trimStart();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return head.includes("\n") ? "ndjson" : "json";
  return "bin";
}

function asBytes(body) {
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  return new Uint8Array(0);
}

export async function debugClaudeRpcRequest({ url, contentType, body }) {
  if (!debugClaudeEnabled()) return [];
  const bytes = asBytes(body);
  const method = rpcMethod(url);
  const path = redactDebugPath(pathnameOf(url));
  const connect = splitConnect(bytes);
  const whole = !!(connect && connect.frames.length && connect.rest.length === 0);
  const frames = whole ? connect.frames : [{ flags: 0, payload: bytes }];
  const inspected = [];
  for (const frame of frames) {
    inspected.push(await inspectPayload(frame.payload, whole && (frame.flags & 0x01) === 0x01));
  }
  const gzip = inspected.some((item) => item.gzip);
  const kind = bytes.length === 0 ? "empty" : (inspected.find((item) => item.kind !== "bin") || inspected[0] || { kind: "empty" }).kind;
  const leaves = inspected.flatMap((item) => item.leaves);
  const shapes = inspected.map((item) => item.shape).filter(Boolean);
  const strings = inspected.flatMap((item) => item.strings);
  const lines = [
    `claude-rpc request method=${method} path=${path} type=${safeType(contentType)} kind=${kind} bytes=${bytes.length} hex=${hexPrefix(bytes)} envelope=${whole ? "yes" : "no"} gzip=${gzip ? "yes" : "no"}`,
  ];
  const leavesLine = leafText(leaves);
  if (leavesLine) lines.push(`claude-rpc request leaves ${leavesLine}`);
  if (shapes.length) lines.push(`claude-rpc request shape ${shapes.join(";")}`);
  lines.push(...probeLines(method, "request", strings));
  if (method === "PerformAction") {
    const textLen = field23Len(strings);
    lines.push(`perform-action send hasText=${textLen > 0} textLen=${textLen} open=${openStreamLabel()}`);
  }
  return lines.map(redactDebugText);
}

function concat(left, right) {
  if (!left || !left.length) return right;
  if (!right || !right.length) return left;
  const out = new Uint8Array(left.length + right.length);
  out.set(left, 0);
  out.set(right, left.length);
  return out;
}

function takeLines(bytes) {
  const text = new TextDecoder().decode(bytes);
  const end = text.endsWith("\n") ? text.length : text.lastIndexOf("\n") + 1;
  if (end <= 0) return { lines: [], rest: bytes };
  const complete = text.slice(0, end);
  const restText = text.slice(end);
  const lines = complete.split("\n");
  const rest = restText ? new TextEncoder().encode(restText) : new Uint8Array(0);
  return { lines, rest };
}

// One response stream. push() describes each chunk. finish() adds the growth
// summary and, once a response probe named a field, the best-guess byte size.
export function openClaudeRpcStream(url) {
  if (!debugClaudeEnabled()) {
    nextStreamId = 0;
    openStreamIds.clear();
    return null;
  }
  if (openStreamIds.size === 0) nextStreamId = 0;
  nextStreamId += 1;
  const streamId = nextStreamId;
  openStreamIds.add(streamId);
  const method = rpcMethod(url);
  const path = redactDebugPath(pathnameOf(url));
  const fields = new Map();
  let pending = new Uint8Array(0);
  let ssePending = "";
  const sseDecoder = new TextDecoder();
  let mode = "";
  let chunkNo = 0;
  let eventSeq = 0;
  let answerBytes = 0;
  let summarizedAt = 0;
  let closed = false;
  let chain = Promise.resolve();
  const openLines = [`stream#${streamId} open`].map(redactDebugText);

  const sseFields = new Map();

  function noteField(fieldPath, text) {
    if (!fieldPath || fieldPath === "bytes") return;
    const row = fields.get(fieldPath) || { last: "", chunk: 0, snapshot: false, delta: false, replay: false, seen: false };
    if (row.seen && text === row.last && row.chunk !== chunkNo) row.replay = true;
    else if (row.seen && text !== row.last && text.length > row.last.length && (text.startsWith(row.last) || (row.last && text.includes(row.last)))) row.snapshot = true;
    else if (row.seen && text !== row.last) row.delta = true;
    row.last = text;
    row.chunk = chunkNo;
    row.seen = true;
    fields.set(fieldPath, row);
  }

  function growthKind(fieldPath, text) {
    const row = sseFields.get(fieldPath) || { last: "", seen: false, replay: false };
    let kind = "new";
    if (row.seen) {
      if (text === row.last) {
        kind = "static";
        row.replay = true;
      } else if (text.length > row.last.length && row.last && text.startsWith(row.last)) kind = "grew";
    }
    row.last = text;
    row.seen = true;
    sseFields.set(fieldPath, row);
    return kind;
  }

  function summaryLine() {
    let replay = 0;
    for (const row of sseFields.values()) if (row.replay) replay += 1;
    return `claude-rpc summary method=${method} events=${eventSeq} replay=${replay}`;
  }

  function noteAnswer(fieldPath, text) {
    if (!fieldPath || fieldPath === "bytes") return;
    const size = utf8Length(text);
    if (size >= answerBytes) answerBytes = size;
  }

  async function describe(frameBytes, compressed) {
    const info = await inspectPayload(frameBytes, compressed);
    for (const item of info.strings) {
      noteField(item.path, item.text);
      if (item.path !== "bytes" && probeList().some((probe) => item.text.includes(probe))) noteAnswer(item.path, item.text);
    }
    return info;
  }

  async function consume(contentType) {
    const framing = mode || framingOf(pending, contentType, false);
    mode = framing;
    const events = [];
    if (framing === "connect") {
      const split = splitConnect(pending);
      if (!split) return { events, rest: pending, framing: "bin" };
      if (!split.frames.length) return { events, rest: pending, framing: "connect" };
      pending = split.rest;
      for (const frame of split.frames) events.push(await describe(frame.payload, (frame.flags & 0x01) === 0x01));
      return { events, rest: pending, framing: "connect" };
    }
    if (framing === "sse" || framing === "ndjson") {
      const taken = takeLines(pending);
      pending = taken.rest;
      for (const line of taken.lines) {
        const row = line.trim();
        if (!row) continue;
        let payload = row;
        if (framing === "sse") {
          if (!/^data:/i.test(row)) continue;
          payload = row.replace(/^data:\s*/i, "");
          if (!payload || payload === "[DONE]") continue;
        }
        events.push(await describe(new TextEncoder().encode(payload), false));
      }
      return { events, rest: pending, framing };
    }
    if (framing === "json") {
      const text = new TextDecoder().decode(pending).trim();
      if (!text) return { events, rest: pending, framing };
      try {
        JSON.parse(text);
      } catch {
        return { events, rest: pending, framing };
      }
      events.push(await describe(pending, false));
      pending = new Uint8Array(0);
      return { events, rest: pending, framing };
    }
    if (pending.length) {
      events.push(await describe(pending, false));
      pending = new Uint8Array(0);
    }
    return { events, rest: pending, framing };
  }

  async function logSseEvent(block) {
    const named = block.fields.event || block.fields.id || block.fields.data || block.fields.retry;
    if (!named) return [];
    eventSeq += 1;
    const seq = eventSeq;
    const result = await classifyEventData(block.data);
    const present = ["event", "id", "data", "retry"].filter((name) => block.fields[name]);
    const lines = [
      `claude-rpc event method=${method} seq=${seq} fields=${present.join(",") || "-"} bytes=${utf8Length(block.data)} encoding=${result.encoding}`,
    ];
    if (result.shape) lines.push(`claude-rpc event shape ${result.shape}`);
    const leavesLine = leafText(result.leaves);
    if (leavesLine) lines.push(`claude-rpc event leaves ${leavesLine}`);
    if (method === "PerformAction") lines.push(`perform-action response leaves ${leavesLine || "-"}`);
    if (result.reason) {
      lines.push(`claude-rpc event decode reason=${result.reason} hex=${result.hex} startsWithBrace=${result.brace} base64=${result.base64}`);
    }
    const byPath = new Map();
    for (const item of result.strings) {
      if (!item || !item.path || item.path === "bytes") continue;
      const prev = byPath.get(item.path);
      if (!prev || item.text.length >= prev.length) byPath.set(item.path, item.text);
    }
    const growthParts = [];
    for (const [fieldPath, text] of byPath) {
      growthParts.push(`${fieldPath}=${growthKind(fieldPath, text)}`);
      if (probeList().some((probe) => text.includes(probe))) noteAnswer(fieldPath, text);
    }
    if (growthParts.length) lines.push(`claude-rpc event growth ${growthParts.join(",")}`);
    lines.push(...probeLines(method, "response", [...byPath].map(([fieldPath, text]) => ({ path: fieldPath, text })), seq));
    if (seq % 20 === 0) {
      summarizedAt = seq;
      lines.push(summaryLine());
    }
    return lines.map(redactDebugText);
  }

  function push(chunk, contentType) {
    const run = async () => {
      if (!debugClaudeEnabled()) return [];
      const bytes = asBytes(chunk);
      if (!mode) mode = framingOf(bytes, contentType, splitConnect(bytes) != null);
      if (mode === "sse") {
        ssePending += sseDecoder.decode(bytes, { stream: true });
        const taken = takeSseEvents(ssePending);
        ssePending = taken.rest;
        const lines = [];
        for (const block of taken.events) lines.push(...await logSseEvent(block));
        return lines;
      }
      chunkNo += 1;
      pending = concat(pending, bytes);
      if (pending.length > 2_000_000) pending = pending.subarray(pending.length - 2_000_000);
      const consumed = await consume(contentType);
      const leaves = consumed.events.flatMap((item) => item.leaves);
      const shapes = consumed.events.map((item) => item.shape).filter(Boolean);
      const strings = consumed.events.flatMap((item) => item.strings);
      const gzip = consumed.events.some((item) => item.gzip);
      const lines = [
        `claude-rpc chunk method=${method} path=${path} type=${safeType(contentType)} framing=${consumed.framing} events=${consumed.events.length} gzip=${gzip ? "yes" : "no"}`,
      ];
      const leavesLine = leafText(leaves);
      if (leavesLine) lines.push(`claude-rpc chunk leaves ${leavesLine}`);
      if (method === "PerformAction") lines.push(`perform-action response leaves ${leavesLine || "-"}`);
      if (shapes.length) lines.push(`claude-rpc chunk shape ${shapes.join(";")}`);
      lines.push(...probeLines(method, "response", strings));
      return lines.map(redactDebugText);
    };
    chain = chain.then(run, run);
    return chain;
  }

  function finish() {
    const run = async () => {
      if (!debugClaudeEnabled() || closed) return [];
      closed = true;
      openStreamIds.delete(streamId);
      if (mode === "sse") {
        ssePending += sseDecoder.decode();
        const lines = [];
        if (ssePending.trim()) {
          lines.push(...await logSseEvent(parseSseBlock(ssePending)));
          ssePending = "";
        }
        if (summarizedAt !== eventSeq) lines.push(summaryLine());
        if (answerBytes > 0) lines.push(`claude-rpc-total bytes=${answerBytes}`);
        lines.push(`stream#${streamId} close`);
        return lines.map(redactDebugText);
      }
      if (pending.length) {
        const info = await describe(pending, false);
        pending = new Uint8Array(0);
        for (const item of info.strings) noteField(item.path, item.text);
      }
      let snapshot = false;
      let delta = false;
      let replay = 0;
      for (const row of fields.values()) {
        if (row.snapshot) snapshot = true;
        if (row.delta) delta = true;
        if (row.replay) replay += 1;
      }
      const growth = snapshot && delta ? "mixed" : snapshot ? "snapshot" : delta ? "delta" : "none";
      const lines = [`claude-rpc stream method=${method} growth=${growth} replay=${replay}`];
      if (answerBytes > 0) lines.push(`claude-rpc-total bytes=${answerBytes}`);
      lines.push(`stream#${streamId} close`);
      return lines.map(redactDebugText);
    };
    chain = chain.then(run, run);
    return chain;
  }

  return { push, finish, openLines };
}
