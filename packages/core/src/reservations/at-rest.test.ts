import { describe, expect, it } from "vitest";
import type { BookingRevisionPayload } from "../connectivity/port.js";
import { asKeptToday, withGuest, withoutCard, withoutGuest } from "./at-rest.js";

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
  customer: {
    ...{ name: "Ines", surname: "Marques", email: "ines@example.com", phone: "+351900" },
    ...{ address: { line: "Rua do Sol 5", city: "Porto" }, company: { name: "Marques Lda" } },
  },
  arrivalHour: "22:00",
  wishes: ["A cot for Tomas"],
  services: [{ name: "Breakfast", amount: 900, isInclusive: true }],
  taxes: [{ name: "City tax", amount: 400, isInclusive: false }],
  guarantee: { cardType: "visa", maskedNumber: "411111******1111", expiry: "10/2029" },
  raw: {
    id: "r1",
    attributes: {
      customer: { name: "Ines", surname: "Marques", city: "Porto" },
      arrival_hour: "22:00",
      notes: "A cot for Tomas, and take 4111 1111 1111 1111",
      guarantee: { card_number: "411111******1111", cardholder_name: "Ines Marques" },
      rooms: [
        { meta: { room_type_code: "3636404", rate_plan_code: 117855 } },
        { meta: { room_type_code: "", free_text: "or 5555-5555-5555-4444" } },
        { meta: { room_remarks: ["or 4111111111111111", { id: 1 }] } },
      ],
    },
  },
};

describe("what the booking history keeps (spec 13 PRIV-1)", () => {
  it("the stay and its money, and nobody's name or card", () => {
    const kept = withoutGuest(revision);
    expect(JSON.stringify(kept)).not.toMatch(/Ines|Marques|ines@|351900|4111|Porto|Tomas/);
    expect(kept).toMatchObject({
      ...{ arrivalDate: "2026-10-04", amount: 20_000, otaReservationCode: "EX-1" },
      arrivalHour: "22:00",
      ...{ services: revision.services, taxes: revision.taxes },
      rooms: [{ occupancy: { adults: 1 } }, { occupancy: { adults: 2 } }],
    });
    expect(Object.keys(kept)).not.toContain("raw");
    // what is written again from there stays as it is
    expect(withoutGuest(kept)).toEqual(kept);
  });

  it("whole again with the guest from where they are kept, for a change made here", () => {
    const guests = revision.rooms.map((r) => r.guests);
    // what they asked for stands on the booking, which goes on having it
    const { guarantee: _card, wishes: _asked, ...rest } = revision;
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
        customer: { name: "Ines", surname: "Marques", city: "Porto" },
        arrival_hour: "22:00",
        notes: "A cot for Tomas, and take **** 1111",
        rooms: [
          { meta: { room_type_code: "3636404", rate_plan_code: 117855 } },
          { meta: { room_type_code: "", free_text: "or **** 4444" } },
          { meta: { room_remarks: ["or **** 1111", { id: 1 }] } },
        ],
      },
    });
    for (const nothing of [null, undefined, "x", [], {}, { source: "direct" }])
      expect(withoutCard(nothing)).toBeNull();
  });

  it("an old row becomes like a new one, and keeps on which terms each room was sold", () => {
    const { arrivalHour: _unread, ...before } = revision;
    const { normalised, message, told, home } = asKeptToday(before, revision.raw);
    // what was only in its message goes to the booking
    expect(told).toEqual({
      arrivalHour: "22:00",
      wishes: ["A cot for Tomas, and take **** 1111", "or **** 4444", "or **** 1111"],
    });
    expect(home).toEqual({ address: { city: "Porto" } });
    expect(normalised.arrivalHour).toBe("22:00");
    expect(normalised.rooms.map((r) => r.meta)).toEqual([
      { parentRatePlanId: "parent", roomTypeCode: "3636404", ratePlanCode: "117855" },
      { parentRatePlanId: "parent" },
    ]);
    expect(JSON.stringify(normalised)).not.toMatch(/Ines|4111|Porto|Tomas/);
    expect(message).toEqual(withoutCard(revision.raw));
    // one of ours: no message, nothing to add
    expect(asKeptToday(withoutGuest(revision), { source: "direct" })).toEqual({
      ...{ normalised: withoutGuest(revision), message: null, told: {}, home: {} },
    });
  });
});
