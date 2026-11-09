import { SHARE_DATABASE_URL } from '@/utils/share-config.js';
import { ensureShape } from '@/utils/stats-lib.js';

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

export function submissionBody(stats, installId, extra = {}) {
  const s = ensureShape(stats);
  return {
    sentAt: Date.now(),
    version: extra.version || "",
    installId,
    reason: extra.reason || "manual",
    stats: {
      since: s.since,
      ai: s.ai,
      nonAi: {
        bytes: s.nonAi.bytes,
        bytesIn: s.nonAi.bytesIn || 0,
        requests: s.nonAi.requests,
      },
      days: s.days,
      hours: s.hours,
    },
  };
}

export async function postSubmission(body) {
  const base = databaseUrl();
  if (!base) throw new Error("Sharing is not configured. Add the database URL to share-config.js.");
  const response = await fetch(base + "/submissions.json", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(String((result && result.error) || response.status));
  }
  return result;
}
