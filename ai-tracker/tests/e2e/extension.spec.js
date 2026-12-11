// Google Chrome and Microsoft Edge no longer honor --load-extension. Playwright
// loads the unpacked extension through the browser's DevTools protocol, which
// works on both. Firefox has its own runner in firefox.test.js. Safari cannot
// load this extension until Xcode builds the containing app.
import { test, expect, chromium } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { emptyStats, fmtTokens } from "../../utils/stats-lib.js";
// grabbing the count-ledger.js file to compare the counts across browsers
import { crossBrowserProblems, saveBrowserCounts } from "./count-ledger.js";
// grabbing the simulated chatbot page, prompts, and responses from fixture.js
import { BOTS, PROMPTS, dashboardTotals, expectedMessage, messageCounts, requestBody, streamFor, startFixture } from "./fixture.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const extensionPath = path.join(root, ".output", "chrome-mv3");

function browserTargets() {
  const targets = [{ name: "Google Chrome", channel: "chrome" }];
  const marker = path.join(root, ".browsers", "edge-path.txt");
  if (fs.existsSync(marker)) {
    const executablePath = fs.readFileSync(marker, "utf8").trim();
    if (executablePath && fs.existsSync(executablePath)) {
      targets.push({ name: "Microsoft Edge", executablePath });
    }
  }
  return targets;
}

const edgeErrorFile = path.join(root, ".browsers", "edge-error.txt");
if (!browserTargets().some((target) => target.name === "Microsoft Edge") && fs.existsSync(edgeErrorFile)) {
  test("Microsoft Edge launches the extension", () => {
    throw new Error(fs.readFileSync(edgeErrorFile, "utf8"));
  });
}

let fixture;
let context;
let background;
let extensionId;
const sharedPosts = [];

test.beforeAll(async () => {
  fixture = await startFixture();
});

test.afterAll(async () => {
  await fixture?.close();
});

