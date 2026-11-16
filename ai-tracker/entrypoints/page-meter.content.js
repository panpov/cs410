// Runs in the page's own JavaScript world so it can see fetch, XHR, and
// WebSocket bodies. webRequest never receives those streamed bodies on
// Chrome or Safari. Only byte counts leave this script — not URLs or text.
import { CHATBOTS, looksLikePrompt, countsAsPrompt } from "@/utils/stats-lib.js";
import { extractPromptInput, extractReply, utf8Length } from "@/utils/reply-text.js";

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

    function promptInputBytes(bodyText, url, method) {
      const extracted = extractPromptInput(bodyText);
      if (!countsAsPrompt(bot, url, method, extracted.recognized)) return 0;
      if (extracted.recognized) return extracted.bytes;
      return bodyText ? utf8Length(bodyText) : 0;
    }

    async function describeBody(body) {
      if (body == null) return { bytes: 0, text: "" };
      if (typeof body === "string") return { bytes: utf8Length(body), text: body };
      if (body instanceof URLSearchParams) {
        const text = body.toString();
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
        const mayReply = looksLikePrompt(bot, url, method) || /batchexecute|bardchatui|streamgenerate|generatecontent/i.test(url);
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
      const promptIn = promptInputBytes(preview.text, url, method);
      if (promptIn) {
        report({
          receivedBody: 0,
          hasContentLength: true,
          wsSent: 0,
          wsReceived: 0,
          promptInTextBytes: promptIn,
          promptOutTextBytes: 0,
        });
      }

      let contentLength = NaN;
      try {
        contentLength = parseInt(response.headers.get("content-length") || "", 10);
      } catch {
        /* opaque headers */
      }
      const hasContentLength = Number.isFinite(contentLength) && contentLength > 0;
      const isPrompt = countsAsPrompt(bot, url, method, extractPromptInput(preview.text).recognized);
      // Files that already declared a size are counted from Content-Length.
      // Read the body when the size is missing, or when this is a prompt and
      // we still need the text for a token estimate.
      if (!copy || (hasContentLength && !isPrompt)) return;
      readStream(copy.body, isPrompt, (chunkBytes) => {
        if (hasContentLength || !chunkBytes) return;
        report({
          receivedBody: chunkBytes,
          hasContentLength: false,
          wsSent: 0,
          wsReceived: 0,
          promptInTextBytes: 0,
          promptOutTextBytes: 0,
        });
      }).then(({ text }) => {
        const reply = isPrompt ? extractReply(text) : { text: "", recognized: false };
        const promptOut = reply.recognized ? utf8Length(reply.text) : 0;
        if (!promptOut) return;
        report({
          receivedBody: 0,
          hasContentLength: true,
          wsSent: 0,
          wsReceived: 0,
          promptInTextBytes: 0,
          promptOutTextBytes: promptOut,
        });
      }).catch(() => {});
    }

    function readStream(stream, keepText, onChunk) {
      const reader = stream.getReader();
      const chunks = [];
      let bytes = 0;
      let stored = 0;
      const cap = 2_000_000;
      function pump() {
        return reader.read().then(({ done, value }) => {
          if (done) {
            const text = keepText && chunks.length
              ? new TextDecoder().decode(concatBytes(chunks))
              : "";
            return { bytes, text };
          }
          if (value) {
            bytes += value.byteLength;
            if (onChunk) onChunk(value.byteLength);
            if (keepText && stored < cap) {
              chunks.push(value);
              stored += value.byteLength;
            }
          }
          return pump();
        });
      }
      return pump();
    }

    const nativeOpen = XMLHttpRequest.prototype.open;
    const nativeSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__aiMeter = { method: String(method || "GET").toUpperCase(), url: absoluteUrl(url) };
      return nativeOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function (body) {
      const meta = this.__aiMeter || { method: "GET", url: "" };
      describeBody(body instanceof ReadableStream ? null : body).then((preview) => {
        meta.bodyText = preview.text;
        const promptIn = promptInputBytes(preview.text, meta.url, meta.method);
        if (promptIn) {
          report({
            receivedBody: 0,
            hasContentLength: true,
            wsSent: 0,
            wsReceived: 0,
            promptInTextBytes: promptIn,
            promptOutTextBytes: 0,
          });
        }
      }).catch(() => {});

      this.__aiMeterSeen = 0;
      this.addEventListener("progress", () => {
        try {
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
      if (hasContentLength && !isPrompt) return;
      const type = xhr.responseType || "";

      const emit = (bytes, text) => {
        const reply = text ? extractReply(text) : { text: "", recognized: false };
        if (!bytes && !reply.recognized) return;
        report({
          receivedBody: bytes,
          hasContentLength,
          wsSent: 0,
          wsReceived: 0,
          promptInTextBytes: 0,
          promptOutTextBytes: reply.recognized ? utf8Length(reply.text) : 0,
        });
      };

      if (type === "" || type === "text") {
        const text = xhr.responseText || "";
        const total = utf8Length(text);
        const delta = Math.max(0, total - (xhr.__aiMeterSeen || 0));
        emit(delta, isPrompt ? text : "");
        return;
      }
      if (type === "json") {
        const text = JSON.stringify(xhr.response ?? "");
        emit(utf8Length(text), isPrompt ? text : "");
        return;
      }
      if (type === "arraybuffer" && xhr.response) {
        emit(xhr.response.byteLength, "");
        return;
      }
      if (type === "blob" && xhr.response) {
        emit(xhr.response.size || 0, "");
      }
    }

    const NativeWebSocket = window.WebSocket;
    function MeteredWebSocket(url, protocols) {
      const ws = protocols === undefined
        ? new NativeWebSocket(url)
        : new NativeWebSocket(url, protocols);
      watchSocket(ws, absoluteUrl(url));
      return ws;
    }
    MeteredWebSocket.prototype = NativeWebSocket.prototype;
    MeteredWebSocket.CONNECTING = NativeWebSocket.CONNECTING;
    MeteredWebSocket.OPEN = NativeWebSocket.OPEN;
    MeteredWebSocket.CLOSING = NativeWebSocket.CLOSING;
    MeteredWebSocket.CLOSED = NativeWebSocket.CLOSED;
    window.WebSocket = MeteredWebSocket;

    function watchSocket(ws, url) {
      // This script only runs on a chatbot page. The socket URL often does not
      // contain the conversation path, which is how ChatGPT delivers the reply.
      const inference = true;
      void url;
      let reportedOut = 0;
      const nativeSend = ws.send;
      ws.send = function (data) {
        try {
          const size = payloadBytes(data);
          let promptIn = 0;
          if (inference && typeof data === "string") {
            const extracted = extractPromptInput(data);
            promptIn = extracted.recognized ? extracted.bytes : 0;
          }
          if (size || promptIn) {
            report({
              receivedBody: 0,
              hasContentLength: true,
              wsSent: size,
              wsReceived: 0,
              promptInTextBytes: promptIn,
              promptOutTextBytes: 0,
            });
          }
        } catch {
          /* still send the frame */
        }
        return nativeSend.apply(ws, arguments);
      };
      ws.addEventListener("message", (event) => {
        payloadText(event.data).then((info) => {
          if (!info) return;
          let promptOut = 0;
          if (inference && info.text) {
            const reply = extractReply(info.text);
            if (reply.recognized) {
              const total = utf8Length(reply.text);
              promptOut = total > reportedOut ? total - reportedOut : 0;
              reportedOut = Math.max(reportedOut, total);
            }
          }
          if (!info.bytes && !promptOut) return;
          report({
            receivedBody: 0,
            hasContentLength: true,
            wsSent: 0,
            wsReceived: info.bytes,
            promptInTextBytes: 0,
            promptOutTextBytes: promptOut,
          });
        }).catch(() => {});
      });
    }

    function payloadBytes(data) {
      if (typeof data === "string") return utf8Length(data);
      if (data instanceof ArrayBuffer) return data.byteLength;
      if (ArrayBuffer.isView(data)) return data.byteLength;
      if (typeof Blob !== "undefined" && data instanceof Blob) return data.size;
      return 0;
    }

    function payloadText(data) {
      if (typeof data === "string") return Promise.resolve({ bytes: utf8Length(data), text: data });
      if (data instanceof ArrayBuffer) return Promise.resolve({ bytes: data.byteLength, text: "" });
      if (ArrayBuffer.isView(data)) return Promise.resolve({ bytes: data.byteLength, text: "" });
      if (typeof Blob !== "undefined" && data instanceof Blob) {
        return data.text().then((text) => ({ bytes: data.size, text }));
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
      let reportedOut = 0;
      source.addEventListener("message", (event) => {
        const piece = typeof event.data === "string" ? event.data : "";
        const bytes = utf8Length(piece) + 7;
        let promptOut = 0;
        if (piece) {
          raw += "data: " + piece + "\n";
          if (raw.length > 2_000_000) raw = raw.slice(-1_000_000);
          const reply = extractReply(raw);
          if (reply.recognized) {
            const total = utf8Length(reply.text);
            promptOut = total > reportedOut ? total - reportedOut : 0;
            reportedOut = Math.max(reportedOut, total);
          }
        }
        report({
          receivedBody: bytes,
          hasContentLength: false,
          wsSent: 0,
          wsReceived: 0,
          promptInTextBytes: 0,
          promptOutTextBytes: promptOut,
        });
      });
    }
  },
});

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
