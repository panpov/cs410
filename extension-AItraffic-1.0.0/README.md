# AI Chatbot Traffic Share (Firefox and Chrome extension)

Measures the bytes your browser **sends** while using ChatGPT, Gemini and Claude,
compared with all other websites, and shows AI's share of your outgoing web traffic.
Running totals are stored locally. Nothing is sent unless the user presses **Send my stats**
on the dashboard, which uploads one anonymous JSON record to your Firebase database.

## What it measures

- **Attribution:** every request is credited to the top-level page that made it.
  Requests from `chatgpt.com` / `chat.openai.com`, `gemini.google.com` or `claude.ai`
  pages (including their CDN and API calls) count toward that chatbot; everything else
  counts as "other websites". Browser-internal and extension traffic is ignored.
- **Bytes sent:** request body + an HTTP/1.1-style estimate of the request line and headers.
  Counted only when a request actually goes to the network (cache hits are skipped).
- **Metrics shown in the popup:**
  - **AI share** = AI bytes ÷ (AI bytes + non-AI bytes) — a true percentage of all traffic.
  - **AI ÷ non-AI ratio** — the ratio as originally specified.
  - Bytes and request counts per chatbot and for other websites.
- **Detailed stats tab:** click the popup summary or **Open detailed stats** to open a full
  page with per-chatbot stacked charts, estimated tokens, and electricity / water / CO₂e.
  Hourly/daily history is kept locally (48 hours and 30 days). Lifetime totals remain.
- **Token estimates:** prompt request-body bytes ÷ 4 (~English tokenizer rule of thumb).
  Output tokens use response `Content-Length` when it exists; streamed replies often report none.
- **Optional share:** **Send my stats** uploads aggregate totals only (no URLs or prompt text)
  to the Firebase Realtime Database URL in `share-config.js`. See below.
- **Environmental estimates:** packet size cannot measure GPU energy. The dashboard counts
  likely prompt API calls (not every asset request) and multiplies by published per-query
  factors, with typical / US-grid / heavier-prompt scenarios. See the dashboard methodology
  note for sources and limits.

### Known limitations
- Headers are estimated; HTTP/2 and HTTP/3 compress headers, so real wire size is smaller.
- File uploads report no size to extensions and count as 0 body bytes.
- WebSocket frames are not visible to `webRequest` (only the handshake is counted).
- Traffic share still counts bytes *sent* only. Token output uses response
  `Content-Length` on prompt calls when the server provides it.
- Desktop/mobile chatbot apps are not covered.
- Environmental figures are estimates from detected prompt API calls, not from packet
  size. Completions sent over WebSockets, and prompts that do not match known URL
  patterns, are missed. Non-prompt page requests are not treated as model queries.
- On Chrome, the background script is a service worker and may miss request-body
  bytes if it is suspended between `onBeforeRequest` and `onSendHeaders`.
  Header bytes are still counted. Chrome also lacks Firefox's `frameAncestors`,
  so attribution uses the tab URL / initiator origin instead.

To add a chatbot, add its domains, display name, and color to `stats-lib.js`.

## 1. Test locally

**Firefox — no tools needed**
1. Open Firefox (version 140 or later) and go to `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and select `manifest.json` in this folder.
3. Click the toolbar icon (puzzle piece menu if it's not pinned). If the popup asks for
   website access, click **Grant access**.
4. Browse normally, then use ChatGPT/Gemini/Claude and watch the numbers change.

Temporary add-ons are removed when Firefox restarts.

**Chrome / Chromium — no tools needed**
1. Open Chrome and go to `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select **this folder** (`firefox-AItraffic-1.0.0`),
   not `manifest.json` itself.
4. Pin the extension from the puzzle-piece menu and open the popup. Chrome grants
   host access at install time; you should not need the Grant access button.
5. Click the summary or **Open detailed stats** to open the full report in a tab.
6. Browse normally, then use ChatGPT/Gemini/Claude and watch the numbers change.
   After a code change, click **Reload** on `chrome://extensions`.

Unpacked Chrome extensions stay loaded across restarts until you remove them.

**Firefox with web-ext (auto-reload while you edit)**
```
npm install -g web-ext
web-ext run          # launches Firefox with the extension loaded
web-ext lint         # catches problems AMO reviewers would flag
```

## 2. Before submitting

1. **Change the extension ID** in `manifest.json` → `browser_specific_settings.gecko.id`
   from `ai-traffic-share@example.com` to one you own, e.g. `ai-traffic-share@yourdomain.com`.
   It must stay the same for all future versions.
2. Optional sharing is already declared as `data_collection_permissions.optional: ["browsingActivity"]`
   with `required: ["none"]`. Publish `database.rules.json` in the Firebase console (Realtime Database
   → Rules) before collecting submissions. The Realtime Database URL in `.env` is copied into
   gitignored `share-config.js`; extensions cannot read `.env`, and the URL is not a secret.
3. Optionally add icons (48 and 96 px PNGs) via an `"icons"` key in the manifest.
4. Run `web-ext lint` and fix any errors.

## 3. Package

```
web-ext build        # creates web-ext-artifacts/ai_chatbot_traffic_share-1.0.0.zip
```
Or zip the extension files (`manifest.json`, `background.js`, `stats-lib.js`, `popup.html`,
`popup.js`, `dashboard.html`, `dashboard.js`, `dashboard.css`, `images/`) so `manifest.json` is at the
root of the zip, not inside a folder.

## 4. Submit to addons.mozilla.org (AMO)

1. Sign in at https://addons.mozilla.org with a Firefox account and open the
   **Developer Hub** (free; accept the Firefox Add-on Distribution Agreement).
2. **Submit a New Add-on**, then choose a channel:
   - **On this site (listed):** public AMO page, automatic updates for users.
   - **On your own (unlisted):** Mozilla signs it and you get an `.xpi` to share yourself
     — good for a pilot group or research participants.
3. Upload the zip. Automated validation runs immediately.
4. Source code: this extension isn't minified or bundled, so no separate source zip is needed.
   (If you later add a build step, AMO requires the original source plus build instructions.)
5. Fill in the listing: summary, description, category, screenshots of the popup.
6. **Privacy policy:** required in practice because the extension observes all browsing
   activity. State plainly that it records only byte and request totals per category
   (including hourly and daily aggregates), stores them locally, and transmits them only
   if the user presses Send my stats.
7. **Notes to reviewer** — justify each permission specifically, for example:
   - `webRequest` + `<all_urls>`: reads request sizes on all sites to compare chatbot
     traffic with other traffic; URLs are used only to classify the request and are not stored.
   - `storage`: saves the running byte/request totals locally.
8. Submit. Extensions with broad host access may get a manual review, which can take
   from hours to several days.

## 5. Updating

Bump `version` in `manifest.json` (e.g. `1.0.1`), rebuild, and upload the new version in the
Developer Hub. Listed users update automatically. For automation, `web-ext sign` can submit
from the command line using AMO API keys.
