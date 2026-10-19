const CHATBOTS = {
  chatgpt: ["chatgpt.com", "chat.openai.com"],
  gemini: ["gemini.google.com"],
  claude: ["claude.ai"],
};

const NAMES = { chatgpt: "ChatGPT", gemini: "Gemini", claude: "Claude" };
const COLORS = { chatgpt: "#10a37f", gemini: "#4285f4", claude: "#d97757", other: "#8a8580", ai: "#c4552d" };

const DAY_KEEP = 30;
const HOUR_KEEP = 48;

function emptyAi() {
  const ai = {};
  for (const name of Object.keys(CHATBOTS)) ai[name] = { bytes: 0, requests: 0 };
  return ai;
}

function emptyPeriod() {
  return { ai: emptyAi(), nonAi: { bytes: 0, requests: 0 } };
}

function emptyStats() {
  return { since: Date.now(), ai: emptyAi(), nonAi: { bytes: 0, requests: 0 }, days: {}, hours: {} };
}

function ensureShape(stats) {
  if (!stats) return emptyStats();
  if (!stats.ai) stats.ai = emptyAi();
  for (const name of Object.keys(CHATBOTS)) {
    if (!stats.ai[name]) stats.ai[name] = { bytes: 0, requests: 0 };
  }
  if (!stats.nonAi) stats.nonAi = { bytes: 0, requests: 0 };
  if (!stats.days) stats.days = {};
  if (!stats.hours) stats.hours = {};
  if (!stats.since) stats.since = Date.now();
  return stats;
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function dayKey(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function hourKey(d = new Date()) {
  return `${dayKey(d)}T${pad2(d.getHours())}`;
}

function addToBucket(bucket, bot, bytes) {
  const target = bot ? bucket.ai[bot] : bucket.nonAi;
  target.bytes += bytes;
  target.requests += 1;
}

function pruneMap(map, keep) {
  const keys = Object.keys(map).sort();
  const drop = keys.length - keep;
  if (drop <= 0) return;
  for (let i = 0; i < drop; i++) delete map[keys[i]];
}

function record(stats, bot, bytes) {
  ensureShape(stats);
  addToBucket(stats, bot, bytes);
  const now = new Date();
  const dk = dayKey(now);
  const hk = hourKey(now);
  if (!stats.days[dk]) stats.days[dk] = emptyPeriod();
  addToBucket(stats.days[dk], bot, bytes);
  if (!stats.hours[hk]) stats.hours[hk] = emptyPeriod();
  addToBucket(stats.hours[hk], bot, bytes);
  pruneMap(stats.days, DAY_KEEP);
  pruneMap(stats.hours, HOUR_KEEP);
}

function sumAi(ai) {
  const out = { bytes: 0, requests: 0 };
  for (const b of Object.values(ai || {})) {
    out.bytes += b.bytes || 0;
    out.requests += b.requests || 0;
  }
  return out;
}

function fmtBytes(n) {
  n = n || 0;
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return (i === 0 ? n : n.toFixed(1)) + " " + units[i];
}

function lastHours(stats, n = 24) {
  const out = [];
  const d = new Date();
  d.setMinutes(0, 0, 0);
  for (let i = n - 1; i >= 0; i--) {
    const t = new Date(d.getTime() - i * 3600000);
    const key = hourKey(t);
    out.push({
      key,
      label: pad2(t.getHours()) + ":00",
      period: (stats.hours && stats.hours[key]) || emptyPeriod(),
    });
  }
  return out;
}

function lastDays(stats, n = 30) {
  const out = [];
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  for (let i = n - 1; i >= 0; i--) {
    const t = new Date(d.getTime() - i * 86400000);
    const key = dayKey(t);
    out.push({
      key,
      label: pad2(t.getMonth() + 1) + "/" + pad2(t.getDate()),
      period: (stats.days && stats.days[key]) || emptyPeriod(),
    });
  }
  return out;
}
