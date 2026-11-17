// Pull user/assistant text out of chatbot request and response bodies.
// Callers keep the text only long enough to measure it. Nothing here is stored.

const encoder = new TextEncoder();

function utf8Length(value) {
  return encoder.encode(String(value ?? "")).length;
}

function pushOp(ops, kind, text) {
  if (typeof text !== "string" || !text) return;
  ops.push({ kind, text });
}

function partText(part) {
  if (typeof part === "string") return part;
  if (part && typeof part.text === "string") return part.text;
  return "";
}

function isContentPart(path) {
  return /^\/message\/content\/parts\/\d+$/.test(path || "");
}

// Returns true when this value contained a known reply shape.
function opsFromValue(value, ops, depth) {
  if (depth > 14 || value == null) return false;

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length > 1 && (trimmed[0] === "{" || trimmed[0] === "[")) {
      try {
        return opsFromValue(JSON.parse(trimmed), ops, depth + 1);
      } catch {
        return false;
      }
    }
    return false;
  }

  if (Array.isArray(value)) {
    let matched = false;
    for (const item of value) matched = opsFromValue(item, ops, depth + 1) || matched;
    return matched;
  }

  if (typeof value !== "object") return false;

  const deltaText = value.delta && typeof value.delta.text === "string" ? value.delta.text : "";
  const deltaType = (value.delta && value.delta.type) || value.type || "";
  if (deltaText && /text_delta|content_block/.test(String(deltaType))) {
    pushOp(ops, "add", deltaText);
    return true;
  }

  if (Array.isArray(value.choices)) {
    let matched = false;
    for (const choice of value.choices) {
      const content = choice && choice.delta && typeof choice.delta.content === "string"
        ? choice.delta.content
        : choice && choice.message && typeof choice.message.content === "string"
          ? choice.message.content
          : "";
      if (content) {
        pushOp(ops, "add", content);
        matched = true;
      }
    }
    if (matched) return true;
  }

  if (typeof value.completion === "string" && value.completion) {
    pushOp(ops, "add", value.completion);
    return true;
  }

  if (typeof value.v === "string") {
    const path = String(value.p || "");
    if (!path || /parts|content|text/i.test(path)) {
      pushOp(ops, value.o === "replace" ? "set" : "add", value.v);
      return true;
    }
  }

  if (Array.isArray(value.v)) {
    let matched = false;
    for (const item of value.v) matched = opsFromValue(item, ops, depth + 1) || matched;
    if (matched) return true;
  }

  let matched = false;

  const parts = value.message && value.message.content && value.message.content.parts;
  if (Array.isArray(parts)) {
    pushOp(ops, "set", parts.map(partText).join(""));
    matched = true;
  }

  if (Array.isArray(value.candidates)) {
    for (const candidate of value.candidates) {
      const chunks = candidate && candidate.content && candidate.content.parts;
      if (!Array.isArray(chunks)) continue;
      for (const part of chunks) {
        if (part && typeof part.text === "string" && part.text) {
          pushOp(ops, "auto", part.text);
          matched = true;
        }
      }
    }
  }

  if (Array.isArray(value.content)) {
    for (const block of value.content) {
      if (block && block.type === "text" && typeof block.text === "string" && block.text) {
        pushOp(ops, "add", block.text);
        matched = true;
      }
    }
  }

  if (value.v && typeof value.v === "object") {
    matched = opsFromValue(value.v, ops, depth + 1) || matched;
  }

  return matched;
}

function opsFromRaw(raw) {
  const text = String(raw || "");
  const ops = [];
  let sawData = false;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.toLowerCase().startsWith("data:")) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    sawData = true;
    try {
      opsFromValue(JSON.parse(payload), ops, 0);
    } catch {
      /* keep going; one bad event should not drop the rest */
    }
  }
  if (sawData && ops.length) return ops;

  const body = text.trim().replace(/^\)\]\}',?\s*/, "");
  if (body.startsWith("{") || body.startsWith("[")) {
    try {
      const whole = [];
      if (opsFromValue(JSON.parse(body), whole, 0)) return whole;
    } catch {
      /* try one JSON value per line */
    }
  }

  const lines = [];
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim().replace(/^\)\]\}',?\s*/, "");
    if (!trimmed || (trimmed[0] !== "{" && trimmed[0] !== "[")) continue;
    try {
      opsFromValue(JSON.parse(trimmed), lines, 0);
    } catch {
      /* skip non-json lines */
    }
  }
  return lines;
}

