// Local pages used by every browser test. Each chatbot is served under its
// real hostname so the extension's content script matches. A prompt length
// uses one reply on ChatGPT, Claude, and Gemini. Each browser must record
// that chatbot's own prompt count, message bytes, and tokens. Other-site
// traffic stays on 127.0.0.1.
import { applyMeterUpdate } from "../../utils/meter-account.js";
import { extractPromptInput, extractReply, utf8Length } from "../../utils/reply-text.js";
import { bytesToTokens, emptyStats, looksLikePrompt, record, sumAi } from "../../utils/stats-lib.js";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";

// sets up simulated prompts and responses for testing extension calculations across browsers
// (want them to be the same)
export const PROMPTS = [
  {
    id: "short",
    text: "What is the capital of New Zealand?",
    reply: "The capital of New Zealand is Wellington.",
  },
  {
    id: "medium",
    text: "I'm a college student planning a weekend trip from Clinton, New York to Boston. I don't have a car, so I'll be taking public transportation. Can you suggest the best way to get there, roughly how long it takes, and what it might cost? Once I'm in Boston, I'd like three things to do that are cheap or free, one good place to get dinner on a budget, and a tip for getting around the city without spending much. Please keep the answer organized with short headings so I can skim it on my phone.",
    reply: [
      "Getting there",
      "From Clinton, take a Centro bus or a ride to Utica, then an Amtrak train or intercity bus toward Boston. Plan on about 6 to 8 hours and roughly $40 to $90 each way.",
      "Cheap or free in Boston",
      "Walk the Freedom Trail, spend an afternoon in the Boston Public Library, and visit the Harborwalk.",
      "Budget dinner",
      "Chinatown is the easiest place to get a filling meal for about $15.",
      "Getting around",
      "Buy a CharlieCard and use the T. Walking between downtown stops is often faster than a one-stop ride.",
    ].join("\n"),
  },
  {
    id: "long",
    text: [
      "I'm writing a research report for a college course on how students use technology, and I need help structuring it. Please read my notes below and then give me (1) a suggested outline with section headings, (2) three research questions the report could answer, and (3) any weaknesses you see in my approach.",
      "Background: Our campus has a few thousand students, most living in residence halls and using the college Wi-Fi for nearly everything. Over the past two years, AI chatbots such as ChatGPT, Gemini and Claude have become common for homework help, writing feedback, coding, and studying for exams. Professors have mixed feelings. Some encourage AI for brainstorming, others ban it entirely, and many have unclear policies. Students often aren't sure what is allowed.",
      "Method: I built a browser extension that measures two things on a participant's own computer: how much time they actively spend on AI chatbot websites compared with all other websites, and how many bytes their browser sends to those sites. All of it stays on the participant's device. No message content is recorded, only running totals. Participants will install the extension for four weeks and then send me a screenshot of the summary. I plan to recruit about 30 volunteers through class announcements and a campus email list, and I'll also run a short survey asking how they think they use AI, so I can compare self-reported use with measured use.",
      "What I expect: I think students will underestimate how much time they spend on chatbots. I also expect usage to spike around midterms and final project deadlines, and to differ by major, with computer science and economics students using AI more than humanities students. I'm curious whether time and data tell different stories, since a long chat session might send relatively little data compared with streaming video.",
      "Concerns: I'm worried that volunteers will be people who already use AI heavily, which could skew results. Some students use the chatbot apps on their phones, which my extension can't see. Others might change their behavior because they know they're being measured. I also need to get approval from the college's review board, and I'm not sure how to describe the privacy protections in a way that is clear to non-technical readers.",
      "Constraints: The final report should be about 12 pages, written for an audience of faculty and administrators rather than computer scientists. I'd like at least one chart comparing self-reported and measured use, and a short section on recommendations for campus AI policy. Please keep your suggestions practical and realistic for a single undergraduate working over one semester.",
    ].join("\n\n"),
    reply: [
      "Suggested outline",
      "1. Introduction",
      "2. Background on campus AI use",
      "3. Method",
      "4. Expected findings",
      "5. Limits of the study",
      "6. Recommendations for campus policy",
      "Research questions",
      "How does measured chatbot time compare with what students report?",
      "Does use rise around midterms and finals?",
      "Do time on site and bytes sent tell different stories?",
      "Weaknesses",
      "Volunteers may already be heavy AI users. Phone apps are invisible to a browser extension, and people may change their behavior because they know they are being measured. The privacy section needs plain language for the review board. Keep the recommendations practical for one student working over a single semester, and include one chart of self-reported use next to measured use.",
    ].join("\n"),
  },
];
function pieces(text) {
  const size = 80;
  const parts = [];
  for (let i = 0; i < text.length; i += size) parts.push(text.slice(i, i + size));
  return parts.length ? parts : [""];
}

