// Shared stats, prompt URL checks, and impact math. No I/O. Imported by the
// background, the popup, the dashboard, the page meter, and the share payload.
// URL checks are reverse-engineered and documented in docs/wire-formats.md.
const CHATBOTS = {
  chatgpt: ["chatgpt.com", "chat.openai.com"],
  // The logged-in web app sends the turn to geminiweb-pa, not gemini.google.com.
  gemini: ["gemini.google.com", "geminiweb-pa.clients6.google.com"],
  claude: ["claude.ai"],
};

const NAMES = { chatgpt: "ChatGPT", gemini: "Gemini", claude: "Claude" };
const COLORS = {
  chatgpt: "#0f9d76",
  gemini: "#4b8bf5",
  claude: "#d97757",
  other: "#c4bdb3",
  ai: "#c4552d",
};

// URL fragments still used when a response body has to be read without the
// request text. Prompt counting itself uses the path checks below.
const INFERENCE_HINTS = {
  chatgpt: ["/backend-api/conversation", "/backend-api/f/conversation", "/backend-anon/conversation", "/backend-alt/conversation"],
  gemini: ["streamgenerate", "generatecontent", "processsession"],
  claude: ["/completion", "append_message", "/v1/messages", "retry_completion", "/conversations/", "/sessions/", "/cowork/"],
};

const DAY_KEEP = 30;
const HOUR_KEEP = 48;

// ~386 g CO₂e / kWh — EPA eGRID U.S. average used when a vendor does not publish CO₂.
const EPA_G_PER_WH = 0.386;

const IMPACT_SCENARIOS = {
  typical: {
    id: "typical",
    label: "Typical text prompt",
    blurb:
      "Median/average text query using 2025 company figures (OpenAI, Google) and Epoch AI for ChatGPT-class models. Training, images, and reasoning-heavy jobs are not included.",
    perPrompt: {
      chatgpt: { wh: 0.34, waterMl: 0.322, co2g: 0.34 * EPA_G_PER_WH },
      gemini: { wh: 0.24, waterMl: 0.26, co2g: 0.03 },
      claude: { wh: 0.3, waterMl: 0.3, co2g: 0.3 * EPA_G_PER_WH },
    },
  },
  grid: {
    id: "grid",
    label: "US-average grid carbon",
    blurb:
      "Same electricity and water as a typical prompt, but CO₂ uses the U.S. grid average for every chatbot so vendor clean-energy purchases are not assumed.",
    perPrompt: {
      chatgpt: { wh: 0.34, waterMl: 0.322, co2g: 0.34 * EPA_G_PER_WH },
      gemini: { wh: 0.24, waterMl: 0.26, co2g: 0.24 * EPA_G_PER_WH },
      claude: { wh: 0.3, waterMl: 0.3, co2g: 0.3 * EPA_G_PER_WH },
    },
  },
  high: {
    id: "high",
    label: "Heavier prompt",
    blurb:
      "Older ~3 Wh/query public estimates and a full-LCA-style water and carbon intensity (in the range of Mistral’s 2025 disclosure). Closer to long-context or reasoning-heavy use.",
    perPrompt: {
      chatgpt: { wh: 3, waterMl: 45, co2g: 1.14 },
      gemini: { wh: 3, waterMl: 45, co2g: 1.14 },
      claude: { wh: 3, waterMl: 45, co2g: 1.14 },
    },
  },
};

function emptyBot() {
  return {
    bytes: 0,
    bytesIn: 0,
    requests: 0,
    prompts: 0,
    promptInBytes: 0,
    promptOutBytes: 0,
    unrecognizedReplies: 0,
    unparsedPrompts: 0,
  };
}

function emptyAi() {
  const ai = {};
  for (const name of Object.keys(CHATBOTS)) ai[name] = emptyBot();
  return ai;
}

function emptyPeriod() {
  return { ai: emptyAi(), nonAi: { bytes: 0, bytesIn: 0, requests: 0 } };
}

/** @returns {object} A new stats record. `since` is the time this object was created. */
function emptyStats() {
  return { since: Date.now(), ai: emptyAi(), nonAi: { bytes: 0, requests: 0 }, days: {}, hours: {} };
}

function ensureBot(bucket) {
  bucket.bytes = bucket.bytes || 0;
  bucket.bytesIn = bucket.bytesIn || 0;
  bucket.requests = bucket.requests || 0;
  bucket.prompts = bucket.prompts || 0;
  bucket.promptInBytes = bucket.promptInBytes || 0;
  bucket.promptOutBytes = bucket.promptOutBytes || 0;
  bucket.unrecognizedReplies = bucket.unrecognizedReplies || 0;
  bucket.unparsedPrompts = bucket.unparsedPrompts || 0;
  return bucket;
}

