// Caps are far above one person's lifetime totals. They exist so a hostile
// client cannot write unbounded numbers into the study record.
export const MAX_BODY_BYTES = 128 * 1024;
// A trillion tokens is orders of magnitude above any real install.
export const MAX_TOKEN_COUNT = 1e12;
// A billion prompts is likewise beyond a single browser profile.
export const MAX_PROMPT_COUNT = 1e9;
// Watt-hours, milliliters, and grams of CO2 share this ceiling.
export const MAX_IMPACT = 1e12;
// Milliseconds through year 2100. sentAt and since are clocks, not counters.
export const MAX_TIMESTAMP_MS = 4_102_444_800_000;
export const MAX_DAYS = 31;
export const MAX_HOURS = 49;
export const MAX_VERSION_LENGTH = 20;

const BOTS = ["chatgpt", "gemini", "claude"];
const TOP_LEVEL = [
  "sentAt",
  "version",
  "installId",
  "reason",
  "since",
  "ai",
  "totalTokens",
  "tokensIn",
  "tokensOut",
  "prompts",
  "environment",
  "days",
  "hours",
];
const BOT_FIELDS = ["totalTokens", "tokensIn", "tokensOut", "prompts", "environment"];
const PERIOD_FIELDS = ["ai", "totalTokens", "tokensIn", "tokensOut", "prompts", "environment"];
const IMPACT_FIELDS = ["wh", "waterMl", "co2g"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const HOUR_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3])$/;

function exactKeys(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const present = Object.keys(value);
  if (present.length !== keys.length) return false;
  return keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function copyCount(value, max) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > max) return null;
  return value;
}

function copyEnvironment(value) {
  if (!exactKeys(value, IMPACT_FIELDS)) return null;
  const wh = copyCount(value.wh, MAX_IMPACT);
  const waterMl = copyCount(value.waterMl, MAX_IMPACT);
  const co2g = copyCount(value.co2g, MAX_IMPACT);
  if (wh == null || waterMl == null || co2g == null) return null;
  return { wh, waterMl, co2g };
}

function copyBot(value) {
  if (!exactKeys(value, BOT_FIELDS)) return null;
  const totalTokens = copyCount(value.totalTokens, MAX_TOKEN_COUNT);
  const tokensIn = copyCount(value.tokensIn, MAX_TOKEN_COUNT);
  const tokensOut = copyCount(value.tokensOut, MAX_TOKEN_COUNT);
  const prompts = copyCount(value.prompts, MAX_PROMPT_COUNT);
  const environment = copyEnvironment(value.environment);
  if (totalTokens == null || tokensIn == null || tokensOut == null || prompts == null || !environment) return null;
  return { totalTokens, tokensIn, tokensOut, prompts, environment };
}

function copyAi(value) {
  if (!exactKeys(value, BOTS)) return null;
  const out = {};
  for (const name of BOTS) {
    const bot = copyBot(value[name]);
    if (!bot) return null;
    out[name] = bot;
  }
  return out;
}

function copyPeriod(value) {
  if (!exactKeys(value, PERIOD_FIELDS)) return null;
  const ai = copyAi(value.ai);
  const totalTokens = copyCount(value.totalTokens, MAX_TOKEN_COUNT);
  const tokensIn = copyCount(value.tokensIn, MAX_TOKEN_COUNT);
  const tokensOut = copyCount(value.tokensOut, MAX_TOKEN_COUNT);
  const prompts = copyCount(value.prompts, MAX_PROMPT_COUNT);
  const environment = copyEnvironment(value.environment);
  if (!ai || totalTokens == null || tokensIn == null || tokensOut == null || prompts == null || !environment) return null;
  return { ai, totalTokens, tokensIn, tokensOut, prompts, environment };
}

function copySeries(value, limit, pattern) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  if (keys.length > limit) return null;
  const out = {};
  for (const key of keys) {
    if (!pattern.test(key)) return null;
    const period = copyPeriod(value[key]);
    if (!period) return null;
    out[key] = period;
  }
  return out;
}

// Returns a newly built record, or null. The input object is never copied wholesale.
/**
 * @param {object} input Parsed JSON.
 * @returns {object|null} A copy of the allowed fields, or null when any check fails.
 */
export function validateSubmission(input) {
  if (!exactKeys(input, TOP_LEVEL)) return null;
  const sentAt = copyCount(input.sentAt, MAX_TIMESTAMP_MS);
  const since = copyCount(input.since, MAX_TIMESTAMP_MS);
  if (sentAt == null || since == null) return null;
  if (typeof input.version !== "string" || input.version.length > MAX_VERSION_LENGTH) return null;
  if (typeof input.installId !== "string" || !UUID_RE.test(input.installId)) return null;
  if (input.reason !== "manual" && input.reason !== "daily") return null;
  const ai = copyAi(input.ai);
  const totalTokens = copyCount(input.totalTokens, MAX_TOKEN_COUNT);
  const tokensIn = copyCount(input.tokensIn, MAX_TOKEN_COUNT);
  const tokensOut = copyCount(input.tokensOut, MAX_TOKEN_COUNT);
  const prompts = copyCount(input.prompts, MAX_PROMPT_COUNT);
  const environment = copyEnvironment(input.environment);
  const days = copySeries(input.days, MAX_DAYS, DAY_RE);
  const hours = copySeries(input.hours, MAX_HOURS, HOUR_RE);
  if (!ai || totalTokens == null || tokensIn == null || tokensOut == null || prompts == null || !environment || !days || !hours) {
    return null;
  }
  return {
    sentAt,
    version: input.version,
    installId: input.installId,
    reason: input.reason,
    since,
    ai,
    totalTokens,
    tokensIn,
    tokensOut,
    prompts,
    environment,
    days,
    hours,
  };
}
