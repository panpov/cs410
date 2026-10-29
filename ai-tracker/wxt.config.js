import { defineConfig } from 'wxt';

export default defineConfig({
  manifest: {
    name: "Campus AI Usage Tracker",
    version: "1.0.0",
    description: "Tracks AI sessions, token counts, and environmental trends.",
    permissions: ["storage", "tabs", "webRequest"],
    host_permissions: [
      "*://*.chatgpt.com/*",
      "*://*.claude.ai/*",
      "*://*.gemini.google.com/*",
      "*://*.perplexity.ai/*",
      "*://*.copilot.microsoft.com/*"
    ],
    action: {} // WXT automatically links this to entrypoints/popup/index.html
  }
});