function mergeOps(ops) {
  let acc = "";
  for (const op of ops) {
    const piece = op.text || "";
    if (!piece) continue;
    if (op.kind === "add") {
      acc += piece;
      continue;
    }
    if (op.kind === "set") {
      if (piece.length >= acc.length) acc = piece;
      continue;
    }
    if (acc && piece.startsWith(acc)) {
      if (piece.length > acc.length) acc = piece;
      continue;
    }
    acc += piece;
  }
  return acc;
}

// ChatGPT's live stream is JSON-pointer deltas. Later events omit p/o and
// inherit them. The same socket also replays user and system messages; only
// the assistant part text is the reply. A handoff puts that SSE inside
// payload.payload.encoded_item on a websocket frame.
function findEncodedItem(value, depth) {
  if (depth > 8 || value == null) return "";
  if (typeof value === "string") return "";
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findEncodedItem(item, depth + 1);
      if (found) return found;
    }
    return "";
  }
  if (typeof value !== "object") return "";
  if (typeof value.encoded_item === "string" && value.encoded_item.includes("data:")) return value.encoded_item;
  for (const item of Object.values(value)) {
    const found = findEncodedItem(item, depth + 1);
    if (found) return found;
  }
  return "";
}

function applyChatgpt(value, acc, lastPath) {
  let saw = false;
  if (Array.isArray(value)) {
    for (const item of value) {
      const next = applyChatgpt(item, acc, lastPath);
      acc = next.acc;
      lastPath = next.lastPath;
      saw = saw || next.saw;
    }
    return { acc, lastPath, saw };
  }
  if (!value || typeof value !== "object") return { acc, lastPath, saw };

  if (value.o === "patch" && Array.isArray(value.v)) {
    const next = applyChatgpt(value.v, acc, lastPath);
    return { acc: next.acc, lastPath: next.lastPath, saw: next.saw };
  }

  const path = typeof value.p === "string" ? value.p : "";
  const op = value.o;
  const v = value.v;
  // An explicit path replaces the inherited one, including a status path that
  // should not swallow the next text fragment.
  if (path) lastPath = path;

  if (!path && op == null && typeof v === "string" && isContentPart(lastPath)) {
    return { acc: acc + v, lastPath, saw: true };
  }

  if (isContentPart(path) && typeof v === "string") {
    if (op === "replace") return { acc: v, lastPath, saw: true };
    return { acc: acc + v, lastPath, saw: true };
  }

  const message = (v && typeof v === "object" && v.message) || value.message;
  if (message && typeof message === "object") {
    const role = (message.author && message.author.role) || message.role || "";
    if (role && role !== "assistant") return { acc, lastPath, saw };
    const parts = message.content && message.content.parts;
    if (Array.isArray(parts)) {
      const piece = parts.map(partText).join("");
      if (piece && piece.length >= acc.length) acc = piece;
      if (piece) saw = true;
    }
    return { acc, lastPath, saw };
  }

  if (v && typeof v === "object") return applyChatgpt(v, acc, lastPath);
  return { acc, lastPath, saw };
}

function chatgptDataEvents(raw) {
  let acc = "";
  let lastPath = "";
  let saw = false;
  for (const line of String(raw || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.toLowerCase().startsWith("data:")) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    let value;
    try {
      value = JSON.parse(payload);
    } catch {
      continue;
    }
    const next = applyChatgpt(value, acc, lastPath);
    acc = next.acc;
    lastPath = next.lastPath;
    saw = saw || next.saw;
  }
  return saw ? acc : "";
}

function chatgptReplyText(raw) {
  const text = String(raw || "");
  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const encoded = findEncodedItem(JSON.parse(trimmed), 0);
      if (encoded) {
        const inner = chatgptDataEvents(encoded);
        if (inner) return inner;
      }
    } catch {
      /* not a websocket envelope */
    }
  }
  const fromEvents = chatgptDataEvents(text);
  if (fromEvents) return fromEvents;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const next = applyChatgpt(JSON.parse(trimmed), "", "");
      if (next.saw) return next.acc;
    } catch {
      /* fall through */
    }
  }
  return "";
}

