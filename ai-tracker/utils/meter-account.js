// The part of the background script that stores a page-meter report.
// The page meter decides the byte counts. This applies them to the stats.
import { addByteTotals, recordPrompt, recordPromptIO, recordUnrecognized, recordUnparsed } from "./stats-lib.js";

// One report cannot add more than this. A bad length must not inflate totals.
const METER_BYTE_CAP = 8_000_000;
// The page hook and webRequest see one send inside this window.
const PROMPT_SYNC_MS = 5000;
// Page-hook reports kept while waiting for the matching webRequest.
const PROMPT_SYNC_PENDING = 40;
// The same prompt text inside this window is one send. Gemini posts a turn
// twice, and the page hook can race the webRequest fallback. page-meter and
// background.js both use this.
/** Milliseconds. page-meter recentPrompt and background armPromptFallback both use this. */
export const PROMPT_DEDUPE_MS = 1500;

function clampMeterBytes(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Math.round(n), METER_BYTE_CAP);
}

// The page hook and webRequest can both see one send. Whichever reports the
// prompt first counts it; the other is paired off so Edge and Chrome do not
// double the turn when their hook timing differs.
/**
 * @returns {{onMeter: Function, onRequest: Function, drop: Function}}
 * onMeter records that the page already counted a send. onRequest returns
 * false when that happened inside PROMPT_SYNC_MS, so the webRequest fallback
 * does not count it again. drop cancels a fallback that is still waiting.
 */
export function createPromptSync() {
  const fallbacks = new Map();
  const pendingMeter = [];

  return {
    onMeter(tabId, bot) {
      for (const [id, item] of fallbacks) {
        if (item.tabId === tabId && item.bot === bot) {
          item.cancel();
          fallbacks.delete(id);
          return;
        }
      }
      pendingMeter.push({ tabId, bot, at: Date.now() });
      if (pendingMeter.length > PROMPT_SYNC_PENDING) pendingMeter.shift();
    },
    onRequest(tabId, bot, requestId, cancel) {
      const now = Date.now();
      const index = pendingMeter.findIndex(
        (item) => item.tabId === tabId && item.bot === bot && now - item.at < PROMPT_SYNC_MS
      );
      if (index >= 0) {
        pendingMeter.splice(index, 1);
        return false;
      }
      fallbacks.set(requestId, { tabId, bot, cancel });
      return true;
    },
    drop(requestId) {
      const item = fallbacks.get(requestId);
      if (!item) return;
      item.cancel();
      fallbacks.delete(requestId);
    },
  };
}

/**
 * @param {object} stats Mutated in place.
 * @param {string} bot chatgpt, gemini, or claude.
 * @param {object} msg Byte counts and optional canary flags from the page.
 * @returns {boolean} False when every field was empty, so the caller can skip a save.
 */
export function applyMeterUpdate(stats, bot, msg) {
  const extraIn = msg.hasContentLength ? 0 : clampMeterBytes(msg.receivedBody);
  const wsSent = clampMeterBytes(msg.wsSent);
  const wsReceived = clampMeterBytes(msg.wsReceived);
  const promptIn = clampMeterBytes(msg.promptInTextBytes);
  const promptOut = clampMeterBytes(msg.promptOutTextBytes);
  const unrecognized = msg.unrecognizedReply === 1 || msg.unrecognizedReply === -1 ? msg.unrecognizedReply : 0;
  const unparsed = msg.unparsedPrompt === 1 ? 1 : 0;
  if (!extraIn && !wsSent && !wsReceived && !promptIn && !promptOut && !unrecognized && !unparsed) return false;
  addByteTotals(stats, bot, wsSent, extraIn + wsReceived);
  if (promptIn) recordPrompt(stats, bot);
  if (promptIn || promptOut) recordPromptIO(stats, bot, promptIn, promptOut);
  if (unrecognized) recordUnrecognized(stats, bot, unrecognized);
  if (unparsed) recordUnparsed(stats, bot, unparsed);
  return true;
}
