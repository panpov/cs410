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

function extractReply(raw) {
  const ops = opsFromRaw(raw);
  const gemini = geminiReplyText(raw);
  const text = ops.length ? mergeOps(ops) : "";
  if (gemini && gemini.length > text.length) return { text: gemini, recognized: true };
  if (!text) return { text: "", recognized: false };
  return { text, recognized: true };
}

function walkInput(node, texts, seen, depth) {
  if (!node || typeof node !== "object" || depth > 12 || seen.has(node)) return;
  seen.add(node);
  if (Array.isArray(node.parts)) {
    for (const part of node.parts) {
      if (typeof part === "string") texts.push(part);
      else if (part && typeof part.text === "string") texts.push(part.text);
    }
  }
  if (typeof node.content === "string" && (node.role || node.author)) texts.push(node.content);
  if (typeof node.text === "string" && (node.type === "text" || node.type === "input_text")) {
    texts.push(node.text);
  }
  if (typeof node.prompt === "string") texts.push(node.prompt);
  for (const [key, value] of Object.entries(node)) {
    if (key === "parts") continue;
    if (value && typeof value === "object") walkInput(value, texts, seen, depth + 1);
  }
}

function geminiTurnPrompt(node, depth) {
  if (depth > 14 || node == null) return "";
  if (typeof node === "string") {
    const trimmed = node.trim();
    if (trimmed.length > 1 && (trimmed[0] === "[" || trimmed[0] === "{")) {
      try {
        return geminiTurnPrompt(JSON.parse(trimmed), depth + 1);
      } catch {
        return "";
      }
    }
    return "";
  }
  if (!Array.isArray(node)) return "";
  // StreamGenerate user turn: [prompt, 0, null, images, ...].
  if (
    typeof node[0] === "string" &&
    node[0].trim() &&
    (node[1] === 0 || node[1] === 1) &&
    node.length >= 5
  ) {
    return node[0];
  }
  // Older shape: [[prompt], null, null].
  if (
    Array.isArray(node[0]) &&
    node[0].length === 1 &&
    typeof node[0][0] === "string" &&
    node[0][0].trim() &&
    node.length >= 2
  ) {
    return node[0][0];
  }
  for (const item of node) {
    const found = geminiTurnPrompt(item, depth + 1);
    if (found) return found;
  }
  return "";
}

function geminiFormPrompt(bodyText) {
  let payload = bodyText;
  if (bodyText.includes("f.req=")) {
    try {
      payload = new URLSearchParams(bodyText).get("f.req") || "";
    } catch {
      return "";
    }
  }
  if (!payload) return "";
  try {
    return geminiTurnPrompt(JSON.parse(payload), 0);
  } catch {
    return "";
  }
}

function geminiPayloadText(payload) {
  const group = Array.isArray(payload) ? payload[4] : null;
  if (!Array.isArray(group)) return "";
  let latest = "";
  for (const part of group) {
    if (!Array.isArray(part)) continue;
    const values = part[1];
    if (typeof values === "string" && values.trim()) latest = values;
    else if (Array.isArray(values)) {
      const strings = values.filter((value) => typeof value === "string" && value.trim());
      if (strings.length) latest = strings[strings.length - 1];
    }
  }
  return latest;
}

function geminiReplyText(raw) {
  const text = String(raw || "").replace(/^\)\]\}'\s*/, "");
  let best = "";
  function consider(node, depth) {
    if (depth > 16 || node == null) return;
    if (typeof node === "string") {
      const trimmed = node.trim();
      if (trimmed.length > 1 && (trimmed[0] === "[" || trimmed[0] === "{")) {
        try {
          consider(JSON.parse(trimmed), depth + 1);
        } catch {
          /* not a nested payload */
        }
      }
      return;
    }
    if (!Array.isArray(node)) return;
    if (node[0] === "wrb.fr") {
      const piece = geminiPayloadText(node[2] && typeof node[2] === "string" ? safeJson(node[2]) : node[2]);
      if (piece && piece.length >= best.length) best = piece;
    }
    for (const item of node) consider(item, depth + 1);
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || (trimmed[0] !== "[" && trimmed[0] !== "{")) continue;
    try {
      consider(JSON.parse(trimmed), 0);
    } catch {
      /* length prefixes and partial chunks are normal */
    }
  }
  return best;
}

function safeJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function extractPromptInput(bodyText) {
  if (!bodyText || typeof bodyText !== "string") return { bytes: 0, recognized: false };
  const geminiText = geminiFormPrompt(bodyText);
  if (geminiText) return { bytes: utf8Length(geminiText), recognized: true };
  let parsed;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return { bytes: 0, recognized: false };
  }
  if (!parsed || typeof parsed !== "object") return { bytes: 0, recognized: false };
  const shaped =
    Array.isArray(parsed.messages) ||
    Array.isArray(parsed.contents) ||
    typeof parsed.prompt === "string" ||
    parsed.action === "next";
  const texts = [];
  walkInput(parsed, texts, new Set(), 0);
  if (!shaped || !texts.length) return { bytes: 0, recognized: false };
  return { bytes: utf8Length(texts.join("")), recognized: true };
}

export { utf8Length, extractReply, extractPromptInput };
