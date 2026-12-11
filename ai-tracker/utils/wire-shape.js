// Structural description of a request or response body.
// String values become lengths. The characters themselves are never copied.

function safeKey(key) {
  return /^[A-Za-z0-9_.-]{1,40}$/.test(key) ? key : `key(${String(key).length})`;
}

function binaryKind(value) {
  if (value.charCodeAt(0) === 0x1f && value.charCodeAt(1) === 0x8b) return "gzip";
  const n = Math.min(value.length, 64);
  let odd = 0;
  for (let i = 0; i < n; i++) {
    const c = value.charCodeAt(i);
    if (c === 9 || c === 10 || c === 13) continue;
    if (c < 32 || c > 126) odd += 1;
  }
  return odd > n * 0.2 ? "bin" : "";
}

function shapeString(value, depth) {
  const len = value.length;
  const kind = binaryKind(value);
  if (kind) return `${kind}(${len})`;
  const trimmed = value.trim();
  if ((trimmed.startsWith("{") || trimmed.startsWith("[")) && trimmed.length > 1) {
    try {
      return `str(${len}):${shapeValue(JSON.parse(trimmed), depth + 1)}`;
    } catch {
      /* not JSON */
    }
  }
  if (trimmed.startsWith("data:") || trimmed.includes("\ndata:")) {
    const payloads = [];
    for (const line of trimmed.split(/\n/)) {
      const row = line.trim();
      if (!row.toLowerCase().startsWith("data:")) continue;
      const payload = row.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      payloads.push(shapeString(payload, depth + 1));
      if (payloads.length >= 4) break;
    }
    if (payloads.length) return `sse(${len})[${payloads.join(",")}]`;
  }
  if (value.includes("=") && value.includes("&")) {
    try {
      const params = new URLSearchParams(value);
      const parts = [];
      for (const [key, val] of params) {
        parts.push(`${safeKey(key)}:str(${val.length})`);
        if (parts.length >= 8) {
          parts.push("…");
          break;
        }
      }
      if (parts.length) return `form(${len})[${parts.join(",")}]`;
    } catch {
      /* not a form body */
    }
  }
  return `str(${len})`;
}

function shapeValue(value, depth) {
  if (depth > 5) return "…";
  if (value == null) return "null";
  if (typeof value === "number") return "num";
  if (typeof value === "boolean") return "bool";
  if (typeof value === "string") return shapeString(value, depth);
  if (Array.isArray(value)) {
    const head = value.slice(0, 3).map((item) => shapeValue(item, depth + 1));
    return `arr(${value.length})[${head.join(",")}]`;
  }
  if (typeof value === "object") {
    const keys = Object.keys(value);
    const shown = keys.slice(0, 12);
    const extra = keys.length > shown.length ? ",…" : "";
    return "{" + shown.map((key) => `${safeKey(key)}:${shapeValue(value[key], depth + 1)}`).join(",") + extra + "}";
  }
  return "other";
}

/** @param {unknown} value @returns {string} A shape such as `prompt:str(24)`. Never includes the characters. */
export function bodyShape(value) {
  let full = "none";
  try {
    full = value == null ? "none" : shapeValue(value, 0);
  } catch {
    full = "unreadable";
  }
  return full.length > 1500 ? full.slice(0, 1500) + "…" : full;
}

// In-memory only. Callers must check the flag; this never reads or writes storage.
/** @returns {boolean} True only when the page set window.__aiTrafficDebug. */
export function debugEnabled() {
  return globalThis.__aiTrafficDebug === true;
}
