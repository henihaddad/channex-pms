import { describe, expect, it } from "vitest";
import { createTranslator } from "next-intl";
import { ALERT_TYPES, type AlertParams, type RefundRefusal } from "@pms/core";
import en from "@/messages/en.json";
import fr from "@/messages/fr.json";
import ar from "@/messages/ar.json";
import { alertText } from "./alert-text";

const LANGUAGES = { en, fr, ar } as const;
const FACTS: Record<string, AlertParams> = {
  low_occupancy: {
    place: "Casa do Largo",
    count: 2,
    percent: 50,
    dates: "2026-12-29,2026-12-30",
  },
  zero_booking_channel: { place: "Casa do Largo", channel: "booking.com", days: 14 },
  cancellation_spike: { place: "Casa do Largo", channel: "AirBNB", percent: 32, usual: 9 },
  sync_degraded: { place: "Casa do Largo", failed: 3, conflicted: 1, pending: 12 },
  unacked_bookings: { count: 1, minutes: 12 },
  sla_breaches: { count: 3 },
  review_score_drop: { place: "Casa do Largo", score: "7.1", usual: "9.2" },
  statement_mismatch: {
    place: "Casa do Largo",
    period: "2026-11",
    statementMinor: 120_000,
    reportMinor: 118_050,
    currency: "EUR",
  },
  refund_refused: {
    place: "Casa do Largo",
    minor: 4_050,
    currency: "EUR",
    why: "balance",
    again: 1,
    booking: "b1",
  },
  price_tips: { place: "Casa do Largo", count: 21 },
  double_booking: {
    place: "Casa do Largo",
    stays: 2,
    dates: "2026-12-29,2026-12-30,2027-01-03",
    bookings: "b1,b2",
  },
  booked_while_closed: {
    place: "Casa do Largo",
    stays: 1,
    dates: "2026-12-29",
    bookings: "b1",
  },
  booking_not_taken: {
    place: "Casa do Largo",
    what: "new",
    channel: "Booking.com",
    code: "4021337",
    arrival: "2027-03-12",
    departure: "2027-03-15",
  },
  bookings_taken_elsewhere: { place: "Casa do Largo", count: 3, last: "2027-03-12" },
  calendar_ended: { place: "Casa do Largo", last: "2027-03-31" },
  calendar_unreadable: { place: "Casa do Largo", site: "Vrbo" },
  rate_import_pending: { provider: "PriceLabs", count: 4, nights: 90, refused: 1, held: 2 },
  barred_guest_booked: {
    place: "Casa do Largo",
    arrival: "2027-03-12",
    departure: "2027-03-15",
    by: "guest",
  },
  barred_guest_refused: {
    place: "Casa do Largo",
    arrival: "2027-03-12",
    departure: "2027-03-15",
    on: "2027-03-01",
  },
};
const words = (type: string, locale: keyof typeof LANGUAGES, params?: AlertParams | null) =>
  alertText(
    { type, title: "stored title", detail: "stored detail", params: params ?? null },
    createTranslator({
      locale,
      messages: LANGUAGES[locale],
      namespace: "alertsPage",
      onError: (e) => {
        throw e;
      },
    }) as never,
    locale,
  );

