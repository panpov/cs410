import { CHATBOTS, emptyStats, ensureShape } from './stats-lib.js';

export const FIREBASE_DB_URL = "https://ai-traffic-app-d5404-default-rtdb.firebaseio.com/";
const AGGREGATE_URL = `${FIREBASE_DB_URL}/public/campusAggregate.json`;

function hydrateBot(src) {
  const tokensIn = Number(src?.tokensIn) || 0;
  const tokensOut = Number(src?.tokensOut) || 0;
  const prompts = Number(src?.prompts) || 0;
  return {
    prompts,
    promptInBytes: tokensIn * 4,
    promptOutBytes: tokensOut * 4,
    bytes: 0,
    bytesIn: 0,
    requests: prompts,
    unrecognizedReplies: 0,
    unparsedPrompts: 0,
  };
}

function hydratePeriod(rawPeriod) {
  const ai = {};
  for (const bot of Object.keys(CHATBOTS)) {
    ai[bot] = hydrateBot(rawPeriod?.ai?.[bot]);
  }
  return {
    ai,
    nonAi: { bytes: 0, bytesIn: 0, requests: 0 },
  };
}

function scaleBot(botBucket, factor) {
  return {
    ...botBucket,
    prompts: (botBucket.prompts || 0) * factor,
    promptInBytes: (botBucket.promptInBytes || 0) * factor,
    promptOutBytes: (botBucket.promptOutBytes || 0) * factor,
    requests: (botBucket.requests || 0) * factor,
  };
}

export function scaleStats(stats, factor) {
  if (!factor || factor === 1) return ensureShape(stats);
  const s = ensureShape(stats);
  const out = emptyStats();
  out.since = s.since;
  for (const bot of Object.keys(CHATBOTS)) {
    out.ai[bot] = scaleBot(s.ai[bot], factor);
  }
  for (const [k, period] of Object.entries(s.days || {})) {
    const ai = {};
    for (const bot of Object.keys(CHATBOTS)) {
      ai[bot] = scaleBot(period.ai?.[bot] || {}, factor);
    }
    out.days[k] = { ai, nonAi: { bytes: 0, bytesIn: 0, requests: 0 } };
  }
  for (const [k, period] of Object.entries(s.hours || {})) {
    const ai = {};
    for (const bot of Object.keys(CHATBOTS)) {
      ai[bot] = scaleBot(period.ai?.[bot] || {}, factor);
    }
    out.hours[k] = { ai, nonAi: { bytes: 0, bytesIn: 0, requests: 0 } };
  }
  return ensureShape(out);
}

export async function fetchCampusStats() {
  const res = await fetch(AGGREGATE_URL, { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const raw = await res.json();
  if (!raw) {
    return {
      rawStats: ensureShape(emptyStats()),
      meta: { participantCount: 0, updatedAt: null },
    };
  }

  const stats = emptyStats();
  stats.since = typeof raw.since === "number" && raw.since > 0 ? raw.since : Date.now();

  for (const bot of Object.keys(CHATBOTS)) {
    stats.ai[bot] = hydrateBot(raw.ai?.[bot]);
  }
  for (const [dk, period] of Object.entries(raw.days || {})) {
    stats.days[dk] = hydratePeriod(period);
  }
  for (const [hk, period] of Object.entries(raw.hours || {})) {
    stats.hours[hk] = hydratePeriod(period);
  }

  return {
    rawStats: ensureShape(stats),
    meta: {
      participantCount: Number(raw.participantCount) || 0,
      updatedAt: raw.updatedAt || null,
    },
  };
}