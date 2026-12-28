import { describe, expect, it } from "vitest";
import { untilMinuteEnds } from "./reconcile.js";

describe("when a check runs that a webhook asked for", () => {
  const at = (iso: string): number => Date.parse(iso);

  it("waits until the minute it was asked in is over", () => {
    expect(untilMinuteEnds("2026-10-01T09:30:12.500Z", at("2026-10-01T09:30:13Z"))).toBe(47_000);
    expect(untilMinuteEnds("2026-10-01T09:30:59.999Z", at("2026-10-01T09:30:59.999Z"))).toBe(1);
    // the outbox hands times over the way Postgres writes them
    expect(untilMinuteEnds("2026-10-01 09:30:12.5+00", at("2026-10-01T09:30:20Z"))).toBe(40_000);
  });

  it("does not wait when it comes late", () => {
    expect(untilMinuteEnds("2026-10-01T09:30:12Z", at("2026-10-01T09:31:00Z"))).toBe(0);
    expect(untilMinuteEnds("2026-10-01T09:30:12Z", at("2026-10-01T11:00:00Z"))).toBe(0);
  });
});
