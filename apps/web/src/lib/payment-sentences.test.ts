import { describe, expect, it } from "vitest";
import { createTranslator } from "next-intl";
import type { DepositNow } from "@pms/jobs";
import en from "@/messages/en.json";
import fr from "@/messages/fr.json";
import ar from "@/messages/ar.json";
import { depositSentence } from "./deposit-words";
import { paymentSentences, type SayBook } from "./payment-sentences";

const LANGUAGES = { en, fr, ar } as const;
type Language = keyof typeof LANGUAGES;
type Facts = Parameters<typeof paymentSentences>[0];

/** Three nights from the second Friday of March, booked in January: €600, and a deposit of €200. */
const read = (
  cards: Partial<Facts["cards"]> = {},
  { departure = "2027-03-15", locale = "en" as Language, deposit = true } = {},
) =>
  paymentSentences({
    quote: {
      currency: "EUR",
      totalMinor: 60_000,
      dueNowMinor: 0,
      byHandMinor: 0,
      later: [],
      onSiteMinor: 60_000,
      deposit: deposit ? { amountMinor: 20_000, opensDaysBefore: 2, returnDaysAfter: 1 } : null,
    },
    stay: { arrival: "2027-03-12", departure, today: "2027-01-08" },
    cards: { online: true, kept: true, redirect: false, holds: true, ...cards },
    say: createTranslator({
      locale,
      messages: LANGUAGES[locale],
      namespace: "book",
    }) as unknown as SayBook,
    locale,
  });
const about = (sentences: string[]) => sentences.filter((s) => s.includes("€200.00"));

describe("what a guest reads about a damage deposit before they book (spec 08 §8.9b)", () => {
  it("says the day, whether money is taken, and that it comes back", () => {
    // on a card they leave, as late as the block lasts until it goes back
    expect(about(read())).toEqual([
      "On 12 Mar we also block a damage deposit of €200.00 on this card. It is not taken, and we let it go after your stay if nothing is damaged.",
    ]);
    // a bank would not keep it blocked for ten nights
    expect(about(read({}, { departure: "2027-03-22" }))[0]).toContain(
      "On 10 Mar we also take a damage deposit of €200.00 from this card. It goes back",
    );
    // without a card, by the link, from the first day they can
    expect(about(read({ kept: false }))[0]).toContain("From 10 Mar you also leave");
    expect(about(read({ kept: false }))[0]).toContain("only blocked on your card");
    expect(about(read({ kept: false, holds: false }))[0]).toContain("It goes back to your card");
    // and where no card can be charged, with the host
    expect(about(read({ online: false, kept: false }))[0]).toContain("with your host");
    expect(about(read({}, { deposit: false }))).toEqual([]);
  });

  it("ends every sentence with one full stop, also after a month cut short", () => {
    const now = (state: DepositNow["state"], how: DepositNow["how"]): DepositNow => ({
      id: "d1",
      state,
      how,
      byCard: false,
      amountMinor: 20_000,
      currency: "EUR",
      opensOn: "2026-12-28",
      returnOn: "2026-12-30",
      keptMinor: 5_000,
      reason: "A lamp",
    });
    let seen = 0;
    for (const locale of ["en", "fr", "ar"] as const) {
      const say = createTranslator({
        locale,
        messages: LANGUAGES[locale],
        namespace: "deposit",
      }) as unknown as Parameters<typeof depositSentence>[1];
      const all = [
        ...read({}, { locale }),
        ...(["early", "open", "held", "returned"] as const).flatMap((state) =>
          (["hold", "charge", "hand"] as const).map((how) =>
            depositSentence(now(state, how), say, locale),
          ),
        ),
        ...(["settling", "kept", "part_kept", "closed"] as const).map((state) =>
          depositSentence(now(state, "hold"), say, locale),
        ),
      ];
      for (const s of all) {
        expect(s, locale).not.toMatch(/\.\.|^(book|deposit)\.\w|\{/);
        seen++;
      }
    }
    expect(seen).toBeGreaterThan(50);
  });
});
