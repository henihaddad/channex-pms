import { describe, expect, it } from "vitest";
import { ALERT_TYPES, type AlertFacts, type AlertType } from "@pms/core";
import { nightsWords } from "@/lib/nights";
import { LOCALES, say } from "@/test/say";
import { alertWords } from "./words";

const SOLD = { channel: "booking_com", arrival: "2027-03-12", departure: "2027-03-15" };
/** What each kind says its sentence from; nothing raises the one that is missing here yet. */
const FACTS: Record<Exclude<AlertType, "pickup_behind_stly">, AlertFacts> = {
  low_occupancy: { nights: ["2026-12-28", "2026-12-29", "2027-01-02"], pct: 40 },
  cancellation_spike: { channel: "booking_com", cancelled: 3, pct: 25, usual: 5 },
  zero_booking_channel: { channel: "airbnb", days: 29 },
  sync_degraded: { failed: 2, differ: 1, waiting: 40 },
  unacked_bookings: { n: 2, minutes: 31 },
  sla_breaches: { n: 8 },
  review_score_drop: { recent: "7.9", usual: "9.1" },
  statement_mismatch: {
    period: "2026-11",
    statementMinor: 124_000,
    reportMinor: 118_050,
    currency: "EUR",
  },
  rate_import_pending: { from: "PriceLabs", changes: 12, refused: 1, held: 0 },
  double_booking: { stays: 2, nights: ["2027-03-12", "2027-03-13"], bookings: ["a", "b"] },
  booked_while_closed: { stays: 1, nights: ["2027-03-12"], bookings: ["a"] },
  booking_not_taken: {
    what: "new",
    channel: "booking_com",
    code: "4021337",
    arrival: "2027-03-12",
    departure: "2027-03-15",
  },
  bookings_taken_elsewhere: { n: 3, last: "2027-03-12" },
  no_show_not_told: { ...SOLD, last: "2027-03-16" },
  channel_not_told: {
    ...{ ...SOLD, report: "no_show", why: "refused" },
    answer: "The reservation is overbooked",
  },
  card_not_replaced: SOLD,
  barred_guest_booked: { ...SOLD, by: "guest" },
  barred_guest_refused: { arrival: "2027-03-12", departure: "2027-03-15", on: "2027-03-01" },
};
const words = (type: string, locale: string, facts = FACTS[type as keyof typeof FACTS]) =>
  alertWords(
    { type, facts, title: "stored title", detail: "stored detail" },
    say("alertsPage", locale),
    locale,
  );

