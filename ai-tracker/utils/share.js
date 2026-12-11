// Share payload and cooldown UI. Runs in the background and the dashboard.
// The body that leaves the browser is tokens, prompts, and impact. No message
// text and no byte counters.
import { SHARE_FUNCTION_URL } from './share-config.js';
import { CHATBOTS, bytesToTokens, ensureShape, impactFor, sumAi } from './stats-lib.js';

export const DAILY_SHARE_ALARM = "dailyShare";
export const DAY_MS = 24 * 60 * 60 * 1000;
// Must match functions/cooldown.js MIN_SUBMIT_INTERVAL_MS.
export const SHARE_MIN_INTERVAL_MS = 5 * 60 * 1000;

/** @returns {string|null} The configured HTTPS function URL, or null when it is not a Cloud Functions or Cloud Run host. */
export function functionUrl() {
  const raw = typeof SHARE_FUNCTION_URL === "string" ? SHARE_FUNCTION_URL.trim() : "";
  if (!raw) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const host = url.hostname;
  const allowed = host.endsWith(".cloudfunctions.net") || host.endsWith(".run.app");
  if (url.protocol !== "https:" || !allowed || url.username || url.password) return null;
  return raw;
}

function environmentOf(impact) {
  return {
    wh: impact.wh || 0,
    waterMl: impact.waterMl || 0,
    co2g: impact.co2g || 0,
  };
}

function sharedBot(bucket, impact) {
  const tokensIn = bytesToTokens(bucket.promptInBytes);
  const tokensOut = bytesToTokens(bucket.promptOutBytes);
  return {
    totalTokens: tokensIn + tokensOut,
    tokensIn,
    tokensOut,
    prompts: bucket.prompts || 0,
    environment: environmentOf(impact),
  };
}

function sharedAi(ai, impact) {
  const out = {};
  for (const name of Object.keys(CHATBOTS)) {
    const part = (impact.byBot && impact.byBot[name]) || { wh: 0, waterMl: 0, co2g: 0 };
    out[name] = sharedBot((ai && ai[name]) || {}, part);
  }
  return out;
}

function sharedTotals(ai, impact) {
  const sum = sumAi(ai);
  const tokensIn = bytesToTokens(sum.promptInBytes);
  const tokensOut = bytesToTokens(sum.promptOutBytes);
  return {
    totalTokens: tokensIn + tokensOut,
    tokensIn,
    tokensOut,
    prompts: sum.prompts || 0,
    environment: environmentOf(impact),
  };
}

function sharedSeries(map) {
  const out = {};
  for (const [key, period] of Object.entries(map || {})) {
    const ai = (period && period.ai) || {};
    const impact = impactFor({ ai }, "typical");
    out[key] = { ai: sharedAi(ai, impact), ...sharedTotals(ai, impact) };
  }
  return out;
}

/**
 * @param {object} stats Local stats.
 * @param {string} installId Random install id.
 * @param {{version?: string, reason?: string}} [extra]
 * @returns {object} JSON body for submit. Does not include text, URLs, bytes, or canary counters.
 */
export function submissionBody(stats, installId, extra = {}) {
  const s = ensureShape(stats);
  const impact = impactFor(s, "typical");
  return {
    sentAt: Date.now(),
    version: extra.version || "",
    installId,
    reason: extra.reason || "manual",
    since: s.since,
    ai: sharedAi(s.ai, impact),
    ...sharedTotals(s.ai, impact),
    days: sharedSeries(s.days),
    hours: sharedSeries(s.hours),
  };
}

const UNCHANGED = new Set(["not_on_network", "rate_limited", "empty_snapshot"]);

// Null means leave installId, autoShare, and lastShareAt untouched.
// A rejected send must not turn sharing on or move the cooldown clock.
/**
 * @param {{ok?: boolean, reason?: string}|null} response Result from postSubmission.
 * @param {number} now
 * @param {string} installId
 * @returns {{installId: string, autoShare: true, lastShareAt: number}|null} Null leaves storage unchanged.
 */
export function shareStoragePatch(response, now, installId) {
  if (response && response.ok === false && UNCHANGED.has(response.reason)) return null;
  return {
    installId,
    autoShare: true,
    lastShareAt: now,
  };
}

// retryAfterSec, when the server sent one, is the deadline. Otherwise the
// local lastShareAt plus SHARE_MIN_INTERVAL_MS decides. The boundary is open:
// the button enables once the interval has fully elapsed.
/**
 * @param {number|null} lastShareAt
 * @param {number} now
 * @param {number} [retryAfterSec] Server value, when present, overrides the local clock.
 * @param {number} [answeredAt]
 * @param {number} [interval] Must stay equal to functions/cooldown.js MIN_SUBMIT_INTERVAL_MS.
 * @returns {{disabled: boolean, remainingMs: number}}
 */
export function sendButtonState(lastShareAt, now, retryAfterSec, answeredAt, interval = SHARE_MIN_INTERVAL_MS) {
  let deadline = null;
  if (typeof retryAfterSec === "number" && Number.isFinite(retryAfterSec) && typeof answeredAt === "number") {
    deadline = answeredAt + Math.max(0, retryAfterSec) * 1000;
  } else if (typeof lastShareAt === "number" && Number.isFinite(lastShareAt)) {
    deadline = lastShareAt + interval;
  }
  const remainingMs = deadline == null ? 0 : Math.max(0, deadline - now);
  return { disabled: remainingMs > 0, remainingMs };
}

/** @param {number} ms @returns {string} `m:ss` remaining. */
export function formatShareWait(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes + ":" + String(seconds).padStart(2, "0");
}

/** @param {string} [reason] @param {number} [remainingMs] @returns {string} Empty when there is nothing to say. */
export function shareStatusMessage(reason, remainingMs) {
  if (reason === "rate_limited") {
    return "You shared recently. You can send again in " + formatShareWait(remainingMs) + ".";
  }
  if (reason === "empty_snapshot") return "There is no usage to share yet.";
  return "";
}

/**
 * @param {{installId?: string}} body
 * @returns {Promise<object>} Parsed JSON, or `{ok:false, reason}` for 403, 422, and 429.
 * @throws {Error} On any other HTTP status, including 409. Does not write storage.
 */
export async function postSubmission(body) {
  const url = functionUrl();
  if (!url) throw new Error("Sharing is not configured.");
  const installId = body && body.installId;
  if (!installId) throw new Error("Missing install id");
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({}));
  if (response.status === 403 && result && result.error === "not_on_network") {
    return { ok: false, reason: "not_on_network" };
  }
  if (response.status === 429 && result && result.error === "rate_limited") {
    const fromBody = Number(result.retryAfterSec);
    const fromHeader = Number(response.headers.get("retry-after"));
    const retryAfterSec = Number.isFinite(fromBody) ? fromBody : (Number.isFinite(fromHeader) ? fromHeader : 0);
    return { ok: false, reason: "rate_limited", retryAfterSec };
  }
  if (response.status === 422 && result && result.error === "empty_snapshot") {
    return { ok: false, reason: "empty_snapshot" };
  }
  if (!response.ok) {
    throw new Error(String((result && result.error) || response.status));
  }
  return result;
}
