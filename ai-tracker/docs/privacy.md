# Privacy

Message text is processed in memory and then dropped. The extension stores and
can send totals. It does not store, log, or transmit the text of a prompt or a
reply.

## On the page

`page-meter.content.js` runs in the page and can see request and response
bodies. It measures UTF-8 length and prompt counts. The object it posts to the
bridge has byte counts and two local canary flags (`unrecognizedReply`,
`unparsedPrompt`). It does not include the text, the URL, or any id.

Debug mode is off unless someone sets `window.__aiTrafficDebug` in that tab.
Debug lines include lengths, field paths, and booleans. They do not include
message text, probe strings, query strings, or ids. A reload clears the flag.

## On the device

`browser.storage.local` holds:

- `stats`: per-chatbot token totals, prompt counts, and the two canary counters,
  plus daily and hourly buckets
- `installId`: a random id created at the first successful share
- `autoShare` and `lastShareAt`

## What a share sends

`submissionBody` sends tokens (characters divided by 4), prompt counts, impact
estimates, the install id, a reason (`manual` or `daily`), and the extension
version. It does not send other stats, canary counters, URLs, or message text.

The Cloud Function writes that record under `submissions/<installId>`. It uses
the client IP only to decide whether the request is on the campus network. The
IP is not written to the database and is not logged. `DEBUG_ECHO_IP` is false,
so the IP is not returned in the response either.

`rebuildCampusAggregate` sums those records into `/public/campusAggregate`.
That object is counts and impact only. The database rules allow a read of that
one path and deny every other client read and every client write.
