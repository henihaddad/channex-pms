import {
  dueEscalations,
  LocalDate,
  localTime,
  type Clock,
  type Crypto,
  type DomainEvent,
  type RevisionDiff,
} from "@pms/core";
import {
  asSystem,
  askNews,
  claimEvent,
  DrizzleBillingRepository,
  DrizzleOperationsRepository,
  linkedPlaces,
  lockPlaces,
  placesOfStay,
  rawRows,
  sql,
  withoutTenant,
  type Db,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { planAccess } from "./access.js";
import { agreeWithPlan } from "./agreement.js";
import { watchBarredGuests } from "./barred-guests.js";
import { followMoney } from "./booking-money.js";
import { eachOrg, oneByOne, orgsWithPlaces } from "./each-org.js";
import { FOLLOWERS } from "./followers.js";

export interface OpsDeps {
  db: Db;
  clock: Clock;
  crypto: Crypto;
  log: Logger;
}

export const PLAN_WINDOW_DAYS = 400;

type Planned = Awaited<ReturnType<DrizzleOperationsRepository["replan"]>>;

/**
 * The cleans of these places planned again, and those of every other listing of the same rooms: a
 * stay in the villa changes what has to be ready upstairs (spec 06 §6.2a).
 */
export async function planAround(
  tx: Tx,
  clock: Clock,
  orgId: string,
  propertyIds: readonly string[],
): Promise<Planned> {
  const all: Planned = { created: 0, cancelled: 0, changed: [] };
  for (const propertyId of await linkedPlaces(tx, propertyIds)) {
    const r = await planPlace(tx, clock, orgId, propertyId);
    all.created += r.created;
    all.cancelled += r.cancelled;
    all.changed.push(...r.changed);
  }
  return all;
}

/** One place's cleans planned again, from yesterday there on, as its bookings and habits say now. */
async function planPlace(
  tx: Tx,
  clock: Clock,
  orgId: string,
  propertyId: string,
): Promise<Planned> {
  const [prop] = await rawRows<{ timezone: string }>(
    tx,
    sql`select timezone from property where id = ${propertyId}`,
  );
  const today = clock.today(prop?.timezone ?? "UTC");
  return new DrizzleOperationsRepository(tx, orgId).replan(
    propertyId,
    today.minusDays(1).toString(),
    today.plusDays(PLAN_WINDOW_DAYS).toString(),
  );
}

/**
 * Every place of one customer planned again, one after the other: when what holds for all of them
 * was changed (OPS-13), and every night, so that no clean and no door code (OPS-15) is missing for
 * longer than a day whatever went wrong, and bookings far ahead get their cleans once they are near
 * enough (OPS-11).
 */
export async function planAllPlaces(
  deps: OpsDeps,
  orgId: string,
): Promise<{
  places: number;
  created: number;
  cancelled: number;
  changed: number;
  codes: number;
}> {
  const sum = { places: 0, created: 0, cancelled: 0, changed: 0, codes: 0 };
  const places = await asSystem(deps.db, orgId, (tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`select id from property where org_id = ${orgId} and archived_at is null order by id`,
    ),
  );
  const plan = async ({ id }: { id: string }): Promise<void> => {
    const { cleans, codes } = await asSystem(deps.db, orgId, async (tx) => ({
      // the codes first: they take the place in hand, and nobody waits for it holding a clean
      codes: await planAccess(deps, tx, orgId, { propertyId: id }),
      cleans: await planPlace(tx, deps.clock, orgId, id),
    }));
    sum.places += 1;
    sum.created += cleans.created;
    sum.cancelled += cleans.cancelled;
    sum.changed += cleans.changed.length;
    sum.codes += codes.issued + codes.moved + codes.revoked;
  };
  await oneByOne(places, plan, ({ id }, err) => {
    deps.log.error({ orgId, propertyId: id, err }, "cleaning.plan.failed");
  });
  if (sum.created + sum.cancelled + sum.changed + sum.codes > 0)
    deps.log.info({ orgId, ...sum }, "cleaning.planned");
  return sum;
}

/** OPS-11 every night, for every customer. */
export async function nightlyCleans(deps: OpsDeps): Promise<{ orgs: number; created: number }> {
  const orgs = await orgsWithPlaces(deps.db);
  let created = 0;
  await eachOrg(deps.log, "cleaning.nightly", orgs, async (orgId) => {
    created += (await planAllPlaces(deps, orgId)).created;
  });
  return { orgs: orgs.length, created };
}

/** What followed a stay. */
export interface Followed {
  created: number;
  cancelled: number;
  changed: number;
  codes: number;
}
const NOTHING_FOLLOWED: Followed = { created: 0, cancelled: 0, changed: 0, codes: 0 };

/**
 * Everything that goes with a stay after it changed or was moved (RES-4, OPS-1, OPS-3, INV-14):
 * the cleans of every place it has to do with, everybody told who has to hear of it and of cleans
 * that moved (spec 09 §9.11), the money, and the codes of its doors. Asked twice, the second time
 * finds nothing to do. `propertyIds` are places the booking no longer says itself; `isNew`: it came
 * in with this.
 */
export async function followStay(
  deps: Pick<OpsDeps, "clock" | "crypto">,
  tx: Tx,
  orgId: string,
  i: { bookingId: string | null; propertyIds: readonly string[]; isNew?: boolean },
): Promise<Followed> {
  const places = [
    ...new Set([...i.propertyIds, ...(i.bookingId ? await placesOfStay(tx, i.bookingId) : [])]),
  ];
  // the places first, as whoever moves a guest in the console does: nobody waits for the other
  await lockPlaces(tx, places);
  // GST-5: whether it is somebody who is not wanted back
  await watchBarredGuests(tx, orgId, deps);
  const cleans = await planAround(tx, deps.clock, orgId, places);
  await askNews(tx, orgId);
  const done = { ...cleans, changed: cleans.changed.length, codes: 0 };
  if (i.bookingId === null || places[0] === undefined) return done;
  if (i.isNew) await agreeWithPlan(deps, tx, orgId, i.bookingId);
  // PAY-6: the money, for a booking a channel changed: what a no-show it cancelled still owes, and
  // the amounts still to be paid here
  await followMoney(deps, tx, orgId, i.bookingId);
  const codes = await planAccess(deps, tx, orgId, {
    propertyId: places[0],
    bookingIds: [i.bookingId],
  });
  return { ...done, codes: codes.issued + codes.moved + codes.revoked };
}

/** Consumer of booking.revision_applied for operations. */
export async function replanOperations(deps: OpsDeps, event: DomainEvent): Promise<Followed> {
  const { propertyId, movedFrom, ...payload } = event.payload as {
    propertyId: string;
    bookingId?: string;
    movedFrom?: { propertyId: string };
    diff?: Pick<RevisionDiff, "first">;
  };
  return asSystem(deps.db, event.orgId, async (tx) => {
    if (
      !(await claimEvent(
        tx,
        event.orgId,
        FOLLOWERS["booking.revision_applied"].operations,
        event.dedupeKey,
      ))
    )
      return NOTHING_FOLLOWED;
    const done = await followStay(deps, tx, event.orgId, {
      bookingId: payload.bookingId ?? (await bookingIdFromEvent(tx, event)),
      propertyIds: [propertyId, ...(movedFrom ? [movedFrom.propertyId] : [])],
      isNew: payload.diff?.first === true,
    });
    deps.log.info({ orgId: event.orgId, propertyId, ...done }, "ops.replan.done");
    return done;
  });
}

/** A stay moved to another room, or out of its room (to null). */
export interface RoomChange {
  bookingId: string;
  from: string | null;
  to: string | null;
}

/**
 * Consumer of booking.room_changed (CAL-12, INV-14): the code of the old room stops counting and
 * the stay gets the one of its new room. A stay taken out of its room gets it with the next.
 */
export async function followRoomChange(
  deps: OpsDeps,
  event: DomainEvent,
): Promise<{ issued: number; moved: number; revoked: number }> {
  const { propertyId, changes } = event.payload as { propertyId: string; changes: RoomChange[] };
  return followStays(deps, event, FOLLOWERS["booking.room_changed"].codes, {
    propertyId,
    bookingIds: changes.map((ch) => ch.bookingId),
  });
}

/**
 * Consumer of booking.times_agreed (spec 09 §9.2a): the code opens when the guest was told it
 * would, and stays the one they were sent.
 */
export async function followAgreedTimes(
  deps: OpsDeps,
  event: DomainEvent,
): Promise<{ issued: number; moved: number; revoked: number }> {
  const { propertyId, bookingId } = event.payload as { propertyId: string; bookingId: string };
  return followStays(deps, event, FOLLOWERS["booking.times_agreed"].codes, {
    propertyId,
    bookingIds: [bookingId],
  });
}

async function followStays(
  deps: OpsDeps,
  event: DomainEvent,
  consumer: string,
  at: { propertyId: string; bookingIds: readonly string[] },
): Promise<{ issued: number; moved: number; revoked: number }> {
  return asSystem(deps.db, event.orgId, async (tx) => {
    if (!(await claimEvent(tx, event.orgId, consumer, event.dedupeKey)))
      return { issued: 0, moved: 0, revoked: 0 };
    const done = await planAccess(deps, tx, event.orgId, at);
    deps.log.info({ orgId: event.orgId, propertyId: at.propertyId, ...done }, `${consumer}.done`);
    return done;
  });
}

async function bookingIdFromEvent(tx: Tx, event: DomainEvent): Promise<string | null> {
  if (event.aggregate.kind === "booking") {
    const [b] = await rawRows<{ id: string }>(
      tx,
      sql`select id from booking where channex_booking_id = ${event.aggregate.id} or id::text = ${event.aggregate.id} limit 1`,
    );
    return b?.id ?? null;
  }
  return null;
}

/** OPS-4 every minute: escalate unassigned same-day changeovers; each level is told once. */
export async function escalateTurnovers(deps: OpsDeps): Promise<{ escalated: number }> {
  // a day back from here is early enough for every place; the minutes count from its own window
  const { date: today } = localTime(deps.clock.now().epochMilliseconds, "UTC");
  const orgs = await withoutTenant(deps.db, (tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`select distinct org_id as id from turnover_task where is_same_day and assignee_id is null and state in ('planned','assigned') and date >= ${today}::date - 1`,
    ),
  );
  let escalated = 0;
  await eachOrg(
    deps.log,
    "ops.escalate",
    orgs.map((o) => o.id),
    (orgId) =>
      asSystem(deps.db, orgId, async (tx) => {
        const ops = new DrizzleOperationsRepository(tx, orgId);
        const open = await ops.openSameDayTasks(today);
        for (const e of dueEscalations(open, deps.clock.now().toString())) {
          const cur = e.task.escalatedLevel;
          if (cur === e.level || cur === "property_manager") continue;
          // which asks for the people in charge to be told
          await ops.markEscalated(e.task.id, e.level);
          escalated++;
        }
      }),
  );
  if (escalated) deps.log.warn({ escalated }, "ops.escalated");
  return { escalated };
}

/** Daily close per property once its local day has rolled (spec 08 §8.9); idempotent. */
export async function runDailyCloses(
  deps: Pick<OpsDeps, "db" | "clock" | "log">,
): Promise<{ closed: number }> {
  const props = await withoutTenant(deps.db, (tx) =>
    rawRows<{ org_id: string; id: string; timezone: string }>(
      tx,
      sql`select org_id, id, timezone from property where archived_at is null and state in ('live','syncing')`,
    ),
  );
  const close = (p: (typeof props)[number]) => {
    const yesterday = deps.clock.today(p.timezone).minusDays(1);
    return asSystem(deps.db, p.org_id, async (tx) => {
      const billing = new DrizzleBillingRepository(tx, p.org_id);
      const last = await billing.lastClose(p.id);
      let d = last ? LocalDate.parse(last).plusDays(1) : yesterday;
      if (yesterday.daysUntil(d) > 0) return 0;
      let done = 0;
      for (let i = 0; !d.isAfter(yesterday) && i < 31; d = d.plusDays(1), i++) {
        await billing.closeDay(p.id, d.toString());
        done++;
      }
      return done;
    });
  };
  const done = await oneByOne(props, close, (p, err) => {
    deps.log.error({ orgId: p.org_id, propertyId: p.id, err }, "daily_close.failed");
  });
  const closed = done.reduce((n, k) => n + k, 0);
  deps.log.info({ closed }, "daily_close.run");
  return { closed };
}

/** PCI-4: card metadata is purged after the retention window; the sweep is monitored and its failure is a P1. */
export async function purgeCardMetadata(
  deps: Pick<OpsDeps, "db" | "clock" | "log">,
  retentionDays = 30,
): Promise<{ purged: number }> {
  const r = await withoutTenant(deps.db, (tx) =>
    tx.execute(sql`update payment_instrument set masked_number = null, expiry = null, cardholder = null, provider_token_ref = null, vcc_balance_minor = null, purge_after = now()
    where purge_after is null and created_at < now() - make_interval(days => ${retentionDays}::int) and booking_id in (select id from booking where departure_date < (now() - make_interval(days => ${retentionDays}::int))::date)`),
  );
  const purged = Number((r as { rowCount?: number }).rowCount ?? 0);
  deps.log.info({ purged }, "retention.card_metadata");
  return { purged };
}
