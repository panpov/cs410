// The part of the background script that stores a page-meter report.
// The page meter decides the byte counts. This applies them to the stats.
import { addByteTotals, recordPrompt, recordPromptIO, recordUnrecognized, recordUnparsed } from "./stats-lib.js";

function clampMeterBytes(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Math.round(n), 8_000_000);
}

// The page hook and webRequest can both see one send. Whichever reports the
// prompt first counts it; the other is paired off so Edge and Chrome do not
// double the turn when their hook timing differs.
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
      if (pendingMeter.length > 40) pendingMeter.shift();
    },
    onRequest(tabId, bot, requestId, cancel) {
      const now = Date.now();
      const index = pendingMeter.findIndex(
        (item) => item.tabId === tabId && item.bot === bot && now - item.at < 5000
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
