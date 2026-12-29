import { describe, expect, it } from "vitest";
import { FakeProvider } from "./fake/fake-provider.js";
import { withIdMap } from "./id-map.js";

const meta = { dedupeKey: "k", requestId: "r" };

describe("withIdMap", () => {
  it("translates local ids outward and provider ids back, unknown ids pass through", async () => {
    const fake = new FakeProvider();
    const p = withIdMap(fake, {
      property: { local: "P", remote: "cx-p" },
      roomTypes: [{ local: "RT", remote: "cx-rt" }],
      ratePlans: [{ local: "RP", remote: "cx-rp" }],
    });
    await p.pushAvailability(
      {
        propertyId: "P",
        entries: [
          { roomTypeId: "RT", dateFrom: "2026-10-01", dateTo: "2026-10-01", availability: 1 },
        ],
      },
      meta,
    );
    await p.pushRatesAndRestrictions(
      {
        propertyId: "P",
        entries: [{ ratePlanId: "RP", dateFrom: "2026-10-01", dateTo: "2026-10-01", rate: 100 }],
      },
      meta,
    );
    expect(fake.ledger.ari.availability.get("cx-rt|2026-10-01")).toBe(1);
    const snap = await p.readAri(
      { propertyId: "P", dateFrom: "2026-10-01", dateTo: "2026-10-01" },
      meta,
    );
    expect(snap.availability[0]?.roomTypeId).toBe("RT");
    expect(snap.restrictions[0]?.ratePlanId).toBe("RP");
    fake.emitBooking({
      propertyId: "cx-p",
      roomTypeId: "cx-rt",
      ratePlanId: "cx-rp",
      arrivalDate: "2026-10-01",
      departureDate: "2026-10-02",
      days: { "2026-10-01": 10000 },
    });
    const page = await p.listBookingRevisions("P", undefined, meta);
    expect(page.revisions[0]?.propertyId).toBe("P");
    expect(page.revisions[0]?.rooms[0]?.ratePlanId).toBe("RP");
    // non-translated methods keep working through the proxy
    expect((await p.getAdapterDescriptor("BookingCom", meta)).title).toBe("Booking.com");
  });

  const stay = {
    arrivalDate: "2026-10-01",
    departureDate: "2026-10-02",
    days: { "2026-10-01": 10000 },
  };

  it("a room or a plan that only exists on the provider's screen is no room of ours (spec 05 §5.7)", async () => {
    const fake = new FakeProvider();
    const p = withIdMap(fake, {
      property: { local: "P", remote: "cx-p" },
      roomTypes: [{ local: "RT", remote: "cx-rt" }],
      ratePlans: [{ local: "RP", remote: "cx-rp" }],
    });
    const sold = (roomTypeId: string, ratePlanId: string) =>
      fake.emitBooking({ propertyId: "cx-p", roomTypeId, ratePlanId, ...stay });
    sold("cx-rt", "made-on-channex");
    sold("also-made-there", "made-on-channex");
    sold("RT", "RP");
    const { revisions } = await p.listBookingRevisions("P", undefined, meta);
    expect(revisions.map((r) => [r.rooms[0]!.roomTypeId, r.rooms[0]!.ratePlanId])).toEqual([
      ["RT", null],
      [null, null],
      ["RT", "RP"],
    ]);
  });

  it("a property that is not linked to anything keeps the ids it is given", async () => {
    const fake = new FakeProvider();
    const p = withIdMap(fake, {
      property: { local: "P", remote: "P" },
      roomTypes: [],
      ratePlans: [],
    });
    fake.emitBooking({ propertyId: "P", roomTypeId: "RT", ratePlanId: "RP", ...stay });
    const { revisions } = await p.listBookingRevisions("P", undefined, meta);
    expect(revisions[0]!.rooms[0]).toMatchObject({ roomTypeId: "RT", ratePlanId: "RP" });
  });

  it("asks for the bookings of the property under the provider's id", async () => {
    const fake = new FakeProvider();
    const p = withIdMap(fake, {
      property: { local: "P", remote: "cx-p" },
      roomTypes: [{ local: "RT", remote: "cx-rt" }],
      ratePlans: [{ local: "RP", remote: "cx-rp" }],
    });
    const booked = { propertyId: "cx-p", roomTypeId: "cx-rt", ratePlanId: "cx-rp", ...stay };
    const rev = fake.emitBooking(booked);
    fake.emitBooking({ ...booked, propertyId: "cx-other" });
    const query = { propertyId: "P", departureFrom: "2026-10-01" };
    const { bookings } = await p.listBookings(query, undefined, meta);
    expect(bookings.map((b) => [b.id, b.revisionId])).toEqual([[rev.bookingId, rev.revisionId]]);
  });
});
