// Minimum gap between accepted submissions for one install.
// The extension constant SHARE_MIN_INTERVAL_MS must stay equal to this.
export const MIN_SUBMIT_INTERVAL_MS = 5 * 60 * 1000;

export function isEmptySnapshot(record) {
  return record.prompts === 0 && record.tokensIn === 0 && record.tokensOut === 0;
}

// Seconds still to wait, rounded up. Zero means the interval has elapsed.
export function retryAfterSec(now, receivedAt, interval = MIN_SUBMIT_INTERVAL_MS) {
  const remaining = interval - (now - receivedAt);
  if (remaining <= 0) return 0;
  return Math.ceil(remaining / 1000);
}

// A new object. Only validated fields are copied; receivedAt is the server clock.
export function storedSubmission(record, receivedAt) {
  return {
    sentAt: record.sentAt,
    version: record.version,
    installId: record.installId,
    reason: record.reason,
    since: record.since,
    ai: record.ai,
    totalTokens: record.totalTokens,
    tokensIn: record.tokensIn,
    tokensOut: record.tokensOut,
    prompts: record.prompts,
    environment: record.environment,
    days: record.days,
    hours: record.hours,
    receivedAt,
  };
}

// current is null on the transaction's first, speculative call and when the
// node does not exist yet. Both accept. A later call with the stored record
// applies the cooldown. Returning a value lets the database re-run on real data.
export function nextSubmission(current, record, now, interval = MIN_SUBMIT_INTERVAL_MS) {
  if (current && typeof current === "object" && typeof current.receivedAt === "number") {
    const retry = retryAfterSec(now, current.receivedAt, interval);
    if (retry > 0) return { abort: true, retryAfterSec: retry };
  }
  return { abort: false, value: storedSubmission(record, now) };
}

// transact(update) is one Realtime Database transaction. update returns the
// next value, or undefined to abort. Aborting inside the window rejects the
// write without replacing the stored record.
export async function commitSubmission(transact, record, now) {
  let rejection = null;
  const result = await transact((current) => {
    rejection = null;
    const next = nextSubmission(current, record, now);
    if (next.abort) {
      rejection = { error: "rate_limited", retryAfterSec: next.retryAfterSec };
      return undefined;
    }
    return next.value;
  });
  if (!result || result.committed === false) {
    if (rejection) return rejection;
    throw new Error("write_failed");
  }
  return { ok: true };
}
