// HTTPS handler for one share. Checks run in the order documented in
// docs/backend.md. The IP is used for the allow list and then dropped.
import { commitSubmission, isEmptySnapshot } from "./cooldown.js";
import { ALLOWED_CIDRS, DEBUG_ECHO_IP, addressAllowed, clientAddress } from "./network.js";
import { MAX_BODY_BYTES, validateSubmission } from "./validate.js";

function headerText(value) {
  if (Array.isArray(value)) return value.filter((part) => typeof part === "string").join(",");
  return typeof value === "string" ? value : "";
}

function bodySize(req) {
  let size = 0;
  const declared = Number(req.headers?.["content-length"]);
  if (Number.isFinite(declared) && declared >= 0) size = declared;
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(req.rawBody)) {
    size = Math.max(size, req.rawBody.length);
  } else if (typeof req.rawBody === "string") {
    size = Math.max(size, Buffer.byteLength(req.rawBody));
  }
  return size;
}

function respond(res, status, body, echo) {
  const payload = echo ? { ...body, ip: echo.ip, forwardedFor: echo.forwardedFor } : body;
  res.status(status).json(payload);
}

// deps.transact(installId, update) runs one Realtime Database transaction.
// deps.debugEcho overrides the temporary flag in tests only.
/**
 * @param {object} req HTTP request. `rawBody` wins over `body` when both are set.
 * @param {object} res Express-style response.
 * @param {{transact?: Function, now?: Function, debugEcho?: boolean, cidrs?: string[]}} [deps]
 * @returns {Promise<void>} Writes the status on `res`. No side effect besides the transaction.
 */
export async function handleSubmit(req, res, deps = {}) {
  const debugEcho = deps.debugEcho ?? DEBUG_ECHO_IP;
  const cidrs = deps.cidrs ?? ALLOWED_CIDRS;

  if (req.method !== "POST") {
    respond(res, 405, { error: "method_not_allowed" }, null);
    return;
  }

  const forwardedFor = headerText(req.headers?.["x-forwarded-for"]);
  const ip = clientAddress(forwardedFor);
  const echo = debugEcho ? { ip: ip || "", forwardedFor } : null;

  if (!ip || !addressAllowed(ip, cidrs)) {
    respond(res, 403, { error: "not_on_network" }, echo);
    return;
  }

  if (bodySize(req) > MAX_BODY_BYTES) {
    respond(res, 400, { error: "bad_payload" }, echo);
    return;
  }

  let parsed = req.body;
  if (req.rawBody != null) {
    const text = typeof Buffer !== "undefined" && Buffer.isBuffer(req.rawBody)
      ? req.rawBody.toString("utf8")
      : String(req.rawBody);
    try {
      parsed = JSON.parse(text);
    } catch {
      respond(res, 400, { error: "bad_payload" }, echo);
      return;
    }
  }

  const record = validateSubmission(parsed);
  if (!record) {
    respond(res, 400, { error: "bad_payload" }, echo);
    return;
  }

  if (isEmptySnapshot(record)) {
    respond(res, 422, { error: "empty_snapshot" }, echo);
    return;
  }

  const now = typeof deps.now === "function" ? deps.now() : Date.now();
  try {
    const outcome = await commitSubmission(
      (update) => deps.transact(record.installId, update),
      record,
      now,
    );
    if (outcome && outcome.error === "rate_limited") {
      res.set("Retry-After", String(outcome.retryAfterSec));
      respond(res, 429, { error: "rate_limited", retryAfterSec: outcome.retryAfterSec }, echo);
      return;
    }
  } catch {
    respond(res, 500, { error: "write_failed" }, echo);
    return;
  }
  respond(res, 200, { ok: true }, echo);
}
