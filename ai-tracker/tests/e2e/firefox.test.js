// Firefox cannot load an extension through Playwright. Selenium launches
// stock Firefox, installs the temporary add-on, and runs the same checks.
//// same tests as extension.spec.js, but for Firefox
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Builder, By, until } from "selenium-webdriver";
import firefox from "selenium-webdriver/firefox.js";
import { emptyStats, fmtTokens } from "../../utils/stats-lib.js";
import { crossBrowserProblems, saveBrowserCounts } from "./count-ledger.js";
import { BOTS, PROMPTS, dashboardTotals, expectedMessage, messageCounts, requestBody, streamFor, startFixture } from "./fixture.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ADDON_ID = "ai-traffic-tracker@campus.edu";

let fixture;
let driver;
let origin;

test.describe("Firefox", { timeout: 300_000 }, () => {
  test.before(async () => {
    fixture = await startFixture();
    const xpi = firefoxPackage();
    const options = new firefox.Options();
    options.addArguments("-headless");
    options.setAcceptInsecureCerts(true);
    options.setPreference("network.proxy.type", 1);
    options.setPreference("network.proxy.http", "127.0.0.1");
    options.setPreference("network.proxy.http_port", fixture.proxyPort);
    options.setPreference("network.proxy.ssl", "127.0.0.1");
    options.setPreference("network.proxy.ssl_port", fixture.proxyPort);
    options.setPreference("network.proxy.no_proxies_on", "127.0.0.1,localhost");
    options.setPreference("network.proxy.share_proxy_settings", true);
    options.setPreference("xpinstall.signatures.required", false);
    options.setPreference("extensions.dataCollectionPermissions.enabled", true);
    // Leave confirm() dialogs open until the test accepts them.
    options.set("unhandledPromptBehavior", "ignore");
    options.setPreference("app.update.disabledForTesting", true);
    options.setPreference("datareporting.policy.dataSubmissionEnabled", false);
    // Firefox 153+ blocks WebDriver from opening extension pages unless
    // geckodriver is allowed to drive the browser UI as well.
    const service = new firefox.ServiceBuilder().addArguments("--allow-system-access");
    driver = await new Builder().forBrowser("firefox").setFirefoxOptions(options).setFirefoxService(service).build();
    await driver.installAddon(xpi, true);
    origin = await extensionOrigin(driver);
  });

  test.after(async () => {
    await driver?.quit();
    await fixture?.close();
  });

  test("dashboard and popup expose tokens, prompts, and sharing", async () => {
    await openExtensionPage("dashboard.html");
    await textIsVisible("estimated tokens in prompts and replies");
    await textIsVisible("Tokens in prompts");
    await textIsVisible("Tokens in replies");
    await button("Tokens", true);
    await button("Prompts", true);
    await button("Electricity", true);
    await button("Water", true);
    await button("CO₂", true);
    await button("Send my stats");
    await elementShown(By.css("#leadWh"));
    await elementShown(By.css("#leadWater"));
    await elementShown(By.css("#leadCo2"));
    await clickButton("Prompts", true);
    assert.equal(await buttonAttribute("Prompts", "aria-pressed"), "true");

    await openExtensionPage("popup.html");
    await textIsVisible("estimated tokens in prompts and replies");
    await textIsVisible("detected prompts");
    await button("Open detailed stats");
  });

  test("ordinary responses with a declared size count as sent and received bytes", async () => {
    await resetStats();
    await driver.get(`http://127.0.0.1:${fixture.otherPort}/`);
    const before = await readStats();
    await clickButton("Send");
    await waitForAttribute(By.css("body"), "data-done", "1");
    const after = await waitForStats((stats) => (stats.nonAi?.bytesIn || 0) >= (before.nonAi?.bytesIn || 0) + 2000);
    assert.ok((after.nonAi.bytes || 0) - (before.nonAi.bytes || 0) > 1000);
    assert.ok((after.nonAi.bytesIn || 0) - (before.nonAi.bytesIn || 0) >= 2000);
    assert.equal(after.ai.chatgpt.bytes, before.ai.chatgpt.bytes);
  });

  test("each browser records the same counts for a chatbot", async () => {
    await resetStats();
    const recorded = {};
    for (const prompt of PROMPTS) {
      for (const bot of BOTS) {
        // load in page with prompt
        await driver.get(`https://${bot.host}:${fixture.chatPort}/?prompt=${prompt.id}`);
        await driver.sleep(600);
        const before = await readStats();
        // send the prompt to the chatbot and wait for response and counts to update
        await clickButton("Send");
        await waitForAttribute(By.css("body"), "data-done", "1");
        const after = await waitForStats((stats) => (stats.ai?.[bot.name]?.promptOutBytes || 0) > (before.ai?.[bot.name]?.promptOutBytes || 0));
        const counts = messageCounts(after.ai[bot.name], before.ai?.[bot.name]);
        recorded[bot.name] ??= {};
        recorded[bot.name][prompt.id] = counts;
        assert.deepEqual(counts, expectedMessage(bot, prompt), `${prompt.id} on ${bot.name}`);
        for (const other of BOTS) {
          if (other.name === bot.name) continue;
          assert.deepEqual(messageCounts(after.ai[other.name], before.ai?.[other.name]), {
            prompts: 0, promptInBytes: 0, promptOutBytes: 0, tokens: 0,
          });
        }
        assert.ok((after.ai[bot.name].bytesIn || 0) - (before.ai?.[bot.name]?.bytesIn || 0) >= Buffer.byteLength(streamFor(bot.name, prompt.reply)));
        assert.ok((after.ai[bot.name].bytes || 0) - (before.ai?.[bot.name]?.bytes || 0) >= Buffer.byteLength(requestBody(bot.name, prompt.text)));
      }
    }

    // save the counts for this browser and check if the counts are the same across browsers
    // problems list should be empty
    saveBrowserCounts("Firefox", recorded);
    const problems = crossBrowserProblems("Firefox");
    assert.deepEqual(problems, [], problems.join("\n"));

    const total = dashboardTotals(recorded);
    await openExtensionPage("dashboard.html");
    assert.equal(await driver.findElement(By.css("#prompts")).getText(), String(total.prompts));
    assert.equal(await driver.findElement(By.css("#tokTotal")).getText(), fmtTokens(total.tokens));
  });

  test("the first share turns on a daily upload, and stop turns it off", async () => {
    await openExtensionPage("dashboard.html");
    const preview = await driver.findElement(By.css("#sharePreview")).getText();
    assert.notEqual(preview, "Waiting for stats…");
    await clickConfirm("Send my stats");
    const sharing = await driver.findElement(By.css("#shareStatus"));
    await driver.wait(until.elementTextContains(sharing, "Daily sharing is on"), 15000);
    await button("Stop daily sharing");

    const posted = JSON.parse(fixture.sharedPosts.at(-1) || "null");
    assert.equal(posted.reason, "manual");
    assert.equal(typeof posted.tokensIn, "number");
    assert.equal(typeof posted.tokensOut, "number");
    assert.equal(typeof posted.totalTokens, "number");
    assert.equal(typeof posted.prompts, "number");
    assert.equal(posted.bytesIn, undefined);
    assert.equal(posted.bytesOut, undefined);
    assert.equal(posted.totalBytes, undefined);
    assert.equal(posted.nonAi, undefined);
    assert.equal(JSON.stringify(posted).includes('"requests"'), false);
    assert.equal(JSON.stringify(posted).includes('"totalBytes"'), false);
    assert.equal(JSON.stringify(posted).includes('"bytesIn"'), false);
    assert.equal(JSON.stringify(posted).includes('"bytesOut"'), false);
    const text = JSON.stringify(posted);
    assert.equal(text.includes("http://"), false);
    assert.equal(text.includes("https://"), false);

    const running = await extensionScript(function (callback) {
      const api = globalThis.browser || globalThis.chrome;
      Promise.all([
        api.storage.local.get(["autoShare", "lastShareAt"]),
        api.alarms.getAll(),
      ]).then(([stored, alarms]) => callback({ stored, alarms }));
    });
    assert.equal(running.stored.autoShare, true);
    assert.equal(typeof running.stored.lastShareAt, "number");
    const daily = running.alarms.find((alarm) => alarm.name === "dailyShare");
    assert.equal(daily && daily.periodInMinutes, 24 * 60);

    await clickConfirm("Stop daily sharing");
    const stoppedStatus = await driver.findElement(By.css("#shareStatus"));
    await driver.wait(until.elementTextContains(stoppedStatus, "Daily sharing is off"), 15000);
    const stopped = await extensionScript(function (callback) {
      const api = globalThis.browser || globalThis.chrome;
      Promise.all([
        api.storage.local.get("autoShare"),
        api.alarms.getAll(),
      ]).then(([stored, alarms]) => callback({
        autoShare: stored.autoShare,
        names: alarms.map((alarm) => alarm.name),
      }));
    });
    assert.equal(stopped.autoShare, false);
    assert.equal(stopped.names.includes("dailyShare"), false);
  });
});

