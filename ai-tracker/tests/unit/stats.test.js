//// testing that the stats in stats-lib.js are being calculated correctly

import assert from "node:assert/strict";
import test from "node:test";
import {
  emptyStats,
  record,
  recordReceived,
  recordPromptIO,
  addByteTotals,
  looksLikePrompt,
  countsAsPrompt,
  periodMetric,
  bytesToTokens,
  sumAi,
} from "../../utils/stats-lib.js";

test("sent and received bytes stay on separate counters", () => {
  const stats = emptyStats();
  record(stats, "chatgpt", 100, true);
  recordReceived(stats, "chatgpt", 250);
  addByteTotals(stats, "chatgpt", 0, 40);
  const bot = stats.ai.chatgpt;
  assert.equal(bot.bytes, 100);
  assert.equal(bot.bytesIn, 290);
  assert.equal(bot.requests, 1);
  assert.equal(bot.prompts, 1);
  assert.equal(sumAi(stats.ai).bytesIn, 290);
});

test("streamed body bytes do not invent an extra request", () => {
  const stats = emptyStats();
  const before = stats.ai.claude.requests;
  addByteTotals(stats, "claude", 12, 80);
  assert.equal(stats.ai.claude.requests, before);
  assert.equal(stats.ai.claude.bytes, 12);
  assert.equal(stats.ai.claude.bytesIn, 80);
});

test("other websites are the traffic with no chatbot", () => {
  const stats = emptyStats();
  record(stats, null, 30, false);
  recordReceived(stats, null, 70);
  assert.equal(stats.nonAi.bytes, 30);
  assert.equal(stats.nonAi.bytesIn, 70);
  assert.equal(stats.nonAi.requests, 1);
  assert.equal(stats.ai.chatgpt.bytes, 0);
});

test("only completion calls count as prompts", () => {
  assert.equal(looksLikePrompt("chatgpt", "https://chatgpt.com/backend-api/conversation", "POST"), true);
  assert.equal(looksLikePrompt("chatgpt", "https://chatgpt.com/backend-api/f/conversation", "POST"), true);
  assert.equal(looksLikePrompt("chatgpt", "https://chatgpt.com/backend-alt/f/conversation", "POST"), true);
  assert.equal(looksLikePrompt("chatgpt", "https://chatgpt.com/backend-anon/f/conversation", "POST"), true);
  assert.equal(looksLikePrompt("chatgpt", "https://chatgpt.com/backend-api/f/conversation/prepare", "POST"), false);
  assert.equal(looksLikePrompt("chatgpt", "https://chatgpt.com/backend-api/conversation/init", "POST"), false);
  assert.equal(looksLikePrompt("chatgpt", "https://chatgpt.com/backend-api/conversation", "GET"), false);
  assert.equal(looksLikePrompt("gemini", "https://gemini.google.com/path?op=StreamGenerate", "POST"), true);
  assert.equal(looksLikePrompt("gemini", "https://geminiweb-pa.clients6.google.com/v1/processSession?VER=8&SID=1", "POST"), true);
  assert.equal(looksLikePrompt("gemini", "https://gemini.google.com/_/BardChatUi/data/batchexecute?rpcids=MaZiqc", "POST"), false);
  assert.equal(countsAsPrompt("gemini", "https://gemini.google.com/_/BardChatUi/data/batchexecute?rpcids=MaZiqc", "POST", true), false);
  assert.equal(countsAsPrompt("gemini", "https://geminiweb-pa.clients6.google.com/v1/processSession?VER=8", "POST", false), false);
  assert.equal(countsAsPrompt("gemini", "https://geminiweb-pa.clients6.google.com/v1/processSession?VER=8", "POST", true), true);
  assert.equal(looksLikePrompt("claude", "https://claude.ai/new", "POST"), false);
  assert.equal(looksLikePrompt("claude", "https://claude.ai/api/organizations/o/chat_conversations", "POST"), false);
  assert.equal(looksLikePrompt("claude", "https://claude.ai/api/chat_conversations/1/completion", "POST"), true);
  assert.equal(looksLikePrompt("claude", "https://claude.ai/api/organizations/o/chat_conversations/1/retry_completion", "POST"), true);
  assert.equal(looksLikePrompt("claude", "https://claude.ai/api/organizations/o/conversations/abc/messages", "POST"), true);
  assert.equal(looksLikePrompt("claude", "https://claude.ai/api/sessions/abc/send", "POST"), true);
  assert.equal(looksLikePrompt("claude", "https://claude.ai/api/cowork/abc/messages", "POST"), true);
  assert.equal(countsAsPrompt("claude", "wss://claude.ai/api/ws", "POST", true), true);
  assert.equal(countsAsPrompt("claude", "wss://claude.ai/api/ws", "POST", false), false);
  assert.equal(looksLikePrompt(null, "https://chatgpt.com/backend-api/conversation", "POST"), false);
});

test("token estimate is about four bytes of message text", () => {
  const stats = emptyStats();
  recordPromptIO(stats, "chatgpt", 11, 11);
  assert.equal(bytesToTokens(stats.ai.chatgpt.promptInBytes), 3);
  assert.equal(bytesToTokens(stats.ai.chatgpt.promptOutBytes), 3);
});

test("the chart can show water and carbon for a detected prompt", () => {
  const stats = emptyStats();
  record(stats, "gemini", 10, true);
  assert.ok(Math.abs(periodMetric(stats, "gemini", "energy", "typical") - 0.24) < 1e-9);
  assert.ok(Math.abs(periodMetric(stats, "gemini", "water", "typical") - 0.26) < 1e-9);
  assert.ok(Math.abs(periodMetric(stats, "gemini", "co2", "typical") - 0.03) < 1e-9);
});
