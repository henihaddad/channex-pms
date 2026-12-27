import type { Clock, Crypto, PaymentProvider } from "@pms/core";
import { inTurn, type StayFacts, type Tx } from "@pms/db";
import { guestsOwing } from "./owing.js";
import { guestContact, moneyRepo } from "./shared.js";

/**
 * The guests somebody here may have to do something about (spec 11 §11.5b): who should have paid by
 * now and whose turn it is, and who gets money back. Financials, Today and the host's assistant
 * read the same lists.
 */

/** A stay in a list of money: who, where, when and how much. */
export interface StayRow {
  bookingId: string;
  propertyId: string;
  reference: string;
  /** Null when the channel gave no name. */
  guest: string | null;
  property: string;
  /** The channel as it names itself; null for a stay booked here. */
  channel: string | null;
  arrival: string;
  departure: string;
  amountMinor: number;
  currency: string;
}

/** A guest who should have paid by now, and whose turn it is. */
export interface GuestOwes extends StayRow {
  /** The day it fell due; null for a fee without one. */
  since: string | null;
  asks: number;
  /** What happens by itself: the card is tried or the guest is asked again; otherwise a person's turn. */
  next: "charge" | "ask" | "person";
  /** The day of it; null when it is a person's turn. */
  nextOn: string | null;
}

/** A guest who gets money back from somebody here. */
export interface GuestGetsBack extends StayRow {
  /**
   * `paid_too_much`: more came in than the stay costs, or a refund was refused. `deposit_in_cash`:
   * its day has come. `deposit_refused`: the card processor did not return it.
   */
  why: "paid_too_much" | "deposit_in_cash" | "deposit_refused";
}

/** `total` counts them all; the rows stop at the limit that was asked for. */
export interface Listed<T> {
  rows: T[];
  total: number;
}

type Deps = { crypto: Crypto; clock: Clock; payments: PaymentProvider };
interface Ask {
  limit: number;
  propertyId?: string | null | undefined;
}

const inPlace = (q: Ask) => (s: StayFacts) => !q.propertyId || s.propertyId === q.propertyId;

const named = async (deps: Deps, tx: Tx, s: StayFacts, amountMinor: number): Promise<StayRow> => ({
  bookingId: s.bookingId,
  propertyId: s.propertyId,
  reference: s.reference,
  guest: (await guestContact(deps, tx, s.guestId)).name || null,
  property: s.propertyTitle,
  channel: s.otaName,
  arrival: s.arrival,
  departure: s.departure,
  amountMinor,
  currency: s.currency,
});

/** Who should have paid by now: a person's turn first, then the longest overdue. */
export async function guestsToChase(
  deps: Deps,
  tx: Tx,
  orgId: string,
  q: Ask,
): Promise<Listed<GuestOwes>> {
  // the sort is stable: what a machine does by itself can wait below
  const all = (await guestsOwing(deps, tx, orgId))
    .filter((o) => inPlace(q)(o.stay))
    .sort((a, b) => Number(b.turn === "person") - Number(a.turn === "person"));
  return {
    total: all.length,
    rows: await inTurn(all.slice(0, q.limit), async (o) => ({
      ...(await named(deps, tx, o.stay, o.amountMinor)),
      since: o.since,
      asks: o.history.asks,
      next: o.turn,
      nextOn: o.next?.chargeOn ?? o.next?.askOn ?? null,
    })),
  };
}

/** Who gets money back from somebody here: deposits first, because their day has come. */
export async function guestsToPayBack(
  deps: Deps,
  tx: Tx,
  orgId: string,
  q: Ask,
): Promise<Listed<GuestGetsBack>> {
  const nowIso = deps.clock.now().toString();
  const repo = moneyRepo(tx, orgId);
  const deposits = (await repo.depositsToHandBack(nowIso)).map((s) => ({
    stay: s,
    amountMinor: s.deposit.amountMinor,
    why: s.deposit.how === "cash" ? ("deposit_in_cash" as const) : ("deposit_refused" as const),
  }));
  const beyond = (await repo.owedBack(nowIso)).map((s) => ({
    stay: s,
    amountMinor: s.backMinor,
    why: "paid_too_much" as const,
  }));
  const all = [...deposits, ...beyond].filter((r) => inPlace(q)(r.stay));
  return {
    total: all.length,
    rows: await inTurn(all.slice(0, q.limit), async (r) => ({
      ...(await named(deps, tx, r.stay, r.amountMinor)),
      why: r.why,
    })),
  };
}
