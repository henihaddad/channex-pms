import { describe, expect, it } from "vitest";
import type { AlertFacts } from "@pms/core";
import { nightsWords } from "@/lib/nights";
import { LOCALES, say } from "@/test/say";
import { alertWords } from "./words";

const FACTS: Record<string, AlertFacts> = {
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
};
const words = (type: string, locale: string, facts = FACTS[type]!) =>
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

  it("falls back on what was stored: an old alert has no facts, a new kind no words yet", () => {
    expect(words("low_occupancy", "fr", {}).title).toBe("stored title");
    expect(words("something_new", "en", { n: 1 })).toEqual({
      title: "stored title",
      detail: "stored detail",
    });
  });
});
