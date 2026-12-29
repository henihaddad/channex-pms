import type { Quote } from "@pms/core";
import { dayMonth, exactMoney, listed } from "./format";

/** What both `getTranslations("book")` and `useTranslations("book")` can do. */
export type SayBook = (key: string, values?: Record<string, string | number>) => string;

/** The words below, for a page that sends them to the browser. */
export const PAYMENT_SENTENCE_KEYS = [
  "payNothingNow",
  "payPartNow",
  "payAllNow",
  "payByHand",
  "payPart",
  "restFromCard",
  "restByLink",
  "restByHand",
  "cardKept",
  "restOnSite",
  "partOnSite",
  "paymentHint",
] as const;

/**
 * What a guest reads about paying right above the button that agrees to it (spec 10 §10.4c, BE-1):
 * what is taken today, what comes on which day and from where, and what is left for the arrival.
 * The checkout says it, and the plan editor shows the very same sentences while a host writes the
 * plan, so the example cannot promise something else.
 */
export function paymentSentences(i: {
  quote: Pick<
    Quote,
    "currency" | "totalMinor" | "dueNowMinor" | "byHandMinor" | "later" | "onSiteMinor"
  >;
  cards: {
    /** A card can be charged at all. */
    online: boolean;
    /** This booking's card is kept, for the later payments or as the guarantee. */
    kept: boolean;
    /** The card is typed on the processor's own page. */
    redirect: boolean;
  };
  say: SayBook;
  locale: string;
}): string[] {
  const { quote: q, cards, say, locale } = i;
  const cash = (minor: number) => exactMoney(minor, q.currency, locale);
  const later = listed(
    q.later.map((l) =>
      say("payPart", { amount: cash(l.amountMinor), date: dayMonth(l.dueOn, locale) }),
    ),
    locale,
  );
  const now = () => {
    if (q.byHandMinor > 0) return say("payByHand", { amount: cash(q.byHandMinor) });
    if (q.dueNowMinor === 0) return say("payNothingNow");
    const due = cash(q.dueNowMinor);
    return say(q.dueNowMinor < q.totalMinor ? "payPartNow" : "payAllNow", { due });
  };
  const rest = () => {
    if (q.later.length === 0) return null;
    if (!cards.online) return say("restByHand", { what: later });
    return cards.kept
      ? say("restFromCard", { what: later })
      : say("restByLink", { what: later, count: q.later.length });
  };
  const there = () => {
    if (q.onSiteMinor === 0) return null;
    return q.onSiteMinor === q.totalMinor
      ? say("restOnSite")
      : say("partOnSite", { amount: cash(q.onSiteMinor) });
  };
  return [
    now(),
    rest(),
    cards.kept && q.later.length === 0 ? say("cardKept") : null,
    there(),
    (q.dueNowMinor > 0 || cards.kept) && !cards.redirect ? say("paymentHint") : null,
  ].filter((x) => x !== null);
}
