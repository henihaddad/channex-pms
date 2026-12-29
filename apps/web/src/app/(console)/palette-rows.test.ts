import { describe, expect, it } from "vitest";
import { createTranslator } from "next-intl";
import { guestFigures } from "@pms/core";
import type { GuestListRow, ReservationRow } from "@pms/db";
import ar from "@/messages/ar.json";
import en from "@/messages/en.json";
import fr from "@/messages/fr.json";
import type { Found } from "@/server/palette";
import { paletteRows } from "./palette-rows";
import type { T } from "./reservations/guests/words";

const guest = (over: Partial<GuestListRow> = {}): GuestListRow => ({
  ...{ id: "g1", name: "Ana Silva", country: "PT", language: "pt" },
  ...{ hasEmail: true, hasPhone: false, properties: ["Loft"], bookingId: "b1", rating: null },
  figures: guestFigures(
    [
      {
        ...{ status: "new", nobodyCame: false, currency: "EUR", totalMinor: 40_000 },
        ...{ otaName: "Airbnb", bookedOn: "2026-12-01" },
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
  ...{ unassignedRooms: 0, wayIn: "none" as ReservationRow["wayIn"], stayTotalMinor: 40_000 },
  ...{ balanceMinor: 0, paymentCollect: "ota", roomChargesMinor: 0, otherChargesMinor: 0 },
  ...{
    paidMinor: 0,
    stayStates: ["expected"],
    unacknowledged: false,
    createdAt: "",
    updatedAt: "",
  },
  ...over,
});
const found = (over: Partial<Found> = {}): Found => ({
  ...{ today: "2026-12-28", guests: [guest()], reservations: [reservation()], properties: [] },
  ...{ conversation: null, mayBookAgain: true, ...over },
});

const TEXTS = { en, fr, ar };
type Language = keyof typeof TEXTS;
/** A text that is missing, or that misses a value, fails the test. */
const say = (namespace: string, locale: Language): T =>
  createTranslator({
    ...{ locale, messages: TEXTS[locale], namespace: namespace as "guests" },
    onError: (e) => {
      throw e;
    },
  }) as unknown as T;
const rows = (over: Partial<Found> = {}, locale: Language = "en") =>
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
      ...{ title: "Ana Silva", inline: "Loft · 14 Jan–17 Jan", href: "/reservations/b1" },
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
    expect(rows({ mayBookAgain: false }).first?.booking).toBeNull();
    expect(rows({ guests: [] }).first).toBeNull();
  });

  it("offers no new booking for somebody nobody wants back, and says so first", () => {
    const { guests, first } = rows({ guests: [guest({ barred: true })] });
    expect(guests[0]!.subtitle).toMatch(/^Do not host again · /);
    expect(first?.booking).toBeNull();
  });

  it("ends with what the team noted about them", () => {
    const [ana] = rows({ guests: [guest({ note: "Allergic to feathers" })] }).guests;
    expect(ana!.subtitle).toBe(
      "1 stay · Arrives 14 Jan 2027 · Portugal · Note: Allergic to feathers",
    );
  });

  it("names the state of a place in the reader's words", () => {
    const place = { id: "p1", title: "Loft", state: "syncing" };
    expect(rows({ properties: [place] }).properties).toEqual([
      { id: "p1", title: "Loft", initials: "L", href: "/properties/p1", subtitle: "Setting up" },
    ]);
  });

  it.each(["en", "fr", "ar"] as const)("has words in %s for a guest without a name", (locale) => {
    const { guests, reservations, first } = rows(
      { guests: [guest({ name: "" })], reservations: [reservation({ guestFullName: "" })] },
      locale,
    );
    const { nameless, thisGuest } = TEXTS[locale].guests;
    expect([guests[0]!.title, reservations[0]!.title]).toEqual([nameless, nameless]);
    expect(first?.name).toBe(thisGuest);
    expect(guests[0]!.initials).toBe("");
  });
});
