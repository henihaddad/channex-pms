import { z } from "zod";
import { sumByCurrency, withoutEnding } from "@pms/core";
import { DrizzleDepositRepository } from "@pms/db";
import {
  amountToAskFor,
  askForAmount,
  guestsOwing,
  moneyToGiveBack,
  outlook,
  takesPayments,
  turnOf,
  whomNotToAsk,
  type AskOutcome,
  type GuestOwing,
  type NotAsked,
  type ToGiveBack,
} from "@pms/jobs";
import { engineDeps } from "../booking-engine";
import { linkTo } from "../booking-money";
import { assertInProperty } from "../booking-scope";
import { container } from "../container";
import { HttpProblem } from "../errors";
import type { ActorCtx } from "../with-permission";
import { byProperty, id, op } from "./op";
import { given } from "@/api/given";

/**
 * Guests' money for the host's assistant (spec 04 §4.7a, spec 10 §10.4d): who should have paid by
 * now and whose turn it is, and a letter that asks one of them. Nothing here takes, writes down or
 * gives back money: that stays with a person, on the page at `link` (spec 02 §2.8).
 */

const TURN = {
  charge: "card_is_charged",
  ask: "guest_is_asked",
  wait: "guest_is_paying",
  yours: "host",
} as const;

/** Why somebody here has to act, for a reader who has never seen the page. */
const WHY: Readonly<Record<NonNullable<GuestOwing["why"]>, string>> = {
  airbnb:
    "Airbnb lets no host ask its guests for money: the host requests it on Airbnb itself, or takes it at the property.",
  virtual_card:
    "The channel sent a virtual card that pays the price. The host charges it; the guest is not asked.",
  no_way:
    "Guests have no way to pay yet: the host connects a card processor in Settings, or writes how to pay under Financials, Payment plans.",
  no_address: "Nobody told us an email address for this guest.",
  off: "Letters about payments are switched off for every guest, under Financials, Payment plans.",
  stopped: "Nothing is sent by itself from this property.",
  unclear:
    "The channel does not say whether it takes the price or the host does. Ask the host before the guest.",
  not_asked: "This guest is not written to by itself when a payment is due.",
  undelivered: "The message that asked for it did not get through.",
  asked: "They were asked as often as anybody is asked by itself.",
  long_ago: "It has been open for more than 45 days.",
  door: "It is paid at the property on arrival, and nobody is asked for it by itself.",
  left: "They have left without paying it.",
  cancelled: "It is what a cancelled stay still costs. The page to pay on closed with the stay.",
};

/** Why nobody was written to. */
const NOT_ASKED: Readonly<
  Record<NotAsked | Exclude<AskOutcome, "asked" | "no_email" | "airbnb" | "no_way">, string>
> = {
  airbnb: WHY.airbnb,
  virtual_card: WHY.virtual_card,
  no_way: WHY.no_way,
  no_address: WHY.no_address,
  cancelled:
    "The stay was cancelled, and the page to pay on closed with it. The host settles this with the guest directly.",
  nothing_open: "This guest has nothing left to pay.",
  paying: "They began to pay within the last hour. Look again later.",
  asked_today: "They were already asked for this today.",
  closed: "It was paid or changed a moment ago. Read the reservation again.",
  not_sent: "The mail server did not take the letter. Try again in a few minutes.",
};
const refused = (code: keyof typeof NOT_ASKED): HttpProblem =>
  new HttpProblem(
    code === "not_sent" ? 502 : 409,
    code,
    "The guest was not asked",
    NOT_ASKED[code],
  );

/** Why money is to go back, and what is left to do about it. */
const BACK: Readonly<Record<ToGiveBack["why"], { code: string; text: string }>> = {
  tooMuch: {
    code: "paid_too_much",
    text: "They have paid more than the stay costs now.",
  },
  deposit: {
    code: "deposit_to_return",
    text: "The day of their damage deposit has come, and they left it in cash or by transfer: somebody hands it back.",
  },
  stuck: {
    code: "refund_not_arrived",
    text: "It was on its way to their card and did not arrive: the host sends it once more or hands it over.",
  },
};

