import { describe, expect, it, vi } from "vitest";
import { MIN_SUBMIT_INTERVAL_MS } from "../../functions/cooldown.js";
import { DEBUG_ECHO_IP, addressAllowed, cidrContains, clientAddress } from "../../functions/network.js";
import { handleSubmit } from "../../functions/submit.js";
import { MAX_BODY_BYTES, MAX_DAYS, MAX_HOURS, MAX_TOKEN_COUNT, validateSubmission } from "../../functions/validate.js";

const INSTALL_ID = "11111111-1111-4111-8111-111111111111";
const CAMPUS = "150.209.8.8";

function bot() {
  return {
    totalTokens: 4,
    tokensIn: 1,
    tokensOut: 3,
    prompts: 1,
    environment: { wh: 0.1, waterMl: 0.2, co2g: 0.3 },
  };
}

function period(extra = {}) {
  return {
    ai: { chatgpt: bot(), gemini: bot(), claude: bot() },
    totalTokens: 4,
    tokensIn: 1,
    tokensOut: 3,
    prompts: 1,
    environment: { wh: 0.1, waterMl: 0.2, co2g: 0.3 },
    ...extra,
  };
}

function payload(extra = {}) {
  return {
    sentAt: 1_700_000_000_000,
    version: "1.3.0",
    installId: INSTALL_ID,
    reason: "manual",
    since: 1_699_000_000_000,
    ai: { chatgpt: bot(), gemini: bot(), claude: bot() },
    totalTokens: 4,
    tokensIn: 1,
    tokensOut: 3,
    prompts: 1,
    environment: { wh: 0.1, waterMl: 0.2, co2g: 0.3 },
    days: { "2026-12-01": period() },
    hours: { "2026-12-01T18": period() },
    ...extra,
  };
}

