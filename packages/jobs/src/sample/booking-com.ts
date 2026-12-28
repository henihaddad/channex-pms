import {
  FakeClock,
  FakeLockProvider,
  Id,
  localToInstant,
  otherCardBy,
  type Clock,
  type Crypto,
  type LocalDate,
} from "@pms/core";
import { asSystem, DrizzleBookingRepository, schema, type Tx } from "@pms/db";
import { applyDirectRevision } from "../booking-engine.js";
import { systemRunner, type TxRunner } from "../channels.js";
import { noShowToday } from "../guest-money/index.js";
import { markNoShow } from "../no-show.js";
import { chunked } from "./bulk.js";
import { SAMPLE_ZONE } from "./data.js";
import { isSampleOrg, samplePayments, settleSampleAri } from "./sandbox.js";
import type { SampleDeps, SeededBooking } from "./workspace.js";

/**
 * What Booking.com should hear about and does not know yet (spec 12 §12.3b, spec 05 BK-13): a guest
 * who was to come yesterday and never did, and a card that does not work, whose owner has had a day
 * to give another one.
 */

export const BOOKING_COM = "Booking.com";
const HOUR = 3_600_000;
/** When Booking.com was told about the card: more than the day it gives the guest is over. */
const ASKED_HOURS_AGO = 26;
/** Cards are forgotten thirty days after the guest has left (spec 13 §13.3). */
const KEPT_DAYS = 30;

const CARDS = [
  { cardType: "visa", maskedNumber: "**** 4111", expiry: "10/2029" },
  { cardType: "mastercard", maskedNumber: "**** 4444", expiry: "02/2028" },
  { cardType: "visa", maskedNumber: "**** 1881", expiry: "07/2030" },
] as const;

/** Whoever was to come yesterday, or the day before, and would still be here tonight. */
export function neverCame<
  S extends {
    arrival: LocalDate;
    departure: LocalDate;
    cancelled: boolean;
    channel: { name: string };
  },
>(stays: readonly S[], today: LocalDate, sells: (s: S) => boolean): S | undefined {
  const due = [1, 2].flatMap((ago) =>
    stays.filter(
      (s) =>
        !s.cancelled &&
        sells(s) &&
        s.arrival.equals(today.minusDays(ago)) &&
        s.departure.isAfter(today),
    ),
  );
  return due.find((s) => s.channel.name === BOOKING_COM) ?? due[0];
}

/** The cards that Booking.com passes on with its reservations; one of them was refused. */
export async function sampleCards(
  tx: Tx,
  orgId: string,
  bookings: readonly SeededBooking[],
  at: { today: LocalDate; nowMs: number; by: string },
): Promise<void> {
  const { today, nowMs, by } = at;
  const theirs = bookings.filter(
    ({ stay: s }) =>
      s.channel.name === BOOKING_COM &&
      !s.cancelled &&
      !s.departure.plusDays(KEPT_DAYS).isBefore(today),
  );
  await chunked(theirs, 300, (x) =>
    tx.insert(schema.paymentInstrument).values(
      x.map((b, i) => ({
        ...{ id: Id.next(), orgId, bookingId: b.id, type: "card", ...CARDS[i % CARDS.length]! },
        ...{ givenAt: b.bookedAt, createdAt: b.bookedAt },
      })),
    ),
  );
  // far enough ahead that nobody has been asked for the money yet
  const inDays = (b: SeededBooking) => today.daysUntil(b.stay.arrival);
  const [refused] = theirs
    .filter((b) => inDays(b) > 8 && b.stay.bookedOn.daysUntil(today) > 2)
    .sort((a, b) => inDays(a) - inDays(b) || (a.id < b.id ? -1 : 1));
  if (!refused) return;
  const toldAt = nowMs - ASKED_HOURS_AGO * HOUR;
  const { arrival, departure } = refused.stay;
  const until = otherCardBy({
    ...{ toldAt, bookedAt: Date.parse(refused.bookedAt), arrivalDate: arrival.toString() },
    ...{ timezone: SAMPLE_ZONE, roomNights: arrival.daysUntil(departure) },
  });
  const iso = (ms: number) => new Date(ms).toISOString();
  await tx.insert(schema.channelReport).values({
    ...{ id: Id.next(), orgId, bookingId: refused.id, kind: "invalid_card", state: "told" },
    ...{ attempts: 1, askedBy: by, askedAt: iso(toldAt), toldAt: iso(toldAt) },
    otherCardBy: iso(until),
  });
}

/**
 * Marks the guest who never came as whoever waited for them would have, late that evening: they
 * could still have come, so nobody told Booking.com yet.
 */
export async function sampleNoShow(
  deps: SampleDeps,
  orgId: string,
  { id: bookingId, roomId: bookingRoomId, stay }: SeededBooking,
  by: string,
): Promise<void> {
  const waited = localToInstant(stay.arrival.toString(), "22:40", SAMPLE_ZONE);
  const clock = new FakeClock(new Date(waited).toISOString());
  const d = { ...deps, clock, payments: samplePayments, lock: new FakeLockProvider() };
  const which = { bookingId, bookingRoomId };
  const marked = await asSystem(deps.db, orgId, async (tx) => {
    const feeMinor = (await noShowToday(d, tx, orgId, which))?.feeMinor ?? 0;
    return markNoShow(d, tx, orgId, { ...which, feeMinor, by: { type: "user", id: by } });
  });
  if (marked.ok) await marked.finish(systemRunner(deps.db, orgId));
  await settleSampleAri(deps.db, orgId, stay.propertyId);
}

/**
 * What Booking.com does once it knows: the reservation comes back cancelled. In a sample portfolio
 * there is nobody to do so, and what was announced would never happen.
 */
export async function endAsBookingComWould(
  deps: { clock: Clock; crypto: Crypto },
  orgId: string,
  bookingId: string,
  run: TxRunner,
): Promise<void> {
  await run(async (tx) => {
    if (!(await isSampleOrg(tx, orgId))) return;
    const last = await new DrizzleBookingRepository(tx, orgId, deps.crypto).lastRevision(bookingId);
    if (!last || last.revision.status === "cancelled") return;
    await applyDirectRevision(
      deps,
      tx,
      orgId,
      {
        ...last.revision,
        ...{ revisionId: Id.next(), systemId: `sample:${bookingId}:${String(last.count + 1)}` },
        ...{ status: "cancelled", insertedAt: deps.clock.now().toString(), raw: null },
      },
      "sample",
    );
  });
}
