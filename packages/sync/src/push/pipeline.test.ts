import { describe, expect, it } from "vitest";
import {
  FakeClock,
  type ConnectivityProvider,
  type PushResult,
  ThrottleError,
  TransientError,
} from "@pms/core";
import { MemoryCircuitBreaker, TokenBucket } from "./limiter.js";
import { MemoryAriStore } from "./memory-store.js";
import { pushProperty, type PushContext } from "./pipeline.js";
import { RetryLater } from "./ports.js";

function harness(provider: Partial<ConnectivityProvider>, opts: { verify?: number } = {}) {
  const clock = new FakeClock("2026-09-01T00:00:00Z");
  const store = new MemoryAriStore();
  // sleeping advances the fake clock so a drained bucket refills instead of spinning
  const limiter = new TokenBucket(clock, {
    baseRatePerSecond: 100,
    burst: 100,
    sleep: async (ms) => {
      clock.advance({ milliseconds: ms });
    },
  });
  const breaker = new MemoryCircuitBreaker(clock, { failureThreshold: 2, cooldownMs: 1000 });
  const ctx: PushContext = {
    orgId: "org",
    propertyId: "prop",
    provider: provider as ConnectivityProvider,
    store,
    limiter,
    breaker,
    clock,
    meta: { dedupeKey: "k", requestId: "r" },
    verifySampleRate: opts.verify ?? 0,
  };
  return { clock, store, limiter, breaker, ctx };
}

const okPush = async (b: { entries: unknown[] }): Promise<PushResult> => ({
  accepted: b.entries.length,
  rejected: [],
  warnings: [],
  taskIds: [],
});

