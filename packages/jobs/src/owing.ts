import {
  cardRefusal,
  decentHour,
  LONG_AGO_DAYS,
  nextSteps,
  shiftDate,
  sumByCurrency,
  type CardRefusal,
  type Clock,
  type Crypto,
  type CurrencyAmount,
  type NextSteps,
  type PaymentProvider,
} from "@pms/core";
import {
  DrizzleJourneyRepository,
  openAmounts,
  owingNow,
  portfolioToday,
  type OpenAmount,
  type OwingNow,
  type Tx,
  type WhichAmounts,
} from "@pms/db";
import { askingAt, justCame, whyQuiet, type Quiet } from "./asking.js";
import { minutesSince } from "./attempts.js";

/**
 * Whose turn it is with money that guests still pay (spec 10 §10.4d). What `payments.collect` will do
 * and what the pages say it will do is decided here, once: nobody waits for a letter that never goes
 * out, and nobody rings a guest whose card is charged tomorrow.
 */

type OutlookDeps = { payments: PaymentProvider; clock: Clock };

/**
 * Why nothing that happens by itself is likely to bring money that is due: the guest is not written
 * to, the message that asked them never got through, they were asked as often as anybody is, or it
 * has been open for so long that a person decides.
 */
export type OurTurn = Quiet | "undelivered" | "asked" | "long_ago";

/** An open amount, and what happens to it next. */
export interface Outlook extends OpenAmount {
  next: NextSteps;
  /** Why the guest is not written to about it by itself; null when they are. */
  quiet: Quiet | null;
  /** Null while it is not our turn. */
  ours: OurTurn | null;
}

export async function outlook(
  deps: OutlookDeps,
  tx: Tx,
  orgId: string,
  which: WhichAmounts,
): Promise<Outlook[]> {
  const amounts = await openAmounts(tx, deps.clock.now().toString(), which);
  if (amounts.length === 0) return [];
  const asking = await askingAt(deps, tx, orgId);
  return amounts.map((a) => {
    const quiet = whyQuiet(a, asking);
    const next = nextSteps(
      {
        ...a,
        // what somebody asks for by hand was never agreed to be taken from the card
        card: a.cardThere && a.kind === "rule" && deps.payments.chargeSaved !== undefined,
        write: quiet === null && !a.undelivered,
        tries: a.attempts,
        refusal: a.lastError,
      },
      a.today,
    );
    const long = a.dueOn < shiftDate(a.today, -LONG_AGO_DAYS);
    const why = quiet ?? (a.undelivered ? "undelivered" : "asked");
    return { ...a, quiet, next, ours: next.yours ? (long ? "long_ago" : why) : null };
  });
}

const STILL_AT_IT_MINUTES = 60;

/** A guest who began to pay it this recently is still at it, and is left alone. */
export const stillAtIt = (deps: Pick<OutlookDeps, "clock">, a: Pick<Outlook, "begunAt">): boolean =>
  a.begunAt !== null && minutesSince(a.begunAt, deps.clock) < STILL_AT_IT_MINUTES;

/** What there is to do about an amount at this moment: by day, and not while its guest is paying it. */
export function stepNow(
  deps: Pick<OutlookDeps, "clock">,
  a: Outlook,
): "charge" | "ask" | "tell" | null {
  if (!decentHour(a.hour) || justCame(deps, a) || stillAtIt(deps, a)) return null;
  if (a.next.chargeOn === a.today) return "charge";
  if (a.next.askOn === a.today) return "ask";
  return a.next.tellOn === a.today ? "tell" : null;
}

/** A guest who should have paid by now, and what happens next. */
export interface GuestOwing extends Omit<OwingNow, "cancelledOn" | "followed"> {
  /** Nothing where nobody told us a name. */
  guest: string | null;
  /** The first day on which something of it was due. */
  since: string;
  /**
   * `yours`: nothing that happens by itself is likely to bring it, somebody here has to act. `charge`
   * and `ask`: their card is tried, or they are written to, on the day `on`. `wait`: they are paying.
   */
  turn: "yours" | "charge" | "ask" | "wait";
  on: string | null;
  /**
   * Why it is our turn. What nobody asks for by itself is paid at the `door`; after that the guest
   * has `left` without paying it, or it is what a `cancelled` stay cost.
   */
  why: OurTurn | "door" | "left" | "cancelled" | null;
  /** Letters that have asked for it. */
  asks: number;
  /** What the bank said to the card they left. */
  refused: CardRefusal | null;
  /**
   * Somebody should look today: it is our turn and a day has gone by, or they left. Never for a stay
   * whose money nobody keeps track of here.
   */
  pressing: boolean;
}