export const listMoneyDue = op({
  name: "list_money_due",
  title: "Which guests owe money, and who gets some back",
  description:
    "Guests who should have paid by now, and guests who have money to come back. whoseTurn says what happens next: card_is_charged and guest_is_asked happen by themselves on nextOn, guest_is_paying is under way, and host means nothing more happens by itself, for the reason in why (reasons explains it). canAsk says whether ask_guest_to_pay works for this guest: offer it only then, and look at timesAsked first. Payments whose day is still to come and damage deposits that are waited for are not listed; get_reservation has them. Taking, writing down and giving back money is done by a person on the page at link. Amounts are integers in minor units, one currency each: never add up two currencies, inAll has the sums.",
  permission: "folio:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({
    propertyId: id.optional().describe("Only this property"),
    limit: given(z.number().int().min(1).max(100)).default(25),
  }),
  rest: { method: "GET", path: "/api/v1/money-due" },
  run: async (ctx, i) => {
    const c = await container();
    const owing = await guestsOwing(c, ctx.tx, ctx.orgId, i);
    const never = await whomNotToAsk(
      c,
      ctx.tx,
      ctx.orgId,
      owing.rows.map((g) => g.bookingId),
    );
    const back = (await moneyToGiveBack(c, ctx.tx, ctx.orgId)).filter(
      (m) => !i.propertyId || m.propertyId === i.propertyId,
    );
    const base = withoutEnding(c.config.NEXT_PUBLIC_APP_URL, "/");
    const why = [...new Set(owing.rows.flatMap((g) => g.why ?? []))];
    return {
      guestsOwe: owing.rows.map((g) => ({
        reservationId: g.bookingId,
        code: g.reference,
        propertyId: g.propertyId,
        property: g.propertyTitle,
        guest: g.guest,
        channel: g.otaName,
        arrival: g.arrival,
        departure: g.departure,
        currency: g.currency,
        amountMinor: g.amountMinor,
        dueSince: g.since,
        timesAsked: g.asks,
        cardRefused: g.refused,
        whoseTurn: TURN[g.turn],
        nextOn: g.on,
        why: g.why,
        canAsk: g.turn !== "wait" && g.why !== "cancelled" && !never.has(g.bookingId),
        link: `${base}/reservations/${g.bookingId}`,
      })),
      toGiveBack: back.slice(0, i.limit).map((m) => ({
        reservationId: m.bookingId,
        propertyId: m.propertyId,
        property: m.propertyTitle,
        guest: m.guest,
        currency: m.currency,
        amountMinor: m.amountMinor,
        why: BACK[m.why].code,
        link: m.bookingId ? `${base}/reservations/${m.bookingId}` : `${base}/financials`,
      })),
      reasons: {
        ...Object.fromEntries(why.map((w) => [w, WHY[w]])),
        ...Object.fromEntries(back.map((m) => [BACK[m.why].code, BACK[m.why].text])),
      },
      inAll: {
        guestsOwe: { guests: owing.total, amounts: sums(owing.amounts) },
        toGiveBack: {
          guests: back.length,
          amounts: sums(
            sumByCurrency(back.map((m) => ({ currency: m.currency, minor: m.amountMinor }))),
          ),
        },
      },
    };
  },
});
const sums = (list: ReadonlyArray<{ currency: string; minor: number }>) =>
  list.map((a) => ({ currency: a.currency, amountMinor: a.minor }));

export const askGuestToPay = op({
  name: "ask_guest_to_pay",
  title: "Ask a guest to pay",
  description:
    "Write to one guest, in their own language, by email or in their conversation on the channel, with a way to pay all that is due. While nothing is due yet it asks for the next payment, or for all that is open when none is planned. It is sent at once and counts as a reminder, so be sure the host asked for it, and look at whoseTurn and timesAsked in list_money_due first. Refused, with the reason, when this guest cannot be asked or was asked today already. Returns the amount asked for and, where guests pay by card, payLink: the page they pay on, which the host can also pass on.",
  permission: "folio:update",
  scope: "property",
  resolveScope: byProperty,
  subject: (i) => ({ kind: "booking", id: i.reservationId }),
  write: true,
  destructive: true,
  schema: z.object({
    propertyId: id.describe("The property the reservation is in"),
    reservationId: id,
  }),
  rest: { method: "POST", path: "/api/v1/reservations/{id}/ask-to-pay", idKey: "reservationId" },
  run: async (ctx, i) => {
    await assertInProperty(ctx, i.reservationId, i.propertyId);
    const deps = await engineDeps();
    const asked = await amountToAskFor(deps, ctx.tx, ctx.orgId, {
      bookingId: i.reservationId,
      by: ctx.userId,
    });
    if (typeof asked === "string") throw refused(asked);
    const payLink = takesPayments(deps.payments)
      ? await linkTo(ctx, i.reservationId, asked.id)
      : null;
    return async (after) => {
      const outcome = await askForAmount(deps, after.orgId, asked, after.write);
      if (outcome !== "asked") throw refused(outcome === "no_email" ? "no_address" : outcome);
      return {
        reservationId: i.reservationId,
        currency: asked.currency,
        amountMinor: asked.amountMinor,
        timesAsked: asked.asks + 1,
        payLink,
      };
    };
  },
});

/**
 * What came in for one stay, what is still to come and what happens next with it, for
 * `get_reservation`; null for whoever may not see the bill. A card they left is only said to be there.
 */
export async function paymentsOf(
  ctx: ActorCtx,
  b: { id: string; propertyId: string },
  receivedMinor: number,
) {
  if (!ctx.can("folio:read", { kind: "property", id: b.propertyId })) return null;
  const open = await outlook(await container(), ctx.tx, ctx.orgId, { bookingIds: [b.id] });
  const deposit = (await new DrizzleDepositRepository(ctx.tx, ctx.orgId).list(b.id)).at(-1);
  return {
    receivedMinor,
    toCome: open.map((a) => {
      const { turn, on, why } = turnOf(a);
      return {
        amountMinor: a.amountMinor,
        dueOn: a.dueOn,
        askedFor: a.note,
        timesAsked: a.asks,
        whoseTurn: TURN[turn],
        nextOn: on,
        why: why && WHY[why],
      };
    }),
    cardKept: open.some((a) => a.cardThere),
    deposit: deposit
      ? {
          state: deposit.state,
          amountMinor: deposit.amountMinor,
          keptMinor: deposit.keptMinor,
          returnsOn: deposit.returnOn,
        }
      : null,
  };
}

export const MONEY_OPS = [listMoneyDue, askGuestToPay] as const;