function firefoxPackage() {
  const output = path.join(root, ".output");
  const zip = fs.readdirSync(output).find((name) => name.includes("firefox") && name.endsWith(".zip"));
  if (!zip) throw new Error("Missing the Firefox build. Run npm run test:e2e so wxt can zip it.");
  const xpi = path.join(output, "firefox-test.xpi");
  fs.copyFileSync(path.join(output, zip), xpi);
  return xpi;
}

async function extensionOrigin(browser) {
  const caps = await browser.getCapabilities();
  const profile = caps.get("moz:profile");
  if (!profile) throw new Error("Firefox did not report its profile directory.");
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const prefsPath = path.join(profile, "prefs.js");
    if (fs.existsSync(prefsPath)) {
      const prefs = fs.readFileSync(prefsPath, "utf8");
      const match = prefs.match(/extensions\.webextensions\.uuids",\s*"((?:\\.|[^"])*)"/);
      if (match) {
        const decoded = JSON.parse(`"${match[1]}"`);
        const uuids = JSON.parse(decoded);
        if (uuids[ADDON_ID]) return `moz-extension://${uuids[ADDON_ID]}`;
      }
    }
    const extensionsPath = path.join(profile, "extensions.json");
    if (fs.existsSync(extensionsPath)) {
      const data = JSON.parse(fs.readFileSync(extensionsPath, "utf8"));
      const addon = (data.addons || []).find((item) => item.id === ADDON_ID);
      const rootUri = addon && (addon.rootURI || addon.path || "");
      const found = String(rootUri).match(/moz-extension:\/\/([^/]+)/);
      if (found) return `moz-extension://${found[1]}`;
    }
    await browser.sleep(200);
  }
  throw new Error("Firefox installed the extension, but its address was not in the profile.");
}

async function openExtensionPage(file) {
  const url = `${origin}/${file}`;
  try {
    await driver.get(url);
  } catch (error) {
    if (!/not allowed/i.test(String(error))) throw error;
    await driver.setContext(firefox.Context.CHROME);
    try {
      await driver.executeScript(
        `gBrowser.selectedTab = gBrowser.addTab(arguments[0], {
          triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
        });`,
        url,
      );
    } finally {
      await driver.setContext(firefox.Context.CONTENT);
    }
  }
  await driver.wait(until.elementLocated(By.css("body")), 15000);
  await driver.wait(async () => (await driver.getCurrentUrl()).startsWith(origin), 15000);
}

async function resetStats() {
  const blank = emptyStats();
  await openExtensionPage("dashboard.html");
  await driver.executeAsyncScript(function (value, callback) {
    const api = globalThis.browser || globalThis.chrome;
    api.storage.local.set({ stats: value }).then(() => {
      callback(true);
      api.runtime.reload();
    }).catch((error) => callback(String(error)));
  }, blank);
  await driver.sleep(1000);
  await openExtensionPage("dashboard.html");
  const prompts = await driver.findElement(By.css("#prompts"));
  const tokens = await driver.findElement(By.css("#tokTotal"));
  await driver.wait(until.elementTextIs(prompts, "0"), 15000);
  await driver.wait(until.elementTextIs(tokens, "0 tok"), 15000);
}

async function readStats() {
  const current = await driver.getWindowHandle();
  await driver.switchTo().newWindow("tab");
  await openExtensionPage("dashboard.html");
  const stats = await extensionScript(function (callback) {
    const api = globalThis.browser || globalThis.chrome;
    api.storage.local.get("stats").then((stored) => callback(stored.stats || null));
  });
  await driver.close();
  await driver.switchTo().window(current);
  return stats;
}

function extensionScript(fn) {
  return driver.executeAsyncScript(fn);
}

async function waitForStats(predicate) {
  let last = null;
  for (let i = 0; i < 40; i += 1) {
    last = await readStats();
    if (last && predicate(last)) return last;
    await driver.sleep(250);
  }
  throw new Error("Stats did not update: " + JSON.stringify(last));
}

async function clickConfirm(name) {
  const found = await button(name);
  const pending = found.click().catch((error) => {
    if (!/alert|modal|not interactable/i.test(String(error))) throw error;
  });
  const deadline = Date.now() + 15_000;
  let accepted = false;
  while (Date.now() < deadline) {
    try {
      const alert = await driver.switchTo().alert();
      await alert.accept();
      accepted = true;
      break;
    } catch {
      await clickChromeAllow();
      await driver.sleep(200);
    }
  }
  if (!accepted) {
    let status = "";
    try {
      status = await driver.findElement(By.css("#shareStatus")).getText();
    } catch {
      status = await driver.getCurrentUrl();
    }
    const buttons = await chromeButtonLabels();
    throw new Error("No confirmation dialog appeared. Status: " + status + ". Chrome: " + buttons.join(" | "));
  }
  await pending;
}

async function clickChromeAllow() {
  await driver.setContext(firefox.Context.CHROME);
  try {
    return await driver.executeScript(() => {
      const button = document.querySelector(".popup-notification-primary-button, #popup-notification-default-button2");
      if (!button) return false;
      button.click();
      return true;
    });
  } catch {
    return false;
  } finally {
    await driver.setContext(firefox.Context.CONTENT);
  }
}

async function chromeButtonLabels() {
  await driver.setContext(firefox.Context.CHROME);
  try {
    return await driver.executeScript(() => {
      const labels = [...document.querySelectorAll("button")]
        .map((button) => (button.textContent || "").trim())
        .filter(Boolean)
        .slice(0, 20);
      try {
        const win = Services.wm.getMostRecentBrowserWindow();
        const panel = win.PopupNotifications && win.PopupNotifications.panel;
        labels.push("panel=" + Boolean(panel));
        if (panel) {
          labels.push(...[...panel.querySelectorAll("button")].map((button) => "popup:" + (button.textContent || "").trim()));
          labels.push("popup-id=" + (panel.querySelector(".popup-notification")?.id || "none"));
        }
      } catch (error) {
        labels.push(String(error));
      }
      return labels;
    });
  } catch (error) {
    return [String(error).split("\n")[0]];
  } finally {
    await driver.setContext(firefox.Context.CONTENT);
  }
}

async function clickButton(name, exact = false) {
  const found = await button(name, exact);
  await found.click();
}

async function button(name, exact = false) {
  const buttons = await driver.findElements(By.css("button"));
  for (const candidate of buttons) {
    const text = (await candidate.getText()).trim();
    if (exact ? text === name : text.includes(name)) return candidate;
  }
  throw new Error("No button named " + name);
}

async function buttonAttribute(name, attribute) {
  const found = await button(name, true);
  return found.getAttribute(attribute);
}

async function textIsVisible(text) {
  const element = await driver.wait(until.elementLocated(By.xpath(`//*[contains(normalize-space(.), ${xpathString(text)})]`)), 15000);
  await driver.wait(until.elementIsVisible(element), 15000);
}

function xpathString(value) {
  if (!value.includes('"')) return `"${value}"`;
  return `concat("${value.replaceAll('"', '", \'"\', "')}")`;
}

async function elementShown(locator) {
  const element = await driver.wait(until.elementLocated(locator), 15000);
  await driver.wait(until.elementIsVisible(element), 15000);
}

async function waitForAttribute(locator, attribute, value) {
  await driver.wait(async () => {
    const element = await driver.findElement(locator);
    return (await element.getAttribute(attribute)) === value;
  }, 15000);
}