function candidateText(part) {
  if (!Array.isArray(part)) return "";
  const values = part[1];
  if (typeof values === "string") return values.trim() ? values : "";
  if (Array.isArray(values) && typeof values[0] === "string" && values[0].trim()) return values[0];
  return "";
}

function geminiPayloadText(payload) {
  const group = Array.isArray(payload) ? payload[4] : null;
  if (!Array.isArray(group) || !group.length) return "";
  // Drafts are separate candidates. The web UI shows the first one, and each
  // chunk repeats it in full, so the longest first-candidate snapshot wins.
  return candidateText(group[0]);
}

function safeJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function considerGemini(node, depth, state) {
  if (depth > 16 || node == null) return;
  if (typeof node === "string") {
    const trimmed = node.trim();
    if (trimmed.length > 1 && (trimmed[0] === "[" || trimmed[0] === "{")) {
      try {
        considerGemini(JSON.parse(trimmed), depth + 1, state);
      } catch {
        /* not a nested payload */
      }
    }
    return;
  }
  if (!Array.isArray(node)) return;
  if (node[0] === "wrb.fr") {
    const piece = geminiPayloadText(node[2] && typeof node[2] === "string" ? safeJson(node[2]) : node[2]);
    if (piece && piece.length >= state.best.length) state.best = piece;
  }
  for (const item of node) considerGemini(item, depth + 1, state);
}

function geminiReplyText(raw) {
  const text = String(raw || "").replace(/^\)\]\}'\s*/, "");
  const state = { best: "" };
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || (trimmed[0] !== "[" && trimmed[0] !== "{")) continue;
    try {
      considerGemini(JSON.parse(trimmed), 0, state);
    } catch {
      /* length prefixes and partial chunks are normal */
    }
  }
  if (!state.best) {
    for (const piece of embeddedTexts(text)) considerGemini(piece, 0, state);
  }
  return state.best;
}

// SSE text to append to a socket buffer. One websocket frame often holds only
// the next inherited deltas, so the path from the previous frame has to stay.
function takeStreamText(raw) {
  const text = String(raw || "");
  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const encoded = findEncodedItem(JSON.parse(trimmed), 0);
      if (encoded) return encoded;
    } catch {
      /* not an envelope */
    }
  }
  if (trimmed.includes("data:")) return text;
  return "";
}

function extractReply(raw) {
  const gpt = chatgptReplyText(raw);
  if (gpt) return { text: gpt, recognized: true };
  const channel = readGeminiChannel(raw).text;
  const ops = opsFromRaw(raw);
  const generic = ops.length ? mergeOps(ops) : "";
  const gemini = geminiReplyText(raw);
  const best = [channel, gemini, generic].reduce((longest, piece) => (piece && piece.length > longest.length ? piece : longest), "");
  if (!best) return { text: "", recognized: false };
  return { text: best, recognized: true };
}

// GET /backend-api/conversation/{id} after a handoff. current_node is the
// visible turn; older mapping entries are history and must not be counted.
function extractLatestAssistant(raw) {
  let parsed;
  try {
    parsed = JSON.parse(String(raw || ""));
  } catch {
    return "";
  }
  if (!parsed || typeof parsed !== "object" || !parsed.current_node || !parsed.mapping) return "";
  const node = parsed.mapping[parsed.current_node];
  const message = node && node.message;
  if (!message || typeof message !== "object") return "";
  const role = (message.author && message.author.role) || message.role || "";
  if (role !== "assistant") return "";
  const parts = message.content && message.content.parts;
  if (!Array.isArray(parts)) return "";
  return parts.map(partText).join("");
}

