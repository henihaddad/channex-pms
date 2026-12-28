import { z } from "zod";
import { baseUrl } from "@pms/core";
import { askToPay, GuestMoneyError, guestsToChase, guestsToPayBack, type StayRow } from "@pms/jobs";
import { engineDeps } from "../booking-engine";
import { container } from "../container";
import { HttpProblem } from "../errors";
import { moneyOf } from "../guest-money";
import { assertInProperty } from "../moves";
import { moneyActor } from "../reservations";
import type { ActorCtx } from "../with-permission";
import { op } from "./op";

/**
 * Guests' money, for the host's assistant (spec 04 §4.7a, spec 08 §8.9): who should have paid by
 * now and whose turn it is, what one stay costs and what came in, and a message with a link to
 * pay. Nothing here takes, records or gives back money: `payment:capture` and `payment:refund`
 * are never on a key (spec 02 §2.8), so those stay with a person on the page at `link`.
 */

const id = z.string().min(1).max(64);

const TURN = { charge: "card_is_charged", ask: "guest_is_asked", person: "host" } as const;

const appUrl = async () => baseUrl((await container()).config.NEXT_PUBLIC_APP_URL);

const brief = (r: StayRow, base: string) => ({
  reservationId: r.bookingId,
  code: r.reference,
  propertyId: r.propertyId,
  property: r.property,
  guest: r.guest,
  channel: r.channel,
  arrival: r.arrival,
  departure: r.departure,
  currency: r.currency,
  amountMinor: r.amountMinor,
  link: `${base}/reservations/${r.bookingId}#money`,
});

export const listMoneyDue = op({
  name: "list_money_due",
  title: "Which guests owe money, and who gets some back",
  description:
    "Guests who should have paid by now, and guests who get money back. whoseTurn says what happens next: card_is_charged and guest_is_asked happen by themselves on nextOn; host means nothing more happens by itself, so tell the host, or write once more with ask_guest_to_pay when they want that. toGiveBack says why: paid_too_much, deposit_in_cash (its day has come, somebody hands it over) or deposit_refused (the card processor did not return it). Payments whose day is still to come are not listed. Taking, recording and giving back money is done by a person on the page at link. Amounts are integers in minor units, one currency per line: never add up two currencies.",
  permission: "folio:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({
    propertyId: id.optional().describe("Only this property"),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  }),
  rest: { method: "GET", path: "/api/v1/money-due" },
  run: async (ctx, i) => {
    const deps = await engineDeps();
    const owe = await guestsToChase(deps, ctx.tx, ctx.orgId, i);
    const back = await guestsToPayBack(deps, ctx.tx, ctx.orgId, i);
    const base = await appUrl();
    return {
      guestsOwe: owe.rows.map((g) => ({
        ...brief(g, base),
        dueSince: g.since,
        timesAsked: g.asks,
        whoseTurn: TURN[g.next],
        nextOn: g.nextOn,
      })),
      toGiveBack: back.rows.map((g) => ({ ...brief(g, base), why: g.why })),
      inAll: { guestsOwe: owe.total, toGiveBack: back.total },
    };
  },
});

/** Why nobody can be asked, by what `staffMoneyView` found. */
const CANNOT_ASK = {
  channel: "This guest pays through the channel, which does not allow asking for money directly",
  forgotten: "This guest's data was erased, so there is nobody to write to",
  no_address: "There is no email address to write to",
  no_way_to_pay:
    "Guests have no way to pay yet: the host connects a card processor in Settings, or writes how to pay under Payment plans",
} as const;

export const askGuestToPay = op({
  name: "ask_guest_to_pay",
  title: "Ask a guest to pay",
  description:
    "Write to one guest, in their own language, with a link to their payment page: for what is due now, or for all that is open when no payment day has come yet. It is sent at once and counts as a reminder, so be sure the host asked for it, and look at timesAsked in list_money_due first. Refused for guests of a channel that collects the money itself (Airbnb). Returns the amount asked for.",
  permission: "message:send",
  scope: "property",
  resolveScope: (i) => ({ kind: "property", id: i.propertyId }),
  subject: (i) => ({ kind: "booking", id: i.reservationId }),
  write: true,
  destructive: true,
  schema: z.object({
    propertyId: id.describe("The property the guest is in"),
    reservationId: id,
  }),
  rest: { method: "POST", path: "/api/v1/reservations/{id}/ask-to-pay", idKey: "reservationId" },
  run: async (ctx, i) => {
    await assertInProperty(ctx, i.reservationId, i.propertyId);
    const money = await moneyOf(ctx, i.reservationId);
    if (money && !money.canAsk && money.quiet && money.quiet !== "off")
      throw new HttpProblem(409, "cannot_ask", "The guest was not asked", CANNOT_ASK[money.quiet]);
    try {
      const r = await askToPay(await engineDeps(), ctx.tx, ctx.orgId, {
        bookingId: i.reservationId,
        by: moneyActor(ctx),
      });
      return {
        reservationId: i.reservationId,
        messageId: r.messageId,
        currency: r.currency,
        amountMinor: r.amountMinor,
        timesAsked: (money?.history.asks ?? 0) + 1,
      };
    } catch (e) {
      if (e instanceof GuestMoneyError)
        throw new HttpProblem(409, e.code, "The guest was not asked", e.message);
      throw e;
    }
  },
});

/**
 * What one stay costs, what came in and what is still to come, for `get_reservation`; null for a
 * key that may not see the money. The kept card is only named as being there: its label is card
 * data, which is never on a key.
 */
export async function moneyFor(ctx: ActorCtx, bookingId: string) {
  const m = ctx.can("folio:read") ? await moneyOf(ctx, bookingId) : null;
  return (
    m && {
      billMinor: m.billMinor,
      paidMinor: m.paidMinor,
      /** ota: the channel collects. due: open. back: the host owes the guest. */
      state: m.balance.kind,
      openMinor: m.balance.kind === "due" ? m.balance.dueMinor : 0,
      toGiveBackMinor: m.balance.kind === "back" ? m.balance.backMinor : 0,
      dueNowMinor: m.owed.nowMinor,
      dueSince: m.owed.since,
      dueLater: m.owed.lines
        .filter((l) => l.state === "later" && l.openMinor > 0)
        .map((l) => ({ on: l.dueOn, amountMinor: l.openMinor })),
      dueOnArrivalMinor: m.owed.onArrivalMinor,
      cardKept: m.card !== null,
      timesAsked: m.history.asks,
      cardIsChargedOn: m.next?.chargeOn ?? null,
      guestIsAskedOn: m.next?.askOn ?? null,
      deposit: m.deposit && {
        state: m.deposit.state,
        amountMinor: m.deposit.amountMinor,
        returnOn: m.deposit.returnOn,
        damageMinor: m.deposit.damageMinor,
      },
    }
  );
}
