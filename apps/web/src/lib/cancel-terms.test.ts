import { describe, expect, it } from "vitest";
import { createTranslator } from "next-intl";
import type { CancellationPolicy } from "@pms/core";
import en from "@/messages/en.json";
import fr from "@/messages/fr.json";
import ar from "@/messages/ar.json";
import { guestTerms } from "./cancel-terms";

const LANGUAGES = { en, fr, ar } as const;
const read = (
  policy: CancellationPolicy,
  arrival: string | null,
  locale: keyof typeof LANGUAGES = "en",
) =>
  guestTerms(
    policy,
    { arrival, today: "2026-12-29" },
    createTranslator({
      locale,
      messages: LANGUAGES[locale],
      namespace: "book",
    }) as unknown as Parameters<typeof guestTerms>[2],
    locale,
  );
const flexible = (lateFeePercent = 100): CancellationPolicy => ({
  type: "flexible",
  freeUntilDaysBefore: 3,
  lateFeePercent,
});

describe("what a guest reads about cancelling before they book (spec 10 BE-14)", () => {
  it("names the last free day while there is one", () => {
    expect(read(flexible(), "2027-01-04")).toEqual({
      short: "Free cancellation until 1 Jan",
      full: "free until 1 Jan, then the full stay is kept.",
    });
    // the last free day itself still counts
    expect(read(flexible(), "2027-01-01").short).toBe("Free cancellation until 29 Dec");
    expect(read(flexible(), null).short).toContain("until 3 days before arrival");
  });

  it("says what they would lose when that day has passed, never a day behind them", () => {
    for (const locale of ["en", "fr", "ar"] as const) {
      const { short, full } = read(flexible(50), "2026-12-31", locale);
      expect(full).toBe(short);
      expect(short, locale).toContain("50");
      expect(short, locale).not.toMatch(/28|book\./);
    }
    expect(read(flexible(), "2026-12-30").full).toBe("If you cancel, the full stay is kept");
    expect(read({ type: "first_night" }, "2026-12-30").short).toContain("first night");
  });
});
