# ai-tracker

The **AI Chatbot Traffic Share** browser extension, built with [WXT](https://wxt.dev).

For what the project is, what it collects, how the estimates work and how participants install it,
see the [main README](../README.md).

## Quick start

```bash
npm install
cp utils/share-config.example.js utils/share-config.js   # add the Firebase database URL to enable sharing
npm run dev            # Chrome, with live reload
npm run dev:firefox    # Firefox, with live reload
```

## Commands

| Command | What it does |
| --- | --- |
| `npm run build` / `build:firefox` | Production builds in `.output/chrome-mv3/` and `.output/firefox-mv2/` |
| `npm run zip` / `zip:firefox` | Packaged zips in `.output/` for participants |
| `npm run test:unit` | Unit tests (`tests/unit/`) |
| `npm run test:e2e` | Build, then cross-browser tests in Chrome, Edge (macOS only) and Firefox |
| `npm test` | Unit tests, then the browser tests |

## Conventions

- Put manifest changes in `wxt.config.js`. Do not add a `manifest.json`.
- Use WXT's global `browser` API, not `chrome`.
- Share logic through ES modules in `utils/` (`stats-lib.js` holds the stats shape, prompt
  detection and impact math).
- Saved stats must keep loading after an update. Add new fields through `ensureShape()` in
  `stats-lib.js` rather than changing the stored shape.
- Check that both `npm run build` and `npm run build:firefox` succeed before pushing.

See [How counting works](../README.md#how-counting-works) and
[Adding a chatbot](../README.md#adding-a-chatbot) in the main README.
