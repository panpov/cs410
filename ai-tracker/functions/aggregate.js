// Rebuilds /public/campusAggregate from /submissions. Runs in us-central1
// because the Realtime Database is there. Copies counts only. A note or
// message field on a submission is not copied.
import { onValueWritten } from "firebase-functions/v2/database";
import { initializeApp, getApps } from "firebase-admin/app";
import { getDatabase } from "firebase-admin/database";

const DATABASE_URL = "https://ai-traffic-app-d5404-default-rtdb.firebaseio.com";
const DATABASE_INSTANCE = "ai-traffic-app-d5404-default-rtdb";

// firebase-functions creates its own named app before a database trigger runs,
// so getApps() is not empty here. Look for the default app by name.
function dbInstance() {
  const app = getApps().find((a) => a.name === "[DEFAULT]")
    ?? initializeApp({ databaseURL: DATABASE_URL });
  return getDatabase(app);
}

const BOTS = ["chatgpt", "gemini", "claude"];
const DAY_KEEP = 30;
const HOUR_KEEP = 48;

function emptyBot() {
  return {
    prompts: 0,
    tokensIn: 0,
    tokensOut: 0,
    totalTokens: 0,
    environment: { wh: 0, waterMl: 0, co2g: 0 },
  };
}

function emptyPeriod() {
  return {
    ai: {
      chatgpt: emptyBot(),
      gemini: emptyBot(),
      claude: emptyBot(),
    },
    prompts: 0,
    tokensIn: 0,
    tokensOut: 0,
    totalTokens: 0,
    environment: { wh: 0, waterMl: 0, co2g: 0 },
  };
}

function addBot(target, src) {
  if (!src || typeof src !== "object") return;
  const p = Number(src.prompts) || 0;
  const tIn = Number(src.tokensIn) || 0;
  const tOut = Number(src.tokensOut) || 0;
  const tTot = Number(src.totalTokens) || (tIn + tOut);
  const env = src.environment || {};

  target.prompts += p;
  target.tokensIn += tIn;
  target.tokensOut += tOut;
  target.totalTokens += tTot;
  target.environment.wh += Number(env.wh) || 0;
  target.environment.waterMl += Number(env.waterMl) || 0;
  target.environment.co2g += Number(env.co2g) || 0;
}

function recomputeTotals(obj) {
  obj.prompts = 0;
  obj.tokensIn = 0;
  obj.tokensOut = 0;
  obj.totalTokens = 0;
  obj.environment.wh = 0;
  obj.environment.waterMl = 0;
  obj.environment.co2g = 0;

  for (const bot of BOTS) {
    const b = obj.ai[bot];
    obj.prompts += b.prompts;
    obj.tokensIn += b.tokensIn;
    obj.tokensOut += b.tokensOut;
    obj.totalTokens += b.totalTokens;
    obj.environment.wh += b.environment.wh;
    obj.environment.waterMl += b.environment.waterMl;
    obj.environment.co2g += b.environment.co2g;
  }
}

function pruneMap(map, keep) {
  const keys = Object.keys(map).sort();
  const drop = keys.length - keep;
  for (let i = 0; i < drop; i++) {
    delete map[keys[i]];
  }
}

/**
 * @param {{ref: (path: string) => {once: Function, set: Function}}} [db]
 * @returns {Promise<object>} The aggregate that was written to /public/campusAggregate.
 */
export async function rebuildAggregateNow(db = dbInstance()) {
  const snap = await db.ref("/submissions").once("value");
  const records = snap.val() || {};

  const agg = {
    updatedAt: Date.now(),
    participantCount: 0,
    since: null,
    ai: {
      chatgpt: emptyBot(),
      gemini: emptyBot(),
      claude: emptyBot(),
    },
    prompts: 0,
    tokensIn: 0,
    tokensOut: 0,
    totalTokens: 0,
    environment: { wh: 0, waterMl: 0, co2g: 0 },
    days: {},
    hours: {},
  };

  for (const [installId, sub] of Object.entries(records)) {
    if (!installId || !sub || typeof sub !== "object") continue;
    agg.participantCount += 1;

    if (typeof sub.since === "number" && Number.isFinite(sub.since) && sub.since > 0) {
      agg.since = agg.since === null ? sub.since : Math.min(agg.since, sub.since);
    }

    for (const bot of BOTS) {
      addBot(agg.ai[bot], sub.ai && sub.ai[bot]);
    }

    for (const [dk, period] of Object.entries(sub.days || {})) {
      if (!agg.days[dk]) agg.days[dk] = emptyPeriod();
      for (const bot of BOTS) {
        addBot(agg.days[dk].ai[bot], period && period.ai && period.ai[bot]);
      }
      recomputeTotals(agg.days[dk]);
    }

    for (const [hk, period] of Object.entries(sub.hours || {})) {
      if (!agg.hours[hk]) agg.hours[hk] = emptyPeriod();
      for (const bot of BOTS) {
        addBot(agg.hours[hk].ai[bot], period && period.ai && period.ai[bot]);
      }
      recomputeTotals(agg.hours[hk]);
    }
  }

  recomputeTotals(agg);
  pruneMap(agg.days, DAY_KEEP);
  pruneMap(agg.hours, HOUR_KEEP);

  await db.ref("/public/campusAggregate").set(agg);
  return agg;
}

// The database instance is in us-central1. The trigger must use that region
// and the instance name. The Admin SDK still uses DATABASE_URL.
export const rebuildCampusAggregate = onValueWritten(
  {
    ref: "/submissions/{installId}",
    instance: DATABASE_INSTANCE,
    region: "us-central1",
  },
  async () => {
    await rebuildAggregateNow(dbInstance());
  },
);