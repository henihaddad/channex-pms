import { describe, expect, it } from "vitest";
import { guestFigures } from "@pms/core";
import type { GuestListRow, ReservationRow } from "@pms/db";
import type { Found } from "@/server/palette";
import { LOCALES, say } from "@/test/say";
import { paletteRows } from "./palette-rows";

const guest = (over: Partial<GuestListRow> = {}): GuestListRow => ({
  ...{ id: "g1", name: "Ana Silva", country: "PT", language: "pt" },
  ...{ hasEmail: true, hasPhone: false, properties: ["Loft"], bookingId: "b1", rating: null },
  figures: guestFigures(
    [
      {
        ...{ status: "new", nobodyCame: false, currency: "EUR", totalMinor: 40_000 },
        ...{ otaName: "Airbnb", bookedAt: "2026-12-01T10:00:00Z" },
        ...{ arrivalDate: "2027-01-14", departureDate: "2027-01-17" },
      },
    ],
    "2026-12-28",
  ),
  ...{ note: null, barred: false, news: false, ...over },
});
const reservation = (over: Partial<ReservationRow> = {}): ReservationRow => ({
  ...{ id: "b1", guestId: "g1", propertyId: "p1", propertyTitle: "Loft", otaName: "AirBNB" },
  ...{ otaReservationCode: "HM123", status: "new", currency: "EUR", totalAmountMinor: 40_000 },
  ...{ arrivalDate: "2027-01-14", departureDate: "2027-01-17", nights: 3, mappingState: "mapped" },
  ...{ guestName: "Ana S.", guestFullName: "Ana Silva", adults: 2, children: 0, unitNames: null },
  ...{ unassignedRooms: 0, credentials: 0, balanceMinor: 0, paymentCollect: "ota" },
  ...{ unusedMinor: 0, roomChargesMinor: 0, otherChargesMinor: 0, paidMinor: 0, dueNow: false },
  ...{ stayStates: ["expected"], unacknowledged: false, createdAt: "", updatedAt: "", ...over },
});
const found = (over: Partial<Found> = {}): Found => ({
  ...{ today: "2026-12-28", guests: [guest()], reservations: [reservation()], properties: [] },
  ...{ conversation: null, mayBook: true, ...over },
});
const rows = (over: Partial<Found> = {}, locale = "en") =>
  paletteRows(found(over), {
    row: say("nav.palette.rows", locale),
    guest: say("guests", locale),
    state: say("properties.states", locale),
    locale,
  });

describe("what ⌘K shows (spec 11 §11.6)", () => {
  it("says who it is, then what they booked, and leads to both", () => {
    const { guests, reservations } = rows();
    expect(guests).toEqual([
      {
        ...{ id: "g1", title: "Ana Silva", initials: "AS", href: "/reservations/guests/g1" },
        subtitle: "1 stay · Arrives 14 Jan 2027 · Portugal",
      },
    ]);
    expect(reservations[0]).toMatchObject({
      ...{ title: "Ana S.", inline: "Loft · 14 Jan–17 Jan", href: "/reservations/b1" },
      subtitle: "Airbnb · HM123 · confirmed · arrives in 17 days",
    });
  });

  it("names what is open before when they come", () => {
    const line = (over: Partial<ReservationRow>) =>
      rows({ reservations: [reservation(over)] }).reservations[0]!.subtitle;
    expect(line({ balanceMinor: 21_050 })).toBe("Airbnb · HM123 · confirmed · €210.50 due");
    expect(line({ arrivalDate: "2026-12-28" })).toBe("Airbnb · HM123 · confirmed · arrives today");
    expect(line({ arrivalDate: "2026-12-20", departureDate: "2026-12-29" })).toBe(
      "Airbnb · HM123 · confirmed · in house",
    );
    expect(line({ arrivalDate: "2026-12-20", departureDate: "2026-12-28" })).toBe(
      "Airbnb · HM123 · confirmed · checked out",
    );
    // when somebody who does not come would have come is nothing to know
    expect(line({ status: "cancelled" })).toBe("Airbnb · HM123 · cancelled");
    expect(line({ stayStates: ["no_show", "no_show"] })).toBe("Airbnb · HM123 · no-show");
    expect(line({ otaName: "staff", otaReservationCode: null })).toBe(
      "Direct · confirmed · arrives in 17 days",
    );
  });

  it("offers what can be done for the first guest, and only that", () => {
    expect(rows({ conversation: "t1" }).first).toEqual({
      name: "Ana Silva",
      conversation: "/inbox?view=all&thread=t1",
      booking: "/reservations/new?guestId=g1&propertyId=p1",
    });
    // they never wrote, and the stay they came for is not among what was found
    expect(rows({ reservations: [] }).first).toEqual({
      ...{ name: "Ana Silva", conversation: null, booking: "/reservations/new?guestId=g1" },
    });
    expect(rows({ mayBook: false }).first?.booking).toBeNull();
    expect(rows({ guests: [] }).first).toBeNull();
  });

  it("offers no new booking for somebody nobody wants back, and says so first", () => {
    const { guests, first } = rows({ guests: [guest({ barred: true })] });
    expect(guests[0]!.subtitle).toMatch(/^Do not host again · /);
    expect(first?.booking).toBeNull();
  });

  it.each(LOCALES)("has words in %s for a guest without a name", (locale) => {
    const nobody = {
      guests: [guest({ name: "" })],
      reservations: [reservation({ guestName: "" })],
    };
    const { guests, reservations, first } = rows(nobody, locale);
    const { nameless, thisGuest } = {
      ...{ nameless: say("guests", locale)("nameless") },
      thisGuest: say("guests", locale)("thisGuest"),
    };
    expect([guests[0]!.title, reservations[0]!.title]).toEqual([nameless, nameless]);
    expect(first?.name).toBe(thisGuest);
    expect(guests[0]!.initials).toBe("");
  });
});
