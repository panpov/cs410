// Runs in the page's own JavaScript world so it can see fetch, XHR, and
// WebSocket bodies. webRequest never receives those streamed bodies on
// Chrome or Safari. Only byte counts leave this script — not URLs or text.
import { CHATBOTS, looksLikePrompt, countsAsPrompt } from "@/utils/stats-lib.js";
import { extractLatestAssistant, extractPromptInput, extractReply, extractReplyBytes, readGeminiChannel, takeStreamText, utf8Length } from "@/utils/reply-text.js";

const MATCHES = [
  "*://chatgpt.com/*",
  "*://*.chatgpt.com/*",
  "*://chat.openai.com/*",
  "*://*.chat.openai.com/*",
  "*://gemini.google.com/*",
  "*://claude.ai/*",
  "*://*.claude.ai/*",
];

export default defineContentScript({
  matches: MATCHES,
  runAt: "document_start",
  allFrames: true,
  world: "MAIN",
    main() {
      // MAIN world has no extension API. If this copy is running in the
      // isolated world, leave counting to webRequest instead of pretending
      // the page hook is installed.
      const ext = globalThis.browser || globalThis.chrome;
      if (ext && ext.runtime && ext.runtime.id) return;
      if (window.__aiTrafficMeter) return;
      window.__aiTrafficMeter = true;

    const bot = botForHost(location.hostname);
    if (!bot) return;

    // One user send. SSE, the handoff websocket, and a later conversation GET
    // all update this same reply so the tokens are counted once.
    let assistantText = "";
    let assistantReported = 0;
    let awaitingAssistant = false;
    let recentPrompt = { text: "", at: 0 };
    const geminiStreams = new Set();

    function notePrompt(bytes) {
      if (!bytes) return;
      for (const xhr of geminiStreams) {
        try {
          xhr.__replyCursor = (xhr.responseText || "").length;
        } catch {
          xhr.__replyCursor = 0;
        }
      }
      assistantText = "";
      assistantReported = 0;
      awaitingAssistant = true;
      report({
        receivedBody: 0,
        hasContentLength: true,
        wsSent: 0,
        wsReceived: 0,
        promptInTextBytes: bytes,
        promptOutTextBytes: 0,
      });
    }

    function noteAssistantText(next) {
      if (!awaitingAssistant || !next) return;
      if (!assistantText || next.startsWith(assistantText)) assistantText = next;
      else if (next.length > assistantText.length && next.includes(assistantText)) assistantText = next;
      else if (!assistantText.includes(next)) assistantText += next;
      const total = utf8Length(assistantText);
      const delta = total - assistantReported;
      if (delta <= 0) return;
      assistantReported = total;
      report({
        receivedBody: 0,
        hasContentLength: true,
        wsSent: 0,
        wsReceived: 0,
        promptInTextBytes: 0,
        promptOutTextBytes: delta,
      });
    }

    const queue = [];
    let bridgeReady = false;
    let acked = false;

    window.addEventListener("message", (event) => {
      if (event.source !== window) return;
      const data = event.data;
      if (!data) return;
      if (data.source === "ai-traffic-meter-ack") {
        acked = true;
        return;
      }
      if (data.source !== "ai-traffic-meter-ready") return;
      bridgeReady = true;
      flush();
    });

    let pulses = 0;
    let pulseTimer = 0;
    function pulse() {
      window.postMessage({ source: "ai-traffic-meter-alive" }, location.origin);
    }
    function armPulse(delay) {
      window.clearInterval(pulseTimer);
      pulseTimer = window.setInterval(() => {
        if (!acked && pulses >= 40) return;
        if (!acked) pulses += 1;
        pulse();
        if (acked && delay !== 2000) armPulse(2000);
      }, delay);
    }
    armPulse(250);
    pulse();

    function report(fields) {
      queue.push(fields);
      if (bridgeReady) flush();
    }

    function flush() {
      while (queue.length) {
        const fields = queue.shift();
        window.postMessage({ source: "ai-traffic-meter", v: 1, ...fields }, location.origin);
      }
    }

    function absoluteUrl(input) {
      try {
        if (typeof input === "string") return new URL(input, location.href).href;
        if (input instanceof URL) return input.href;
        if (input && typeof input.url === "string") return input.url;
      } catch {
        /* ignore bad urls */
      }
      return "";
    }

    // The cold-start payload and the small follow-up packet can both carry
    // the same user text a few milliseconds apart. Count that turn once.
    function noteUserPrompt(bodyText, url, method) {
      const extracted = extractPromptInput(bodyText);
      if (!extracted.text || !countsAsPrompt(bot, url, method, extracted.recognized)) return;
      const now = Date.now();
      if (extracted.text === recentPrompt.text && now - recentPrompt.at < 1500) return;
      recentPrompt = { text: extracted.text, at: now };
      notePrompt(extracted.bytes);
    }

    function takeGeminiReply(xhr) {
      const url = (xhr.__aiMeter && xhr.__aiMeter.url) || "";
      if (!/processsession|streamgenerate|generatecontent/i.test(url)) return;
      let text = "";
      try {
        text = xhr.responseText || "";
      } catch {
        return;
      }
      const cursor = xhr.__replyCursor || 0;
      if (!text || cursor > text.length) return;
      const read = readGeminiChannel(text.slice(cursor));
      if ((xhr.__replyCursor || 0) === cursor) xhr.__replyCursor = cursor + read.consumed;
      if (read.text) noteAssistantText(read.text);
    }

    // extract bytes from the body of a request
    async function describeBody(body) {
      if (body == null) return { bytes: 0, text: "" };
      if (typeof body === "string") return { bytes: utf8Length(body), text: body };
      if (body instanceof URLSearchParams) {
        const text = body.toString();
        return { bytes: utf8Length(text), text };
      }
      if (typeof FormData !== "undefined" && body instanceof FormData) {
        const params = new URLSearchParams();
        for (const [key, value] of body.entries()) {
          if (typeof value === "string") params.append(key, value);
        }
        const text = params.toString();
        return { bytes: utf8Length(text), text };
      }
      if (typeof Blob !== "undefined" && body instanceof Blob) {
        const text = await body.text();
        return { bytes: body.size, text };
      }
      if (body instanceof ArrayBuffer) {
        const text = new TextDecoder().decode(body);
        return { bytes: body.byteLength, text };
      }
      if (ArrayBuffer.isView(body)) {
        const text = new TextDecoder().decode(body);
        return { bytes: body.byteLength, text };
      }
      return { bytes: 0, text: "" };
    }

    const nativeFetch = window.fetch;
    window.fetch = function (input, init) {
      const url = absoluteUrl(input);
      const method = ((init && init.method) || (input && input.method) || "GET").toUpperCase();
      let bodyPreview = Promise.resolve({ bytes: 0, text: "" });
      try {
        if (init && init.body != null && !(init.body instanceof ReadableStream)) {
          bodyPreview = describeBody(init.body);
        } else if (input instanceof Request && !(init && init.body != null)) {
          const copy = input.clone();
          bodyPreview = copy.text().then(
            (text) => ({ bytes: utf8Length(text), text }),
            () => ({ bytes: 0, text: "" })
          );
        }
      } catch {
        bodyPreview = Promise.resolve({ bytes: 0, text: "" });
      }

      // Clone before the page is given the response. If the page starts
      // reading first, response.clone() fails and a streamed reply is missed.
      return nativeFetch.apply(this, arguments).then((response) => {
        let contentLength = NaN;
        try {
          contentLength = parseInt(response.headers.get("content-length") || "", 10);
        } catch {
          /* opaque headers */
        }
        const hasContentLength = Number.isFinite(contentLength) && contentLength > 0;
        const mayReply = looksLikePrompt(bot, url, method) || conversationDetail(url) || /processsession|streamgenerate|generatecontent/i.test(url);
        let copy = null;
        if (response.body && (!hasContentLength || mayReply)) {
          try {
            copy = response.clone();
          } catch {
            copy = null;
          }
        }
        bodyPreview.then((preview) => {
          try {
            observeFetch(url, method, preview, response, copy);
          } catch {
            /* counting must not break the page */
          }
        }).catch(() => {});
        return response;
      });
    };

    function observeFetch(url, method, preview, response, copy) {
      const recognized = extractPromptInput(preview.text).recognized;
      noteUserPrompt(preview.text, url, method);

      let contentLength = NaN;
      try {
        contentLength = parseInt(response.headers.get("content-length") || "", 10);
      } catch {
        /* opaque headers */
      }
      const hasContentLength = Number.isFinite(contentLength) && contentLength > 0;
      const isPrompt = countsAsPrompt(bot, url, method, recognized);
      const detail = conversationDetail(url);
      const geminiStream = /processsession|streamgenerate|generatecontent/i.test(url);
      const wantText = isPrompt || detail || geminiStream;
      // Files that already declared a size are counted from Content-Length.
      // Read the body when the size is missing, or when the bytes are a turn.
      if (!copy || (hasContentLength && !wantText)) return;
      readStream(copy.body, wantText, (chunkBytes) => {
        if (hasContentLength || !chunkBytes) return;
        report({
          receivedBody: chunkBytes,
          hasContentLength: false,
          wsSent: 0,
          wsReceived: 0,
          promptInTextBytes: 0,
          promptOutTextBytes: 0,
        });
      }).then(({ text, bytes }) => {
        if (!wantText) return;
        noteAssistantText(replyFromTransport(url, text, bytes));
      }).catch(() => {});
    }

    function replyFromTransport(url, text, bytes) {
      if (conversationDetail(url)) return extractLatestAssistant(text);
      const reply = extractReply(text);
      if (reply.recognized && reply.text) return reply.text;
      const channel = readGeminiChannel(text).text;
      if (channel) return channel;
      if (bytes && /processsession|streamgenerate|generatecontent/i.test(url)) return extractReplyBytes(bytes);
      return "";
    }

    function readStream(stream, keepText, onChunk) {
      const reader = stream.getReader();
      const chunks = [];
      let size = 0;
      let stored = 0;
      const cap = 2_000_000;
      function finish() {
        const payload = keepText && chunks.length ? concatBytes(chunks) : null;
        const text = payload ? new TextDecoder().decode(payload) : "";
        return { size, text, bytes: payload };
      }
      function pump() {
        return reader.read().then(({ done, value }) => {
          if (done) return finish();
          if (value) {
            size += value.byteLength;
            if (onChunk) onChunk(value.byteLength);
            if (keepText && stored < cap) {
              chunks.push(value);
              stored += value.byteLength;
            }
          }
          return pump();
        });
      }
      // The page aborts the SSE after [DONE] or a handoff. Keep the bytes
      // already read so the reply is not dropped with the error.
      return pump().catch(() => finish());
    }

    const nativeOpen = XMLHttpRequest.prototype.open;
    const nativeSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__aiMeter = { method: String(method || "GET").toUpperCase(), url: absoluteUrl(url) };
      if (/processsession|streamgenerate|generatecontent/i.test(this.__aiMeter.url)) geminiStreams.add(this);
      return nativeOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function (body) {
      const meta = this.__aiMeter || { method: "GET", url: "" };
      if (typeof body === "string") {
        meta.bodyText = body;
        noteUserPrompt(body, meta.url, meta.method);
      } else if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) {
        meta.bodyText = body.toString();
        noteUserPrompt(meta.bodyText, meta.url, meta.method);
      }
      describeBody(body instanceof ReadableStream ? null : body).then((preview) => {
        meta.bodyText = preview.text;
        if (typeof body !== "string" && !(typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams)) {
          noteUserPrompt(preview.text, meta.url, meta.method);
        }
      }).catch(() => {});

      this.__aiMeterSeen = 0;
      this.addEventListener("readystatechange", () => {
        if (this.readyState < 3) return;
        try {
          takeGeminiReply(this);
        } catch {
          /* body not readable yet */
        }
      });
      this.addEventListener("progress", () => {
        try {
          takeGeminiReply(this);
          const type = this.responseType || "";
          if (type !== "" && type !== "text") return;
          const headerLen = parseInt(this.getResponseHeader("content-length") || "", 10);
          if (Number.isFinite(headerLen) && headerLen > 0) return;
          const total = utf8Length(this.responseText || "");
          const delta = total - (this.__aiMeterSeen || 0);
          if (delta <= 0) return;
          this.__aiMeterSeen = total;
          report({
            receivedBody: delta,
            hasContentLength: false,
            wsSent: 0,
            wsReceived: 0,
            promptInTextBytes: 0,
            promptOutTextBytes: 0,
          });
        } catch {
          /* headers or body not readable yet */
        }
      });
      this.addEventListener("loadend", () => {
        geminiStreams.delete(this);
        try {
          finishXhr(this, meta);
        } catch {
          /* response may be unreadable */
        }
      }, { once: true });
      return nativeSend.apply(this, arguments);
    };

    function finishXhr(xhr, meta) {
      let headerLen = NaN;
      try {
        headerLen = parseInt(xhr.getResponseHeader("content-length") || "", 10);
      } catch {
        /* CORS can hide headers */
      }
      const hasContentLength = Number.isFinite(headerLen) && headerLen > 0;
      const isPrompt = countsAsPrompt(bot, meta.url, meta.method, extractPromptInput(meta.bodyText || "").recognized);
      const detail = conversationDetail(meta.url);
      const geminiStream = /processsession|streamgenerate|generatecontent/i.test(meta.url || "");
      const wantText = isPrompt || detail || geminiStream;
      if (hasContentLength && !wantText) return;
      const type = xhr.responseType || "";

      const emit = (byteCount, text, raw) => {
        if (byteCount > 0 && !hasContentLength) {
          report({
            receivedBody: byteCount,
            hasContentLength: false,
            wsSent: 0,
            wsReceived: 0,
            promptInTextBytes: 0,
            promptOutTextBytes: 0,
          });
        }
        if (!wantText) return;
        const assistant = detail
          ? extractLatestAssistant(text)
          : (extractReply(text).text || (raw ? extractReplyBytes(raw) : ""));
        noteAssistantText(assistant);
      };

      if (type === "" || type === "text") {
        const text = xhr.responseText || "";
        const total = utf8Length(text);
        const delta = Math.max(0, total - (xhr.__aiMeterSeen || 0));
        if (geminiStream) takeGeminiReply(xhr);
        emit(delta, wantText && !geminiStream ? text : "", null);
        return;
      }
      if (type === "json") {
        const text = JSON.stringify(xhr.response ?? "");
        emit(utf8Length(text), wantText ? text : "", null);
        return;
      }
      if (type === "arraybuffer" && xhr.response) {
        const raw = new Uint8Array(xhr.response);
        emit(raw.byteLength, new TextDecoder().decode(raw), raw);
        return;
      }
      if (type === "blob" && xhr.response) {
        const size = xhr.response.size || 0;
        if (!wantText) {
          emit(size, "", null);
          return;
        }
        xhr.response.text().then((text) => emit(size, text, null)).catch(() => {});
      }
    }

    const NativeWebSocket = window.WebSocket;
    function MeteredWebSocket(url, protocols) {
      const ws = protocols === undefined
        ? new NativeWebSocket(url)
        : new NativeWebSocket(url, protocols);
      watchSocket(ws);
      return ws;
    }
    MeteredWebSocket.prototype = NativeWebSocket.prototype;
    MeteredWebSocket.CONNECTING = NativeWebSocket.CONNECTING;
    MeteredWebSocket.OPEN = NativeWebSocket.OPEN;
    MeteredWebSocket.CLOSING = NativeWebSocket.CLOSING;
    MeteredWebSocket.CLOSED = NativeWebSocket.CLOSED;
    window.WebSocket = MeteredWebSocket;

    function watchSocket(ws) {
      // Presence and subscribe frames keep the socket open. Frames that carry
      // the handoff SSE are one stream, so path inheritance survives frame
      // boundaries. Those frames are the reply bytes.
      let stream = "";
      ws.addEventListener("message", (event) => {
        payloadText(event.data).then((info) => {
          if (!info) return;
          const piece = info.text ? takeStreamText(info.text) : "";
          let text = "";
          if (piece) {
            stream += (stream ? "\n" : "") + piece;
            if (stream.length > 2_000_000) stream = stream.slice(-1_000_000);
            text = extractReply(stream).text;
          } else if (info.text) {
            text = extractReply(info.text).text;
          }
          if (!text && info.raw) text = extractReplyBytes(info.raw);
          if (!text) return;
          noteAssistantText(text);
          if (!info.bytes) return;
          report({
            receivedBody: 0,
            hasContentLength: true,
            wsSent: 0,
            wsReceived: info.bytes,
            promptInTextBytes: 0,
            promptOutTextBytes: 0,
          });
        }).catch(() => {});
      });
    }

    function payloadText(data) {
      if (typeof data === "string") return Promise.resolve({ bytes: utf8Length(data), text: data, raw: null });
      if (data instanceof ArrayBuffer) {
        return Promise.resolve({ bytes: data.byteLength, text: new TextDecoder().decode(data), raw: new Uint8Array(data) });
      }
      if (ArrayBuffer.isView(data)) {
        const raw = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        return Promise.resolve({ bytes: data.byteLength, text: new TextDecoder().decode(raw), raw });
      }
      if (typeof Blob !== "undefined" && data instanceof Blob) {
        return data.arrayBuffer().then((buffer) => {
          const raw = new Uint8Array(buffer);
          return { bytes: data.size, text: new TextDecoder().decode(raw), raw };
        });
      }
      return Promise.resolve(null);
    }

    const NativeEventSource = window.EventSource;
    if (typeof NativeEventSource === "function") {
      function MeteredEventSource(url, config) {
        const source = config === undefined
          ? new NativeEventSource(url)
          : new NativeEventSource(url, config);
        watchEvents(source);
        return source;
      }
      MeteredEventSource.prototype = NativeEventSource.prototype;
      window.EventSource = MeteredEventSource;
    }

    function watchEvents(source) {
      let raw = "";
      source.addEventListener("message", (event) => {
        const piece = typeof event.data === "string" ? event.data : "";
        if (!piece) return;
        raw += "data: " + piece + "\n";
        if (raw.length > 2_000_000) raw = raw.slice(-1_000_000);
        const reply = extractReply(raw);
        if (reply.recognized && reply.text) noteAssistantText(reply.text);
        report({
          receivedBody: utf8Length(piece),
          hasContentLength: false,
          wsSent: 0,
          wsReceived: 0,
          promptInTextBytes: 0,
          promptOutTextBytes: 0,
        });
      });
    }
  },
});

function conversationDetail(url) {
  try {
    const path = new URL(url, "https://localhost").pathname;
    return /\/backend-(?:api|alt|anon)\/conversation\/[0-9a-f-]{8,}/i.test(path);
  } catch {
    return false;
  }
}

function botForHost(hostname) {
  for (const [name, domains] of Object.entries(CHATBOTS)) {
    if (domains.some((domain) => hostname === domain || hostname.endsWith("." + domain))) return name;
  }
  return null;
}

function concatBytes(chunks) {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
