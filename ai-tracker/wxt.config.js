// wxt.config.js
import { defineConfig } from 'wxt';

export default defineConfig({
  manifest: {
    name: "AI Chatbot Traffic Share",
    version: "1.3.0",
    description: "Tracks AI sessions, traffic share, token counts, and environmental impact.",
    permissions: [
      "storage",
      "tabs",
      "webRequest",
      "alarms"
    ],
    host_permissions: [
      "<all_urls>"
    ],
    action: {},
    browser_specific_settings: {
      gecko: {
        id: "ai-traffic-tracker@campus.edu",
        strict_min_version: "128.0",
        // Sharing is opt-in. Firefox shows its own consent prompt for this
        // optional category before the extension can upload the totals.
        data_collection_permissions: {
          required: ["none"],
          optional: ["browsingActivity"]
        }
      }
    }
  }
});