function findGeminiPrompt(node, depth) {
  if (depth > 14 || node == null) return "";
  if (typeof node === "string") {
    const trimmed = node.trim();
    if (!trimmed || (trimmed[0] !== "[" && trimmed[0] !== "{")) return "";
    try {
      return findGeminiPrompt(JSON.parse(trimmed), depth + 1);
    } catch {
      return "";
    }
  }
  if (!Array.isArray(node)) return "";
  // StreamGenerate / processSession message slot: [prompt, 0, null, images, ...].
  if (
    typeof node[0] === "string" &&
    node[0].trim() &&
    (node[1] === 0 || node[1] === 1) &&
    node.length >= 5
  ) {
    return node[0];
  }
  // Older inner list: [[prompt], null, null]. Kept narrow so id tuples miss it.
  if (
    Array.isArray(node[0]) &&
    node[0].length === 1 &&
    typeof node[0][0] === "string" &&
    node[0][0].trim() &&
    node.length >= 2 &&
    node.length <= 4
  ) {
    return node[0][0];
  }
  for (const item of node) {
    const found = findGeminiPrompt(item, depth + 1);
    if (found) return found;
  }
  return "";
}

function readVarint(bytes, index) {
  let value = 0;
  let shift = 0;
  let i = index;
  while (i < bytes.length && shift < 35) {
    const byte = bytes[i++];
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return [value, i];
    shift += 7;
  }
  return null;
}

function textIfPrintable(bytes) {
  if (!bytes || !bytes.length || bytes.length > 200_000) return "";
  let odd = 0;
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (c === 9 || c === 10 || c === 13) continue;
    if (c < 32 || c === 127) odd += 1;
  }
  if (odd > bytes.length * 0.08) return "";
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return "";
  }
}

function protoStrings(bytes, depth, out) {
  if (depth > 6 || !bytes || bytes.length > 2_000_000 || out.length > 80) return;
  let i = 0;
  while (i < bytes.length && out.length < 80) {
    const tag = readVarint(bytes, i);
    if (!tag || tag[0] < 8) return;
    i = tag[1];
    const wire = tag[0] & 7;
    if (wire === 0) {
      const next = readVarint(bytes, i);
      if (!next) return;
      i = next[1];
    } else if (wire === 1) {
      if (i + 8 > bytes.length) return;
      i += 8;
    } else if (wire === 5) {
      if (i + 4 > bytes.length) return;
      i += 4;
    } else if (wire === 2) {
      const len = readVarint(bytes, i);
      if (!len) return;
      i = len[1];
      const size = len[0];
      if (size < 0 || i + size > bytes.length) return;
      const slice = bytes.subarray(i, i + size);
      i += size;
      const text = textIfPrintable(slice);
      if (text) out.push(text);
      if (slice.length > 1) protoStrings(slice, depth + 1, out);
    } else {
      return;
    }
  }
}