describe("pushProperty", () => {
  it("pushes pending cells, marks them synced with the mirror, and is a no-op afterwards", async () => {
    const calls: string[] = [];
    const { store, ctx } = harness({
      pushAvailability: async (b) => {
        calls.push("avail");
        return okPush(b);
      },
      pushRatesAndRestrictions: async (b) => {
        calls.push("restr");
        return okPush(b);
      },
    });
    store.setRate("rp", "2026-10-01", { rate: 100 });
    store.setRate("rp", "2026-10-02", { rate: 100 });
    store.setAvailability("rt", "2026-10-01", 1);
    const s = await pushProperty(ctx);
    expect(s).toMatchObject({ batches: 2, accepted: 2, rejected: 0 });
    expect(calls).toEqual(["avail", "restr"]); // money-losing lane first
    expect(store.states()).toMatchObject({ synced: 3, pending: 0 });
    expect(store.rate.get("rate|rp|2026-10-01")?.synced).toEqual({ rate: 100 });
    expect((await pushProperty(ctx)).skipped).toBe("nothing_pending");
  });

  it("maps per-entry rejections to failed cells that do not retry until edited", async () => {
    const { store, ctx } = harness({
      pushAvailability: okPush,
      pushRatesAndRestrictions: async (b) => {
        const rejected = b.entries.flatMap((e, index) =>
          (e.rate ?? 0) < 0 ? [{ index, reason: "rate: below minimum", field: "rate" }] : [],
        );
        return {
          accepted: b.entries.length - rejected.length,
          rejected,
          warnings: [],
          taskIds: [],
        };
      },
    });
    store.setRate("rp", "2026-10-01", { rate: -5 });
    store.setRate("rp", "2026-10-05", { rate: 100 });
    const s = await pushProperty(ctx);
    expect(s.rejected).toBe(1);
    expect(store.rate.get("rate|rp|2026-10-01")?.state).toBe("failed");
    expect(store.rate.get("rate|rp|2026-10-05")?.state).toBe("synced");
    expect((await pushProperty(ctx)).skipped).toBe("nothing_pending");
    store.setRate("rp", "2026-10-01", { rate: 5 });
    expect((await pushProperty(ctx)).accepted).toBe(1);
  });

  it("a rejection naming a property the provider does not know yet retries instead of failing", async () => {
    // Channex answers this way to a push that lands right after provisioning created the objects
    let calls = 0;
    const { store, ctx } = harness({
      pushAvailability: okPush,
      pushRatesAndRestrictions: async (b) => {
        calls += 1;
        if (calls === 1)
          return {
            accepted: 0,
            rejected: b.entries.map((_, index) => ({
              index,
              reason: "property_id: Not found property for this change",
              field: "property_id",
            })),
            warnings: [],
            taskIds: [],
          };
        return okPush(b);
      },
    });
    store.setRate("rp", "2026-10-01", { rate: 100 });
    store.setRate("rp", "2026-10-02", { rate: 100 });
    await expect(pushProperty(ctx)).rejects.toBeInstanceOf(RetryLater);
    expect(store.states().pending).toBe(2);
    expect(store.rate.get("rate|rp|2026-10-01")?.lastError).toBeUndefined();
    // the two days compress into one range entry; both cells end up synced
    expect((await pushProperty(ctx)).rejected).toBe(0);
    expect(store.states().synced).toBe(2);
  });

  it("on 429 halves the rate, reverts cells to pending and asks for a retry", async () => {
    let n = 0;
    const { store, ctx, limiter } = harness({
      pushAvailability: okPush,
      pushRatesAndRestrictions: async (b) => {
        if (n++ === 0) throw new ThrottleError(2000);
        return okPush(b);
      },
    });
    store.setRate("rp", "2026-10-01", { rate: 100 });
    await expect(pushProperty(ctx)).rejects.toBeInstanceOf(RetryLater);
    // the bucket is the property's restrictions endpoint (docs: Rate Limits), not the org
    expect(limiter.currentRate("prop:restrictions")).toBe(50);
    expect(limiter.currentRate("prop:availability")).toBe(100);
    expect(store.states().pending).toBe(1);
    expect((await pushProperty(ctx)).accepted).toBe(1);
  });

  it("opens the breaker after repeated transient failures and probes after the cooldown", async () => {
    let fail = true;
    const { store, ctx, clock, breaker } = harness({
      pushAvailability: okPush,
      pushRatesAndRestrictions: async (b) => {
        if (fail) throw new TransientError("503");
        return okPush(b);
      },
    });
    store.setRate("rp", "2026-10-01", { rate: 100 });
    await expect(pushProperty(ctx)).rejects.toBeInstanceOf(RetryLater);
    await expect(pushProperty(ctx)).rejects.toBeInstanceOf(RetryLater);
    expect(breaker.state("org")).toBe("open");
    await expect(pushProperty(ctx)).rejects.toThrow(/breaker open/);
    clock.advance({ seconds: 2 });
    expect(breaker.state("org")).toBe("half_open");
    fail = false;
    expect((await pushProperty(ctx)).accepted).toBe(1);
    expect(breaker.state("org")).toBe("closed");
    expect(store.states().synced).toBe(1);
  });

  it("an edit during flight keeps the newer version pending (CAL-3, CX-5)", async () => {
    const { store, ctx } = harness({
      pushAvailability: okPush,
      pushRatesAndRestrictions: async (b) => {
        store.setRate("rp", "2026-10-01", { rate: 999 });
        return okPush(b);
      },
    });
    store.setRate("rp", "2026-10-01", { rate: 100 });
    await pushProperty(ctx);
    const row = store.rate.get("rate|rp|2026-10-01")!;
    expect(row.state).toBe("pending");
    expect(row.values).toEqual({ rate: 999 });
    expect(row.version).toBe(2);
  });

  it("nights before the property's today are never sent, and are nobody's problem (docs: ari, past dates)", async () => {
    const sent: string[] = [];
    const { store, ctx } = harness({
      pushAvailability: okPush,
      pushRatesAndRestrictions: async (b) => {
        sent.push(...b.entries.map((e) => `${e.dateFrom}..${e.dateTo}`));
        return okPush(b);
      },
    });
    ctx.today = "2026-10-02";
    for (const night of ["2026-09-29", "2026-09-30", "2026-10-01", "2026-10-02", "2026-10-03"])
      store.setRate("rp", night, { rate: 100 });
    store.setAvailability("rt", "2026-10-01", 1);
    // one had gone out in time, one was refused and nobody changed it before it was over
    store.rate.get("rate|rp|2026-09-29")!.state = "synced";
    Object.assign(store.rate.get("rate|rp|2026-09-30")!, {
      state: "failed",
      lastError: "validation",
    });
    const s = await pushProperty(ctx);
    expect(sent).toEqual(["2026-10-02..2026-10-03"]);
    expect(s).toMatchObject({ accepted: 1, rejected: 0 });
    expect(store.rate.get("rate|rp|2026-09-29")?.state).toBe("synced");
    expect(store.states()).toEqual({
      synced: 3,
      past: 3,
      pending: 0,
      in_flight: 0,
      failed: 0,
      conflicted: 0,
    });
    expect((await pushProperty(ctx)).skipped).toBe("nothing_pending");
  });

  it("read-back ignores per-occupancy rates, which Channex never returns, and passes the plan currencies", async () => {
    let query: unknown;
    const { store, ctx } = harness(
      {
        pushAvailability: okPush,
        pushRatesAndRestrictions: okPush,
        readAri: async (q) => {
          query = q;
          return {
            availability: [],
            // the mirror answers a single `rate` for a plan we priced by occupancy
            restrictions: [
              { ratePlanId: "rp", date: "2026-10-01", rate: 12000, minStay: 2 },
              { ratePlanId: "rp", date: "2026-10-02", rate: 9000, minStay: 2 },
            ],
          };
        },
      },
      { verify: 1 },
    );
    ctx.random = () => 0;
    ctx.currencies = { rp: "GBP" };
    store.setRate("rp", "2026-10-01", { rates: { 1: 10000, 2: 12000 }, minStay: 2 });
    store.setRate("rp", "2026-10-02", { rates: { 1: 10000, 2: 12000 }, minStay: 3 });
    const s = await pushProperty(ctx);
    expect(query).toMatchObject({ currencies: { rp: "GBP" } });
    // 10-01 agrees on everything readable; 10-02 differs on minStay
    expect(s.driftCells).toBe(1);
    expect(store.rate.get("rate|rp|2026-10-01")?.state).toBe("synced");
    expect(store.rate.get("rate|rp|2026-10-02")?.state).toBe("conflicted");
  });

  it("does not call a night different because the mirror also answers with the rules nobody set", async () => {
    // as recorded on staging: every rule, the minimum stay told as two (get_restrictions_200.json)
    const answered = {
      ratePlanId: "rp",
      rate: 12345,
      minStay: 2,
      minStayArrival: 2,
      minStayThrough: 2,
      maxStay: 0,
      closedToArrival: false,
      closedToDeparture: false,
      stopSell: false,
    };
    const { store, ctx } = harness(
      {
        pushRatesAndRestrictions: okPush,
        readAri: async () => ({
          availability: [],
          restrictions: [
            { ...answered, date: "2026-11-01" },
            { ...answered, date: "2026-11-02", maxStay: 7 },
            { ...answered, date: "2026-11-03", minStayArrival: 5 },
          ],
        }),
      },
      { verify: 1 },
    );
    ctx.random = () => 0;
    for (const date of ["2026-11-01", "2026-11-02", "2026-11-03"])
      store.setRate("rp", date, { rate: 12345, minStay: 2, stopSell: false });
    expect((await pushProperty(ctx)).driftCells).toBe(2);
    expect(store.rate.get("rate|rp|2026-11-01")?.state).toBe("synced");
    // a maximum stay and an arrival rule somebody set on the other side are real differences
    expect(store.rate.get("rate|rp|2026-11-02")?.state).toBe("conflicted");
    expect(store.rate.get("rate|rp|2026-11-03")?.state).toBe("conflicted");
  });

  it("sampled read-back marks drifted cells conflicted so they re-enter the pipeline", async () => {
    const { store, ctx } = harness(
      {
        pushAvailability: okPush,
        pushRatesAndRestrictions: okPush,
        readAri: async () => ({
          availability: [{ roomTypeId: "rt", date: "2026-10-01", availability: 0 }],
          restrictions: [{ ratePlanId: "rp", date: "2026-10-01", rate: 100 }],
        }),
      },
      { verify: 1 },
    );
    ctx.random = () => 0;
    store.setRate("rp", "2026-10-01", { rate: 100 });
    store.setAvailability("rt", "2026-10-01", 1);
    const s = await pushProperty(ctx);
    expect(s.verified).toBe(true);
    expect(s.driftCells).toBe(1);
    expect(store.availability.get("availability|rt|2026-10-01")?.state).toBe("conflicted");
    expect((await pushProperty(ctx)).accepted).toBe(1);
  });
});