export interface GuestsOwing {
  /** Ours to see to first, then whoever has owed it the longest; the first so many. */
  rows: GuestOwing[];
  total: number;
  amounts: CurrencyAmount[];
}

/** What happens by itself next with some amounts, whichever comes first. */
const nextStep = (
  amounts: readonly Outlook[],
): { turn: "charge" | "ask"; on: string } | undefined =>
  amounts
    .flatMap(({ next }) => [
      ...(next.chargeOn ? [{ turn: "charge" as const, on: next.chargeOn }] : []),
      ...(next.askOn ? [{ turn: "ask" as const, on: next.askOn }] : []),
    ])
    .sort((a, b) => a.on.localeCompare(b.on))[0];

/** Whose turn it is with one amount, also with one whose day is still to come. */
export function turnOf(a: Outlook): Pick<GuestOwing, "turn" | "on" | "why"> {
  if (a.begunAt !== null) return { turn: "wait", on: null, why: null };
  const next = nextStep([a]);
  const why = a.ours ?? (next ? null : a.quiet);
  if (why) return { turn: "yours", on: null, why };
  return { ...(next ?? { turn: "wait", on: null }), why: null };
}

function whoseTurn(
  o: OwingNow,
  open: readonly Outlook[],
  today: string,
): Omit<GuestOwing, "guest"> & { followed: boolean } {
  const { cancelledOn, ...stay } = o;
  const due = open.filter((a) => a.dueOn <= today);
  const inPlan = due.reduce((n, a) => n + a.amountMinor, 0);
  /** Nobody asks for it by itself: it is paid at the door, or it is what a cancelled stay cost. */
  const unplanned = o.amountMinor > inPlan;
  const waiting = due.filter((a) => a.begunAt === null);
  const ours = waiting.filter((a) => a.ours !== null);
  const refused = due.findLast((a) => a.lastError !== null)?.lastError;
  const gone = cancelledOn !== null || o.departure < today;
  const beside = cancelledOn !== null ? "cancelled" : gone ? "left" : "door";
  const why = ours[0]?.ours ?? (unplanned ? beside : null);
  return {
    ...stay,
    since: [
      ...due.map((a) => a.dueOn),
      ...(unplanned ? [cancelledOn ?? o.arrival] : []),
    ].sort()[0]!,
    ...(why ? { turn: "yours", on: null } : (nextStep(waiting) ?? { turn: "wait", on: null })),
    why,
    asks: Math.max(0, ...due.map((a) => a.asks)),
    refused: refused ? cardRefusal(refused) : null,
    pressing: o.followed && why !== null && (gone || ours.some((a) => a.dueOn < today)),
  };
}

/**
 * Guests who should have paid by now (spec 11 §11.5b), the same as "Balance due" in the reservation
 * list. `pressing`: only those somebody should see to today, without whoever left long ago.
 * `propertyId`: only those of one place.
 */
export async function guestsOwing(
  deps: OutlookDeps & { crypto: Crypto },
  tx: Tx,
  orgId: string,
  {
    limit = 5,
    pressing = false,
    propertyId,
  }: { limit?: number; pressing?: boolean; propertyId?: string | undefined } = {},
): Promise<GuestsOwing> {
  const today = (await portfolioToday(tx, orgId, deps.clock)).toString();
  const owing = await owingNow(tx, orgId, today, {
    propertyId,
    ...(pressing ? { leftSince: shiftDate(today, -LONG_AGO_DAYS) } : {}),
  });
  const open = new Map<string, Outlook[]>();
  for (const a of await outlook(deps, tx, orgId, { bookingIds: owing.map((o) => o.bookingId) }))
    open.set(a.bookingId, [...(open.get(a.bookingId) ?? []), a]);
  const all = owing
    .map((o) => whoseTurn(o, open.get(o.bookingId) ?? [], today))
    .filter((r) => r.pressing || !pressing)
    .sort(
      (a, b) =>
        Number(b.followed) - Number(a.followed) ||
        Number(b.turn === "yours") - Number(a.turn === "yours") ||
        a.since.localeCompare(b.since) ||
        a.bookingId.localeCompare(b.bookingId),
    );
  const shown = all.slice(0, limit);
  const names = await new DrizzleJourneyRepository(tx, orgId, deps.crypto).guestNames(
    shown.map((r) => r.bookingId),
  );
  return {
    rows: shown.map(({ followed: _, ...r }) => ({ ...r, guest: names.get(r.bookingId) ?? null })),
    total: all.length,
    amounts: sumByCurrency(all.map((r) => ({ currency: r.currency, minor: r.amountMinor }))),
  };
}