function decodeBase64(value) {
  const cleaned = String(value || "").replace(/\s/g, "").replace(/-/g, "+").replace(/_/g, "/");
  if (cleaned.length < 8 || cleaned.length % 4 === 1) return null;
  if (!/^[A-Za-z0-9+/]+=*$/.test(cleaned)) return null;
  try {
    const bin = atob(cleaned);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function embeddedTexts(raw) {
  const out = [];
  const text = String(raw || "");
  const bytes = decodeBase64(text);
  if (bytes) protoStrings(bytes, 0, out);
  const pattern = /[A-Za-z0-9+/_-]{80,}={0,2}/g;
  let match;
  while ((match = pattern.exec(text)) && out.length < 80) {
    const decoded = decodeBase64(match[0]);
    if (!decoded) continue;
    const asText = textIfPrintable(decoded);
    if (asText) out.push(asText);
    protoStrings(decoded, 0, out);
  }
  return out;
}

function isMetadataText(text) {
  const value = String(text || "").trim();
  if (!value) return true;
  if (/^https?:\/\//i.test(value)) return true;
  if (/^boq[_-]/i.test(value)) return true;
  if (/^[a-z]{2}(-[A-Z]{2})?$/.test(value)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f-]{8,}$/i.test(value)) return true;
  if (/^[0-9a-f]{8,}$/i.test(value)) return true;
  if (/^[A-Za-z0-9_.:/+-]{12,}$/.test(value)) return true;
  return !/[A-Za-z0-9]/.test(value);
}

// Leaf strings with their field path. A printable parent is not a leaf when
// the bytes are themselves a protobuf message, which is how the user text is
// wrapped inside processSession.
function protoLeaves(bytes) {
  const out = [];
  function walk(view, path, depth) {
    if (depth > 8 || !view || !view.length || out.length > 100) return false;
    let index = 0;
    let parsed = false;
    while (index < view.length && out.length < 100) {
      const tag = readVarint(view, index);
      if (!tag || tag[0] < 8) return parsed;
      index = tag[1];
      const field = tag[0] >> 3;
      const wire = tag[0] & 7;
      const nextPath = path ? `${path}.${field}` : String(field);
      if (wire === 0) {
        const next = readVarint(view, index);
        if (!next) return parsed;
        index = next[1];
        parsed = true;
      } else if (wire === 1) {
        if (index + 8 > view.length) return parsed;
        index += 8;
        parsed = true;
      } else if (wire === 5) {
        if (index + 4 > view.length) return parsed;
        index += 4;
        parsed = true;
      } else if (wire === 2) {
        const len = readVarint(view, index);
        if (!len) return parsed;
        index = len[1];
        const size = len[0];
        if (size < 0 || index + size > view.length) return parsed;
        const slice = view.subarray(index, index + size);
        index += size;
        parsed = true;
        const before = out.length;
        if (slice.length > 1) walk(slice, nextPath, depth + 1);
        // A user sentence can start with a byte that looks like a protobuf tag.
        // Keep the printable text when the nested walk found no string of its own.
        if (out.length === before) {
          const text = textIfPrintable(slice);
          if (text && text.trim()) out.push({ path: nextPath, text: text.trim() });
        }
      } else {
        return parsed;
      }
    }
    return parsed;
  }
  walk(bytes, "", 0);
  return out;
}

function usableLeaves(leaves) {
  return leaves.filter((leaf) => leaf.text && !isMetadataText(leaf.text) && leaf.text.length <= 200_000);
}

// Warm channel: the user turn is its own small packet at 2.9.1.
// Cold channel: the same text sits in the generate payload at *.72.1.
function userSlot(leaves) {
  const usable = usableLeaves(leaves);
  const direct = usable.filter((leaf) => leaf.path === "2.9.1");
  if (direct.length) return direct[direct.length - 1].text;
  const cold = usable.filter((leaf) => leaf.path.endsWith("72.1"));
  if (cold.length) return cold[cold.length - 1].text;
  return "";
}

// The backchannel repeats the visible answer at *.5.2.1. Another copy lives
// beside it; counting both would double the output tokens.
function replySlot(leaves) {
  const usable = usableLeaves(leaves);
  const preferred = usable.filter((leaf) => leaf.path.endsWith("5.2.1"));
  const pool = preferred.length
    ? preferred
    : usable.filter((leaf) => leaf.text.includes(" ") || leaf.text.length <= 80);
  if (!pool.length) return "";
  return pool.reduce((best, leaf) => (leaf.text.length >= best.length ? leaf.text : best), "");
}

function promptFromEncoded(value) {
  const direct = findGeminiPrompt(value, 0);
  if (direct) return direct;
  for (const piece of embeddedTexts(value)) {
    const found = findGeminiPrompt(piece, 0);
    if (found) return found;
  }
  const bytes = decodeBase64(value);
  if (bytes) {
    const slot = userSlot(protoLeaves(bytes));
    if (slot) return slot;
  }
  return "";
}

function geminiPromptText(bodyText) {
  const text = String(bodyText || "");
  if (text.includes("f.req=") || text.includes("req0___data__=") || text.includes("req0_data=")) {
    try {
      const params = new URLSearchParams(text);
      const encoded = params.get("req0___data__") || params.get("req0_data") || "";
      if (encoded) {
        const found = promptFromEncoded(encoded);
        if (found) return found;
      }
      const freq = params.get("f.req") || "";
      if (freq) {
        const found = findGeminiPrompt(freq, 0);
        if (found) return found;
      }
    } catch {
      /* not a form body */
    }
  }
  return findGeminiPrompt(text, 0);
}

function userTurnText(parsed) {
  if (!parsed || typeof parsed !== "object") return "";
  if (typeof parsed.prompt === "string" && parsed.prompt.trim()) return parsed.prompt;
  const list = Array.isArray(parsed.messages) ? parsed.messages : Array.isArray(parsed.contents) ? parsed.contents : null;
  if (!list) return "";
  let text = "";
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const role = item.role || (item.author && item.author.role) || "";
    if (role && role !== "user" && role !== "human") continue;
    if (typeof item.content === "string") text = item.content;
    else if (item.content && Array.isArray(item.content.parts)) text = item.content.parts.map(partText).join("");
    else if (Array.isArray(item.parts)) text = item.parts.map(partText).join("");
    else if (typeof item.text === "string") text = item.text;
  }
  return text;
}

function replyInFrame(payload) {
  let parsed;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return "";
  }
  const state = { best: "" };
  function visit(node, depth) {
    if (depth > 8 || node == null) return;
    if (typeof node === "string") {
      if (node.length >= 16 && /^[A-Za-z0-9+/_-]+={0,2}$/.test(node)) {
        const bytes = decodeBase64(node);
        if (bytes) {
          const text = replySlot(protoLeaves(bytes));
          if (text.length > state.best.length) state.best = text;
        }
      }
      return;
    }
    if (!Array.isArray(node)) return;
    if (node[0] === "wrb.fr") {
      const piece = geminiPayloadText(node[2] && typeof node[2] === "string" ? safeJson(node[2]) : node[2]);
      if (piece && piece.length > state.best.length) state.best = piece;
    }
    for (const item of node) visit(item, depth + 1);
  }
  visit(parsed, 0);
  return state.best;
}

