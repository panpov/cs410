// Manifest source for the Chrome, Edge, and Firefox builds. Do not add a
// hand-written manifest.json. The gecko id is required for a signed Firefox
// install and for the data-collection permission. Do not remove it.
// wxt.config.js
import { defineConfig } from 'wxt';
import { SHARE_FUNCTION_URL } from './utils/share-config.js';

// Firefox's default WXT target is Manifest V2. WXT moves host_permissions into
// the permissions array for that build, which is what MV2 uses for host access.
// `wxt build -b firefox --mv3` keeps host_permissions. Firefox 128 allows the
// background script to fetch those hosts without a CORS header from the function.
const functionHost = new URL(SHARE_FUNCTION_URL).origin + "/*";

export default defineConfig({
  manifest: {
    name: "AI Chatbot Consumption Tracker",
    version: "1.0",
    description: "Tracks how much you use AI chatbots, prompt totals, token counts, and environmental impact estimates.",
    permissions: [
      "storage",
      "tabs",
      "webRequest",
      "alarms"
    ],
    host_permissions: [
      "<all_urls>",
      functionHost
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