// Turn a fetch/XHR body into text. Claude gzips the completion JSON.
// A normal string is returned unchanged so other chatbots stay as they are.

/** @param {Uint8Array} bytes @returns {boolean} True for a gzip magic header. */
export function isGzipBytes(bytes) {
  return bytes && bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

function latin1Bytes(value) {
  const out = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i++) out[i] = value.charCodeAt(i) & 0xff;
  return out;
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

/**
 * @param {string|ArrayBuffer|ArrayBufferView} value
 * @returns {Promise<string>} The body as text. Gzip is inflated. Any other string is returned unchanged.
 */
export async function textFromWire(value) {
  if (typeof value === "string") {
    if (!(value.charCodeAt(0) === 0x1f && value.charCodeAt(1) === 0x8b)) return value;
    const inflated = await gunzip(latin1Bytes(value));
    return inflated ? new TextDecoder().decode(inflated) : value;
  }
  let bytes = null;
  if (value instanceof ArrayBuffer) bytes = new Uint8Array(value);
  else if (ArrayBuffer.isView(value)) bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (!bytes) return "";
  if (isGzipBytes(bytes)) {
    const inflated = await gunzip(bytes);
    if (inflated) return new TextDecoder().decode(inflated);
  }
  return new TextDecoder().decode(bytes);
}
