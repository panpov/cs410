# Known issues and open questions

The extension and the `submit` function are in production. Counting behavior
is pinned by `tests/unit`, `tests/wire`, `tests/share`, and `tests/functions`.
Read [wire-formats.md](wire-formats.md) before editing a parser.

## Known limitations

- Tokens are `round(characters / 4)` for every chatbot. That is a character rule of
  thumb, not a tokenizer.
- `unrecognizedReplies` and `unparsedPrompts` are stored locally and omitted
  from the share JSON. The popup and dashboard do not show them.
- Claude RPC marks a missed reply when the next prompt starts, not when the
  stream closes. A cadence frame (Connect flag 2) is not the end of the turn.
- Firefox Remove does not delete storage for this add-on id. A new install
  clears it. Reload keeps it.
- The campus dashboard no longer has `#prompts` or `#tokTotal`. The browser
  tests still look for those ids, so `npm run test:e2e` fails there.
- `matchesInference` and `INFERENCE_HINTS` have no callers. `looksLikePrompt`
  is the live URL check. The unused list was left in place on purpose.

## Open questions

These need another capture from a real session. Do not guess them from the code.

- Claude PerformAction fields 2.1 and 2.2 may be the human and assistant ids.
  `ASSISTANT_ID_FROM_REQUEST` stays false until that is confirmed.
- Which StreamTimeline field is a thinking block or a tool block. Role 2 text
  is all counted today.
- Whether a snapshot that arrives after the prompt can contain a new assistant
  message that should count.
- Whether a StreamTimeline cursor is reused for anything other than a reconnect.
- Which role values exist besides 1 (human) and 2 (assistant).
- Whether a given claude.ai account uses fetch, XHR, or both for PerformAction
  and StreamTimeline. Both are instrumented.
- Whether Gemini still sends the answer on `2.7.1.4.4.5.2.1` for every account.

## Assumptions

- The Cloud Run proxy appends the real client to `X-Forwarded-For`, so the
  last hop is the one to trust.
- A share more often than every 5 minutes is a mistake or a retry, not a
  second observation. The server clock wins.
- Impact figures are per prompt, from the published estimates in
  `IMPACT_SCENARIOS`. They are not measured from the token counts.
- The aggregate function must be deployed in `us-central1` because that is
  where the Realtime Database instance lives.
