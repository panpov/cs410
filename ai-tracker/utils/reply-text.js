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
  if (!ops.length) return { text: "", recognized: false };
  return { text: mergeOps(ops), recognized: true };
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

function geminiFormPrompt(bodyText) {
  if (!bodyText.includes("f.req=")) return "";
  let freq = "";
  try {
    freq = new URLSearchParams(bodyText).get("f.req") || "";
  } catch {
    return "";
  }
  if (!freq) return "";
  try {
    const outer = JSON.parse(freq);
    let inner = outer;
    if (Array.isArray(outer) && typeof outer[1] === "string") inner = JSON.parse(outer[1]);
    const head = Array.isArray(inner) ? inner[0] : null;
    if (typeof head === "string" && head.trim()) return head;
    if (Array.isArray(head) && typeof head[0] === "string" && head[0].trim()) return head[0];
  } catch {
    return "";
  }
  return "";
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
