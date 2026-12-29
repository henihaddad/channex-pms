import { describe, expect, it } from "vitest";
import { createTranslator } from "next-intl";
import { guestFigures, type GuestStay } from "@pms/core";
import type { GuestListRow } from "@pms/db";
import ar from "@/messages/ar.json";
import en from "@/messages/en.json";
import fr from "@/messages/fr.json";
import {
  asSide,
  cameOf,
  fromWords,
  guestLine,
  nameOf,
  whenWords,
  worthWords,
  type T,
} from "./words";

const TODAY = "2026-12-28";
const stay = (arrivalDate: string, departureDate: string, over: Partial<GuestStay> = {}) => ({
  ...{ status: "new", nobodyCame: false, currency: "EUR", totalMinor: 40_000 },
  ...{ otaName: "Airbnb", bookedOn: "2026-01-01", arrivalDate, departureDate },
  ...over,
});
const GONE = stay("2026-12-03", "2026-12-07");
const LONG_GONE = stay("2024-03-02", "2024-03-06");
const HERE = stay("2026-12-26", "2026-12-30");
const COMING = stay("2027-01-14", "2027-01-17");
const CANCELLED = stay("2026-11-01", "2026-11-04", { status: "cancelled" });
const MISSED = stay("2026-10-01", "2026-10-03", { nobodyCame: true });

const figures = (...stays: GuestStay[]) => guestFigures(stays, TODAY);
const guest = (over: Partial<GuestListRow> = {}): GuestListRow => ({
  ...{ id: "g", name: "Ana Silva", country: "PT", language: "pt", hasEmail: true, hasPhone: true },
  ...{ figures: figures(LONG_GONE, GONE), properties: ["Loft"], bookingId: "b", rating: null },
  ...{ note: null, barred: false, news: false, ...over },
});

const TEXTS = { en, fr, ar };
/** The `guests` texts of a language; a missing one, or one without its values, fails the test. */
const t = (locale: keyof typeof TEXTS = "en"): T =>
  createTranslator({
    ...{ locale, messages: TEXTS[locale], namespace: "guests" },
    onError: (e) => {
      throw e;
    },
  }) as unknown as T;
const when = (...stays: GuestStay[]) => whenWords(figures(...stays), TODAY, t(), "en");
const came = (...stays: GuestStay[]) => cameOf(figures(...stays), t());

describe("a guest in one line (spec 08 §8.12)", () => {
  it("says where they are in their stays", () => {
    expect(when(GONE, HERE, COMING)).toBe("Here now");
    expect(when(GONE, COMING)).toBe("Arrives 14 Jan 2027");
    // the day they left, not the day they came
    expect(when(GONE)).toBe("Last here 7 Dec");
    expect(when(LONG_GONE)).toBe("Last here 6 Mar 2024");
    expect(when(CANCELLED)).toBe("Cancelled before coming");
    expect(when(MISSED)).toBe("Did not come");
    expect(when()).toBe("No booking yet");
  });

  it("says what came of their bookings, and nothing about what did not happen", () => {
    expect(came(LONG_GONE, GONE)).toBe("8 nights");
    expect(came(GONE, COMING, CANCELLED, MISSED)).toBe(
      "7 nights · 1 to come · 1 cancelled · 1 no-show",
    );
    // nobody needs to read that a first stay is to come
    expect(came(COMING)).toBe("3 nights");
    expect(came(CANCELLED)).toBe("1 cancelled");
  });

  it("tells two guests of one name apart", () => {
    const line = (g: GuestListRow, locale: keyof typeof TEXTS = "en") =>
      guestLine(g, TODAY, t(locale), locale);
    expect(line(guest())).toBe("2 stays · Last here 7 Dec · Portugal");
    expect(line(guest({ country: null, figures: figures(HERE) }))).toBe("1 stay · Here now");
    expect(line(guest(), "fr")).toBe("2 séjours · Dernier départ le 7 déc. · Portugal");
    expect(asSide(guest(), TODAY, t(), "en")).toEqual({
      ...{ id: "g", name: "Ana Silva", line: "2 stays · Last here 7 Dec · Portugal" },
    });
    expect(fromWords(guest(), t(), "en")).toBe("Portugal · speaks Portuguese");
    expect(fromWords(guest({ country: null, language: null }), t(), "en")).toBe("");
  });

  it("adds no two currencies up", () => {
    const f = figures(GONE, stay("2026-06-01", "2026-06-03", { currency: "JPY" }), COMING);
    expect(worthWords(f, "en")).toBe("€800 + ¥40,000");
    expect(worthWords(figures(), "en")).toBe("—");
  });

  it.each(["en", "fr", "ar"] as const)("has words for everybody in %s", (locale) => {
    for (const some of [[], [GONE], [HERE], [COMING], [CANCELLED], [MISSED], [GONE, MISSED]]) {
      const g = guest({ name: "", figures: figures(...some) });
      expect(nameOf(g, t(locale))).not.toBe("");
      expect(guestLine(g, TODAY, t(locale), locale)).not.toMatch(/undefined|NaN|\{/);
      cameOf(g.figures, t(locale));
    }
  });
});
