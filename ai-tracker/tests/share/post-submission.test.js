import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SHARE_MIN_INTERVAL_MS,
  functionUrl,
  postSubmission,
  sendButtonState,
  shareStatusMessage,
  shareStoragePatch,
  submissionBody,
} from "../../utils/share.js";
import { emptyStats } from "../../utils/stats-lib.js";

const UUID = "11111111-1111-4111-8111-111111111111";

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(status, body) {
  const calls = [];
  vi.stubGlobal("fetch", async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  });
  return calls;
}

describe("function URL", () => {
  it("accepts only https Cloud Functions or Cloud Run hosts", () => {
    expect(functionUrl()).toMatch(/^https:\/\/.+\.(cloudfunctions\.net|run\.app)\//);
    expect(functionUrl().startsWith("https://")).toBe(true);
  });
});

describe("off-network share", () => {
  it("returns a typed result on HTTP 403 not_on_network", async () => {
    const calls = stubFetch(403, { error: "not_on_network" });
    const body = submissionBody(emptyStats(), UUID, { reason: "manual", version: "1.3.0" });
    const result = await postSubmission(body);
    expect(result).toEqual({ ok: false, reason: "not_on_network" });
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].url).toBe(functionUrl());
    expect(JSON.parse(calls[0].init.body).installId).toBe(UUID);
  });

  it("does not enable sharing or move lastShareAt after a failed first manual share", () => {
    const now = 1_700_000_000_000;
    const patch = shareStoragePatch({ ok: false, reason: "not_on_network" }, now, UUID);
    expect(patch).toBeNull();
    const stored = { installId: undefined, autoShare: false, lastShareAt: null };
    const next = patch ? { ...stored, ...patch } : stored;
    expect(next.autoShare).toBe(false);
    expect(next.lastShareAt).toBeNull();
    expect(next.installId).toBeUndefined();
  });

  it("leaves an existing daily share enabled without refreshing lastShareAt", () => {
    const previous = { installId: UUID, autoShare: true, lastShareAt: 1_600_000_000_000 };
    const patch = shareStoragePatch({ ok: false, reason: "not_on_network" }, 1_700_000_000_000, UUID);
    expect(patch).toBeNull();
    const next = patch ? { ...previous, ...patch } : previous;
    expect(next.autoShare).toBe(true);
    expect(next.lastShareAt).toBe(previous.lastShareAt);
    expect(next.installId).toBe(UUID);
  });

  it("still records a successful send", () => {
    const now = 1_700_000_111_000;
    const patch = shareStoragePatch({ ok: true }, now, UUID);
    expect(patch).toEqual({ installId: UUID, autoShare: true, lastShareAt: now });
  });

  it("still throws on other HTTP failures", async () => {
    stubFetch(400, { error: "bad_payload" });
    await expect(postSubmission(submissionBody(emptyStats(), UUID))).rejects.toThrow("bad_payload");
  });
});

describe("share cooldown responses", () => {
  it("maps HTTP 429 to rate_limited with retryAfterSec", async () => {
    stubFetch(429, { error: "rate_limited", retryAfterSec: 240 });
    const result = await postSubmission(submissionBody(emptyStats(), UUID));
    expect(result).toEqual({ ok: false, reason: "rate_limited", retryAfterSec: 240 });
  });

  it("maps HTTP 422 to empty_snapshot", async () => {
    stubFetch(422, { error: "empty_snapshot" });
    const result = await postSubmission(submissionBody(emptyStats(), UUID));
    expect(result).toEqual({ ok: false, reason: "empty_snapshot" });
  });

  it("does not move lastShareAt or autoShare after a rate limit", () => {
    const previous = { installId: UUID, autoShare: true, lastShareAt: 1_600_000_000_000 };
    const patch = shareStoragePatch(
      { ok: false, reason: "rate_limited", retryAfterSec: 240 },
      1_700_000_000_000,
      UUID,
    );
    expect(patch).toBeNull();
    const next = patch ? { ...previous, ...patch } : previous;
    expect(next.autoShare).toBe(true);
    expect(next.lastShareAt).toBe(previous.lastShareAt);
    expect(next.installId).toBe(UUID);
  });

  it("does not turn sharing on after an empty snapshot", () => {
    const stored = { installId: undefined, autoShare: false, lastShareAt: null };
    const patch = shareStoragePatch({ ok: false, reason: "empty_snapshot" }, 1_700_000_000_000, UUID);
    expect(patch).toBeNull();
    const next = patch ? { ...stored, ...patch } : stored;
    expect(next.autoShare).toBe(false);
    expect(next.lastShareAt).toBeNull();
    expect(next.installId).toBeUndefined();
  });

  it("disables the send button inside the cooldown and enables it on the boundary", () => {
    const last = 1_700_000_000_000;
    const inside = sendButtonState(last, last + SHARE_MIN_INTERVAL_MS - 1, undefined, undefined, SHARE_MIN_INTERVAL_MS);
    const boundary = sendButtonState(last, last + SHARE_MIN_INTERVAL_MS, undefined, undefined, SHARE_MIN_INTERVAL_MS);
    expect(inside.disabled).toBe(true);
    expect(boundary.disabled).toBe(false);
    expect(boundary.remainingMs).toBe(0);
    expect(sendButtonState(null, last).disabled).toBe(false);

    const answeredAt = last + SHARE_MIN_INTERVAL_MS;
    const server = sendButtonState(last, answeredAt, 90, answeredAt, SHARE_MIN_INTERVAL_MS);
    expect(server.disabled).toBe(true);
    expect(server.remainingMs).toBe(90_000);
    const serverDone = sendButtonState(last, answeredAt + 90_000, 90, answeredAt, SHARE_MIN_INTERVAL_MS);
    expect(serverDone.disabled).toBe(false);
    expect(shareStatusMessage("rate_limited", 4 * 60_000 + 59_000)).toBe(
      "You shared recently. You can send again in 4:59.",
    );
    expect(shareStatusMessage("empty_snapshot")).toBe("There is no usage to share yet.");
  });
});
