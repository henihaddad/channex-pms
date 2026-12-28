import { describe, expect, it } from "vitest";
import { outcomeOf, requestDeadline, requestOutcome } from "./requests.js";

describe("Airbnb requests", () => {
  it("reads the outcome from Airbnb's word and from the answer it repeats", () => {
    expect(requestOutcome("accepted")).toBe("accepted");
    expect(requestOutcome("declined")).toBe("declined");
    expect(requestOutcome('{"type":"preapproval","block_instant_booking":true}')).toBe(
      "preapproved",
    );
    expect(requestOutcome('{"type":"special_offer","total_price":450}')).toBe("special_offer");
    expect(requestOutcome("cancel")).toBe("cancelled");
    expect(requestOutcome("timeout")).toBe("expired");
    expect(requestOutcome("active")).toBe("resolved_elsewhere");
    expect(requestOutcome(undefined)).toBe("resolved_elsewhere");
  });

  it("knows what each answer leads to", () => {
    expect(outcomeOf({ kind: "inquiry", type: "preapproval" })).toBe("preapproved");
    expect(outcomeOf({ kind: "inquiry", type: "special_offer", totalPrice: 450 })).toBe(
      "special_offer",
    );
    expect(outcomeOf({ kind: "reservation_request", accept: true })).toBe("accepted");
    expect(outcomeOf({ kind: "reservation_request", accept: false })).toBe("declined");
    expect(outcomeOf({ kind: "alteration_request", accept: "accept" })).toBe("accepted");
    expect(outcomeOf({ kind: "alteration_request", accept: "decline" })).toBe("declined");
    expect(outcomeOf({ kind: "alteration_request", accept: "cancel" })).toBe("cancelled");
  });

  it("gives a day to answer, whatever clock the instant is written in", () => {
    const at = (insertedAt: string) =>
      requestDeadline({
        kind: "reservation_request",
        insertedAt,
        details: { checkIn: "2026-05-20" },
      });
    // docs: airbnb-api, `inserted_at` without a zone
    expect(at("2026-04-15T20:00:11.416184")).toBe("2026-04-16T20:00:11.416Z");
    expect(at("2026-04-15T20:00:11Z")).toBe("2026-04-16T20:00:11.000Z");
    expect(at("2026-04-15T22:00:11+02:00")).toBe("2026-04-16T20:00:11.000Z");
    expect(at("")).toBeNull();
  });

  it("takes the moment Airbnb names, and the arrival for a change of a stay", () => {
    expect(
      requestDeadline({
        kind: "inquiry",
        insertedAt: "2026-04-15T20:00:11Z",
        details: { respondBy: "2026-04-16T09:00:00.000Z" },
      }),
    ).toBe("2026-04-16T09:00:00.000Z");
    const change = { kind: "alteration_request" as const, insertedAt: "2026-04-15T20:00:11Z" };
    expect(requestDeadline({ ...change, details: { checkIn: "2026-05-20" } })).toBe(
      "2026-05-20T23:59:59.000Z",
    );
    expect(requestDeadline({ ...change, details: {} })).toBeNull();
  });
});