// setting up the stream and request body for each chatbot to simulate that site's response to the prompt
export function streamFor(botName, reply) {
  if (botName === "chatgpt") {
    const events = pieces(reply).map((part, index) => {
      const payload = index === 0
        ? { p: "/message/content/parts/0", o: "append", v: part }
        : { v: part };
      return `data: ${JSON.stringify(payload)}`;
    });
    events.push("data: [DONE]");
    return events.join("\n\n") + "\n\n";
  }
  if (botName === "claude") {
    return pieces(reply).map((part) =>
      `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: part } })}`
    ).join("\n\n") + "\n\n";
  }
  let soFar = "";
  return pieces(reply).map((part) => {
    soFar += part;
    return `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: soFar }] } }] })}`;
  }).join("\n\n") + "\n\n";
}

export function requestBody(botName, text) {
  if (botName === "chatgpt") {
    return JSON.stringify({
      action: "next",
      messages: [{ author: { role: "user" }, content: { content_type: "text", parts: [text] } }],
    });
  }
  if (botName === "claude") {
    return JSON.stringify({ messages: [{ role: "user", content: text }] });
  }
  return JSON.stringify({ contents: [{ role: "user", parts: [{ text }] }] });
}

// Runs one simulated exchange through the same functions the extension uses normally.
// record() counts the prompt. The page meter extracts the message text, and
// applyMeterUpdate() stores those byte counts. Tokens come from bytesToTokens.
function accountSimulatedPrompt(stats, bot, prompt) {
  const url = `https://${bot.host}${bot.path}?prompt=${prompt.id}`;
  const body = requestBody(bot.name, prompt.text);
  const stream = streamFor(bot.name, prompt.reply);
  const isPrompt = looksLikePrompt(bot.name, url, "POST");
  record(stats, bot.name, utf8Length(body), isPrompt);
  const input = extractPromptInput(body);
  const reply = extractReply(stream);
  const promptIn = !isPrompt ? 0 : (input.recognized ? input.bytes : utf8Length(body));
  const promptOut = isPrompt && reply.recognized ? utf8Length(reply.text) : 0;
  applyMeterUpdate(stats, bot.name, {
    hasContentLength: false,
    receivedBody: utf8Length(stream),
    promptInTextBytes: promptIn,
    promptOutTextBytes: promptOut,
  });
}

export function expectedMessage(bot, prompt) {
  const stats = emptyStats();
  accountSimulatedPrompt(stats, bot, prompt);
  const stored = stats.ai[bot.name];
  return {
    prompts: stored.prompts || 0,
    promptInBytes: stored.promptInBytes || 0,
    promptOutBytes: stored.promptOutBytes || 0,
    tokens: bytesToTokens(stored.promptInBytes) + bytesToTokens(stored.promptOutBytes),
  };
}

export const BOTS = [
  { name: "chatgpt", host: "chatgpt.com", path: "/backend-api/conversation" },
  { name: "claude", host: "claude.ai", path: "/api/chat_conversations/1/completion" },
  { name: "gemini", host: "gemini.google.com", path: "/api/streamgenerate" },
];

// The dashboard adds every chatbot's message bytes together, then divides by 4.
export function expectedTotal() {
  const stats = emptyStats();
  for (const prompt of PROMPTS) {
    for (const bot of BOTS) accountSimulatedPrompt(stats, bot, prompt);
  }
  const sum = sumAi(stats.ai);
  return {
    prompts: sum.prompts,
    tokens: bytesToTokens(sum.promptInBytes) + bytesToTokens(sum.promptOutBytes),
  };
}

export function messageCounts(bot, earlier = {}) {
  const promptInBytes = (bot?.promptInBytes || 0) - (earlier.promptInBytes || 0);
  const promptOutBytes = (bot?.promptOutBytes || 0) - (earlier.promptOutBytes || 0);
  return {
    prompts: (bot?.prompts || 0) - (earlier.prompts || 0),
    promptInBytes,
    promptOutBytes,
    tokens: bytesToTokens(promptInBytes) + bytesToTokens(promptOutBytes),
  };
}

// Dashboard headline for the counts this browser actually recorded.
export function dashboardTotals(byBot) {
  let prompts = 0;
  let promptInBytes = 0;
  let promptOutBytes = 0;
  for (const promptsForBot of Object.values(byBot)) {
    for (const counts of Object.values(promptsForBot)) {
      prompts += counts.prompts;
      promptInBytes += counts.promptInBytes;
      promptOutBytes += counts.promptOutBytes;
    }
  }
  return {
    prompts,
    tokens: bytesToTokens(promptInBytes) + bytesToTokens(promptOutBytes),
  };
}