describe("an alert in words", () => {
  it("says every kind in every language from its facts", () => {
    for (const type of Object.keys(FACTS))
      for (const locale of LOCALES) {
        const { title, detail } = words(type, locale);
        for (const text of [title, detail]) {
          expect(text.length, `${type} ${locale}`).toBeGreaterThan(5);
          expect(text, `${type} ${locale}`).not.toMatch(/stored|[{}]|undefined|NaN|null|_/);
        }
      }
  });

  it("has a name for every kind there is", () => {
    for (const locale of LOCALES)
      for (const type of ALERT_TYPES)
        expect(
          say("alertsPage", locale)(`types.${type}`).length,
          `${type} ${locale}`,
        ).toBeGreaterThan(3);
  });

  it("writes nights, channels, shares and money as people do", () => {
    expect(words("low_occupancy", "en")).toEqual({
      title: "3 of the next 7 nights are nearly empty",
      detail: `Less than 40% booked: ${nightsWords({ from: "2026-12-28", to: "2026-12-29" }, "en")} and Sat 2 Jan. A lower price or a shorter minimum stay may fill them.`,
    });
    expect(words("zero_booking_channel", "fr").title).toBe(
      "Aucune réservation Airbnb depuis 29 jours",
    );
    expect(words("cancellation_spike", "en").title).toBe(
      "25% of recent Booking.com reservations were cancelled",
    );
    expect(words("statement_mismatch", "en")).toEqual({
      title: "The November 2026 owner statement differs from the revenue report",
      detail: "The statement says €1,240, the report €1,180.50. Check it before you pay the owner.",
    });
  });

  it("names the missing reservation by what of it could be read", () => {
    const whole = FACTS.booking_not_taken;
    expect(words("booking_not_taken", "en")).toEqual({
      title: "Reservation not in your calendar: Fri 12 → Mon 15 Mar",
      detail:
        "It is from Booking.com (\u20664021337\u2069), and we could not read it. We try again every minute. Until then keep these nights closed, so nobody else books them.",
    });
    expect(words("booking_not_taken", "en", { ...whole, what: "cancelled" })).toMatchObject({
      title: "Cancellation not taken over: Fri 12 → Mon 15 Mar",
      detail: expect.stringMatching(/Until then the nights look booked here\.$/) as string,
    });
    // nothing of it could be read but that there is one
    for (const [locale, title, detail] of [
      ["en", "Reservation not in your calendar", /^We could not read it\. We try/],
      ["fr", "Réservation absente de votre calendrier", /^Nous n’avons pas pu la lire\. Nous/],
      ["ar", "حجز غير موجود في تقويمك", /^تعذّرت علينا قراءته\. نعيد/],
    ] as const) {
      const said = words("booking_not_taken", locale, { what: "new" });
      expect(said.title).toBe(title);
      expect(said.detail).toMatch(detail);
    }
    // a channel we have no name for is not called "Other"
    expect(words("booking_not_taken", "en", { what: "new", channel: "other" }).detail).toMatch(
      /^We could not read it/,
    );
  });

  it("says how many reservations another program took first", () => {
    expect(words("bookings_taken_elsewhere", "en", { n: 1, last: "2027-03-12" })).toMatchObject({
      title: "A reservation had not reached us",
      detail: expect.stringMatching(/^It is in your calendar now\./) as string,
    });
    expect(words("bookings_taken_elsewhere", "en").title).toBe("3 reservations had not reached us");
  });

  it("says what a channel does not know, or did not take in, about which stay", () => {
    expect(words("no_show_not_told", "en")).toEqual({
      title: "Booking.com does not know about a no-show: Fri 12 → Mon 15 Mar",
      detail:
        "Tell Booking.com by Tue 16 Mar, or you pay commission as if the guest had stayed. One press on the reservation does it.",
    });
    expect(words("card_not_replaced", "fr").title).toBe(
      "Aucune autre carte reçue pour une réservation\u00a0: ven. 12 → lun. 15 mars",
    );
    const refused = FACTS.channel_not_told;
    const titles = ["no_show", "invalid_card", "cancel_invalid_card"].map(
      (report) => words("channel_not_told", "en", { ...refused, report }).title.split(":")[0],
    );
    expect(titles).toEqual([
      "Booking.com did not take in a no-show",
      "Booking.com did not ask for another card",
      "Booking.com did not cancel because of the card",
    ]);
    for (const locale of LOCALES) {
      const said = words("channel_not_told", locale).detail;
      expect(said).toContain("\u2068The reservation is overbooked\u2069");
      const silent = words("channel_not_told", locale, { ...refused, why: "late", answer: "" });
      expect(silent.detail).not.toMatch(/[“«]/);
    }
  });

  it("is sure of a guest nobody wants back, unless only the name is the same", () => {
    expect(words("barred_guest_booked", "en").title).toBe(
      "A guest you do not want back has booked: Fri 12 → Mon 15 Mar",
    );
    expect(
      words("barred_guest_booked", "en", { ...FACTS.barred_guest_booked, by: "name" }),
    ).toEqual({
      title:
        "Somebody with the name of a guest you do not want back has booked: Fri 12 → Mon 15 Mar",
      detail: "It may be somebody else. Compare the two on the reservation.",
    });
    expect(words("barred_guest_refused", "fr").detail).toMatch(/, le lun\. 1 mars\. /);
  });

  it("falls back on what was stored: an old alert has no facts, a new kind no words yet", () => {
    expect(words("low_occupancy", "fr", {}).title).toBe("stored title");
    expect(words("something_new", "en", { n: 1 })).toEqual({
      title: "stored title",
      detail: "stored detail",
    });
  });
});
