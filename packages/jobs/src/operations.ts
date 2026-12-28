import {
  credentialActionForDiff,
  credentialWindow,
  dayIn,
  dueEscalations,
  Id,
  LocalDate,
  turnoverClashes,
  type Clock,
  type CredentialWindow,
  type Crypto,
  type DomainEvent,
  type LockProvider,
  type RevisionDiff,
} from "@pms/core";
import {
  agreedTimesFor,
  asSystem,
  claimEvent,
  DrizzleBillingRepository,
  DrizzleOperationsRepository,
  DrizzleStayExtraRepository,
  rawRows,
  sql,
  tiedProperties,
  withoutTenant,
  type Db,
  type Replanned,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { followCheckIn } from "./check-in.js";
import { tellOfNewJobs } from "./cleaning.js";
import { eachOrg, oneByOne } from "./each-org.js";
import { notifyTeam, type TeamNotice } from "./notifications.js";
import { lapseStayExtras } from "./upsells.js";

export interface OpsDeps {
  db: Db;
  clock: Clock;
  crypto: Crypto;
  lock: LockProvider;
  log: Logger;
  /** Where notices go (OPS-3, OPS-4) instead of the outbox: for tests. */
  notify?: (tx: Tx, orgId: string, n: OpsNotice) => Promise<void>;
}

/** Every notice of this module has a plain sentence too, for logs and older readers. */
type OpsNotice = Omit<TeamNotice, "dedupeKey"> & { text: string; ref: Record<string, unknown> };

export const PLAN_WINDOW_DAYS = 400;

async function notify(deps: OpsDeps, tx: Tx, orgId: string, n: OpsNotice): Promise<void> {
  if (deps.notify) return deps.notify(tx, orgId, n);
  const now = deps.clock.now();
  await notifyTeam(tx, orgId, now.toString(), {
    ...n,
    dedupeKey: `${JSON.stringify(n.ref)}:${String(now.epochMilliseconds)}`,
  });
}

/**
 * Consumer of booking.revision_applied for operations (RES-4, OPS-1, OPS-3, INV-14):
 * re-plan the property's turnover tasks, tell assignees what changed, and revoke
 * or reissue access credentials when the stay was cancelled or its dates moved.
 */
export async function replanOperations(
  deps: OpsDeps,
  event: DomainEvent,
): Promise<{ created: number; cancelled: number; changed: number; credentials: string }> {
  const payload = event.payload as { propertyId: string; bookingId?: string; diff: RevisionDiff };
  return asSystem(deps.db, event.orgId, async (tx) => {
    if (!(await claimEvent(tx, event.orgId, "ops.replan", event.dedupeKey)))
      return { created: 0, cancelled: 0, changed: 0, credentials: "skipped" };
    const ops = new DrizzleOperationsRepository(tx, event.orgId);
    const bookingId = payload.bookingId ?? (await bookingIdFromEvent(tx, event));
    // UP-6: what was agreed for a day the stay no longer has falls away before the plan is made
    if (bookingId) {
      await lapseStayExtras(deps, tx, event.orgId, bookingId);
      // CHK-4: a signature is for the dates it was given for
      await followCheckIn(deps, tx, event.orgId, bookingId);
    }
    const r = await replanProperty(deps, tx, event.orgId, payload.propertyId);
    // INV-14: the credential follows the stay
    let credentials = "none";
    if (bookingId) {
      const active = await ops.activeCredentials(bookingId);
      const action = credentialActionForDiff(payload.diff, active.length > 0);
      if (action === "extend") {
        await followStay(deps, tx, event.orgId, bookingId);
        credentials = action;
      } else if (action !== "none") {
        for (const c of active) {
          await deps.lock.revoke({
            unitRef: c.unitId ?? payload.propertyId,
            providerRef: c.providerRef,
          });
          await ops.revokeCredential(
            c.id,
            action === "revoke" ? "booking cancelled" : "dates changed",
          );
        }
        if (action === "reissue") {
          const [b] = await rawRows<{ arrival_date: string; departure_date: string }>(
            tx,
            sql`select arrival_date::text, departure_date::text from booking where id = ${bookingId}`,
          );
          if (b)
            for (const c of active)
              await issueCredential(deps, tx, event.orgId, {
                propertyId: payload.propertyId,
                bookingId,
                unitId: c.unitId,
                type: c.type,
                arrivalDate: b.arrival_date,
                departureDate: b.departure_date,
                issuedBy: "system:inv-14",
              });
        }
        credentials = action;
      }
    }
    deps.log.info(
      {
        orgId: event.orgId,
        propertyId: payload.propertyId,
        ...r,
        changed: r.changed.length,
        credentials,
      },
      "ops.replan.done",
    );
    return { created: r.created, cancelled: r.cancelled, changed: r.changed.length, credentials };
  });
}

/**
 * Plans the property's cleaning tasks again and tells the people assigned what changed. Used
 * when a booking changed, when hours were agreed with a guest (spec 10 §10.5a) and when another
 * site's calendar brought or lost a guest (spec 06 §6.7a). Where the house is also sold whole or
 * by the floor (spec 06 §6.7b), a guest here is an arrival there: those are planned again too.
 */
export async function replanProperty(
  deps: OpsDeps,
  tx: Tx,
  orgId: string,
  propertyId: string,
): Promise<Replanned> {
  const r = await replanOne(deps, tx, orgId, propertyId);
  for (const id of await tiedProperties(tx, propertyId)) await replanOne(deps, tx, orgId, id);
  return r;
}

async function replanOne(
  deps: OpsDeps,
  tx: Tx,
  orgId: string,
  propertyId: string,
): Promise<Replanned> {
  const ops = new DrizzleOperationsRepository(tx, orgId);
  const house = await houseTimes(tx, propertyId);
  const today = deps.clock.today(house.timezone);
  const from = today.minusDays(1).toString();
  const to = today.plusDays(PLAN_WINDOW_DAYS).toString();
  const times = { checkInTime: house.checkIn, checkOutTime: house.checkOut };
  const r = await ops.replan(propertyId, from, to, times);
  for (const c of r.changed)
    if (c.assigneeId && c.date >= today.toString())
      await notify(deps, tx, orgId, {
        kind: "task_changed",
        to: c.assigneeId,
        propertyId,
        params: { date: c.date, from: c.windowFrom, to: c.windowTo },
        path: "/cleaner",
        text: `A turnover you are assigned to changed: ${c.change}`,
        ref: { taskId: c.id },
      });
  // a cleaner who is not told stands in front of a locked door
  for (const c of r.dropped)
    if (c.assigneeId && c.date >= today.toString())
      await notify(deps, tx, orgId, {
        kind: "task_cancelled",
        to: c.assigneeId,
        propertyId,
        params: { date: c.date },
        path: "/cleaner",
        text: `The turnover on ${c.date} is no longer needed`,
        ref: { taskId: c.id },
      });
  // CLN-2: a new clean went straight to whoever cleans the home as a rule
  for (const j of r.given) await tellOfNewJobs(deps, tx, orgId, propertyId, j.assigneeId, [j]);
  // UP-5: a promise a new booking made impossible is said out loud, once
  const { cleanMinutes } = await new DrizzleStayExtraRepository(tx, orgId, deps.crypto).settingsFor(
    propertyId,
  );
  const stays = await ops.staysForProperty(propertyId, today.toString(), to);
  for (const clash of turnoverClashes(stays, { ...times, cleanMinutes }))
    if (clash.date >= today.toString())
      await notifyTeam(tx, orgId, deps.clock.now().toString(), {
        kind: "extra_clash",
        to: null,
        propertyId,
        params: { date: clash.date, leaves: clash.leaves, arrives: clash.arrives },
        path: `/operations?date=${clash.date}`,
        text: `On ${clash.date} guests leave at ${clash.leaves} and the next were promised ${clash.arrives}`,
        ref: { bookingId: clash.arrivingBookingId },
        dedupeKey: `${clash.departingBookingId}:${clash.arrivingBookingId}:${clash.leaves}:${clash.arrives}`,
      });
  return r;
}

/**
 * OPS-3, once a night: every home is planned again, so a clean that the events of the day left out,
 * or house hours somebody changed, are put right without waiting for the next booking. A home that
 * cannot be planned is logged and does not keep the others waiting.
 */
export async function replanEveryHome(
  deps: OpsDeps,
): Promise<{ homes: number; corrected: number; failed: number }> {
  const homes = await withoutTenant(deps.db, (tx) =>
    rawRows<{ id: string; org_id: string }>(
      tx,
      sql`select id, org_id from property where archived_at is null order by org_id, id`,
    ),
  );
  const sum = { homes: homes.length, corrected: 0, failed: 0 };
  for (const h of homes)
    try {
      const r = await asSystem(deps.db, h.org_id, (tx) => replanOne(deps, tx, h.org_id, h.id));
      sum.corrected += r.created + r.cancelled + r.changed.length;
    } catch (e) {
      sum.failed++;
      deps.log.error({ err: e, orgId: h.org_id, propertyId: h.id }, "ops.replan_home.failed");
    }
  deps.log.info(sum, "ops.replan_every_home");
  return sum;
}

/** Consumer of booking.extra_agreed: a guest leaves later or comes earlier, and the clean moves with it. */
export async function replanForExtra(deps: OpsDeps, event: DomainEvent): Promise<boolean> {
  const { propertyId } = event.payload as { propertyId: string };
  return asSystem(deps.db, event.orgId, async (tx) => {
    if (!(await claimEvent(tx, event.orgId, "ops.replan_extra", event.dedupeKey))) return false;
    await replanProperty(deps, tx, event.orgId, propertyId);
    return true;
  });
}

/** The property's clock and its house times (spec 03 §3.2). */
async function houseTimes(
  tx: Tx,
  propertyId: string,
): Promise<{ timezone: string; checkIn: string; checkOut: string }> {
  const [p] = await rawRows<{
    timezone: string;
    check_in: string | null;
    check_out: string | null;
  }>(
    tx,
    sql`select p.timezone, pol.check_in_time as check_in, pol.check_out_time as check_out from property p
        left join lateral (select check_in_time, check_out_time from policy where property_id = p.id order by id limit 1) pol on true
        where p.id = ${propertyId}`,
  );
  return {
    timezone: p?.timezone ?? "UTC",
    checkIn: p?.check_in ?? "15:00",
    checkOut: p?.check_out ?? "11:00",
  };
}

/**
 * The hours a stay's codes work in, brought in line with the stay: its dates, and the times
 * agreed with the guest. The code stays the same where the lock can do that; the guest has it
 * on a piece of paper by now.
 */
export async function followStay(
  deps: Pick<OpsDeps, "crypto" | "lock">,
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<void> {
  const ops = new DrizzleOperationsRepository(tx, orgId);
  const active = await ops.activeCredentials(bookingId);
  const [b] = await rawRows<{ property_id: string; arrival: string; departure: string }>(
    tx,
    sql`select property_id, arrival_date::text as arrival, departure_date::text as departure from booking where id = ${bookingId}`,
  );
  if (!b || active.length === 0) return;
  const window = await stayWindow(tx, {
    propertyId: b.property_id,
    bookingId,
    arrivalDate: b.arrival,
    departureDate: b.departure,
  });
  const extras = new DrizzleStayExtraRepository(tx, orgId, deps.crypto);
  for (const c of active) {
    if (
      Date.parse(c.validFrom) === Date.parse(window.validFrom) &&
      Date.parse(c.validTo) === Date.parse(window.validTo)
    )
      continue;
    const unitRef = c.unitId ?? b.property_id;
    if (deps.lock.move) await deps.lock.move({ unitRef, providerRef: c.providerRef, window });
    else if (c.providerRef !== null) {
      // the lock only knows new codes
      await deps.lock.revoke({ unitRef, providerRef: c.providerRef });
      await ops.revokeCredential(c.id, "hours changed");
      await issueCredential(deps, tx, orgId, {
        propertyId: b.property_id,
        bookingId,
        unitId: c.unitId,
        type: c.type,
        arrivalDate: b.arrival,
        departureDate: b.departure,
        issuedBy: "system:inv-14",
      });
      continue;
    }
    await extras.moveCredential(c.id, window);
  }
}

/** From an hour before the guest may come to an hour after they have to leave. */
async function stayWindow(
  tx: Tx,
  stay: { propertyId: string; bookingId: string; arrivalDate: string; departureDate: string },
): Promise<CredentialWindow> {
  const house = await houseTimes(tx, stay.propertyId);
  const agreed = await agreedTimesFor(tx, stay.bookingId);
  return credentialWindow({
    arrivalDate: stay.arrivalDate,
    departureDate: stay.departureDate,
    timezone: house.timezone,
    checkInTime: agreed.checkIn ?? house.checkIn,
    checkOutTime: agreed.checkOut ?? house.checkOut,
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

/** Issue a credential through the lock port and seal it; the plain value never leaves this function except to the caller who displays it once. */
export async function issueCredential(
  deps: Pick<OpsDeps, "crypto" | "lock">,
  tx: Tx,
  orgId: string,
  input: {
    propertyId: string;
    bookingId: string;
    unitId: string | null;
    type: "door_code" | "lockbox" | "smart_lock" | "key_handover";
    arrivalDate: string;
    departureDate: string;
    issuedBy: string;
  },
): Promise<{ id: string; value: string; validFrom: string; validTo: string }> {
  const window = await stayWindow(tx, input);
  const issued = await deps.lock.issue({
    unitRef: input.unitId ?? input.propertyId,
    bookingId: input.bookingId,
    window,
    type: input.type,
  });
  const id = Id.next();
  await new DrizzleOperationsRepository(tx, orgId).insertCredential({
    id,
    propertyId: input.propertyId,
    bookingId: input.bookingId,
    unitId: input.unitId,
    type: input.type,
    valueEnc: await deps.crypto.seal(issued.value),
    value: issued.value,
    window,
    providerRef: issued.providerRef,
    issuedBy: input.issuedBy,
  });
  return { id, value: issued.value, ...window };
}

/** OPS-4 every minute: escalate unassigned same-day changeovers; each level notifies once. */
export async function escalateTurnovers(deps: OpsDeps): Promise<{ escalated: number }> {
  // a day back from here is early enough for every listing; the minutes count from its own window
  const today = dayIn(deps.clock.now().toString(), "UTC");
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
          const { escalatedLevel: cur, propertyId } = e.task as (typeof open)[number];
          if (cur === e.level || cur === "property_manager") continue;
          await ops.markEscalated(e.task.id, e.level);
          await notify(deps, tx, orgId, {
            kind: "turnover_escalation",
            to: null,
            propertyId,
            params: { date: e.task.date, minutes: String(Math.max(0, e.minutesLeft)) },
            path: "/operations",
            text: `Same-day changeover on ${e.task.date} has no cleaner; ${String(Math.max(0, e.minutesLeft))} minutes left in its window (${e.level.replace("_", " ")})`,
            ref: { taskId: e.task.id, level: e.level },
          });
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
