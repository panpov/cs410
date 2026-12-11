# Backend

Project: `ai-traffic-app-d5404`.

Two functions:

| Function | Region | Trigger |
| --- | --- | --- |
| `submit` | `us-east1` | HTTPS. The extension URL is `SHARE_FUNCTION_URL` in `utils/share-config.js`. |
| `rebuildCampusAggregate` | `us-central1` | Realtime Database write on `/submissions/{installId}`. The database itself is in `us-central1`. The trigger instance name is `ai-traffic-app-d5404-default-rtdb`, not the `https://` URL. |

`submit` allows at most 5 instances (`maxInstances` in `functions/index.js`).

## What `submit` checks, in order

1. Method must be POST. Otherwise `405` `method_not_allowed`.
2. The last `X-Forwarded-For` hop must be IPv4 inside `ALLOWED_CIDRS`
   (`150.209.0.0/16` in `functions/network.js`). Otherwise `403`
   `not_on_network`. Earlier hops are ignored because the caller can forge them.
3. Body at most `MAX_BODY_BYTES` (128 KiB). Otherwise `400` `bad_payload`.
4. Body must be JSON. Otherwise `400` `bad_payload`.
5. `validateSubmission` checks types, ranges, the install id, and the day and
   hour keys. Otherwise `400` `bad_payload`.
6. A record with zero prompts and zero tokens is `422` `empty_snapshot`.
   Nothing is written.
7. One Realtime Database transaction per install. The first write is stored
   with `receivedAt`. Another write before 5 minutes is `429` `rate_limited`
   with `Retry-After`. The stored row is left as it was.
8. A transaction that throws or does not commit is `500` `write_failed`.
9. Success is `200` `{ "ok": true }`.

The 5 minute gap is `MIN_SUBMIT_INTERVAL_MS` in `functions/cooldown.js`.
The extension's `SHARE_MIN_INTERVAL_MS` in `utils/share.js` must stay equal to
it. The extension also waits a full day (`DAY_MS`) before a daily alarm send.

The client maps `403` `not_on_network`, `429` `rate_limited`, and `422`
`empty_snapshot` to a result that does not move `lastShareAt`. Any other
status, including `409`, throws and also does not move the clock.

## Deploy

From `ai-tracker`, with the Firebase CLI logged in:

```bash
npx firebase deploy --only functions --project ai-traffic-app-d5404
```

Do not deploy `public/database.rules.json` until every installed copy posts to
the function. The rules in the repo allow a client read of
`/public/campusAggregate` and deny every other client read and every client
write. Applying them is a separate command (`firebase deploy --only database`)
and is not part of a functions deploy.

Do not upgrade `firebase-functions` as part of a routine deploy. The CLI warns
that the upgrade has breaking changes.

## IP header

Cloud Run appends the real client address to `X-Forwarded-For`. `clientAddress`
uses only the last entry. To see the address while debugging a campus versus
off-campus report, set `DEBUG_ECHO_IP` in `functions/network.js` to `true`,
deploy, and read `ip` and `forwardedFor` on the JSON error body. Set it back
to `false` and deploy again. The function still does not log the address.

## Changing the campus range

Edit `ALLOWED_CIDRS` in `functions/network.js` and deploy functions. The
extension does not carry the range. Tests in `tests/functions/submit.test.js`
lock the current range; update those expectations in the same change.

## Cost

- `submit` is capped at 5 instances.
- The aggregate function runs once per saved submission, in `us-central1`.
- The container cleanup policy in `us-central1` was set to delete images older
  than 1 day during the first successful aggregate deploy. If that policy is
  missing, Cloud Build keeps images and bills for them. Set it in Artifact
  Registry for each region that has a function.
- Set a budget alert on the Google Cloud billing account for this project.
  This repository does not create that alert.
