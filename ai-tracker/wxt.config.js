// wxt.config.js
import { defineConfig } from 'wxt';

export default defineConfig({
  manifest: {
    name: "AI Chatbot Traffic Share",
    version: "1.1.0",
    description: "Tracks AI sessions, traffic share, token counts, and environmental impact.",
    permissions: [
      "storage",
      "tabs",
      "webRequest"
    ],
    host_permissions: [
      "<all_urls>"
    ],
    action: {},
    browser_specific_settings: {
      gecko: {
        id: "ai-traffic-tracker@campus.edu",
        strict_min_version: "109.0"
      }
    }
  }
});