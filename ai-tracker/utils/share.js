import { SHARE_DATABASE_URL } from './share-config.js';
import { CHATBOTS, bytesToTokens, ensureShape, impactFor, sumAi } from './stats-lib.js';

export const DAILY_SHARE_ALARM = "dailyShare";
export const DAY_MS = 24 * 60 * 60 * 1000;

export function databaseUrl() {
  const raw = typeof SHARE_DATABASE_URL === "string" ? SHARE_DATABASE_URL.trim() : "";
  if (!raw) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const host = url.hostname;
  const allowed = host.endsWith(".firebaseio.com") || host.endsWith(".firebasedatabase.app");
  if (url.protocol !== "https:" || !allowed) return null;
  return raw.replace(/\/+$/, "");
}

function environmentOf(impact) {
  return {
    wh: impact.wh || 0,
    waterMl: impact.waterMl || 0,
    co2g: impact.co2g || 0,
  };
}

function sharedBot(bucket, impact) {
  const bytesOut = bucket.bytes || 0;
  const bytesIn = bucket.bytesIn || 0;
  const tokensIn = bytesToTokens(bucket.promptInBytes);
  const tokensOut = bytesToTokens(bucket.promptOutBytes);
  return {
    totalBytes: bytesOut + bytesIn,
    bytesIn,
    bytesOut,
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
    totalBytes: (sum.bytes || 0) + (sum.bytesIn || 0),
    bytesIn: sum.bytesIn || 0,
    bytesOut: sum.bytes || 0,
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

export async function postSubmission(body) {
  const base = databaseUrl();
  if (!base) throw new Error("Sharing is not configured. Add the database URL to share-config.js.");
  const installId = body && body.installId;
  if (!installId) throw new Error("Missing install id");
  // The path is the install id, so a later send replaces this record.
  const response = await fetch(base + "/submissions/" + encodeURIComponent(installId) + ".json", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(String((result && result.error) || response.status));
  }
  return result;
}
