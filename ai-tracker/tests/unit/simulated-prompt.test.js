//// testing that the simulated prompt and reply is being measured using the extension's own functions

import assert from "node:assert/strict";
import test from "node:test";
import { BOTS, PROMPTS, expectedMessage, requestBody, streamFor } from "../e2e/fixture.js";
import { extractPromptInput, extractReply, utf8Length } from "../../utils/reply-text.js";
import { bytesToTokens } from "../../utils/stats-lib.js";

test("each simulated exchange is measured by the extension's own counters", () => {
  for (const prompt of PROMPTS) {
    for (const bot of BOTS) {
      const body = requestBody(bot.name, prompt.text);
      const stream = streamFor(bot.name, prompt.reply);
      const input = extractPromptInput(body);
      const reply = extractReply(stream);
      assert.equal(input.recognized, true, bot.name);
      assert.equal(reply.recognized, true, bot.name);
      assert.equal(input.bytes, utf8Length(prompt.text));
      assert.equal(reply.text, prompt.reply);
      const expected = expectedMessage(bot, prompt);
      assert.equal(expected.prompts, 1);
      assert.equal(expected.promptInBytes, input.bytes);
      assert.equal(expected.promptOutBytes, utf8Length(reply.text));
      assert.equal(expected.tokens, bytesToTokens(input.bytes) + bytesToTokens(utf8Length(reply.text)));
    }
  }
});
