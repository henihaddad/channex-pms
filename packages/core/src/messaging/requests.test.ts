import { describe, expect, it } from "vitest";
import { answerBy, expectedPayout } from "./requests.js";

describe("answerBy", () => {
  const asked = "2026-04-15T20:00:11.416Z";

  it("takes the hour Airbnb names", () => {
    expect(
      answerBy({
        kind: "inquiry",
        insertedAt: asked,
        details: { checkIn: "2026-09-07", respondBy: "2026-04-16T19:00:00.000Z" },
      }),
    ).toBe("2026-04-16T19:00:00.000Z");
  });

  it("gives a request to book one day, not until the stay months later", () => {
    const by = answerBy({
      kind: "reservation_request",
      insertedAt: asked,
      details: { checkIn: "2026-09-07" },
    });
    expect(by).toBe("2026-04-16T20:00:11.416Z");
  });

  it("gives an inquiry without an hour one day as well", () => {
    expect(answerBy({ kind: "inquiry", insertedAt: asked, details: {} })).toBe(
      "2026-04-16T20:00:11.416Z",
    );
  });

  it("keeps a change open until the stay begins", () => {
    expect(
      answerBy({
        kind: "alteration_request",
        insertedAt: asked,
        details: { checkIn: "2026-09-07" },
      }),
    ).toBe("2026-09-07T23:59:59.000Z");
    expect(answerBy({ kind: "alteration_request", insertedAt: asked, details: {} })).toBeNull();
  });

  it("says nothing when it knows nothing", () => {
    expect(answerBy({ kind: "inquiry", insertedAt: "", details: {} })).toBeNull();
  });
});

describe("expectedPayout", () => {
  it("reads the amount in the currency of the request", () => {
    expect(expectedPayout({ payoutText: "327.02", currency: "EUR" })).toMatchObject({
      minor: 32702,
      currency: "EUR",
    });
    expect(expectedPayout({ payoutText: "50", currency: "GBP" })?.minor).toBe(5000);
    expect(expectedPayout({ payoutText: "21000.00", currency: "JPY" })?.minor).toBe(21000);
  });

  it("makes no amount of words", () => {
    expect(expectedPayout({ payoutText: "€420", currency: "EUR" })).toBeNull();
    expect(expectedPayout({ payoutText: "327.02" })).toBeNull();
    expect(expectedPayout({ currency: "EUR" })).toBeNull();
  });
});