// running the tests for each browser
for (const target of browserTargets()) {
  test.describe(target.name, () => {
    // setting up the browser and extension before running the tests
    test.beforeAll(async () => {
      const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-tracker-profile-"));
      const launchOptions = {
        headless: false,
        viewport: { width: 1280, height: 800 },
        // Branded Chrome ignores an extension loaded on the command line, and
        // Playwright's default --disable-extensions would keep it switched off.
        ignoreDefaultArgs: ["--disable-extensions"],
        args: [
          "--headless=new",
          "--host-resolver-rules=MAP chatgpt.com 127.0.0.1, MAP claude.ai 127.0.0.1, MAP gemini.google.com 127.0.0.1, MAP *.cloudfunctions.net 127.0.0.1, MAP *.run.app 127.0.0.1",
          "--ignore-certificate-errors",
          "--disable-quic",
        ],
      };
      if (target.executablePath) launchOptions.executablePath = target.executablePath;
      else launchOptions.channel = target.channel;
      context = await chromium.launchPersistentContext(userDataDir, launchOptions);
      const session = await context.browser().newBrowserCDPSession();
      const loaded = await session.send("Extensions.loadUnpacked", { path: extensionPath });
      extensionId = loaded.id;
      await context.route(/cloudfunctions\.net|run\.app/i, async (route) => {
        const request = route.request();
        if (request.method() === "POST") {
          sharedPosts.push(request.postData() || "");
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ name: "-testRecord" }),
          });
          return;
        }
        await route.abort();
      });
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        background = context.serviceWorkers().find((worker) => worker.url().includes(extensionId));
        if (background) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (!background) throw new Error(target.name + " did not start the extension service worker");
    });

    test.afterAll(async () => {
      await context?.close();
      context = null;
    });

    // testing the dashboard and popup
    test("dashboard and popup expose tokens, prompts, and sharing", async () => {
      const dashboard = await openExtensionPage("dashboard.html");
      await expect(dashboard.getByText("estimated tokens", { exact: true })).toBeVisible();
      await expect(dashboard.getByText("detected prompts", { exact: true })).toBeVisible();
      await expect(dashboard.getByText("in prompts", { exact: true })).toBeVisible();
      await expect(dashboard.getByText("in replies", { exact: true })).toBeVisible();
      await expect(dashboard.getByRole("button", { name: "Tokens", exact: true })).toBeVisible();
      await expect(dashboard.getByRole("button", { name: "Prompts", exact: true })).toBeVisible();
      await expect(dashboard.getByRole("button", { name: "Typical text prompt", exact: true })).toBeVisible();
      await expect(dashboard.getByRole("button", { name: "US-average grid carbon", exact: true })).toBeVisible();
      await expect(dashboard.getByRole("button", { name: "Heavier prompt", exact: true })).toBeVisible();
      await expect(dashboard.getByRole("button", { name: "Send my stats" })).toBeVisible();
      await expect(dashboard.locator("#leadWh")).toBeVisible();
      await expect(dashboard.locator("#leadWater")).toBeVisible();
      await expect(dashboard.locator("#leadCo2")).toBeVisible();
      await dashboard.getByRole("button", { name: "Tokens", exact: true }).click();
      await expect(dashboard.getByRole("button", { name: "Tokens", exact: true })).toHaveAttribute("aria-pressed", "true");
      await dashboard.close();

      const popup = await openExtensionPage("popup.html");
      await expect(popup.getByText("estimated tokens in prompts and replies")).toBeVisible();
      await expect(popup.getByText("detected prompts")).toBeVisible();
      await expect(popup.getByRole("button", { name: "Open detailed stats" })).toBeVisible();
      await popup.close();
    });

    test("ordinary responses with a declared size count as sent and received bytes", async () => {
      await resetStats();
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${fixture.otherPort}/`);
      const before = await readStats();
      await page.getByRole("button", { name: "Send" }).click();
      await expect(page.locator("body")).toHaveAttribute("data-done", "1");
      const after = await waitForStats((stats) => (stats.nonAi?.bytesIn || 0) >= (before.nonAi?.bytesIn || 0) + 2000);
      expect((after.nonAi.bytes || 0) - (before.nonAi.bytes || 0)).toBeGreaterThan(1000);
      expect((after.nonAi.bytesIn || 0) - (before.nonAi.bytesIn || 0)).toBeGreaterThanOrEqual(2000);
      expect(after.ai.chatgpt.bytes).toBe(before.ai.chatgpt.bytes);
      await page.close();
    });

    // Records this browser's counts, then compares them with the same chatbot
    // on every browser that already ran. ChatGPT is only compared with ChatGPT, Claude with Claude, Gemini with Gemini.
    //// this test is the most important test that needs to pass to ensure numbers are being calculated the same across browsers
    //// chatbot-counts.json stores the counts each browser recorded for each chatbot ***
    test("each browser records the same counts for a chatbot", async () => {
      await resetStats();
      const recorded = {};
      for (const prompt of PROMPTS) {
        for (const bot of BOTS) {
          const page = await context.newPage();
          // load in page with prompt
          await page.goto(`https://${bot.host}:${fixture.chatPort}/?prompt=${prompt.id}`);
          await page.waitForTimeout(600);
          const before = await readStats();
          // send the prompt to the chatbot and wait for response and counts to update
          await page.getByRole("button", { name: "Send" }).click();
          await expect(page.locator("body")).toHaveAttribute("data-done", "1");
          const after = await waitForStats((stats) => (stats.ai?.[bot.name]?.promptOutBytes || 0) > (before.ai?.[bot.name]?.promptOutBytes || 0));
          const counts = messageCounts(after.ai[bot.name], before.ai?.[bot.name]);
          recorded[bot.name] ??= {};
          recorded[bot.name][prompt.id] = counts;
          expect(counts, `${prompt.id} on ${bot.name}`).toEqual(expectedMessage(bot, prompt));
          // A prompt on this site must leave the other chatbots unchanged.
          for (const other of BOTS) {
            if (other.name === bot.name) continue;
            expect(messageCounts(after.ai[other.name], before.ai?.[other.name])).toEqual({
              prompts: 0, promptInBytes: 0, promptOutBytes: 0, tokens: 0,
            });
          }
          expect((after.ai[bot.name].bytesIn || 0) - (before.ai?.[bot.name]?.bytesIn || 0)).toBeGreaterThanOrEqual(Buffer.byteLength(streamFor(bot.name, prompt.reply)));
          expect((after.ai[bot.name].bytes || 0) - (before.ai?.[bot.name]?.bytes || 0)).toBeGreaterThanOrEqual(Buffer.byteLength(requestBody(bot.name, prompt.text)));
          await page.close();
        }
      }

      // checks if the counts are the same across browsers, problems list should be empty
      saveBrowserCounts(target.name, recorded);
      const problems = crossBrowserProblems(target.name);
      expect(problems, problems.join("\n")).toEqual([]);

      const total = dashboardTotals(recorded);
      const dashboard = await openExtensionPage("dashboard.html");
      await expect(dashboard.locator("#promptTotal")).toHaveText(String(total.prompts));
      await expect(dashboard.locator("#share")).toHaveText(fmtTokens(total.tokens));
      await dashboard.close();
    });

    test("the first share turns on a daily upload, and stop turns it off", async () => {
      sharedPosts.length = 0;
      const dashboard = await openExtensionPage("dashboard.html");
      await expect(dashboard.locator("#sharePreview")).not.toHaveText("Waiting for stats…");
      dashboard.once("dialog", (dialog) => dialog.accept());
      await dashboard.getByRole("button", { name: "Send my stats" }).click();
      await expect(dashboard.locator("#shareStatus")).toContainText("Daily sharing is on");
      await expect(dashboard.getByRole("button", { name: "Stop daily sharing" })).toBeVisible();

      const posted = JSON.parse(sharedPosts.at(-1) || "null");
      expect(posted.reason).toBe("manual");
      expect(posted.tokensIn).toEqual(expect.any(Number));
      expect(posted.tokensOut).toEqual(expect.any(Number));
      expect(posted.totalTokens).toEqual(expect.any(Number));
      expect(posted.prompts).toEqual(expect.any(Number));
      expect(posted.bytesIn).toBeUndefined();
      expect(posted.bytesOut).toBeUndefined();
      expect(posted.totalBytes).toBeUndefined();
      expect(posted.nonAi).toBeUndefined();
      expect(JSON.stringify(posted)).not.toContain('"requests"');
      expect(JSON.stringify(posted)).not.toContain('"totalBytes"');
      expect(JSON.stringify(posted)).not.toContain('"bytesIn"');
      expect(JSON.stringify(posted)).not.toContain('"bytesOut"');
      expect(JSON.stringify(posted).includes("http://")).toBe(false);
      expect(JSON.stringify(posted).includes("https://")).toBe(false);

      const running = await background.evaluate(async () => {
        const stored = await chrome.storage.local.get(["autoShare", "lastShareAt"]);
        const alarms = await chrome.alarms.getAll();
        return { stored, alarms };
      });
      expect(running.stored.autoShare).toBe(true);
      expect(running.stored.lastShareAt).toEqual(expect.any(Number));
      const daily = running.alarms.find((alarm) => alarm.name === "dailyShare");
      expect(daily?.periodInMinutes).toBe(24 * 60);

      dashboard.once("dialog", (dialog) => dialog.accept());
      await dashboard.getByRole("button", { name: "Stop daily sharing" }).click();
      await expect(dashboard.locator("#shareStatus")).toContainText("Daily sharing is off");
      const stopped = await background.evaluate(async () => {
        const stored = await chrome.storage.local.get("autoShare");
        const alarms = await chrome.alarms.getAll();
        return { autoShare: stored.autoShare, names: alarms.map((alarm) => alarm.name) };
      });
      expect(stopped.autoShare).toBe(false);
      expect(stopped.names).not.toContain("dailyShare");
      await dashboard.close();
    });
  });
}

async function openExtensionPage(file) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/${file}`);
  return page;
}

async function resetStats() {
  const blank = emptyStats();
  await background.evaluate(async (value) => {
    await chrome.storage.local.set({ stats: value });
  }, blank);
  const previous = background;
  background.evaluate(() => chrome.runtime.reload()).catch(() => {});
  const deadline = Date.now() + 20_000;
  let next = null;
  while (Date.now() < deadline) {
    next = context.serviceWorkers().find((worker) => worker.url().includes(extensionId) && worker !== previous);
    if (next) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!next) throw new Error("extension service worker did not restart after clearing stats");
  background = next;
  const page = await openExtensionPage("dashboard.html");
  await expect(page.locator("#prompts")).toHaveText("0");
  await expect(page.locator("#promptTotal")).toHaveText("0");
  await expect(page.locator("#tokTotal")).toHaveText("0 tok");
  await page.close();
}

async function readStats() {
  return background.evaluate(async () => {
    const stored = await chrome.storage.local.get("stats");
    return stored.stats || null;
  });
}

async function waitForStats(predicate) {
  let last = null;
  for (let i = 0; i < 40; i += 1) {
    last = await readStats();
    if (last && predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Stats did not update: " + JSON.stringify(last));
}
