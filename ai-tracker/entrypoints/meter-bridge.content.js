// Isolated-world half of the page meter. The page script cannot call the
// extension API, so it posts byte counts here and this script forwards them.
const MATCHES = [
  "*://chatgpt.com/*",
  "*://*.chatgpt.com/*",
  "*://chat.openai.com/*",
  "*://*.chat.openai.com/*",
  "*://gemini.google.com/*",
  "*://claude.ai/*",
  "*://*.claude.ai/*",
];

export default defineContentScript({
  matches: MATCHES,
  runAt: "document_start",
  allFrames: true,
  main() {
    function announce() {
      window.postMessage({ source: "ai-traffic-meter-ready" }, location.origin);
    }

    window.addEventListener("message", (event) => {
      if (event.source !== window) return;
      const data = event.data;
      if (!data) return;
      if (data.source === "ai-traffic-meter-alive") {
        window.postMessage({ source: "ai-traffic-meter-ack" }, location.origin);
        browser.runtime.sendMessage({ type: "meterReady" }).catch(() => {});
        return;
      }
      if (data.source !== "ai-traffic-meter" || data.v !== 1) return;
      const message = {
        type: "meter",
        receivedBody: data.receivedBody,
        hasContentLength: !!data.hasContentLength,
        wsSent: data.wsSent,
        wsReceived: data.wsReceived,
        promptInTextBytes: data.promptInTextBytes,
        promptOutTextBytes: data.promptOutTextBytes,
        unrecognizedReply: data.unrecognizedReply === 1 || data.unrecognizedReply === -1 ? data.unrecognizedReply : 0,
        unparsedPrompt: data.unparsedPrompt === 1 ? 1 : 0,
      };
      browser.runtime.sendMessage(message).catch(() => {});
    });

    announce();
    document.addEventListener("DOMContentLoaded", announce);
    window.addEventListener("load", announce);
  },
});
