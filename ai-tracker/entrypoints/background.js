// Extension background. Stores totals, counts a prompt from webRequest when the
// page meter did not, and posts shares. Message text from a fallback is
// measured and dropped. Nothing here is logged.
import {
  CHATBOTS,
  emptyStats,
  ensureShape,
  record,
  recordPrompt,
  recordPromptIO,
  recordReceived,
  countsAsPrompt
} from '@/utils/stats-lib.js';
import { extractPromptInput } from '@/utils/reply-text.js';
import { extractPromptInputBytes, isPerformAction, promptFingerprint } from '@/utils/claude-rpc.js';
import {
  DAILY_SHARE_ALARM,
  DAY_MS,
  submissionBody,
  postSubmission,
  shareStoragePatch,
} from '@/utils/share.js';
import { PROMPT_DEDUPE_MS, applyMeterUpdate, createPromptSync } from '@/utils/meter-account.js';
import { createInstallGate } from '@/utils/install-reset.js';

// How long webRequest waits for the page meter to count the same send.
const PROMPT_FALLBACK_MS = 3000;
// webRequest raw bodies above this are ignored. The page meter still sees them.
const REQUEST_BODY_CAP = 2_000_000;

export default defineBackground({
  type: 'module',
  main() {
    // AI Chatbot Traffic Share — background script.
    // Counts bytes the browser sends and receives, attributed to the top-level
    // page that made the request. Chatbot pages count toward that chatbot;
    // everything else counts as non-AI. Only totals are stored, locally.
    
    const api = browser;
    
    let stats = emptyStats();
    let saveTimer = null;
    let saveGeneration = 0;
    const installGate = createInstallGate();

    function scheduleSave() {
      if (saveTimer) return;
      const generation = saveGeneration;
      saveTimer = setTimeout(() => {
        saveTimer = null;
        if (generation !== saveGeneration) return;
        api.storage.local.set({ stats });
      }, 1000);
    }

    async function loadSavedStats() {
      const { stats: saved } = await api.storage.local.get("stats");
      if (!installGate.acceptSaved() || !saved) return;
      stats = ensureShape(saved);
    }

    // Firefox does not delete storage.local when a temporary add-on with a
    // fixed id is removed. Chrome does. A new install drops the old record
    // before it can be loaded or written back.
    async function resetInstalledStats() {
      saveGeneration += 1;
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      stats = emptyStats();
      await api.storage.local.clear();
      if (api.alarms) {
        try {
          await api.alarms.clear(DAILY_SHARE_ALARM);
        } catch {
          /* the alarm is already gone */
        }
      }
    }

    function settleStartup(reason) {
      const action = installGate.decide(reason);
      if (action === "reset") return resetInstalledStats();
      if (action === "load") return loadSavedStats();
      return Promise.resolve();
    }

    let installReason = null;
    let sawInstallEvent = false;
    api.runtime.onInstalled.addListener((details) => {
      sawInstallEvent = true;
      installReason = details && details.reason;
      if (installReason === "install") settleStartup("install").catch(() => {});
    });

    const ready = new Promise((resolve) => {
      setTimeout(() => {
        settleStartup(sawInstallEvent ? installReason : null).then(resolve, resolve);
      }, 0);
    });
    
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
    function pageUrlOfSync(details) {
      if (details.type === "main_frame") return details.url;
      const ancestors = details.frameAncestors;
      if (ancestors && ancestors.length) return ancestors[ancestors.length - 1].url;
      return details.documentUrl || details.originUrl || details.initiator || details.url;
    }
    
    async function pageUrlOf(details) {
      const sync = pageUrlOfSync(details);
      if (details.tabId >= 0 && api.tabs && (!sync || sync === details.url)) {
        try {
          const tab = await api.tabs.get(details.tabId);
          if (tab && tab.url) return tab.url;
        } catch {}
      }
      return sync;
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

    function responseHeaderBytes(details) {
      const status = details.statusLine || `HTTP/1.1 ${details.statusCode || 0}`;
      let text = status + "\r\n";
      for (const h of details.responseHeaders || []) text += `${h.name}: ${h.value || ""}\r\n`;
      text += "\r\n";
      return encoder.encode(text).length;
    }
    
    // ---- Listeners ------------------------------------------------------------
    
    const pendingBodies = new Map(); // requestId -> body bytes
    const pendingMeta = new Map(); // requestId -> { bot, body }
    const meteredTabs = new Set(); // tabs where the page script is measuring bodies
    const promptSync = createPromptSync();

    // webRequest can see a conversation POST that the page hook missed
    // (Gemini's WebChannel keeps its own fetch). Wait briefly so a hook that
    // did see the turn wins, and both browsers record that turn once.
    const recentPrompt = new Map();

    function requestBodyBytes(requestBody) {
      if (!requestBody || !requestBody.raw) return null;
      let size = 0;
      const parts = [];
      for (const part of requestBody.raw) {
        if (!part.bytes) continue;
        size += part.bytes.byteLength;
        if (size > REQUEST_BODY_CAP) return null;
        parts.push(new Uint8Array(part.bytes));
      }
      if (!parts.length) return null;
      const out = new Uint8Array(size);
      let offset = 0;
      for (const part of parts) {
        out.set(part, offset);
        offset += part.length;
      }
      return out;
    }

    function armPromptFallback(details, bot, dedupe, bytes) {
      // One Gemini turn is posted twice (the generate payload and the small
      // user packet). The text matches, so the second post is the same prompt.
      const key = `${details.tabId}:${bot}`;
      const now = Date.now();
      const previous = recentPrompt.get(key);
      if (previous && previous.dedupe === dedupe && now - previous.at < PROMPT_DEDUPE_MS) return;
      recentPrompt.set(key, { dedupe, at: now });
      let timer = null;
      const keep = promptSync.onRequest(details.tabId, bot, details.requestId, () => clearTimeout(timer));
      if (!keep) return;
      timer = setTimeout(() => {
        promptSync.drop(details.requestId);
        ready.then(() => {
          recordPrompt(stats, bot);
          recordPromptIO(stats, bot, bytes, 0);
          scheduleSave();
        });
      }, PROMPT_FALLBACK_MS);
    }

    function schedulePromptFallback(details, bot, bodyText) {
      const extracted = extractPromptInput(bodyText);
      if (!extracted.recognized || !extracted.bytes) return;
      if (!countsAsPrompt(bot, details.url, details.method, true)) return;
      armPromptFallback(details, bot, extracted.text, extracted.bytes);
    }

    function scheduleRpcPromptFallback(details, bot) {
      const raw = requestBodyBytes(details.requestBody);
      if (!raw) return;
      const extracted = extractPromptInputBytes(raw);
      if (!extracted.recognized || !extracted.bytes) return;
      if (!countsAsPrompt(bot, details.url, details.method, true)) return;
      armPromptFallback(details, bot, promptFingerprint(raw), extracted.bytes);
    }

    function requestBodyText(requestBody) {
      if (!requestBody) return "";
      if (requestBody.formData) {
        const params = new URLSearchParams();
        for (const [key, values] of Object.entries(requestBody.formData)) {
          for (const value of values) params.append(key, value);
        }
        const text = params.toString();
        // Chrome sometimes sets an empty formData while Edge leaves the body in raw.
        if (text) return text;
      }
      if (!requestBody.raw) return "";
      let size = 0;
      const parts = [];
      for (const part of requestBody.raw) {
        if (!part.bytes) continue;
        size += part.bytes.byteLength;
        if (size > REQUEST_BODY_CAP) return "";
        parts.push(new TextDecoder().decode(part.bytes));
      }
      return parts.join("");
    }
    
    function contentLength(details) {
      const headers = details.responseHeaders || [];
      const hit = headers.find((h) => h.name && h.name.toLowerCase() === "content-length");
      const n = hit ? parseInt(hit.value, 10) : 0;
      return Number.isFinite(n) && n > 0 ? n : 0;
    }
    
    api.webRequest.onBeforeRequest.addListener(
      (details) => {
        if (shouldIgnore(details)) return;
        const b = bodyBytes(details.requestBody);
        if (b) pendingBodies.set(details.requestId, b);
        const bot = chatbotFor(pageUrlOfSync(details)) || chatbotFor(details.url);
        if (bot && isPerformAction(details.url)) scheduleRpcPromptFallback(details, bot);
        else if (bot) schedulePromptFallback(details, bot, requestBodyText(details.requestBody));
      },
      { urls: ["<all_urls>"] },
      ["requestBody"]
    );
    
    // onSendHeaders fires only when a request actually goes to the network
    // (not when it's served from cache), so it's where we record the bytes.
    api.webRequest.onSendHeaders.addListener(
      (details) => {
        if (shouldIgnore(details)) return;
        const body = pendingBodies.get(details.requestId) || 0;
        pendingBodies.delete(details.requestId);
        const bytes = body + headerBytes(details);
        const syncBot = chatbotFor(pageUrlOfSync(details));
        pendingMeta.set(details.requestId, { bot: syncBot, body });

        (async () => {
          await ready;
          const bot = chatbotFor(await pageUrlOf(details)) || syncBot;
          pendingMeta.set(details.requestId, { bot, body });
          // Prompt counts come from the message text, not from this request.
          // A prepare call, a socket heartbeat, and a real send would otherwise
          // share one counter.
          record(stats, bot, bytes, false);
          scheduleSave();
        })();
      },
      { urls: ["<all_urls>"] },
      ["requestHeaders"]
    );
    
    api.webRequest.onHeadersReceived.addListener(
      async (details) => {
        if (shouldIgnore(details)) return;
        if (details.fromCache) return;
        const meta = pendingMeta.get(details.requestId);
        const bot = (meta && meta.bot) || chatbotFor(pageUrlOfSync(details));
        const bodyLen = contentLength(details);
        const received = bodyLen + responseHeaderBytes(details);
        await ready;
        recordReceived(stats, bot, received);
        scheduleSave();
      },
      { urls: ["<all_urls>"] },
      ["responseHeaders"]
    );
    
    const forget = (details) => {
      pendingBodies.delete(details.requestId);
      pendingMeta.delete(details.requestId);
    };

    // Body bytes the chatbot page actually read. Headers and Content-Length
    // are already counted above, so a body is added only when the response
    // had no length (the usual case for a streamed reply).
    function markMetered(sender) {
      if (sender && sender.tab && sender.tab.id >= 0) meteredTabs.add(sender.tab.id);
    }

    if (api.tabs && api.tabs.onRemoved) {
      api.tabs.onRemoved.addListener((tabId) => meteredTabs.delete(tabId));
    }

    function applyMeter(sender, msg) {
      if (!sender || sender.id !== api.runtime.id) return false;
      markMetered(sender);
      const bot = chatbotFor(sender.url || (sender.tab && sender.tab.url) || "");
      if (!bot) return false;
      const tabId = sender.tab && sender.tab.id;
      if (msg.promptInTextBytes && tabId >= 0) promptSync.onMeter(tabId, bot);
      const applied = applyMeterUpdate(stats, bot, msg);
      if (applied) scheduleSave();
      return applied;
    }
    api.webRequest.onCompleted.addListener(forget, { urls: ["<all_urls>"] });
    api.webRequest.onErrorOccurred.addListener(forget, { urls: ["<all_urls>"] });
    
    async function openDashboard() {
      const url = api.runtime.getURL("dashboard.html");
      const existing = await api.tabs.query({ url });
      if (existing[0]) {
        await api.tabs.update(existing[0].id, { active: true });
        if (api.windows && existing[0].windowId != null) {
          try {
            await api.windows.update(existing[0].windowId, { focused: true });
          } catch {}
        }
        return;
      }
      await api.tabs.create({ url });
    }

    async function shareStatus() {
      const stored = await api.storage.local.get(["autoShare", "lastShareAt"]);
      return {
        autoShare: !!stored.autoShare,
        lastShareAt: stored.lastShareAt || null,
        configured: true,
      };
    }

    async function scheduleDailyShare() {
      if (!api.alarms) return;
      await api.alarms.clear(DAILY_SHARE_ALARM);
      await api.alarms.create(DAILY_SHARE_ALARM, {
        delayInMinutes: 24 * 60,
        periodInMinutes: 24 * 60,
      });
    }

    async function stopShare() {
      await api.storage.local.set({ autoShare: false });
      if (api.alarms) await api.alarms.clear(DAILY_SHARE_ALARM);
      return shareStatus();
    }

    // sends stats to database, uses same installId if already set, otherwise generates a random ID
    async function performShare(reason) {
      await ready;
      const stored = await api.storage.local.get("installId");
      const installId = stored.installId || crypto.randomUUID();
      const body = submissionBody(stats, installId, {
        version: api.runtime.getManifest().version,
        reason,
      });
      const posted = await postSubmission(body);
      const patch = shareStoragePatch(posted, Date.now(), installId);
      if (!patch) {
        const rejected = { ok: false, reason: posted.reason };
        if (posted.reason === "rate_limited") rejected.retryAfterSec = posted.retryAfterSec;
        return rejected;
      }
      await api.storage.local.set(patch);
      await scheduleDailyShare();
      return {
        ok: true,
        autoShare: true,
        lastShareAt: patch.lastShareAt,
      };
    }

    if (api.alarms) {
      api.alarms.onAlarm.addListener((alarm) => {
        if (alarm.name !== DAILY_SHARE_ALARM) return;
        performShare("daily").catch(() => {});
      });
    }

    ready.then(async () => {
      const stored = await api.storage.local.get(["autoShare", "lastShareAt"]);
      if (!stored.autoShare) return;
      await scheduleDailyShare();
      if (!stored.lastShareAt || Date.now() - stored.lastShareAt >= DAY_MS) {
        performShare("daily").catch(() => {});
      }
    });
    
    // ---- Messages from the popup / dashboard ---------------------------------
    // return true + sendResponse works in both Firefox and Chrome MV3.
    
    api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      (async () => {
        await ready;
        if (msg && msg.type === "get") {
          sendResponse(stats);
          return;
        }
        if (msg && msg.type === "openDashboard") {
          await openDashboard();
          sendResponse(true);
          return;
        }
        if (msg && msg.type === "share") {
          try {
            sendResponse(await performShare("manual"));
          } catch (error) {
            sendResponse({ ok: false, error: error.message || String(error) });
          }
          return;
        }
        if (msg && msg.type === "shareStatus") {
          sendResponse(await shareStatus());
          return;
        }
        if (msg && msg.type === "stopShare") {
          sendResponse(await stopShare());
          return;
        }
        if (msg && msg.type === "meterReady") {
          markMetered(sender);
          sendResponse(true);
          return;
        }
        if (msg && msg.type === "meter") {
          sendResponse(applyMeter(sender, msg));
        }
      })();
      return true;
    });
  }
});