# ai-tracker

Browser extension that measures ChatGPT, Claude, and Gemini use: prompt counts
and prompt/response tokens. Tokens shown in the popup and dashboard are total 
message body characters divided by 4. An optional share posts the totals to a 
Cloud Function, which stores them only for campus-network clients.

Participant-facing install and privacy notes are in the [repository README](../README.md).
Maintainer notes are in [HANDOFF.md](../HANDOFF.md).

## What is measured

On chatgpt.com, claude.ai, and gemini.google.com the extension counts:

- prompts that match a known send URL and a known body shape
- token calculations of the prompt and of the reply

It does not keep the message text. See [docs/privacy.md](docs/privacy.md).

## Architecture

```
page hook (MAIN world)  ->  meter bridge (isolated)  ->  background
                                                          |  stats in storage.local
                                                          v
popup / dashboard  <-  get stats
                                                          |
                                                          v
                                              share JSON  ->  Cloud Function submit
                                                                    |
                                                                    v
                                                         Realtime Database submissions/{installId}
                                                                    |
                                                                    v
                                                         rebuildCampusAggregate
                                                                    |
                                                                    v
                                                         /public/campusAggregate
```

| Piece | Context | What crosses the boundary |
| --- | --- | --- |
| `entrypoints/page-meter.content.js` | MAIN-world content script | Sees bodies. Posts token counts and canary flags only. |
| `entrypoints/meter-bridge.content.js` | Isolated content script | Forwards that object to the background. |
| `entrypoints/background.js` | Extension background | Stores totals, webRequest fallback, share. |
| `entrypoints/popup`, `entrypoints/dashboard` | Extension pages | Read totals. Dashboard can post a share. |
| `functions/` | Cloud Functions | Share JSON in, stored totals out. IP is checked and dropped. |

Parser details: [docs/wire-formats.md](docs/wire-formats.md).

## Install and build

```bash
cd ai-tracker
npm install
npm run dev            # Chrome, live reload
npm run dev:firefox    # Firefox, live reload
```

| Command | Output |
| --- | --- |
| `npm run build` | `.output/chrome-mv3/` |
| `npx wxt build -b edge` | `.output/edge-mv3/` |
| `npm run build:firefox` | `.output/firefox-mv2/` |
| `npm run zip` / `npm run zip:firefox` | Zips in `.output/` |

Chrome and Edge load the unpacked folder from `chrome://extensions` or
`edge://extensions` with Developer mode on. A Firefox file that survives
quit has to be signed by Mozilla. `npm run zip:firefox` produces the zip to
upload. Loading it from `about:debugging` is temporary and disappears when
Firefox quits.

There is no ESLint config. `npm run compile` is the typecheck. `npm run test:unit`
runs the Node and Vitest suites. `npm run test:e2e` also launches Chrome, Edge,
and Firefox.

## Debug mode

Reload the extension and the chatbot tab. In the page console:

```js
window.__aiTrafficDebug = true
```

Filter `ai-traffic-debug`. The lines are lengths and field paths, not message
text. See [docs/runbook.md](docs/runbook.md).

## More

- [docs/wire-formats.md](docs/wire-formats.md)
- [docs/runbook.md](docs/runbook.md)
- [docs/backend.md](docs/backend.md)
- [docs/privacy.md](docs/privacy.md)
- [docs/known-issues.md](docs/known-issues.md)
