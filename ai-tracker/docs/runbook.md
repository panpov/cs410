# Runbook

## A chatbot stopped counting

1. Reload the extension, then reload the chatbot tab.
2. In that tab's page console (not the service worker):

```js
window.__aiTrafficDebug = true
```

Optional. `probe` is an index, and the word itself is never logged:

```js
window.__aiTrafficProbe = ["a short unique word from the answer on screen"]
```

3. Send one prompt. In the console, filter `ai-traffic-debug`.
4. Compare the logged shape with [wire-formats.md](wire-formats.md).
   - `recognized=no` on the send means the prompt parser missed the body.
   - A reply log with no answer length means the reply parser missed the stream.
5. Add a fixture in `tests/wire/` or `tests/unit/reply-text.test.js` that uses
   placeholder text of a known length. Assert the byte count, not the sentence.
6. Change the parser only enough to make that fixture pass. Leave the other
   provider's tests untouched.

A reload clears both debug flags.

## unrecognizedReplies and unparsedPrompts

Both live on each chatbot inside `stats` and in the daily and hourly buckets.
They are not in the share JSON and they are not shown in the popup or dashboard.
Read them from the background: send `{ type: "get" }` from the extension page,
or inspect `browser.storage.local` key `stats`.

- `unparsedPrompts` goes up when a Claude request looks like a prompt, the body
  is non-empty, and neither the completion parser nor PerformAction field 2.3
  accepts it. Housekeeping (parsed PerformAction with no field 2.3) does not
  count.
- `unrecognizedReplies` goes up when a Claude or Gemini turn was waiting for a
  reply and the body was at least 80 bytes but matched no known reply shape.
  A later successful parse of that turn subtracts one. For Claude RPC the
  missed turn is recorded when the next prompt starts, not when the stream
  socket closes.

A rising `unparsedPrompts` means the send format changed. A rising
`unrecognizedReplies` means the reply format changed. Either one is a reason
to capture a new fixture. Do not put these counters in the share payload.

## Counts survived Remove on Firefox

A temporary add-on with the fixed id `ai-traffic-tracker@campus.edu` keeps
`storage.local` after Remove. The background clears storage only on
`runtime.onInstalled` reason `install`. Reload is reason `update` and must
keep the counts. If a brand-new load still shows old totals, the install event
did not win the race against the storage read. `createInstallGate` is what
decides that.

## Chrome and Firefox disagree

Run `npm run test:e2e`. The fixture server sends the same scripted turns to
each browser. `tests/e2e/count-ledger.js` fails if the totals differ. The
dashboard test currently looks for `#prompts` and `#tokTotal`. The campus
dashboard has `#promptTotal` and does not have those two ids, so that part of
the browser test fails until the test is updated. That is a test mismatch, not
a counting change.
