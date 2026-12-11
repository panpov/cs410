// Claude accounts that post to /claudeai-rpc/ instead of /completion.
// The completion parser is not used here. Message text is measured and
// discarded; only byte lengths are reported, and ids stay in this session.

export const ASSISTANT_ID_FROM_REQUEST = false;

const SSE_CAP = 1_000_000;
const MAP_CAP = 4_000;
const TIMELINE_MESSAGES = new Set([
  "1",
  "1.1",
  "1.1.2",
  "1.1.3",
  "1.1.4",
  "1.1.5",
  "1.2",
  "1.10",
  "1.14",
]);
const PROMPT_MESSAGES = new Set(["2"]);

function pathOf(url) {
  try {
    return new URL(String(url || ""), "https://claude.ai").pathname.toLowerCase();
  } catch {
    return String(url || "").toLowerCase();
  }
}

/** @param {string} url @returns {boolean} True for ConversationService/PerformAction. The path has a dot before ConversationService. */
export function isPerformAction(url) {
  return /conversationservice\/performaction\/?$/.test(pathOf(url));
}

/** @param {string} url @returns {boolean} */
export function isStreamTimeline(url) {
  return /conversationservice\/streamtimeline\/?$/.test(pathOf(url));
}

/** @param {Uint8Array} bytes Raw PerformAction body. @returns {string} Hash used only to suppress a duplicate send. Not the text. */
export function promptFingerprint(bytes) {
  let hash = 2166136261;
  const view = bytes || [];
  for (let i = 0; i < view.length; i += 1) {
    hash ^= view[i];
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

// A previous RPC turn that is still waiting and never produced a reply.
export function rpcTurnMissed(turn) {
  return !!(turn && turn.source === "rpc" && turn.awaiting && !turn.reported && !turn.marked);
}

function readVarint(bytes, offset) {
  let value = 0;
  let mult = 1;
  let index = offset;
  while (index < bytes.length) {
    const byte = bytes[index];
    index += 1;
    value += (byte & 0x7f) * mult;
    if ((byte & 0x80) === 0) return [value, index];
    mult *= 128;
    if (mult > Number.MAX_SAFE_INTEGER) return null;
  }
  return null;
}

function readMessage(bytes, path, messages) {
  const fields = new Map();
  let index = 0;
  while (index < bytes.length) {
    const tag = readVarint(bytes, index);
    if (!tag || tag[0] < 8) return null;
    index = tag[1];
    const field = tag[0] >> 3;
    const wire = tag[0] & 7;
    const child = path ? `${path}.${field}` : String(field);
    let entry = null;
    if (wire === 0) {
      const next = readVarint(bytes, index);
      if (!next) return null;
      index = next[1];
      entry = { kind: "varint", value: next[0] };
    } else if (wire === 1) {
      if (index + 8 > bytes.length) return null;
      index += 8;
      entry = { kind: "fixed64", value: null };
    } else if (wire === 5) {
      if (index + 4 > bytes.length) return null;
      index += 4;
      entry = { kind: "fixed32", value: null };
    } else if (wire === 2) {
      const len = readVarint(bytes, index);
      if (!len) return null;
      index = len[1];
      const size = len[0];
      if (size < 0 || index + size > bytes.length) return null;
      const slice = bytes.subarray(index, index + size);
      index += size;
      if (messages.has(child)) {
        const nested = readMessage(slice, child, messages);
        if (!nested) return null;
        entry = { kind: "message", value: nested };
      } else {
        entry = { kind: "bytes", value: slice };
      }
    } else {
      return null;
    }
    const list = fields.get(field);
    if (list) list.push(entry);
    else fields.set(field, [entry]);
  }
  return fields;
}

function first(fields, number, kind) {
  const list = fields && fields.get(number);
  if (!list) return null;
  for (const entry of list) if (entry.kind === kind) return entry.value;
  return null;
}

function messagesOf(fields, number) {
  const list = fields && fields.get(number);
  if (!list) return [];
  return list.filter((entry) => entry.kind === "message").map((entry) => entry.value);
}

function byteLen(fields, number) {
  const slice = first(fields, number, "bytes");
  return slice ? slice.length : null;
}

function textKey(fields, number) {
  const slice = first(fields, number, "bytes");
  if (!slice || !slice.length) return "";
  return new TextDecoder().decode(slice);
}

function otherFields(fields, skip) {
  const out = [];
  if (!fields) return out;
  for (const [number, list] of fields) {
    if (skip.has(number)) continue;
    for (const entry of list) out.push(`1.1.5.${number}:${entry.kind}`);
  }
  return out;
}

/** @param {Uint8Array} bytes @param {string} dotted @param {Set<string>} schema @returns {number} Length of that field, or 0. */
export function fieldByteLength(bytes, dotted, schema) {
  const messages = schema === "prompt" ? PROMPT_MESSAGES : TIMELINE_MESSAGES;
  const root = readMessage(bytes, "", messages);
  if (!root) return null;
  const parts = String(dotted || "").split(".").filter(Boolean).map(Number);
  let fields = root;
  for (let i = 0; i < parts.length; i += 1) {
    const number = parts[i];
    if (i === parts.length - 1) {
      const slice = first(fields, number, "bytes");
      return slice ? slice.length : null;
    }
    fields = first(fields, number, "message");
    if (!fields) return null;
  }
  return null;
}

function promptFields(bytes) {
  if (!bytes || !bytes.length) return { parsed: false, textBytes: 0, human: "", assistant: "" };
  const root = readMessage(bytes, "", PROMPT_MESSAGES);
  if (!root) return { parsed: false, textBytes: 0, human: "", assistant: "" };
  const inner = first(root, 2, "message");
  if (!inner) return { parsed: true, textBytes: 0, human: "", assistant: "" };
  return {
    parsed: true,
    textBytes: byteLen(inner, 3) || 0,
    human: textKey(inner, 1),
    assistant: textKey(inner, 2),
  };
}

/**
 * @param {Uint8Array} bytes Raw PerformAction body. Not decoded as text.
 * @returns {{recognized: boolean, bytes: number, parsed: boolean}} Field 2.3 length. No text and no ids.
 */
export function extractPromptInputBytes(bytes) {
  const read = promptFields(bytes instanceof Uint8Array ? bytes : asBytes(bytes));
  if (!read.parsed) return { recognized: false, bytes: 0, parsed: false };
  if (!read.textBytes) return { recognized: false, bytes: 0, parsed: true };
  return { recognized: true, bytes: read.textBytes, parsed: true };
}

function asBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return new Uint8Array(0);
}

function decodeBase64(text) {
  const compact = String(text || "").replace(/\s/g, "").replace(/-/g, "+").replace(/_/g, "/");
  if (compact.length < 4) return null;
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

function readUint32(bytes, offset) {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function oneEnvelope(bytes) {
  if (!bytes || bytes.length < 5) return null;
  const flag = bytes[0];
  const size = readUint32(bytes, 1);
  if (size < 0 || bytes.length < 5 + size) return null;
  return { flag, payload: bytes.subarray(5, 5 + size) };
}

async function gunzip(bytes) {
  if (typeof DecompressionStream !== "function") return null;
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

function remember(map, key, value) {
  if (!key) return;
  if (!map.has(key) && map.size >= MAP_CAP) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
  map.set(key, value);
}

/**
 * @param {{onTotal?: (total: number) => void}} [hooks] onTotal receives the cumulative assistant byte count for this turn.
 * @returns {object} push, finish, beginTurn, setSource, assistantBytes, observedBytes, debugLines, reported.
 * debugLines is empty unless window.__aiTrafficDebug is true.
 */
export function createClaudeRpcSession(hooks = {}) {
  const messages = new Map();
  const groups = new Map();
  const blocks = new Map();
  const textCursors = new Set();
  let baseline = new Set();
  let source = "";
  let turn = 0;
  let observed = 0;
  let snapshots = 0;
  let deltas = 0;
  let reported = 0;
  let pending = "";
  const decoder = new TextDecoder();
  let chain = Promise.resolve();
  const reportedTotals = [];
  let performLine = "";

  function debugOn() {
    return globalThis.__aiTrafficDebug === true;
  }

  function roleOf(block) {
    let messageId = block.messageId || "";
    if (!messageId && block.groupId) messageId = groups.get(block.groupId) || "";
    if (messageId) block.messageId = messageId;
    if (!messageId || !messages.has(messageId)) return null;
    return messages.get(messageId).role;
  }

  function eligible(block) {
    const role = roleOf(block);
    return role === 2 && block.messageId && !baseline.has(block.messageId);
  }

  function blockFor(id) {
    if (!id) return null;
    let block = blocks.get(id);
    if (!block) {
      block = {
        id,
        bytes: 0,
        deltaBytes: 0,
        counter: null,
        groupId: "",
        messageId: "",
        snapshotVsDelta: "none",
        other: [],
        pending: null,
        turn: 0,
      };
      remember(blocks, id, block);
    }
    return block;
  }

  function compare(len, deltaBytes) {
    if (len > deltaBytes) return "ahead";
    if (len === deltaBytes) return "equal";
    return "behind";
  }

  function applySnapshot(block, len, counter) {
    block.turn = turn;
    block.snapshotVsDelta = compare(len, block.deltaBytes);
    if (counter != null && block.counter != null && counter < block.counter) return;
    if (len < block.bytes) return;
    block.bytes = len;
    if (counter != null) block.counter = counter;
  }

  function applyDelta(block, len) {
    if (!len) return;
    block.turn = turn;
    block.bytes += len;
    block.deltaBytes += len;
  }

  function learnMessage(fields) {
    const id = textKey(fields, 1);
    if (!id) return;
    const role = first(fields, 3, "varint");
    const row = messages.get(id) || { role: null };
    if (role === 1 || role === 2) row.role = role;
    remember(messages, id, row);
  }

  function learnGroup(fields) {
    const id = textKey(fields, 1);
    const messageId = textKey(fields, 2);
    if (id && messageId) remember(groups, id, messageId);
  }

  function learnSnapshot(fields) {
    const human = textKey(fields, 23);
    const assistant = textKey(fields, 24);
    if (human && !messages.has(human)) remember(messages, human, { role: 1 });
    if (assistant && !messages.has(assistant)) remember(messages, assistant, { role: 2 });
  }

  function noteBlock(fields, fromSnapshot) {
    const id = textKey(fields, 1);
    const block = blockFor(id);
    if (!block) return false;
    const groupId = textKey(fields, 2);
    if (groupId) block.groupId = groupId;
    const extras = otherFields(fields, new Set([1, 2, 9, 24]));
    if (extras.length) block.other = extras;
    const len = byteLen(fields, 9);
    const counter = first(fields, 24, "varint");
    if (len == null) return false;
    block.turn = turn;
    if (fromSnapshot && !eligible(block)) {
      if (roleOf(block) == null) block.pending = { len, counter };
      return true;
    }
    applySnapshot(block, len, counter);
    return true;
  }

  function noteDelta(fields, fromSnapshot) {
    const id = textKey(fields, 1);
    const block = blockFor(id);
    if (!block) return false;
    const len = byteLen(fields, 2);
    if (!len) return false;
    block.turn = turn;
    if (fromSnapshot && !eligible(block)) {
      if (roleOf(block) == null) block.pendingDelta = (block.pendingDelta || 0) + len;
      return true;
    }
    applyDelta(block, len);
    return true;
  }

  function flushPending() {
    for (const block of blocks.values()) {
      if (!eligible(block)) continue;
      if (block.pending) {
        applySnapshot(block, block.pending.len, block.pending.counter);
        block.pending = null;
      }
      if (block.pendingDelta) {
        applyDelta(block, block.pendingDelta);
        block.pendingDelta = 0;
      }
    }
  }

  function assistantBytes() {
    if (source !== "rpc") return 0;
    let total = 0;
    for (const block of blocks.values()) {
      if (block.turn !== turn || !eligible(block)) continue;
      total += block.bytes;
    }
    return total;
  }

  function publish() {
    if (source !== "rpc") return;
    const total = assistantBytes();
    if (total === reported) return;
    reported = total;
    reportedTotals.push(total);
    if (typeof hooks.onTotal === "function") hooks.onTotal(total);
  }

  function classify() {
    let counted = 0;
    let human = 0;
    let unknown = 0;
    let old = 0;
    for (const block of blocks.values()) {
      if (block.turn !== turn) continue;
      const role = roleOf(block);
      if (role === 1) human += 1;
      else if (role !== 2) unknown += 1;
      else if (!block.messageId || baseline.has(block.messageId)) old += 1;
      else counted += 1;
    }
    return { counted, human, unknown, old };
  }

  function applyPayload(fields) {
    const wrappers = messagesOf(fields, 1);
    let sawSnapshot = false;
    let appliedText = false;
    let cursor = "";
    for (const wrap of wrappers) {
      for (const snapshot of messagesOf(wrap, 1).flatMap((record) => messagesOf(record, 2))) {
        sawSnapshot = true;
        learnSnapshot(snapshot);
      }
      for (const record of messagesOf(wrap, 1)) {
        for (const message of messagesOf(record, 3)) learnMessage(message);
        for (const group of messagesOf(record, 4)) learnGroup(group);
      }
      const cursorNode = first(wrap, 10, "message");
      if (cursorNode) cursor = textKey(cursorNode, 1);
    }
    const skipText = !!(cursor && textCursors.has(cursor));
    if (!skipText) {
      for (const wrap of wrappers) {
        for (const record of messagesOf(wrap, 1)) {
          for (const blockFields of messagesOf(record, 5)) {
            if (noteBlock(blockFields, sawSnapshot)) {
              snapshots += 1;
              appliedText = true;
            }
          }
        }
        for (const delta of messagesOf(wrap, 2)) {
          if (noteDelta(delta, sawSnapshot)) {
            deltas += 1;
            appliedText = true;
          }
        }
      }
      flushPending();
      if (cursor && appliedText) {
        if (textCursors.size >= MAP_CAP) textCursors.clear();
        textCursors.add(cursor);
      }
    }
    publish();
  }

  async function handleLine(line) {
    const trimmed = line.replace(/\r$/, "");
    if (!/^data:/i.test(trimmed)) return;
    let value = trimmed.slice(5);
    if (value.startsWith(" ")) value = value.slice(1);
    if (!value || value === "[DONE]") return;
    const decoded = decodeBase64(value);
    if (!decoded) return;
    const frame = oneEnvelope(decoded);
    if (!frame || frame.flag === 2) return;
    let payload = frame.payload;
    if (frame.flag === 1) {
      payload = await gunzip(frame.payload);
      if (!payload) return;
    } else if (frame.flag !== 0) {
      return;
    }
    observed += payload.length;
    const fields = readMessage(payload, "", TIMELINE_MESSAGES);
    if (!fields) return;
    applyPayload(fields);
  }

  function takeLines(text) {
    const lines = [];
    let rest = text;
    while (rest) {
      const nl = rest.indexOf("\n");
      if (nl < 0) break;
      lines.push(rest.slice(0, nl));
      rest = rest.slice(nl + 1);
    }
    return { lines, rest };
  }

  function push(chunk) {
    const run = async () => {
      try {
        const bytes = asBytes(chunk);
        pending += decoder.decode(bytes, { stream: true });
        if (pending.length > SSE_CAP) pending = pending.slice(-SSE_CAP);
        const taken = takeLines(pending);
        pending = taken.rest;
        for (const line of taken.lines) await handleLine(line);
      } catch {
        /* a bad frame must not break the page */
      }
    };
    chain = chain.then(run, run);
    return chain;
  }

  function finish() {
    const run = async () => {
      try {
        pending += decoder.decode();
        const taken = takeLines(pending);
        pending = "";
        for (const line of taken.lines) await handleLine(line);
      } catch {
        pending = "";
      }
    };
    chain = chain.then(run, run);
    return chain;
  }

  function beginTurn(bytes) {
    const info = promptFields(asBytes(bytes));
    turn += 1;
    baseline = new Set(messages.keys());
    observed = 0;
    snapshots = 0;
    deltas = 0;
    reported = 0;
    source = "rpc";
    if (ASSISTANT_ID_FROM_REQUEST && info.assistant) {
      const row = messages.get(info.assistant) || { role: null };
      row.role = 2;
      remember(messages, info.assistant, row);
      baseline.delete(info.assistant);
    }
    let humanMatch = false;
    let assistantMatch = false;
    if (info.human && messages.get(info.human) && messages.get(info.human).role === 1) humanMatch = true;
    if (info.assistant && messages.get(info.assistant) && messages.get(info.assistant).role === 2) assistantMatch = true;
    if (debugOn()) {
      performLine = `claude-rpc perform-action humanMatch=${humanMatch} assistantMatch=${assistantMatch} hasText=${info.textBytes > 0} textLen=${info.textBytes}`;
    }
    return info;
  }

  function setSource(next) {
    source = next === "rpc" || next === "completion" ? next : "";
  }

  return {
    push,
    finish,
    beginTurn,
    setSource,
    assistantBytes,
    observedBytes() {
      return observed;
    },
    debugLines() {
      if (!debugOn()) return [];
      const rows = classify();
      const lines = [];
      if (performLine) lines.push(performLine);
      lines.push(
        `claude-rpc turn bytes=${assistantBytes()} blocks=${rows.counted} skipHuman=${rows.human} skipUnknown=${rows.unknown} skipBaseline=${rows.old} snapshots=${snapshots} deltas=${deltas}`
      );
      let index = 0;
      for (const block of blocks.values()) {
        if (block.turn !== turn) continue;
        const other = block.other.length ? block.other.join(",") : "-";
        lines.push(`claude-rpc block index=${index} snapshot=${block.snapshotVsDelta} other=${other}`);
        index += 1;
        if (index >= 20) break;
      }
      return lines;
    },
    reported() {
      return reportedTotals.slice();
    },
  };
}