/** @param {object|null} stats Mutated. @returns {object} The same object, with missing counters set to 0. */
function ensureShape(stats) {
  if (!stats) return emptyStats();
  if (!stats.ai) stats.ai = emptyAi();
  for (const name of Object.keys(CHATBOTS)) {
    stats.ai[name] = ensureBot(stats.ai[name] || {});
  }
  if (!stats.nonAi) stats.nonAi = { bytes: 0, bytesIn: 0, requests: 0 };
  stats.nonAi.bytes = stats.nonAi.bytes || 0;
  stats.nonAi.bytesIn = stats.nonAi.bytesIn || 0;
  stats.nonAi.requests = stats.nonAi.requests || 0;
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

function matchesInference(bot, url) {
  if (!bot) return false;
  const u = String(url || "").toLowerCase();
  return (INFERENCE_HINTS[bot] || []).some((hint) => u.includes(hint));
}

function requestPath(url) {
  try {
    const parsed = new URL(url, "https://localhost");
    return { path: parsed.pathname.toLowerCase(), search: parsed.search.toLowerCase() };
  } catch {
    return { path: String(url || "").toLowerCase(), search: "" };
  }
}

// ChatGPT posts a draft to /conversation/prepare while the user is still
// typing, and /conversation/init when a chat opens. Neither one is a send.
function isPromptSideChannel(url) {
  const { path } = requestPath(url);
  return /\/(prepare|init|chat-requirements)\/?$/.test(path);
}

/** @param {string|null} bot @param {string} url @param {string} method @returns {boolean} True for a known send URL. Does not look at the body. */
function looksLikePrompt(bot, url, method) {
  const m = (method || "GET").toUpperCase();
  if ((m !== "POST" && m !== "PUT") || !bot || isPromptSideChannel(url)) return false;
  const { path, search } = requestPath(url);
  if (bot === "chatgpt") {
    return /^\/backend-(?:api|alt|anon)\/(?:f\/)?conversation\/?$/.test(path);
  }
  if (bot === "claude") return claudeTurnPath(path);
  if (bot === "gemini") {
    const haystack = path + search;
    // StreamGenerate is the older web RPC. processSession is the WebChannel
    // send. Other BardChatUi RPCs (titles, config, sync) are not turns.
    return haystack.includes("streamgenerate") || haystack.includes("generatecontent") || haystack.includes("processsession");
  }
  return false;
}

// Completion-style paths, plus conversation/session/cowork sends. Creating the
// chat_conversations collection is not a turn; the legacy tests keep that out.
function claudeTurnPath(path) {
  if (/\/(?:retry_)?completion\/?$/.test(path) || path.includes("append_message") || path.includes("/v1/messages")) {
    return true;
  }
  // RPC sends. A PerformAction without user text is not counted; countsAsPrompt
  // still requires the body to carry field 2.3.
  if (/conversationservice\/performaction\/?$/.test(path)) return true;
  if (/\/(?:conversations?|sessions?|cowork)\/[^/]+\/(?:messages?|send|turn|generate|complete|stream|prompt|chat)(?:\/|$)/.test(path)) {
    return true;
  }
  if (/\/(?:sessions?|conversations?)\/?$/.test(path) && !/chat_conversations\/?$/.test(path)) return true;
  return false;
}

// Some Claude sockets use a short path and put the turn in the frame body.
function claudeSocketPath(path) {
  return /\/(?:ws|websocket|socket|realtime)(?:\/|$)/.test(path);
}

// Gemini heartbeats and batchexecute sync calls reuse similar JSON, so a
// recognized body on some other URL is not a send. A Claude socket with a
// recognized user turn counts even when the path is only /ws.
/** @param {string|null} bot @param {string} url @param {string} method @param {boolean} bodyRecognized @returns {boolean} Gemini and PerformAction also require a recognized body. */
function countsAsPrompt(bot, url, method, bodyRecognized) {
  const m = (method || "GET").toUpperCase();
  if ((m !== "POST" && m !== "PUT") || !bot || isPromptSideChannel(url)) return false;
  if (bot === "claude" && bodyRecognized && claudeSocketPath(requestPath(url).path)) return true;
  if (!looksLikePrompt(bot, url, method)) return false;
  if (bot === "gemini") return !!bodyRecognized;
  if (bot === "claude" && /conversationservice\/performaction\/?$/.test(requestPath(url).path)) {
    return !!bodyRecognized;
  }
  return true;
}

function addToBucket(bucket, bot, bytes, isPrompt) {
  const target = bot ? bucket.ai[bot] : bucket.nonAi;
  target.bytes += bytes;
  target.requests += 1;
  if (bot && isPrompt) target.prompts = (target.prompts || 0) + 1;
}

function addPromptIO(bucket, bot, inBytes, outBytes) {
  const target = bucket.ai[bot];
  if (!target) return;
  target.promptInBytes = (target.promptInBytes || 0) + (inBytes || 0);
  target.promptOutBytes = (target.promptOutBytes || 0) + (outBytes || 0);
}

function addPrompt(bucket, bot) {
  const target = bucket.ai[bot];
  if (!target) return;
  target.prompts = (target.prompts || 0) + 1;
}

function addReceived(bucket, bot, bytes) {
  const target = bot ? bucket.ai[bot] : bucket.nonAi;
  target.bytesIn = (target.bytesIn || 0) + bytes;
}

function pruneMap(map, keep) {
  const keys = Object.keys(map).sort();
  const drop = keys.length - keep;
  if (drop <= 0) return;
  for (let i = 0; i < drop; i++) delete map[keys[i]];
}

function withPeriods(stats, fn) {
  ensureShape(stats);
  fn(stats);
  const now = new Date();
  const dk = dayKey(now);
  const hk = hourKey(now);
  if (!stats.days[dk]) stats.days[dk] = emptyPeriod();
  fn(stats.days[dk]);
  if (!stats.hours[hk]) stats.hours[hk] = emptyPeriod();
  fn(stats.hours[hk]);
  pruneMap(stats.days, DAY_KEEP);
  pruneMap(stats.hours, HOUR_KEEP);
}

function record(stats, bot, bytes, isPrompt) {
  withPeriods(stats, (bucket) => addToBucket(bucket, bot, bytes, isPrompt));
}

function recordPromptIO(stats, bot, inBytes, outBytes) {
  if (!bot) return;
  withPeriods(stats, (bucket) => addPromptIO(bucket, bot, inBytes, outBytes));
}

function recordPrompt(stats, bot) {
  if (!bot) return;
  withPeriods(stats, (bucket) => addPrompt(bucket, bot));
}

// A completion-sized body arrived and none of the known reply shapes matched.
// The count is local only; the share payload does not include it.
function recordUnparsed(stats, bot, delta) {
  if (!bot || !delta) return;
  withPeriods(stats, (bucket) => {
    const target = bucket.ai[bot];
    if (!target) return;
    const next = (target.unparsedPrompts || 0) + delta;
    target.unparsedPrompts = next > 0 ? next : 0;
  });
}

function recordUnrecognized(stats, bot, delta) {
  if (!bot || !delta) return;
  withPeriods(stats, (bucket) => {
    const target = bucket.ai[bot];
    if (!target) return;
    const next = (target.unrecognizedReplies || 0) + delta;
    target.unrecognizedReplies = next > 0 ? next : 0;
  });
}

function recordReceived(stats, bot, bytes) {
  if (!bytes) return;
  withPeriods(stats, (bucket) => addReceived(bucket, bot, bytes));
}

// Extra body bytes the page measured (streamed responses, WebSocket frames).
// Does not increment the request or prompt counters.
function addByteTotals(stats, bot, sent, received) {
  sent = sent || 0;
  received = received || 0;
  if (!sent && !received) return;
  withPeriods(stats, (bucket) => {
    const target = bot ? bucket.ai[bot] : bucket.nonAi;
    if (sent) target.bytes += sent;
    if (received) target.bytesIn = (target.bytesIn || 0) + received;
  });
}

function trafficBytes(bucket) {
  return (bucket.bytes || 0) + (bucket.bytesIn || 0);
}

function sumAi(ai) {
  const out = { bytes: 0, bytesIn: 0, requests: 0, prompts: 0, promptInBytes: 0, promptOutBytes: 0 };
  for (const b of Object.values(ai || {})) {
    out.bytes += b.bytes || 0;
    out.bytesIn += b.bytesIn || 0;
    out.requests += b.requests || 0;
    out.prompts += b.prompts || 0;
    out.promptInBytes += b.promptInBytes || 0;
    out.promptOutBytes += b.promptOutBytes || 0;
  }
  return out;
}

// OpenAI-style English rule of thumb: ~4 characters ≈ 1 token.
// Applied to every chatbot. A model-specific ratio would need new traffic.
const BYTES_PER_TOKEN = 4;

function bytesToTokens(n) {
  return Math.max(0, Math.round((n || 0) / BYTES_PER_TOKEN));
}

function tokensOf(bucket) {
  return {
    in: bytesToTokens(bucket.promptInBytes),
    out: bytesToTokens(bucket.promptOutBytes),
  };
}

function fmtTokens(n) {
  n = n || 0;
  if (n >= 1e6) return (n / 1e6).toFixed(2) + "M tok";
  if (n >= 1000) return (n / 1000).toFixed(1) + "k tok";
  return Math.round(n).toLocaleString() + " tok";
}

function fmtWh(wh) {
  if (!wh) return "0 Wh";
  if (wh >= 1000) return (wh / 1000).toFixed(2) + " kWh";
  if (wh >= 10) return wh.toFixed(1) + " Wh";
  return wh.toFixed(2) + " Wh";
}

function fmtCo2(g) {
  if (!g) return "0 g CO₂e";
  if (g >= 1000) return (g / 1000).toFixed(2) + " kg CO₂e";
  if (g >= 10) return g.toFixed(1) + " g CO₂e";
  return g.toFixed(2) + " g CO₂e";
}

function fmtWater(ml) {
  if (!ml) return "0 mL";
  if (ml >= 1000) return (ml / 1000).toFixed(2) + " L";
  if (ml >= 10) return ml.toFixed(1) + " mL";
  return ml.toFixed(2) + " mL";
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

function impactFor(stats, scenarioId) {
  const scenario = IMPACT_SCENARIOS[scenarioId] || IMPACT_SCENARIOS.typical;
  const out = { wh: 0, waterMl: 0, co2g: 0, prompts: 0, byBot: {} };
  for (const bot of Object.keys(CHATBOTS)) {
    const prompts = (stats.ai[bot] && stats.ai[bot].prompts) || 0;
    const f = scenario.perPrompt[bot];
    const part = {
      prompts,
      wh: prompts * f.wh,
      waterMl: prompts * f.waterMl,
      co2g: prompts * f.co2g,
    };
    out.byBot[bot] = part;
    out.wh += part.wh;
    out.waterMl += part.waterMl;
    out.co2g += part.co2g;
    out.prompts += prompts;
  }
  return out;
}

function equivalents(impact) {
  return {
    phoneCharges: impact.wh / 12,
    ledMinutes: (impact.wh / 10) * 60,
    tvSeconds: (impact.wh / 100) * 3600,
    cups: impact.waterMl / 237,
    carMeters: (impact.co2g / 404) * 1609,
  };
}

function periodMetric(period, bot, metric, scenarioId) {
  const b = (period.ai && period.ai[bot]) || emptyBot();
  if (metric === "requests") return b.requests || 0;
  if (metric === "prompts") return b.prompts || 0;
  if (metric === "tokens") return tokensOf(b).in + tokensOf(b).out;
  if (metric === "sent") return b.bytes || 0;
  if (metric === "received") return b.bytesIn || 0;
  if (metric === "energy" || metric === "water" || metric === "co2") {
    const f = (IMPACT_SCENARIOS[scenarioId] || IMPACT_SCENARIOS.typical).perPrompt[bot];
    const prompts = b.prompts || 0;
    if (metric === "water") return prompts * f.waterMl;
    if (metric === "co2") return prompts * f.co2g;
    return prompts * f.wh;
  }
  return trafficBytes(b);
}

// Public surface. emptyStats/ensureShape own the stored shape. looksLikePrompt
// and countsAsPrompt own the send URL rules. record* mutate stats. The fmt*
// helpers and impactFor/equivalents are display only.
export {
  CHATBOTS,
  NAMES,
  COLORS,
  IMPACT_SCENARIOS,
  emptyStats,
  ensureShape,
  record,
  recordPromptIO,
  recordPrompt,
  recordUnrecognized,
  recordUnparsed,
  recordReceived,
  addByteTotals,
  trafficBytes,
  looksLikePrompt,
  countsAsPrompt,
  matchesInference,
  sumAi,
  bytesToTokens,
  tokensOf,
  fmtTokens,
  fmtWh,
  fmtCo2,
  fmtWater,
  lastHours,
  lastDays,
  impactFor,
  equivalents,
  periodMetric,
};