describe("an alert in the reader's words", () => {
  it("has a sentence for every kind of alert in every language we offer", () => {
    for (const [type, params] of Object.entries(FACTS))
      for (const locale of ["en", "fr", "ar"] as const) {
        const { title, detail } = words(type, locale, params);
        for (const said of [title, detail]) {
          expect(said, `${type} ${locale}`).not.toMatch(/stored|[{}]|undefined|NaN/);
          expect(said.length).toBeGreaterThan(5);
        }
        if (params["place"]) expect(title).toContain("Casa do Largo");
      }
  });
  it("writes dates, channels and money as the rest of the screen does", () => {
    expect(words("low_occupancy", "en", FACTS["low_occupancy"])).toEqual({
      title: "Casa do Largo: 2 nights of the coming week under 50% sold",
      detail: "29 Dec and 30 Dec. A lower price or a shorter minimum stay may fill them.",
    });
    expect(words("low_occupancy", "fr", FACTS["low_occupancy"]).detail).toContain(
      "29 déc. et 30 déc.",
    );
    expect(words("cancellation_spike", "en", FACTS["cancellation_spike"]).title).toBe(
      "Casa do Largo: 32% of Airbnb bookings cancelled, usually 9%",
    );
    expect(words("statement_mismatch", "en", FACTS["statement_mismatch"]).detail).toBe(
      "Statement €1,200, report €1,180.50.",
    );
  });
  it("says why a refund did not go, and asks where nobody knows whether it did", () => {
    const said = (why: RefundRefusal, more: AlertParams = {}) =>
      words("refund_refused", "en", {
        ...{ place: "Casa do Largo", minor: 4_050, currency: "EUR", why },
        ...more,
      });
    expect(said("balance", { again: 1 })).toEqual({
      title: "Casa do Largo: €40.50 did not go back to the guest",
      detail:
        "There is not enough money in your account at the card processor. We try again tomorrow.",
    });
    expect(said("silent")).toEqual({
      title: "Casa do Largo: did €40.50 go back to the guest?",
      detail: "The card processor never said whether it went back. Look there first.",
    });
    for (const why of ["balance", "disputed", "already", "card", "silent", "other"] as const)
      expect(said(why).detail.length).toBeGreaterThan(20);
  });
  it("says which nights are booked twice", () => {
    expect(words("double_booking", "en", FACTS["double_booking"])).toEqual({
      title: "Casa do Largo is booked twice: 29–30 Dec, 3 Jan",
      detail: "2 bookings need the same rooms. Move one to another place before the guests arrive.",
    });
    expect(words("double_booking", "en", { ...FACTS["double_booking"], stays: 1 }).detail).toBe(
      "One booking needs more rooms than there are. Move one to another place before the guests arrive.",
    );
    expect(words("booked_while_closed", "en", FACTS["booked_while_closed"]).title).toBe(
      "Casa do Largo was booked while it was closed: 29 Dec",
    );
  });
  it("names the site that has one of the guests, for nobody here can move them", () => {
    const one = { ...FACTS["double_booking"], bookings: "b1", site: "Vrbo", calendar: "l1" };
    for (const [locale, site] of [
      ["en", "Vrbo"],
      ["fr", "Vrbo"],
      ["ar", "\u2068Vrbo\u2069"],
    ] as const) {
      expect(words("double_booking", locale, one).detail).toContain(site);
      expect(words("double_booking", locale, { ...one, bookings: "" }).detail).not.toContain(
        "Vrbo",
      );
    }
    expect(words("double_booking", "en", { ...one, bookings: "" }).detail).toBe(
      "Two other sites sold the same nights. Cancel one of the stays there.",
    );
  });
  it("names a booking the calendar has not got by what of it could be read", () => {
    const whole = FACTS["booking_not_taken"]!;
    expect(words("booking_not_taken", "en", whole)).toEqual({
      title: "Casa do Largo: a booking is missing from your calendar, Fri 12 → Mon 15 Mar",
      detail:
        "It is from Booking.com (\u20664021337\u2069), and we could not read it. We try again every minute. Until then keep these nights closed, so nobody else books them.",
    });
    expect(words("booking_not_taken", "en", { ...whole, what: "cancelled" })).toMatchObject({
      title: "Casa do Largo: a cancellation is missing here, Fri 12 → Mon 15 Mar",
      detail: expect.stringMatching(/Until then the nights look booked here\.$/) as string,
    });
    // nothing of it could be read but that there is one
    for (const [locale, title, detail] of [
      ["en", /: a booking is missing from your calendar$/, /^We could not read it\. We try/],
      [
        "fr",
        /: une réservation manque dans votre calendrier$/,
        /^Nous n’avons pas pu la lire\. Nous/,
      ],
      ["ar", /: حجز غير موجود في تقويمك$/, /^تعذّرت علينا قراءته\. نعيد/],
    ] as const) {
      const said = words("booking_not_taken", locale, { place: "Casa do Largo", what: "new" });
      expect(said.title).toMatch(title);
      expect(said.detail).toMatch(detail);
    }
  });
  it("says how many bookings another program took first", () => {
    const one = { ...FACTS["bookings_taken_elsewhere"], count: 1 };
    expect(words("bookings_taken_elsewhere", "en", one)).toMatchObject({
      title: "Casa do Largo: a booking had not reached us",
      detail: expect.stringMatching(/^It is in your calendar now\./) as string,
    });
    expect(words("bookings_taken_elsewhere", "en", FACTS["bookings_taken_elsewhere"]).title).toBe(
      "Casa do Largo: 3 bookings had not reached us",
    );
  });
  it("has a name for every kind there is, in every language", () => {
    for (const { alertsPage } of Object.values(LANGUAGES))
      for (const type of ALERT_TYPES) expect(alertsPage.types).toHaveProperty(type);
  });
  it("says of a stay that changed after the statement went out that the next one puts it right", () => {
    const changed = { ...FACTS["statement_mismatch"], nextMinor: -1_950 };
    expect(words("statement_mismatch", "en", changed)).toEqual({
      title: "Casa do Largo, 2026-11: a stay has changed since the owner statement went out",
      detail:
        "Statement: €1,200. The same nights are worth €1,180.50 now. The next statement to the owner carries the difference.",
    });
    expect(words("statement_mismatch", "fr", changed).title).toContain("a changé depuis");
    expect(words("statement_mismatch", "ar", changed).detail).toContain("كشف المالك التالي");
  });
  it("says of a place with one room which nights are free, never 'under 40 %'", () => {
    const one = { ...FACTS["low_occupancy"], count: 3, rooms: 1 };
    expect(words("low_occupancy", "en", one)).toEqual({
      title: "Casa do Largo: 3 nights of the coming week still free",
      detail: "29 Dec and 30 Dec. A lower price or a shorter minimum stay may fill them.",
    });
    expect(words("low_occupancy", "fr", one).title).toContain("encore libres");
  });
  it("says how often a quiet channel used to bring a booking, when that is known", () => {
    const quiet = { ...FACTS["zero_booking_channel"], usual: 3 };
    expect(words("zero_booking_channel", "en", quiet).detail).toBe(
      "It used to bring one every 3 days. Usually something is wrong with the listing or the connection.",
    );
    expect(words("zero_booking_channel", "fr", { ...quiet, usual: 1 }).detail).toContain(
      "une chaque jour",
    );
    expect(words("zero_booking_channel", "ar", quiet).detail).toContain("كل 3 أيام");
  });
  it("tells nights that went wrong from changes still on their way", () => {
    expect(words("sync_degraded", "en", FACTS["sync_degraded"]).title).toBe(
      "Casa do Largo: 4 nights are not right on a channel",
    );
    expect(
      words("sync_degraded", "en", { place: "Loft", failed: 0, conflicted: 0, pending: 1 }).title,
    ).toBe("Loft: 1 change waits to be sent to the channels");
  });
  it("is sure of a guest nobody wants back, unless only the name is the same", () => {
    const booked = FACTS["barred_guest_booked"]!;
    expect(words("barred_guest_booked", "en", booked).title).toBe(
      "Casa do Largo: a guest you do not want back has booked, Fri 12 → Mon 15 Mar",
    );
    expect(words("barred_guest_booked", "en", { ...booked, by: "name" })).toEqual({
      title:
        "Casa do Largo: somebody with the name of a guest you do not want back has booked, Fri 12 → Mon 15 Mar",
      detail: "It may be somebody else. Compare the two on the reservation.",
    });
    expect(words("barred_guest_refused", "fr", FACTS["barred_guest_refused"]).detail).toMatch(
      /, le 1er mars\. /,
    );
  });
  it("keeps the stored words of an older alert, or one it has no sentence for", () => {
    const stored = { title: "stored title", detail: "stored detail" };
    expect(words("low_occupancy", "fr", null)).toEqual(stored);
    expect(words("something_new", "fr", { count: 1 })).toEqual(stored);
  });
});
