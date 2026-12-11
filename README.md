# AI Chatbot Traffic Share

A browser extension for Chrome, Edge and Firefox that shows how much you use **ChatGPT, Gemini and
Claude**: how many prompts you send, roughly how many tokens they contain, and an estimate of the
electricity, carbon and water behind them.

It is two things at once:

- **A personal dashboard.** Everything is counted and stored on your own device. A toolbar popup
  gives the headline numbers, and a full-page dashboard shows charts, per-chatbot breakdowns and
  the environmental estimate.
- **A campus study.** If you opt in, the extension sends anonymous aggregate totals (counts only,
  never page addresses or message text) to the research team once a day. This lets us measure
  AI-chatbot use across the campus network.

Built for **CS 410 at Hamilton College**.

> **Status: pilot / testing.** The extension works and is being tested by the team before a wider
> rollout. Numbers, wording and the data policy below may still change.

---

## Contents

- [What you see](#what-you-see)
- [For study participants](#for-study-participants)
  - [Install](#install)
  - [What is collected, and what is not](#what-is-collected-and-what-is-not)
  - [Sharing your totals](#sharing-your-totals)
- [How the numbers are estimated](#how-the-numbers-are-estimated)
- [Known limitations](#known-limitations)
- [For developers](#for-developers)
  - [Project layout](#project-layout)
  - [Setup and commands](#setup-and-commands)
  - [How counting works](#how-counting-works)
  - [Tests](#tests)
  - [Configuring sharing (Firebase)](#configuring-sharing-firebase)
  - [Adding a chatbot](#adding-a-chatbot)
- [Team](#team)

---

## What you see

**Toolbar popup:** total detected prompts and estimated input tokens across all three chatbots,
plus a smaller output-token figure and a table of bytes sent and received per chatbot and for all
other websites. Click it to open the full dashboard.

**Dashboard (opens in a tab):**

| Section | What it shows |
| --- | --- |
| Headline | Lifetime detected prompts and estimated input tokens, each broken down by chatbot. Output tokens appear as a smaller figure because they are only partially measurable. |
| Environmental impact (sidebar) | Electricity (Wh), carbon (g CO₂e) and water (mL) for your detected prompts, with three scenarios (*Typical*, *US-average grid*, *Heavier prompt*) and everyday equivalents (phone charges, LED-bulb minutes, car distance, and so on). On narrow screens the sidebar moves below the main content. |
| By chatbot | Per-chatbot traffic, requests, prompts and footprint. Click a card to isolate that chatbot in the chart. |
| Tokens over time | Estimated tokens stacked by chatbot over the last 24 hours, 7 days or 30 days, with a hover tooltip. |
| Estimated token usage | Input vs. output tokens, overall and per chatbot. |
| Traffic totals and daily breakdown | Measured bytes sent and received, plus a 30-day table. |
| Share anonymous totals | Opt-in sharing with the study, including a preview of the exact JSON that would be sent. |

The interface uses Hamilton's Continental Blue (`#002f86`) and Buff (`#d6ba8b`), and supports
light and dark mode.

---

## For study participants

### Install

The extension is not in the Chrome Web Store or Firefox Add-ons yet. During the pilot it is shared
as a packaged download:

**Download:** `<download link — to be added>`

**Chrome or Edge**

1. Unzip the download (`…-chrome.zip`).
2. Go to `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and select the unzipped folder.
4. Pin the extension from the puzzle-piece menu.

**Firefox (version 128 or later)**

1. Go to `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and select the downloaded `…-firefox.zip`.
3. Open the toolbar popup. If it asks for website access, click **Grant access**.

Firefox removes temporary add-ons when it restarts, so you will need to load it again after a
restart until a signed version is available.

**After installing (any browser):** reload any ChatGPT, Gemini or Claude tabs you already have
open, so the extension can measure them from the start.

### What is collected, and what is not

**Stored on your device** (in the extension's local storage):

- running totals of bytes sent and received, requests, detected prompts and token estimates,
  split by chatbot, with everything else grouped as "other websites"
- hourly totals for the last 48 hours and daily totals for the last 30 days

**Never stored or sent:**

- the addresses of pages you visit. They are checked in memory only to decide which chatbot (if
  any) a request belongs to.
- your prompts or the chatbots' replies. The text is measured for length (to estimate tokens) and
  immediately discarded.
- your name, email or chatbot account

### Sharing your totals

Sharing is **off until you turn it on**. When you click **Send my stats** on the dashboard:

1. You see a confirmation describing what will be sent. Firefox also asks for its own
   *browsing activity* data permission.
2. The extension sends one record of the aggregate totals above, the extension version and a
   random install ID. The ID is generated on your device and is not linked to you.
3. After that first send, it uploads an updated record **once a day** until you click
   **Stop daily sharing**.

You can see the exact JSON before sending under **Preview JSON** on the dashboard.

**Who can see shared data:** only the research team. The database does not allow anyone to read
submissions through the extension, and a submission cannot be changed after it is written.

> **TODO:** retention period, consent process and how to request deletion are still being
> finalized and will be added here before a wider rollout.

---

## How the numbers are estimated

| Number | How it is produced | Reliability |
| --- | --- | --- |
| **Prompts** | Counted when your browser sends a request that looks like a chatbot "send message" call: POST/PUT to ChatGPT conversation APIs, Gemini generate/stream endpoints, or Claude completion APIs, or a request body recognized as a chat message. Background requests such as drafts and page setup are excluded. | Good |
| **Input tokens** | Characters of your extracted message text ÷ 4 (about 4 English characters per token). | Good estimate |
| **Output tokens** | Characters of the extracted reply text ÷ 4. | **Partial:** streamed replies often report no size, and unrecognized reply formats are left out rather than guessed. |
| **Bytes sent / received** | Request and response bodies plus an HTTP/1.1-style header estimate. On the three chatbot sites, a page script also measures streamed replies and WebSocket traffic that browsers hide from extensions. | Measured, with header sizes estimated |
| **Electricity, carbon, water** | Detected prompts × published per-prompt factors (below). Not derived from bytes: almost all of a chatbot's footprint is GPU inference in the data center, which packet size says nothing about. | Order-of-magnitude |

**Per-prompt factors by scenario:**

- **Typical text prompt**
  - ChatGPT: about 0.34 Wh and 0.32 mL water (OpenAI, June 2025).
  - Gemini: 0.24 Wh, 0.26 mL and 0.03 g CO₂e (Google, May 2025).
  - Claude: a mid estimate of about 0.30 Wh, because Anthropic has not published a comparable
    figure.
  - ChatGPT and Claude carbon uses the EPA eGRID U.S. average of about 386 g CO₂e/kWh.
- **US-average grid carbon:** the same energy and water, with the eGRID factor applied to every
  chatbot (including Gemini).
- **Heavier prompt:** about 3 Wh per prompt, with life-cycle-style water and carbon (45 mL,
  1.14 g CO₂e) similar to Mistral's 2025 disclosure. This is closer to long-context or
  reasoning-heavy use.

None of the estimates include model training, image generation or voice.

---

## Known limitations

- **Header sizes are estimated.** HTTP/2 and HTTP/3 compress headers, so real on-the-wire size is
  usually smaller.
- **File uploads count as 0 body bytes.** Browsers do not report their size to extensions.
- **Output tokens are a floor, not a total.** See the reliability column above.
- **Requests made from a page's background worker** are not seen by the page script. They are
  still counted when the server sends a `Content-Length`.
- **Prompt detection depends on each chatbot's current web API.** If a site changes its endpoints
  or message format, prompts can be missed until the patterns are updated.
- **Only the websites are covered.** Desktop and mobile chatbot apps, and AI features embedded in
  other sites, are not counted.
- **Chrome's background service worker** can be suspended between events and occasionally miss a
  request body. Chrome also does not expose a frame's ancestors, so traffic is attributed using the
  tab URL instead.
- **Safari is not supported.**

---

## For developers

The extension lives in [`ai-tracker/`](ai-tracker/) and is built with [WXT](https://wxt.dev). One
codebase produces a Chrome/Edge Manifest V3 build and a Firefox Manifest V2 build.

Maintainer docs, in `ai-tracker/`:

- [README](ai-tracker/README.md) — architecture, build, debug mode
- [docs/wire-formats.md](ai-tracker/docs/wire-formats.md) — chatbot formats and what is not verified
- [docs/runbook.md](ai-tracker/docs/runbook.md) — a chatbot stopped counting
- [docs/backend.md](ai-tracker/docs/backend.md) — Cloud Function checks, deploy, cost
- [docs/privacy.md](ai-tracker/docs/privacy.md) — what is stored and what is never sent
- [HANDOFF.md](ai-tracker/HANDOFF.md) — limitations and open questions

### Project layout

```
ai-tracker/
├── wxt.config.js                 # manifest settings (name, permissions, Firefox id, data-collection consent)
├── entrypoints/
│   ├── background.js             # webRequest listeners, stats storage, sharing + daily alarm, messaging
│   ├── page-meter.content.js     # runs in the chatbot page itself; hooks fetch/XHR/WebSocket to measure bodies
│   ├── meter-bridge.content.js   # relays the page meter's byte counts to the background script
│   ├── popup/                    # toolbar popup (index.html + popup.js)
│   └── dashboard/                # full-page report (index.html, dashboard.js, dashboard.css)
├── utils/
│   ├── stats-lib.js              # chatbot list, colors, prompt detection, stats shape, formatting, impact math
│   ├── reply-text.js             # pulls user/assistant text out of each chatbot's request/response formats
│   ├── meter-account.js          # applies a page-meter report to the stats
│   ├── share.js                  # builds and posts the anonymous submission
│   └── share-config.js           # Cloud Function URL the extension posts totals to
├── public/
│   ├── database.rules.json       # Firebase Realtime Database rules for submissions
│   └── icon/                     # extension icons
└── tests/
    ├── unit/                     # node:test: stats math, prompt detection, reply parsing, share payload
    └── e2e/                      # Playwright (Chrome/Edge) + Selenium (Firefox) against simulated chatbot pages
```

### Setup and commands

Requires Node.js 22 or later (WXT and Selenium need it).

```bash
cd ai-tracker
npm install                # also runs `wxt prepare`
```

| Command | What it does |
| --- | --- |
| `npm run dev` | Launches Chrome with the extension loaded and live-reloads on save. |
| `npm run dev:firefox` | Same, for Firefox. |
| `npm run build` / `npm run build:firefox` | Production builds in `.output/chrome-mv3/` and `.output/firefox-mv2/`. |
| `npm run zip` / `npm run zip:firefox` | Packaged zips in `.output/` (these are what participants download). |
| `npm run test:unit` | Unit tests. |
| `npm run test:e2e` | Builds, then runs the browser tests in Chrome, Edge (if available) and Firefox. |
| `npm test` | Unit tests, then the browser tests. |

Manifest changes go in `wxt.config.js`. There is no hand-written `manifest.json`.

### How counting works

1. **Background script (`webRequest`).** Every request from a web page is attributed to the
   top-level page that made it: one of the three chatbots, or "other websites". Bytes are recorded
   when the request actually reaches the network, so cache hits are skipped. Response size comes
   from headers plus `Content-Length` when present. Requests that look like a "send message" call
   are counted as prompts.
2. **Page meter (chatbot sites only).** Streamed replies and WebSocket frames are invisible to
   `webRequest`. On chatgpt.com, gemini.google.com and claude.ai, a script running in the page's
   own JavaScript context wraps `fetch`, `XMLHttpRequest` and `WebSocket`. It measures the bodies,
   extracts the message and reply text with `reply-text.js`, and reports **only token counts**.
   The bridge script relays those counts to the background, and URLs and text never leave the
   page. Once a tab's meter is active, prompt and token counting for that tab comes from the meter
   rather than `webRequest`, so nothing is counted twice.
3. **Storage.** Totals live in `browser.storage.local` under `stats`: lifetime totals, plus 48
   hourly and 30 daily buckets. `ensureShape()` in `stats-lib.js` fills in fields that older saved
   data is missing, so updates never break existing totals.
4. **Display.** The popup and dashboard ask the background for the stats (`{ type: "get" }`) and
   compute everything else (tokens, impact, equivalents) with helpers from `stats-lib.js`.

### Tests

- **Unit tests** (`tests/unit/`) cover the stats math, prompt detection rules, reply/prompt text
  extraction and the share payload.
- **End-to-end tests** (`tests/e2e/`) start a local HTTPS fixture that impersonates the three
  chatbots with scripted prompts and streamed replies, then check that:
  - each browser records the expected prompts, bytes and tokens
  - **Chrome, Edge and Firefox agree exactly**, chatbot by chatbot (`count-ledger.js`)
  - the dashboard and popup show the right controls and numbers
  - the first share turns on the daily upload and *Stop* turns it off

  Chrome and Edge run through Playwright, and Firefox runs through Selenium.

The e2e tests need Google Chrome and Firefox installed. The Edge download in
`tests/e2e/global-setup.js` is macOS-only. On other systems it fails, and the suite then adds a
failing *"Microsoft Edge launches the extension"* test; the Chrome and Firefox results are still
valid.

### Configuring sharing (Firebase)

The extension POSTs the anonymous totals to the Cloud Function URL in
`ai-tracker/utils/share-config.js`. Only `https://*.cloudfunctions.net` and `https://*.run.app`
are accepted. The function checks the campus network and the payload, then writes
`submissions/<installId>` with the Admin SDK. Client database rules in
[`public/database.rules.json`](ai-tracker/public/database.rules.json) deny every read and write.
Apply those rules only after installed copies are using the function. The function URL is not a
secret, and the extension never sends or stores an IP address.

### Adding a chatbot

1. **`utils/stats-lib.js`:** add its domains to `CHATBOTS`, its display name to `NAMES`, its chart
   color to `COLORS`, its per-prompt factors to every scenario in `IMPACT_SCENARIOS`, and its
   send-message URL pattern to `looksLikePrompt()` (plus `INFERENCE_HINTS`).
2. **`utils/reply-text.js`:** teach `extractPromptInput()` and `extractReply()` its request and
   response formats.
3. **`entrypoints/page-meter.content.js` and `meter-bridge.content.js`:** add its domains to
   `MATCHES`.
4. **`entrypoints/dashboard/`:** the daily-breakdown table has one column per chatbot, in both
   `index.html` and `renderTable()`.
5. **`tests/e2e/fixture.js`:** add it to `BOTS` with a simulated endpoint, so the cross-browser
   tests cover it.

---

## Team

- Pan Pov ([@panpov](https://github.com/panpov))
- Alfonso Rada ([@fonsirada](https://github.com/fonsirada))
- Jun Seo ([@jun0032](https://github.com/jun0032))

CS 410, Hamilton College.
