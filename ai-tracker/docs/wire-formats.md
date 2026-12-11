# Wire formats

These parsers were matched to captured traffic. They are likely to break when
a chatbot changes its format. Do not "clean up" a branch because it looks
unused: several exist so an older format, or an A/B test, still counts.

Dates below are when this repository's tests and notes were last aligned with
captures (December 2026). They are not a guarantee that today's production
traffic still matches.

## ChatGPT

Checked against captured conversation streams.

- A prompt is a POST to `/backend-api/conversation`, `/backend-alt/conversation`,
  or `/backend-anon/conversation`, including the `/f/conversation` form.
  `/prepare`, `/init`, and `/chat-requirements` are not sends.
- The user text is `messages[].content.parts[]`. The byte count is the text,
  not the JSON wrapper.
- Replies arrive as SSE. `o: "append"` and inherited `v` strings are deltas.
  A later snapshot of `message.content.parts` replaces the growing reply.
  `data: [DONE]` ends the stream.
- Some replies move to a websocket. The text is in `encoded_item` inside the
  envelope. `takeStreamText` unwraps that before the SSE parser runs.
- A later fetch of the conversation uses `current_node`. Only that assistant
  message counts. Older mapping nodes are history.

Not verified: every websocket frame type, and any format that is not JSON SSE
or that `encoded_item` envelope.

## Claude `/completion`

The original claude.ai path. Keep it. Accounts that still use it must keep
counting.

- POST URLs ending in `/completion` or `/retry_completion`, plus
  `append_message` and `/v1/messages`.
- The body is often gzip. `textFromWire` inflates it. The prompt is the
  `prompt` string, or the latest user turn in `messages`, `input`, or `text`.
  A previous assistant turn in the same body is not the prompt.
- The reply is SSE `content_block_delta` / `text_delta`, or a finished message
  whose `content[]` has `type: "text"`. A `thinking` block is not counted.

Not verified: every gzip framing variation, and socket paths other than the
`/ws` rule in `countsAsPrompt`.

## Claude `/claudeai-rpc`

Checked against captured PerformAction and StreamTimeline traffic in December
2026. `ASSISTANT_ID_FROM_REQUEST` stays false.

- Prompt URL ends in `ConversationService/PerformAction` (the path uses a dot
  before `ConversationService`, not a slash). Body is raw protobuf, not text.
  User text is field 2.3. No 2.3 means housekeeping and is not a prompt and not
  an unparsed prompt. The byte length is the field length. The body is never
  decoded as text, because that would change the length.
- Duplicate sends within 1.5 seconds use a hash of the raw bytes.
- Replies are POST `StreamTimeline`, `text/event-stream`. Each `data:` line is
  the base64 of one Connect envelope. Flag 0 is raw protobuf. Flag 1 is gzip.
  Flag 2 is a cadence reconnect, not the end of the turn, and does not mark
  the reply unrecognized.
- Only these message paths are walked: `1`, `1.1`, `1.1.2`, `1.1.3`, `1.1.4`,
  `1.1.5`, `1.2`, `1.10`, `1.14`. Strings are raw bytes.
- Assistant text is role 2. Human is role 1 and is not counted. Unknown role
  is not counted. Role can arrive after the text; the block is counted once
  the role resolves to 2.
- Block bytes on `1.1.5.9` are a snapshot (keep the max). `1.2.2` is a delta
  (add the length). A snapshot shorter than the current total is ignored. A
  lower `1.1.5.24` counter is ignored. The same block id twice stays at that
  length.
- On a new prompt, message ids already seen are a baseline and are not counted
  as this turn. The same cursor a second time is treated as a reconnect and
  does not add text again.
- The session reports a cumulative byte total. The page meter stores the delta.
  A turn with no reply is marked unrecognized only when the next PerformAction
  starts, and only if the observed body is at least 80 bytes.

Not verified on a live account in this repository: whether fields 2.1 and 2.2
are the human and assistant ids, which extra field is a thinking or tool block,
whether a snapshot after the prompt can contain a new assistant message that
should count, and whether the page uses fetch or XHR for a given account.

## Gemini

The answer leaf was checked against captured frames.

- Prompts are `StreamGenerate`, `GenerateContent`, or `processSession`. Other
  Bard RPCs are not turns. The body must actually contain the user text.
- The typed prompt appears in the `f.req` form, in a batched RPC, or in
  WebChannel field 2.9.1. A longer nearby string can be a thought or a
  citation and is not the prompt.
- The answer is protobuf path `4.4.5.2.1` under group `2.7.1.4.4`
  (full path `2.7.1.4.4.5.2.1`). The mirror `4.4.27.1.2.3` is used only when
  the primary path is missing. Growing snapshots count once. A later turn does
  not recount the previous answer.
- Path `2.7.1.4.4.25.5.2.1` is a static list, not the answer.
- `protoLeaves` stops at 400 leaves. Debug mode raises the cap to 2000 and
  logs a warning. The warning does not include the leaf text.

Not verified: frames that never include either answer path, and accounts that
stop using WebChannel.
