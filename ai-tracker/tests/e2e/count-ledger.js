// Chrome, Edge, and Firefox run in separate processes, so they cannot share a
// variable. Each browser writes the counts it measured. A later browser reads
// that file and compares ChatGPT with ChatGPT, Claude with Claude, and Gemini
// with Gemini. One chatbot is never compared with another.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const countsFile = path.join(root, ".browsers", "chatbot-counts.json");
const edgeMarker = path.join(root, ".browsers", "edge-path.txt");
const comparedKeys = ["prompts", "promptInBytes", "promptOutBytes", "tokens"];

function edgeInstalled() {
  if (!fs.existsSync(edgeMarker)) return false;
  const executablePath = fs.readFileSync(edgeMarker, "utf8").trim();
  return Boolean(executablePath && fs.existsSync(executablePath));
}

function browserOrder() {
  return ["Google Chrome", "Microsoft Edge", "Firefox"].filter((name) => name !== "Microsoft Edge" || edgeInstalled());
}

export function resetCountLedger() {
  fs.mkdirSync(path.dirname(countsFile), { recursive: true });
  fs.writeFileSync(countsFile, JSON.stringify({ browsers: {} }, null, 2));
}

function readLedger() {
  if (!fs.existsSync(countsFile)) return { browsers: {} };
  return JSON.parse(fs.readFileSync(countsFile, "utf8"));
}

export function saveBrowserCounts(browserName, counts) {
  const data = readLedger();
  data.browsers[browserName] = counts;
  fs.mkdirSync(path.dirname(countsFile), { recursive: true });
  fs.writeFileSync(countsFile, JSON.stringify(data, null, 2));
}

export function earlierBrowserNames(browserName) {
  const order = browserOrder();
  const index = order.indexOf(browserName);
  return index === -1 ? [] : order.slice(0, index);
}

function compared(counts) {
  return Object.fromEntries(comparedKeys.map((key) => [key, counts?.[key]]));
}

// Returns a list of disagreements. An empty list means this browser matches
// every browser that has already recorded, for each chatbot separately.
export function crossBrowserProblems(browserName) {
  const data = readLedger();
  const missing = earlierBrowserNames(browserName).filter((name) => !data.browsers[name]);
  if (missing.length) {
    return [
      `${browserName} cannot compare yet. These browsers have not recorded counts: ${missing.join(", ")}.`,
    ];
  }
  const mine = data.browsers[browserName];
  if (!mine) return [`${browserName} did not record any chatbot counts.`];
  const problems = [];
  for (const otherName of earlierBrowserNames(browserName)) {
    const other = data.browsers[otherName];
    for (const botName of Object.keys(mine)) {
      for (const promptId of Object.keys(mine[botName])) {
        const current = mine[botName][promptId];
        const previous = other[botName]?.[promptId];
        if (!previous) {
          problems.push(`${otherName} has no ${botName} ${promptId} counts.`);
          continue;
        }
        const same = comparedKeys.every((key) => current[key] === previous[key]);
        if (!same) {
          problems.push(
            `${botName} ${promptId}: ${browserName} ${JSON.stringify(compared(current))} vs ${otherName} ${JSON.stringify(compared(previous))}`,
          );
        }
      }
    }
  }
  return problems;
}