function mergeSnapshots(parts) {
  let acc = "";
  for (const next of parts) {
    if (!next) continue;
    if (!acc || next.startsWith(acc)) acc = next;
    else if (next.length > acc.length && next.includes(acc)) acc = next;
    else if (!acc.includes(next)) acc += next;
  }
  return acc;
}

// WebChannel backchannel: "<utf16Length>\n<json>". The length counts UTF-16
// code units, which is the same as a JavaScript string index for these frames.
// Incomplete trailing frames stay unconsumed so the next chunk can finish them.
function readGeminiChannel(raw) {
  const text = String(raw || "");
  const parts = [];
  let index = 0;
  let consumed = 0;
  while (index < text.length) {
    const nl = text.indexOf("\n", index);
    if (nl < 0) break;
    const lenText = text.slice(index, nl).trim();
    if (!/^\d+$/.test(lenText)) {
      index = nl + 1;
      consumed = index;
      continue;
    }
    const size = Number(lenText);
    const start = nl + 1;
    if (!Number.isFinite(size) || size < 0 || start + size > text.length) break;
    const reply = replyInFrame(text.slice(start, start + size));
    if (reply) parts.push(reply);
    index = start + size;
    consumed = index;
  }
  return { text: mergeSnapshots(parts), consumed };
}

function extractPromptInput(bodyText) {
  if (!bodyText || typeof bodyText !== "string") return { bytes: 0, recognized: false, text: "" };
  const geminiText = geminiPromptText(bodyText);
  if (geminiText) return { bytes: utf8Length(geminiText), recognized: true, text: geminiText };
  let parsed;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return { bytes: 0, recognized: false, text: "" };
  }
  const text = userTurnText(parsed);
  if (!text) return { bytes: 0, recognized: false, text: "" };
  return { bytes: utf8Length(text), recognized: true, text };
}

function extractReplyBytes(bytes) {
  if (!bytes || !bytes.length) return "";
  const strings = [];
  protoStrings(bytes, 0, strings);
  let best = "";
  for (const piece of strings) {
    const reply = extractReply(piece);
    if (reply.recognized && reply.text.length > best.length) best = reply.text;
  }
  const decoded = textIfPrintable(bytes);
  if (decoded) {
    const reply = extractReply(decoded);
    if (reply.recognized && reply.text.length > best.length) best = reply.text;
  }
  return best;
}

export {
  utf8Length,
  extractReply,
  extractReplyBytes,
  extractPromptInput,
  extractLatestAssistant,
  takeStreamText,
  readGeminiChannel,
};
