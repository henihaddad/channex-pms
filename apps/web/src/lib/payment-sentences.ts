import { paymentDays, planDeposit, type Quote } from "@pms/core";
import { dayInText, dayMonth, exactMoney } from "@/lib/format";
import { listWords } from "@/lib/nights";

/** What both `getTranslations("book")` and `useTranslations("book")` can do. */
export type SayBook = (key: string, values?: Record<string, string | number>) => string;

/** The words below, for a page that sends them to the browser. */
export const PAYMENT_SENTENCE_KEYS = [
  "payPart",
  "payPartArrival",
  "payByHand",
  "payLater",
  "payLaterOnPage",
  "payRestArrival",
  "keepCardPay",
  "keepCardOnly",
  "keepCardGuarantee",
  "keepCardGuaranteePay",
  "depositHold",
  "depositCharge",
  "depositByHand",
  "cardSafe",
] as const;

/** The deposit a stay asks for, as the guest reads it when they book: how, from when, and back. */
export function depositSentence(
  d: {
    amountMinor: number;
    /** Null when no card can be charged here: the host settles it by hand. */
    how: "hold" | "charge" | null;
    /** The first day it can be left. */
    from: string;
  },
  currency: string,
  say: SayBook,
  locale: string,
): string {
  const key = { hold: "depositHold", charge: "depositCharge" };
  return say(d.how ? key[d.how] : "depositByHand", {
    amount: exactMoney(d.amountMinor, currency, locale),
    date: dayInText(d.from, locale),
  });
}

/**
 * What a guest reads about paying right above the button that agrees to it (spec 10 §10.4c): what
 * is taken today, what comes later and from where, and the deposit. The checkout says it, and the
 * plan editor shows the very same words while a host writes the plan.
 */
export function paymentSentences(i: {
  quote: Pick<
    Quote,
    "currency" | "totalMinor" | "dueNowMinor" | "plan" | "byHand" | "keepCard" | "deposit"
  >;
  stay: { today: string; arrival: string; departure: string };
  cards: {
    /** A card can be charged at all. */
    online: boolean;
    /** An amount can be blocked without taking it. */
    holds: boolean;
    /** The card is typed on the processor's own page. */
    redirect: boolean;
  };
  say: SayBook;
  locale: string;
}): {
  lines: string[];
  /** The card is asked for: it pays now, or stands for what comes later. */
  takesCard: boolean;
  days: ReturnType<typeof paymentDays>;
} {
  const { quote: q, stay, cards, say, locale } = i;
  const days = paymentDays(q, stay);
  const cash = (minor: number) => exactMoney(minor, q.currency, locale);
  const later = days.later.map((d) =>
    say("payPart", { amount: cash(d.amountMinor), date: dayMonth(d.on, locale) }),
  );
  const cardWords = listWords(later, locale);
  // "€72.80 on 28 November and €20.00 on arrival": everything still to come
  const laterWords = listWords(
    [
      ...later,
      ...(days.arrivalMinor > 0
        ? [say("payPartArrival", { amount: cash(days.arrivalMinor) })]
        : []),
    ],
    locale,
  );
  const takesCard = q.dueNowMinor > 0 || Boolean(q.keepCard);
  const deposit =
    q.deposit && planDeposit({ terms: q.deposit, ...stay, canHold: cards.online && cards.holds });
  const lines = [
    q.byHand && days.nowMinor > 0
      ? say("payByHand", { amount: cash(days.nowMinor) })
      : !takesCard && laterWords
        ? say(cards.online && later.length > 0 ? "payLaterOnPage" : "payLater", {
            what: laterWords,
          })
        : null,
    // paying is the guest's yes to it, so it stands right above the button
    q.keepCard
      ? cardWords
        ? say(q.dueNowMinor > 0 ? "keepCardPay" : "keepCardOnly", { what: cardWords })
        : say(q.dueNowMinor > 0 ? "keepCardGuaranteePay" : "keepCardGuarantee")
      : null,
    takesCard && days.arrivalMinor > 0
      ? say("payRestArrival", { amount: cash(days.arrivalMinor) })
      : null,
    q.deposit && deposit
      ? depositSentence(
          {
            amountMinor: q.deposit.amountMinor,
            how: cards.online ? deposit.how : null,
            from: deposit.open ? stay.today : deposit.opensOn,
          },
          q.currency,
          say,
          locale,
        )
      : null,
    takesCard && !cards.redirect ? say("cardSafe") : null,
  ].filter((x) => x !== null);
  return { lines, takesCard, days };
}