///// setting up a local server to simulate a chatbot page with given prompt
function chatPage(bot, prompt) {
  return `<!doctype html>
<meta charset="utf-8">
<title>chat fixture</title>
<button id="go" type="button">Send</button>
<script>
document.getElementById("go").addEventListener("click", async () => {
  const response = await fetch(${JSON.stringify(bot.path + "?prompt=" + prompt.id)}, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: ${JSON.stringify(requestBody(bot.name, prompt.text))}
  });
  await response.text();
  document.body.dataset.done = "1";
});
</script>`;
}

function promptFromUrl(url) {
  const id = new URL(url || "/", "https://localhost").searchParams.get("prompt") || "short";
  return PROMPTS.find((prompt) => prompt.id === id) || PROMPTS[0];
}

const OTHER_PAGE = `<!doctype html>
<meta charset="utf-8">
<title>other fixture</title>
<button id="go" type="button">Send</button>
<script>
document.getElementById("go").addEventListener("click", async () => {
  await fetch("/blob", { method: "POST", body: ${JSON.stringify("x".repeat(1000))} });
  document.body.dataset.done = "1";
});
</script>`;

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

export async function startFixture() {
  const certDir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-tracker-cert-"));
  const keyPath = path.join(certDir, "key.pem");
  const certPath = path.join(certDir, "cert.pem");
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048",
    "-keyout", keyPath, "-out", certPath,
    "-days", "2", "-nodes",
    "-subj", "/CN=chatgpt.com",
    "-addext", "subjectAltName=DNS:chatgpt.com,DNS:claude.ai,DNS:gemini.google.com,DNS:localhost",
  ], { stdio: "ignore" });
  const tls = {
    key: fs.readFileSync(keyPath),
    cert: fs.readFileSync(certPath),
  };
  const sharedPosts = [];

  // sends the simulated chatbot reply when prompt is POSTed (send button is clicked)
  // wrapped in stream format for the specific chatbot
  const chatServer = https.createServer(tls, (req, res) => {
    const host = String(req.headers.host || "").split(":")[0];
    const bot = BOTS.find((item) => item.host === host);
    if (bot && req.method === "POST" && (req.url || "").startsWith(bot.path)) {
      req.on("data", () => {});
      req.on("end", () => {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-store, no-transform",
        });
        res.end(streamFor(bot.name, promptFromUrl(req.url).reply));
      });
      return;
    }
    if (bot && (req.url === "/" || (req.url || "").startsWith("/?"))) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(chatPage(bot, promptFromUrl(req.url)));
      return;
    }
    res.writeHead(404, { "Cache-Control": "no-store" });
    res.end();
  });
  const chatPort = await listen(chatServer);

  const otherServer = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/blob") {
      req.on("data", () => {});
      req.on("end", () => {
        const body = "y".repeat(2000);
        res.writeHead(200, {
          "Content-Type": "text/plain",
          "Content-Length": String(Buffer.byteLength(body)),
          "Cache-Control": "no-store",
        });
        res.end(body);
      });
      return;
    }
    if (req.url === "/" || (req.url || "").startsWith("/?")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(OTHER_PAGE);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const otherPort = await listen(otherServer);

  const firebaseServer = https.createServer(tls, (req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      if (req.method === "POST" && (req.url || "").includes("/submissions.json")) {
        sharedPosts.push(Buffer.concat(chunks).toString("utf8"));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ name: "-testRecord" }));
        return;
      }
      res.writeHead(404);
      res.end("{}");
    });
  });
  const firebasePort = await listen(firebaseServer);

  const proxy = http.createServer((req, res) => {
    res.writeHead(500);
    res.end("This test proxy only tunnels HTTPS.");
  });
  proxy.on("connect", (req, socket, head) => {
    const [host, portText] = String(req.url || "").split(":");
    const firebase = host.endsWith(".firebaseio.com") || host.endsWith(".firebasedatabase.app");
    const chat = BOTS.some((bot) => bot.host === host);
    const targetHost = firebase || chat ? "127.0.0.1" : host;
    const targetPort = firebase ? firebasePort : Number(portText || 443);
    const upstream = net.connect(targetPort, targetHost, () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head?.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    const close = () => {
      socket.destroy();
      upstream.destroy();
    };
    upstream.on("error", close);
    socket.on("error", close);
  });
  const proxyPort = await listen(proxy);

  return {
    chatPort,
    otherPort,
    proxyPort,
    sharedPosts,
    async close() {
      chatServer.close();
      otherServer.close();
      firebaseServer.close();
      proxy.close();
      fs.rmSync(certDir, { recursive: true, force: true });
    },
  };
}
