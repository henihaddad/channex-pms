import type { Clock, Crypto } from "@pms/core";
import {
  depositsToHandBack,
  DrizzleJourneyRepository,
  guestsInCredit,
  moneyStuck,
  whoPaid,
  type MoneyStuck,
  type OwedToGuest,
  type Tx,
} from "@pms/db";

/** Money a guest has to come that somebody here has to do something about. */
export interface ToGiveBack extends Omit<OwedToGuest, "bookingId"> {
  /** None for a payment that never became a booking. */
  bookingId: string | null;
  /** Nothing where nobody told us a name. */
  guest: string | null;
  /**
   * `stuck`: it was on its way to their card and did not arrive. `deposit`: they left it in cash or
   * by transfer, and its day has come. `tooMuch`: they have paid more than the stay costs.
   */
  why: "stuck" | "deposit" | "tooMuch";
  /** What did not arrive, with what the card processor said. */
  stuck: MoneyStuck | null;
}

/**
 * All money guests have to come from here (spec 11 §11.5b), each amount once: what stands on its way
 * to a card is no longer something somebody has to give back a second time.
 */
export async function moneyToGiveBack(
  deps: { clock: Clock; crypto: Crypto },
  tx: Tx,
  orgId: string,
): Promise<ToGiveBack[]> {
  const nowIso = deps.clock.now().toString();
  const stuck = await moneyStuck(tx, orgId, nowIso);
  const deposits = await depositsToHandBack(tx, orgId, nowIso);
  const onItsWay = new Map<string, number>();
  for (const m of stuck)
    if (m.what === "refund" && m.bookingId)
      onItsWay.set(m.bookingId, (onItsWay.get(m.bookingId) ?? 0) + m.amountMinor);
  const credit = (await guestsInCredit(tx, orgId))
    .map((c) => ({ ...c, amountMinor: c.amountMinor - (onItsWay.get(c.bookingId) ?? 0) }))
    .filter((c) => c.amountMinor > 0);

  const booked = [...stuck, ...deposits, ...credit].flatMap((r) => r.bookingId ?? []);
  const names = await new DrizzleJourneyRepository(tx, orgId, deps.crypto).guestNames(booked);
  const typed = await whoPaid(
    tx,
    deps.crypto,
    stuck.filter((m) => m.what === "payment" && !m.bookingId).map((m) => m.id),
  );
  const nameOf = (bookingId: string | null, id = ""): string | null =>
    (bookingId ? names.get(bookingId) : typed.get(id)) ?? null;
  const owed =
    (why: "deposit" | "tooMuch") =>
    (r: OwedToGuest): ToGiveBack => ({ ...r, why, guest: nameOf(r.bookingId), stuck: null });
  return [
    ...stuck.map((m): ToGiveBack => ({
      bookingId: m.bookingId,
      propertyId: m.propertyId,
      propertyTitle: m.propertyTitle,
      amountMinor: m.amountMinor,
      currency: m.currency,
      guest: nameOf(m.bookingId, m.id),
      why: "stuck",
      stuck: m,
    })),
    ...deposits.map(owed("deposit")),
    ...credit.map(owed("tooMuch")),
  ];
}
