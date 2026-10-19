// AI Chatbot Traffic Share — background script.
// Counts bytes SENT by the browser, attributed to the top-level page that made
// the request. Requests made from a chatbot page count toward that chatbot;
// everything else counts as non-AI. Only totals are stored, locally.

const api = typeof browser !== "undefined" ? browser : chrome;

const CHATBOTS = {
  chatgpt: ["chatgpt.com", "chat.openai.com"],
  gemini: ["gemini.google.com"],
  claude: ["claude.ai"],
};

function emptyStats() {
  const ai = {};
  for (const name of Object.keys(CHATBOTS)) ai[name] = { bytes: 0, requests: 0 };
  return { since: Date.now(), ai, nonAi: { bytes: 0, requests: 0 } };
}

let stats = emptyStats();
const ready = api.storage.local.get("stats").then(({ stats: saved }) => {
  if (saved) stats = saved;
});

let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    api.storage.local.set({ stats });
  }, 1000);
}

// ---- Classification -------------------------------------------------------

function chatbotFor(urlStr) {
  let host;
  try {
    host = new URL(urlStr).hostname;
  } catch {
    return null;
  }
  for (const [name, domains] of Object.entries(CHATBOTS)) {
    if (domains.some((d) => host === d || host.endsWith("." + d))) return name;
  }
  return null;
}

// The URL of the top-level page responsible for a request.
// Firefox provides frameAncestors / documentUrl; Chrome does not, so fall back
// to the tab URL and initiator origin.
async function pageUrlOf(details) {
  if (details.type === "main_frame") return details.url;
  const ancestors = details.frameAncestors;
  if (ancestors && ancestors.length) return ancestors[ancestors.length - 1].url;
  if (details.documentUrl) return details.documentUrl;
  if (details.originUrl) return details.originUrl;
  if (details.tabId >= 0 && api.tabs) {
    try {
      const tab = await api.tabs.get(details.tabId);
      if (tab && tab.url) return tab.url;
    } catch {}
  }
  return details.initiator || details.url;
}

// Skip traffic that isn't from a web page (browser internals, extensions).
function shouldIgnore(details) {
  if (details.tabId === -1) return true;
  const origin = details.documentUrl || details.originUrl || details.initiator || "";
  return origin.startsWith("moz-extension:") || origin.startsWith("chrome-extension:");
}

// ---- Size estimation ------------------------------------------------------

const encoder = new TextEncoder();

function bodyBytes(requestBody) {
  if (!requestBody) return 0;
  if (requestBody.raw) {
    // File uploads appear as { file: path } with no size, so they count as 0.
    return requestBody.raw.reduce((n, part) => n + (part.bytes ? part.bytes.byteLength : 0), 0);
  }
  if (requestBody.formData) {
    const pairs = [];
    for (const [key, values] of Object.entries(requestBody.formData)) {
      for (const v of values) pairs.push(encodeURIComponent(key) + "=" + encodeURIComponent(v));
    }
    return encoder.encode(pairs.join("&")).length;
  }
  return 0;
}

// Approximate size of the request line + headers as HTTP/1.1 text.
// (HTTP/2 and HTTP/3 compress headers, so real on-wire size is usually smaller.)
function headerBytes(details) {
  let path = "/";
  try {
    const u = new URL(details.url);
    path = u.pathname + u.search;
  } catch {}
  let text = `${details.method} ${path} HTTP/1.1\r\n`;
  for (const h of details.requestHeaders || []) text += `${h.name}: ${h.value || ""}\r\n`;
  text += "\r\n";
  return encoder.encode(text).length;
}

// ---- Listeners ------------------------------------------------------------

const pendingBodies = new Map(); // requestId -> body bytes

api.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (shouldIgnore(details)) return;
    const b = bodyBytes(details.requestBody);
    if (b) pendingBodies.set(details.requestId, b);
  },
  { urls: ["<all_urls>"] },
  ["requestBody"]
);

// onSendHeaders fires only when a request actually goes to the network
// (not when it's served from cache), so it's where we record the bytes.
api.webRequest.onSendHeaders.addListener(
  async (details) => {
    if (shouldIgnore(details)) return;
    const body = pendingBodies.get(details.requestId) || 0;
    pendingBodies.delete(details.requestId);
    const bytes = body + headerBytes(details);

    await ready;
    const bot = chatbotFor(await pageUrlOf(details));
    const bucket = bot ? stats.ai[bot] : stats.nonAi;
    bucket.bytes += bytes;
    bucket.requests += 1;
    scheduleSave();
  },
  { urls: ["<all_urls>"] },
  ["requestHeaders"]
);

const forget = (details) => pendingBodies.delete(details.requestId);
api.webRequest.onCompleted.addListener(forget, { urls: ["<all_urls>"] });
api.webRequest.onErrorOccurred.addListener(forget, { urls: ["<all_urls>"] });

// ---- Messages from the popup ---------------------------------------------
// return true + sendResponse works in both Firefox and Chrome MV3.

api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    await ready;
    if (msg && msg.type === "get") {
      sendResponse(stats);
      return;
    }
    if (msg && msg.type === "reset") {
      stats = emptyStats();
      await api.storage.local.set({ stats });
      sendResponse(stats);
    }
  })();
  return true;
});
