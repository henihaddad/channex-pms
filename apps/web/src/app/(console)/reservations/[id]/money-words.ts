import { cardRefusal } from "@pms/core";
import type { StaffMoneyView } from "@pms/jobs";
import { capital, dayInText, dayMonth, exactMoney } from "@/lib/format";

/**
 * A stay's money in the words of the person at the desk (spec 08 §8.9; persona: front office): where
 * it stands in one line, and what happens next, by itself or by them. Pure, so that no sentence can
 * promise what the hourly job does not do.
 */

/** How money goes from hand to hand here: what the desk can choose when no processor is involved. */
export const handWay = (method: string | undefined): "cash" | "bank_transfer" | "card" =>
  method === "card" || method === "bank_transfer" ? method : "cash";

/** What `getTranslations("reservations.money")` can do. */
export type SayMoney = (key: string, values?: Record<string, string | number>) => string;

/** Refunds the card processor has yet to confirm: no longer to be given back, not yet given. */
const sendingMinor = (m: Pick<StaffMoneyView, "moves">): number =>
  m.moves.reduce((n, x) => n + (x.state === "sending" ? -x.amountMinor : 0), 0);

/** What somebody here still has to give back. */
export const leftToGiveBack = (m: Pick<StaffMoneyView, "balance" | "moves">): number =>
  m.balance.kind === "back" ? Math.max(0, m.balance.backMinor - sendingMinor(m)) : 0;

export interface Headline {
  state: "channel" | "paid" | "back" | "late" | "today" | "later" | "none";
  color: "success" | "warning" | "danger" | "default";
  text: string;
}

/** The chip on the card: one state, one amount. */
export function headline(
  m: StaffMoneyView,
  channel: string,
  say: SayMoney,
  locale: string,
): Headline {
  const cash = (minor: number) => exactMoney(minor, m.currency, locale);
  const { balance, owed } = m;
  if (balance.kind === "ota")
    return { state: "channel", color: "success", text: say("chip.channel", { channel }) };
  if (balance.kind === "back") {
    const left = leftToGiveBack(m);
    return left > 0
      ? { state: "back", color: "warning", text: say("chip.back", { amount: cash(left) }) }
      : {
          state: "paid",
          color: "default",
          text: say("chip.sending", { amount: cash(sendingMinor(m)) }),
        };
  }
  if (balance.kind === "paid") return { state: "paid", color: "success", text: say("chip.paid") };
  if (balance.kind === "none") return { state: "none", color: "default", text: say("chip.none") };
  if (owed.nowMinor > 0) {
    const amount = cash(owed.nowMinor);
    return owed.since !== null && owed.since < m.today
      ? {
          state: "late",
          color: "danger",
          text: say("chip.late", { amount, date: dayMonth(owed.since, locale) }),
        }
      : { state: "today", color: "warning", text: say("chip.today", { amount }) };
  }
  return {
    state: "later",
    color: "default",
    text: say("chip.later", { amount: cash(balance.dueMinor) }),
  };
}

/** Why nobody is asked by themselves, and what to do about it. */
const quietWords = (m: StaffMoneyView, channel: string, say: SayMoney): string =>
  say(`next.quiet.${m.quiet ?? "off"}`, { channel });

/**
 * What happens next, in the order it matters: the last thing that went wrong, then what is done
 * about it and by whom.
 */
export function whatNext(m: StaffMoneyView, who: Who, say: SayMoney, locale: string): NextStep {
  const { text, turn } = nextStep(m, who, say, locale);
  // some begin with the guest, who is "this guest" when nobody is named
  return { text: text.map((x) => capital(x, locale)), turn };
}

interface Who {
  name: string;
  channel: string;
  payout?: string | null;
}

interface NextStep {
  text: string[];
  turn: "ours" | "itself" | "nobody";
}

function nextStep(m: StaffMoneyView, who: Who, say: SayMoney, locale: string): NextStep {
  const { balance, owed, next, history: h } = m;
  const { name, channel } = who;
  const cash = (minor: number) => exactMoney(minor, m.currency, locale);
  const on = (iso: string) => dayInText(iso, locale);
  const card = m.card?.label ?? "";
  if (balance.kind === "ota")
    return {
      text: [
        say("next.channel", { channel }),
        ...(who.payout === "bank_transfer" || who.payout === "credit_card"
          ? [say(`next.payout.${who.payout}`)]
          : []),
      ],
      turn: "nobody",
    };
  if (balance.kind === "back") {
    const sending = sendingMinor(m);
    const left = leftToGiveBack(m);
    return {
      text: [
        ...(sending > 0 ? [say("next.sending", { amount: cash(sending) })] : []),
        ...(left > 0 ? [say("next.back", { name, amount: cash(left) })] : []),
      ],
      turn: left > 0 ? "ours" : "itself",
    };
  }
  if (balance.kind !== "due") return { text: [], turn: "nobody" };
  if (m.underWay) return { text: [say("next.underWay")], turn: "itself" };

  const asked =
    h.asks > 0 && h.lastAskOn ? [say("next.asked", { n: h.asks, date: on(h.lastAskOn) })] : [];
  if (owed.nowMinor > 0) {
    const refused =
      h.refusals > 0 && h.lastTryOn && m.card
        ? [
            say("next.refused", {
              card,
              date: on(h.lastTryOn),
              reason: say(`refusal.${cardRefusal(h.lastFailure ?? "")}`),
            }),
          ]
        : [];
    const charge = next?.chargeOn
      ? [
          next.chargeOn <= m.today
            ? say("next.chargeToday", { card })
            : say(refused.length > 0 ? "next.chargeAgain" : "next.charge", {
                card,
                date: on(next.chargeOn),
              }),
        ]
      : [];
    const ask = next?.askOn
      ? [
          next.askOn <= m.today
            ? say(h.asks > 0 ? "next.askAgainToday" : "next.askToday", { name })
            : say(h.asks > 0 ? "next.askAgain" : "next.ask", { name, date: on(next.askOn) }),
        ]
      : [];
    if (charge.length + ask.length > 0)
      return { text: [...refused, ...asked, ...charge, ...ask], turn: "itself" };
    return {
      text: [
        ...refused,
        ...asked,
        m.quiet
          ? quietWords(m, channel, say)
          : next === null
            ? // nobody stands at the door of a stay that does not take place
              say(m.stay.off ? (m.card ? "next.feeCard" : "next.fee") : "next.door", { name, card })
            : say("next.yourTurn", { name }),
      ],
      turn: "ours",
    };
  }
  if (next) {
    const amount = cash(next.amountMinor);
    if (next.chargeOn)
      return {
        text: [
          ...asked,
          say("next.chargeLater", { card, amount, date: on(next.chargeOn) }),
          ...(next.noticeOn && next.noticeOn > m.today
            ? [say("next.tell", { name, date: on(next.noticeOn) })]
            : []),
        ],
        turn: "itself",
      };
    if (next.askOn)
      return {
        text: [...asked, say("next.askLater", { name, amount, date: on(next.askOn) })],
        turn: "itself",
      };
    return { text: [quietWords(m, channel, say)], turn: "ours" };
  }
  return {
    text: [...asked, say("next.arrival", { name, amount: cash(owed.onArrivalMinor) })],
    turn: "nobody",
  };
}