function response() {
  return {
    statusCode: 0,
    body: null,
    headers: {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    set(name, value) {
      this.headers[name.toLowerCase()] = String(value);
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

// Mirrors the Realtime Database transaction: the update runs with null first,
// then again with the stored record when one exists. Calls are serialized.
function createTransact(store) {
  let tail = Promise.resolve();
  return (installId, update) => {
    const run = () => {
      const speculative = update(null);
      const current = store.has(installId) ? store.get(installId) : null;
      const next = current === null ? speculative : update(current);
      if (next === undefined) return { committed: false, snapshot: null };
      store.set(installId, next);
      return { committed: true, snapshot: { val: () => next } };
    };
    const done = tail.then(run, run);
    tail = done.then(() => {}, () => {});
    return done;
  };
}

function request(body, header, extra = {}) {
  const raw = extra.rawBody != null ? extra.rawBody : JSON.stringify(body);
  return {
    method: extra.method || "POST",
    headers: {
      "content-length": String(Buffer.byteLength(raw)),
      "x-forwarded-for": header,
      ...(extra.headers || {}),
    },
    rawBody: raw,
    body,
  };
}

async function call(body, header, extra = {}) {
  const store = extra.store || new Map();
  const transact = extra.transact || createTransact(store);
  const writes = [];
  const res = response();
  const logs = [];
  const methods = ["log", "info", "warn", "error", "debug"];
  const spies = methods.map((name) => vi.spyOn(console, name).mockImplementation((...args) => {
    logs.push(args.map(String).join(" "));
  }));
  try {
    await handleSubmit(request(body, header, extra), res, {
      debugEcho: extra.debugEcho,
      now: extra.now,
      transact: async (installId, update) => {
        const result = await transact(installId, update);
        if (result.committed) writes.push({ installId, record: store.get(installId) });
        return result;
      },
    });
  } finally {
    spies.forEach((spy) => spy.mockRestore());
  }
  return { res, writes, logs, store };
}

describe("campus address gate", () => {
  it("matches only the configured IPv4 range", () => {
    expect(cidrContains("150.209.0.0", "150.209.0.0/16")).toBe(true);
    expect(cidrContains("150.209.255.255", "150.209.0.0/16")).toBe(true);
    expect(cidrContains(CAMPUS, "150.209.0.0/16")).toBe(true);
    expect(cidrContains("150.208.255.255", "150.209.0.0/16")).toBe(false);
    expect(cidrContains("150.210.0.1", "150.209.0.0/16")).toBe(false);
    expect(addressAllowed(CAMPUS)).toBe(true);
    expect(addressAllowed("8.8.8.8")).toBe(false);
    expect(DEBUG_ECHO_IP).toBe(false);
  });

  it("rejects IPv6 and malformed addresses", async () => {
    for (const header of ["2001:db8::1", "150.209.1", "150.209.1.1.1", "150.209.01.1", "not-an-ip", ""]) {
      const { res, writes } = await call(payload(), header);
      expect(res.statusCode).toBe(403);
      expect(res.body).toEqual({ error: "not_on_network" });
      expect(writes).toEqual([]);
    }
    expect(clientAddress(undefined)).toBe(null);
    const missing = await call(payload(), undefined);
    expect(missing.res.statusCode).toBe(403);
    expect(missing.res.body).toEqual({ error: "not_on_network" });
  });

  it("uses only the last X-Forwarded-For entry", async () => {
    const spoofed = await call(payload(), "150.209.1.1, 8.8.8.8");
    expect(spoofed.res.statusCode).toBe(403);
    expect(spoofed.writes).toEqual([]);

    const campusLast = await call(payload(), "8.8.8.8, 1.2.3.4, " + CAMPUS);
    expect(campusLast.res.statusCode).toBe(200);
    expect(campusLast.writes).toHaveLength(1);

    const echoed = await call(payload(), "10.0.0.1, 8.8.8.8", { debugEcho: true });
    expect(echoed.res.statusCode).toBe(403);
    expect(echoed.res.body).toEqual({
      error: "not_on_network",
      ip: "8.8.8.8",
      forwardedFor: "10.0.0.1, 8.8.8.8",
    });
    expect(echoed.logs.join("\n")).not.toContain("8.8.8.8");
    expect(echoed.logs.join("\n")).not.toContain("10.0.0.1");
  });
});

describe("submission validation", () => {
  it("writes a new object built from a valid payload", async () => {
    const body = payload();
    const { res, writes, logs } = await call(body, CAMPUS);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(writes).toHaveLength(1);
    expect(writes[0].installId).toBe(INSTALL_ID);
    expect(writes[0].record).not.toBe(body);
    const { receivedAt, ...stored } = writes[0].record;
    expect(stored).toEqual(validateSubmission(body));
    expect(receivedAt).toEqual(expect.any(Number));
    expect(logs.join("\n")).not.toContain(INSTALL_ID);
  });

  it("rejects an unknown key", async () => {
    const { res, writes } = await call(payload({ nonAi: { bytes: 1 } }), CAMPUS);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: "bad_payload" });
    expect(writes).toEqual([]);
  });

  it("rejects a wrong type", async () => {
    const { res, writes } = await call(payload({ prompts: "1" }), CAMPUS);
    expect(res.statusCode).toBe(400);
    expect(writes).toEqual([]);
  });

  it("rejects a negative number", async () => {
    const { res, writes } = await call(payload({ tokensIn: -1 }), CAMPUS);
    expect(res.statusCode).toBe(400);
    expect(writes).toEqual([]);
  });

  it("rejects a number over the maximum", async () => {
    const { res, writes } = await call(payload({ totalTokens: MAX_TOKEN_COUNT + 1 }), CAMPUS);
    expect(res.statusCode).toBe(400);
    expect(writes).toEqual([]);
  });

  it("rejects too many days or hours", async () => {
    const days = {};
    for (let i = 1; i <= MAX_DAYS + 1; i += 1) days["2026-01-" + String(i).padStart(2, "0")] = period();
    const hours = {};
    for (let i = 0; i < MAX_HOURS + 1; i += 1) {
      const day = String((i % 28) + 1).padStart(2, "0");
      const hour = String(Math.floor(i / 28)).padStart(2, "0");
      hours["2026-01-" + day + "T" + hour] = period();
    }
    const tooManyDays = await call(payload({ days }), CAMPUS);
    const tooManyHours = await call(payload({ hours }), CAMPUS);
    expect(tooManyDays.res.statusCode).toBe(400);
    expect(tooManyHours.res.statusCode).toBe(400);
    expect(tooManyDays.writes).toEqual([]);
    expect(tooManyHours.writes).toEqual([]);
  });

  it("rejects a bad series key", async () => {
    const { res, writes } = await call(payload({ days: { "2026/12/01": period() } }), CAMPUS);
    expect(res.statusCode).toBe(400);
    expect(writes).toEqual([]);
  });

  it("rejects a bad install id", async () => {
    const { res, writes } = await call(payload({ installId: "install-1" }), CAMPUS);
    expect(res.statusCode).toBe(400);
    expect(writes).toEqual([]);
  });

  it("rejects an oversized body", async () => {
    const rawBody = "x".repeat(MAX_BODY_BYTES + 1);
    const { res, writes } = await call(payload(), CAMPUS, {
      rawBody,
      headers: { "content-length": String(rawBody.length) },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: "bad_payload" });
    expect(writes).toEqual([]);
  });
});

describe("submit cooldown", () => {
  it("accepts a first submission and rejects the next until the interval elapses", async () => {
    const store = new Map();
    const transact = createTransact(store);
    const start = 1_700_000_000_000;
    const first = await call(payload(), CAMPUS, { store, transact, now: () => start });
    expect(first.res.statusCode).toBe(200);
    expect(first.res.body).toEqual({ ok: true });
    expect(store.get(INSTALL_ID).receivedAt).toBe(start);

    const inside = await call(payload(), CAMPUS, { store, transact, now: () => start + 60_000 });
    expect(inside.res.statusCode).toBe(429);
    expect(inside.res.body).toEqual({ error: "rate_limited", retryAfterSec: 240 });
    expect(inside.res.headers["retry-after"]).toBe("240");
    expect(inside.writes).toEqual([]);
    expect(store.get(INSTALL_ID).receivedAt).toBe(start);
    expect(inside.logs.join("\n")).not.toContain(INSTALL_ID);
    expect(inside.logs.join("\n")).not.toContain(CAMPUS);

    const oneMs = await call(payload(), CAMPUS, {
      store,
      transact,
      now: () => start + MIN_SUBMIT_INTERVAL_MS - 1,
    });
    expect(oneMs.res.statusCode).toBe(429);
    expect(oneMs.res.body.retryAfterSec).toBe(1);
    expect(oneMs.res.headers["retry-after"]).toBe("1");

    const after = await call(payload(), CAMPUS, {
      store,
      transact,
      now: () => start + MIN_SUBMIT_INTERVAL_MS,
    });
    expect(after.res.statusCode).toBe(200);
    expect(store.get(INSTALL_ID).receivedAt).toBe(start + MIN_SUBMIT_INTERVAL_MS);
  });

  it("accepts only one of two simultaneous submissions", async () => {
    const store = new Map();
    const transact = createTransact(store);
    const now = 1_700_000_000_000;
    const [left, right] = await Promise.all([
      call(payload(), CAMPUS, { store, transact, now: () => now }),
      call(payload(), CAMPUS, { store, transact, now: () => now }),
    ]);
    const codes = [left.res.statusCode, right.res.statusCode].sort();
    expect(codes).toEqual([200, 429]);
    expect(store.size).toBe(1);
    const limited = left.res.statusCode === 429 ? left : right;
    expect(limited.res.body).toEqual({ error: "rate_limited", retryAfterSec: 300 });
    expect(limited.res.headers["retry-after"]).toBe("300");
    expect(limited.writes).toEqual([]);
  });

  it("rejects an empty snapshot before writing", async () => {
    const { res, writes } = await call(payload({ prompts: 0, tokensIn: 0, tokensOut: 0 }), CAMPUS);
    expect(res.statusCode).toBe(422);
    expect(res.body).toEqual({ error: "empty_snapshot" });
    expect(writes).toEqual([]);
  });

  it("rejects a non-POST before reading the body", async () => {
    const { res, writes } = await call(payload(), CAMPUS, { method: "GET" });
    expect(res.statusCode).toBe(405);
    expect(res.body).toEqual({ error: "method_not_allowed" });
    expect(writes).toEqual([]);
  });

  it("rejects a body that is not JSON", async () => {
    const { res, writes } = await call(payload(), CAMPUS, { rawBody: "{" });
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: "bad_payload" });
    expect(writes).toEqual([]);
  });

  it("returns 500 when the transaction does not commit", async () => {
    const thrown = await call(payload(), CAMPUS, {
      transact: async () => {
        throw new Error("write_failed");
      },
    });
    expect(thrown.res.statusCode).toBe(500);
    expect(thrown.res.body).toEqual({ error: "write_failed" });
    expect(thrown.writes).toEqual([]);

    const aborted = await call(payload(), CAMPUS, {
      transact: async () => ({ committed: false }),
    });
    expect(aborted.res.statusCode).toBe(500);
    expect(aborted.res.body).toEqual({ error: "write_failed" });
    expect(aborted.writes).toEqual([]);
  });
});
