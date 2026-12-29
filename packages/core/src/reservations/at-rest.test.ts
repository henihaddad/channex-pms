import { describe, expect, it } from "vitest";
import type { BookingRevisionPayload } from "../connectivity/port.js";
import { asKeptToday, channelCodes, withGuest, withoutCard, withoutGuest } from "./at-rest.js";

const revision: BookingRevisionPayload = {
  ...{ revisionId: "r1", bookingId: "b1", systemId: "1", propertyId: "p1", status: "new" },
  ...{ arrivalDate: "2026-10-04", departureDate: "2026-10-06", currency: "EUR", amount: 20_000 },
  ...{ otaName: "Expedia", otaReservationCode: "EX-1", insertedAt: "2026-09-01T10:00:00Z" },
  rooms: [1, 2].map((n) => ({
    ...{ roomTypeId: null, ratePlanId: null },
    ...{ checkinDate: "2026-10-04", checkoutDate: "2026-10-06" },
    days: { "2026-10-04": 5_000, "2026-10-05": 5_000 },
    occupancy: { adults: n, children: 0, infants: 0 },
    guests: [{ name: `Ines ${n}`, surname: "Marques" }],
    meta: { parentRatePlanId: "parent" },
  })),
  customer: { name: "Ines", surname: "Marques", email: "ines@example.com", phone: "+351900" },
  services: [{ name: "Breakfast", amount: 900, isInclusive: true }],
  taxes: [{ name: "City tax", amount: 400, isInclusive: false }],
  guarantee: { cardType: "visa", maskedNumber: "411111******1111", expiry: "10/2029" },
  raw: {
    id: "r1",
    attributes: {
      customer: { name: "Ines", surname: "Marques" },
      guarantee: { card_number: "411111******1111", cardholder_name: "Ines Marques" },
      rooms: [
        { meta: { room_type_code: "3636404", rate_plan_code: 117855 } },
        { meta: { room_type_code: "" } },
      ],
    },
  },
};

describe("what the booking history keeps (spec 13 PRIV-1)", () => {
  it("the stay and its money, and nobody's name or card", () => {
    const kept = withoutGuest(revision);
    expect(JSON.stringify(kept)).not.toMatch(/Ines|Marques|ines@|351900|4111/);
    expect(kept).toMatchObject({
      ...{ arrivalDate: "2026-10-04", amount: 20_000, otaReservationCode: "EX-1" },
      ...{ services: revision.services, taxes: revision.taxes },
      rooms: [{ occupancy: { adults: 1 } }, { occupancy: { adults: 2 } }],
    });
    expect(Object.keys(kept)).not.toContain("raw");
    // what is written again from there stays as it is
    expect(withoutGuest(kept)).toEqual(kept);
  });

  it("whole again with the guest from where they are kept, for a change made here", () => {
    const guests = revision.rooms.map((r) => r.guests);
    const { guarantee: _card, ...rest } = revision;
    expect(withGuest(withoutGuest(revision), revision.customer, guests)).toEqual({
      ...rest,
      raw: null,
    });
    // a room nobody is named for is a room with no names, not a mistake
    expect(withGuest(withoutGuest(revision), revision.customer, []).rooms[1]?.guests).toEqual([]);
  });

  it("the channel's message is kept without the card, and there is none for a booking made here", () => {
    expect(withoutCard(revision.raw)).toEqual({
      id: "r1",
      attributes: {
        customer: { name: "Ines", surname: "Marques" },
        rooms: [
          { meta: { room_type_code: "3636404", rate_plan_code: 117855 } },
          { meta: { room_type_code: "" } },
        ],
      },
    });
    for (const nothing of [null, undefined, "x", [], {}, { source: "direct" }])
      expect(withoutCard(nothing)).toBeNull();
  });

  it("an old row becomes like a new one, and keeps what the channel calls each room", () => {
    const { normalised, message } = asKeptToday(revision, revision.raw);
    expect(normalised.rooms.map((r) => r.meta)).toEqual([
      { parentRatePlanId: "parent", roomTypeCode: "3636404", ratePlanCode: "117855" },
      { parentRatePlanId: "parent" },
    ]);
    expect(JSON.stringify(normalised)).not.toMatch(/Ines|4111/);
    expect(message).toEqual(withoutCard(revision.raw));
    // one of ours: no message, nothing to add
    expect(asKeptToday(withoutGuest(revision), { source: "direct" })).toEqual({
      ...{ normalised: withoutGuest(revision), message: null },
    });
  });

  it("codes come as text or as a number, and an empty one is none", () => {
    expect(channelCodes({ room_type_code: 651942002, rate_plan_code: "18527583" })).toEqual({
      ...{ roomTypeCode: "651942002", ratePlanCode: "18527583" },
    });
    for (const none of [undefined, null, {}, { room_type_code: "", rate_plan_code: null }, "x"])
      expect(channelCodes(none)).toEqual({});
  });
});
