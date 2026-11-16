// The part of the background script that stores a page-meter report.
// The page meter decides the byte counts. This applies them to the stats.
import { addByteTotals, recordPrompt, recordPromptIO } from "./stats-lib.js";

function clampMeterBytes(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Math.round(n), 8_000_000);
}

export function applyMeterUpdate(stats, bot, msg) {
  const extraIn = msg.hasContentLength ? 0 : clampMeterBytes(msg.receivedBody);
  const wsSent = clampMeterBytes(msg.wsSent);
  const wsReceived = clampMeterBytes(msg.wsReceived);
  const promptIn = clampMeterBytes(msg.promptInTextBytes);
  const promptOut = clampMeterBytes(msg.promptOutTextBytes);
  if (!extraIn && !wsSent && !wsReceived && !promptIn && !promptOut) return false;
  addByteTotals(stats, bot, wsSent, extraIn + wsReceived);
  if (promptIn) recordPrompt(stats, bot);
  if (promptIn || promptOut) recordPromptIO(stats, bot, promptIn, promptOut);
  return true;
}
