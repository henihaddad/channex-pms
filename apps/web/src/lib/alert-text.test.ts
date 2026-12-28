import { describe, expect, it } from "vitest";
import { createTranslator } from "next-intl";
import type { AlertParams } from "@pms/core";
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
  rate_import_pending: { provider: "PriceLabs", count: 4, nights: 90, refused: 1, held: 2 },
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
  it("keeps the stored words of an older alert, or one it has no sentence for", () => {
    const stored = { title: "stored title", detail: "stored detail" };
    expect(words("low_occupancy", "fr", null)).toEqual(stored);
    expect(words("something_new", "fr", { count: 1 })).toEqual(stored);
  });
});
