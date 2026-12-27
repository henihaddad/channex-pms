import { describe, expect, it } from "vitest";
import { createTranslator } from "next-intl";
import { RULE_TEMPLATES, ruleTemplate, type RuleCondition } from "@pms/core";
import en from "@/messages/en.json";
import fr from "@/messages/fr.json";
import ar from "@/messages/ar.json";
import { signedPercent } from "@/lib/format";
import { actionWords, conditionWords, nightsWords, type Say } from "./words";

const say = (locale: string): Say =>
  createTranslator({
    locale,
    messages: { en, fr, ar }[locale] as unknown as typeof en,
    namespace: "priceRules",
    // a phrase that cannot be put together is a bug, not a key on the screen
    onError: (e) => {
      throw e;
    },
  }) as unknown as Say;
const words = (c: RuleCondition, locale = "en") => conditionWords(c, say(locale), locale);

describe("a price rule in words", () => {
  it("says when it counts", () => {
    expect(words({ kind: "weekday", days: ["sa", "fr"] })).toBe("Friday and Saturday nights");
    expect(words({ kind: "weekday", days: ["mo", "tu", "we", "th", "fr", "sa", "su"] })).toBe(
      "Every night",
    );
    expect(words({ kind: "lead_time", minDays: null, maxDays: 5 })).toBe("The next 5 days");
    expect(words({ kind: "lead_time", minDays: 120, maxDays: null })).toBe(
      "Nights 120 days away or more",
    );
    expect(words({ kind: "lead_time", minDays: 3, maxDays: 9 })).toBe("Nights 3 to 9 days away");
    expect(words({ kind: "dates", from: "2026-06-15", to: "2026-09-15", yearly: true })).toBe(
      "15 Jun to 15 Sept, every year",
    );
    expect(words({ kind: "dates", from: "2026-12-28", to: "2027-01-03", yearly: false })).toBe(
      "28 Dec 2026 to 3 Jan 2027",
    );
    expect(
      words({ kind: "occupancy", measure: "around", minPct: 75, maxPct: null, withinDays: 60 }),
    ).toBe("75% or more booked in the two weeks around, next 60 days");
    expect(words({ kind: "gap", maxNights: 3 })).toBe("Up to 3 free nights between two bookings");
    expect(
      words({
        kind: "weekday",
        days: ["fr"],
        during: { from: "2026-06-01", to: "2026-08-31", yearly: true },
      }),
    ).toBe("Friday nights, 1 Jun to 31 Aug, every year");
  });

  it("says what it does", () => {
    const act = (key: (typeof RULE_TEMPLATES)[number]) => {
      const r = ruleTemplate(key, "2026-12-27");
      return actionWords(r.action, r.condition.kind, say("en"), "en");
    };
    expect(act("weekend")).toEqual({ price: "+12%", stay: null });
    expect(act("last_minute")).toEqual({ price: "−15%", stay: "stays from 1 night" });
    expect(act("season").stay).toBe("at least 3 nights");
    expect(act("gap").stay).toBe("stays that fit the gap");
    expect(signedPercent(750, "en")).toBe("+7.5%");
  });

  it("every ready-made rule reads in every language", () => {
    for (const locale of ["en", "fr", "ar"])
      for (const key of RULE_TEMPLATES) {
        const r = ruleTemplate(key, "2026-12-27");
        const when = conditionWords(r.condition, say(locale), locale);
        expect(when.length).toBeGreaterThan(5);
        expect(when).not.toMatch(/[{}]|priceRules/);
        expect(actionWords(r.action, r.condition.kind, say(locale), locale).price).toMatch(/\S/);
      }
  });

  it("nights read as a range, with the month once when both ends share it", () => {
    expect(nightsWords({ from: "2027-01-01", to: "2027-01-01" }, "en")).toMatch(/^Fri,? 1 Jan$/);
    expect(nightsWords({ from: "2027-01-01", to: "2027-01-02" }, "en")).toMatch(
      /^Fri,? 1\D+Sat,? 2 Jan$/,
    );
  });
});
