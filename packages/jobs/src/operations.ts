import {
  credentialActionForDiff,
  credentialWindow,
  dueEscalations,
  endOfDay,
  Id,
  LocalDate,
  type Clock,
  type Crypto,
  type DomainEvent,
  type LockProvider,
  type RevisionDiff,
} from "@pms/core";
import {
  asSystem,
  claimEvent,
  comesSql,
  DrizzleBillingRepository,
  DrizzleOperationsRepository,
  enqueueOutbox,
  linkedProperties,
  rawRows,
  sql,
  unitTakenSql,
  withoutTenant,
  type Db,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { orgsWithProperties } from "./ari-events.js";
import { watchBarredGuests } from "./barred-guests.js";
import { settleChannelAlerts } from "./channel-reports.js";
import { FOLLOWERS } from "./followers.js";

export interface OpsDeps {
  db: Db;
  clock: Clock;
  crypto: Crypto;
  lock: LockProvider;
  log: Logger;
  /** Where notifications go (OPS-3, OPS-4); the outbox carries them to notify.deliver. */
  notify?: (
    tx: Tx,
    orgId: string,
    n: { kind: string; to: string | null; text: string; ref: Record<string, unknown> },
  ) => Promise<void>;
}

export const PLAN_WINDOW_DAYS = 400;

/** Why the codes of a guest stopped who never came: the way back looks for it. */
export const DID_NOT_ARRIVE = "did not arrive";

async function notify(
  deps: OpsDeps,
  tx: Tx,
  orgId: string,
  n: { kind: string; to: string | null; text: string; ref: Record<string, unknown> },
): Promise<void> {
  if (deps.notify) return deps.notify(tx, orgId, n);
  await enqueueOutbox(tx, {
    type: `notify.${n.kind}`,
    orgId: orgId as Id,
    aggregate: { kind: "notification", id: Id.next() },
    payload: n,
    occurredAt: deps.clock.now().toString(),
    dedupeKey: `notify:${n.kind}:${JSON.stringify(n.ref)}:${String(deps.clock.now().epochMilliseconds)}`,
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
  const payload = event.payload as {
    propertyId: string;
    bookingId?: string;
    diff: RevisionDiff;
  };
  return asSystem(deps.db, event.orgId, async (tx) => {
    if (!(await claimEvent(tx, event.orgId, FOLLOWERS.operations, event.dedupeKey)))
      return { created: 0, cancelled: 0, changed: 0, credentials: "skipped" };
    const ops = new DrizzleOperationsRepository(tx, event.orgId);
    const r = await replanAround(deps, tx, event.orgId, [payload.propertyId]);
    await tellAssignees(deps, tx, event.orgId, r.changed);
    // INV-14: the credential follows the stay
    let credentials = "none";
    const bookingId = payload.bookingId ?? (await bookingIdFromEvent(tx, event));
    if (bookingId) {
      const has = (await ops.activeCredentials(bookingId)).length > 0;
      const action = credentialActionForDiff(payload.diff, has);
      if (action !== "none")
        await followStay(deps, tx, event.orgId, {
          bookingId,
          moved: false,
          goesOn: action === "reissue",
          why: action === "revoke" ? "booking cancelled" : "dates changed",
        });
      if (payload.diff.expectedAgain) await codesAgain(deps, tx, event.orgId, bookingId);
      credentials = action;
    }
    // another card came, or the channel has cancelled what it was to be told about
    await settleChannelAlerts(tx, event.orgId, deps.clock);
    await watchBarredGuests(tx, event.orgId, deps);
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

/** What goes with a guest who is moved: cleaning on both sides, whoever does it, and the codes. */
export async function moveAlong(
  deps: OpsDeps,
  tx: Tx,
  orgId: string,
  i: { bookingId: string; propertyIds: readonly string[] },
): Promise<void> {
  const r = await replanAround(deps, tx, orgId, i.propertyIds);
  await tellAssignees(deps, tx, orgId, r.changed);
  await followStay(deps, tx, orgId, {
    bookingId: i.bookingId,
    moved: true,
    goesOn: true,
    why: "stay moved",
  });
}

/**
 * INV-14: the door follows the stay. The codes a booking has stop working, and one that goes on
 * gets new ones where the guest sleeps now. Somebody who changes flats in the middle of a stay has
 * the rest of the day to fetch their things: the old code ends with it, not under their hands.
 */
export async function followStay(
  deps: OpsDeps,
  tx: Tx,
  orgId: string,
  i: {
    bookingId: string;
    moved: boolean;
    goesOn: boolean;
    why: string;
    /** Only the codes of this door, for one room of several. */
    unitId?: string | null;
  },
): Promise<void> {
  const ops = new DrizzleOperationsRepository(tx, orgId);
  // one that ends tonight anyway was replaced before
  const active = (await ops.activeCredentials(i.bookingId)).filter(
    (c) => c.revokeAfter === null && (i.unitId === undefined || c.unitId === i.unitId),
  );
  if (active.length === 0) return;
  const [b] = await rawRows<{
    property_id: string;
    arrival_date: string;
    departure_date: string;
    timezone: string;
    unit_id: string | null;
    inside: boolean;
  }>(
    tx,
    // the unit the guest sleeps in now, or the only one the property has
    sql`select b.property_id, b.arrival_date::text, b.departure_date::text, p.timezone, coalesce(
          (select br.assigned_unit_id from booking_room br where br.booking_id = b.id and br.assigned_unit_id is not null order by br.checkin_date, br.id limit 1),
          (select u.id from unit u where u.property_id = b.property_id and u.is_system_managed and u.archived_at is null limit 1)) as unit_id,
        exists (select 1 from stay_state ss where ss.booking_id = b.id and ss.state = 'checked_in') as inside
      from booking b join property p on p.id = b.property_id where b.id = ${i.bookingId}`,
  );
  if (!b) return;
  const today = deps.clock.today(b.timezone).toString();
  const slept = i.moved && i.goesOn && (b.inside || b.arrival_date < today);
  for (const c of active) {
    if (slept) {
      await ops.endCredentialAt(c.id, endOfDay(today, b.timezone), i.why);
      continue;
    }
    await deps.lock.revoke({ unitRef: c.unitId ?? c.propertyId, providerRef: c.providerRef });
    await ops.revokeCredential(c.id, i.why);
  }
  if (!i.goesOn) return;
  for (const c of active)
    await issueCredential(deps, tx, orgId, {
      propertyId: b.property_id,
      bookingId: i.bookingId,
      unitId: i.moved ? b.unit_id : c.unitId,
      type: c.type,
      timezone: b.timezone,
      arrivalDate: b.arrival_date,
      departureDate: b.departure_date,
      issuedBy: "system:inv-14",
    });
}

interface StoppedCode {
  propertyId: string;
  unitId: string | null;
  type: Parameters<typeof issueCredential>[3]["type"];
  timezone: string;
  arrivalDate: string;
  departureDate: string;
}

/**
 * The doors of a booking whose code stopped when nobody was expected, as far as they are still
 * theirs. `again` is a room that is about to be waited for once more.
 */
export async function stoppedCodes(
  deps: Pick<OpsDeps, "clock">,
  tx: Tx,
  bookingId: string,
  again: string | null = null,
): Promise<StoppedCode[]> {
  return rawRows<StoppedCode>(
    tx,
    sql`select distinct b.property_id as "propertyId", c.unit_id as "unitId", c.type, p.timezone, b.arrival_date::text as "arrivalDate", b.departure_date::text as "departureDate"
        from access_credential c join booking b on b.id = c.booking_id join property p on p.id = b.property_id
        where c.booking_id = ${bookingId} and c.revoke_reason = ${DID_NOT_ARRIVE} and b.status <> 'cancelled'
          and b.departure_date >= (${deps.clock.now().toString()}::timestamptz at time zone p.timezone)::date
          and (c.unit_id is null
            or exists (select 1 from unit u where u.id = c.unit_id and u.property_id = b.property_id and u.is_system_managed)
            or exists (select 1 from booking_room br where br.booking_id = b.id and br.assigned_unit_id = c.unit_id
              and (br.id = ${again}::uuid or ${comesSql()}) and not ${unitTakenSql("br")}))
          and not exists (select 1 from access_credential x where x.booking_id = b.id and x.revoked_at is null
            and x.type = c.type and x.unit_id is not distinct from c.unit_id)`,
  );
}

/**
 * They come after all (spec 08 §8.10): a new code for every door whose code stopped. A room that has
 * to be assigned again gets one with it.
 */
export async function codesAgain(
  deps: OpsDeps,
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<void> {
  for (const code of await stoppedCodes(deps, tx, bookingId))
    await issueCredential(deps, tx, orgId, { ...code, bookingId, issuedBy: "system:inv-14" });
}

/** Codes whose last day is over (INV-14), one transaction each: one stubborn lock holds up nobody else. */
export async function revokeEndedCredentials(deps: OpsDeps): Promise<{ revoked: number }> {
  const now = deps.clock.now().toString();
  const orgs = await withoutTenant(deps.db, (tx) =>
    rawRows<{ org_id: string }>(
      tx,
      sql`select org_id from access_credential where revoked_at is null and revoke_after <= ${now}`,
    ),
  );
  let revoked = 0;
  for (const { org_id: orgId } of orgs)
    await asSystem(deps.db, orgId, async (tx) => {
      const ops = new DrizzleOperationsRepository(tx, orgId);
      const [c] = await ops.endingCredentials(now);
      if (!c) return;
      await deps.lock.revoke(c);
      await ops.revokeCredential(c.id, c.reason);
      revoked++;
    });
  if (revoked) deps.log.info({ revoked }, "ops.credentials.ended");
  return { revoked };
}

export async function tellAssignees(
  deps: OpsDeps,
  tx: Tx,
  orgId: string,
  changed: ReadonlyArray<{ id: string; assigneeId: string | null; change: string }>,
): Promise<void> {
  for (const c of changed)
    if (c.assigneeId)
      await notify(deps, tx, orgId, {
        kind: "task_changed",
        to: c.assigneeId,
        text: `A turnover you are assigned to changed: ${c.change}`,
        ref: { taskId: c.id },
      });
}

/**
 * The cleaning plan of every live property compared with its bookings, once a night: the window
 * moves on by a day, and a clean that went missing is there again before the guest is.
 */
export async function replanNightly(
  deps: OpsDeps,
): Promise<{ properties: number; created: number; cancelled: number; changed: number }> {
  const out = { properties: 0, created: 0, cancelled: 0, changed: 0 };
  for (const orgId of await withoutTenant(deps.db, (tx) => orgsWithProperties(tx, ["live"]))) {
    const ids = await asSystem(deps.db, orgId, (tx) =>
      rawRows<{ id: string }>(tx, sql`select id from property where state = 'live' order by id`),
    );
    for (const { id } of ids) {
      const r = await asSystem(deps.db, orgId, async (tx) => {
        const done = await replanOne(deps, tx, orgId, id);
        await tellAssignees(deps, tx, orgId, done.changed);
        return done;
      });
      out.properties++;
      out.created += r.created;
      out.cancelled += r.cancelled;
      out.changed += r.changed.length;
    }
  }
  deps.log.info(out, "ops.replan.nightly");
  return out;
}

type Replanned = Awaited<ReturnType<DrizzleOperationsRepository["replan"]>>;

/**
 * Cleaning planned again for these properties and for every other listing of the same rooms: a stay
 * in the villa changes what has to be ready upstairs (spec 06 §6.2a).
 */
export async function replanAround(
  deps: Pick<OpsDeps, "clock">,
  tx: Tx,
  orgId: string,
  propertyIds: readonly string[],
): Promise<Replanned> {
  const all = new Set<string>();
  for (const id of propertyIds) for (const near of await linkedProperties(tx, id)) all.add(near);
  const total: Replanned = { created: 0, cancelled: 0, changed: [] };
  for (const propertyId of all) {
    const r = await replanOne(deps, tx, orgId, propertyId);
    total.created += r.created;
    total.cancelled += r.cancelled;
    total.changed.push(...r.changed);
  }
  return total;
}

async function replanOne(
  deps: Pick<OpsDeps, "clock">,
  tx: Tx,
  orgId: string,
  propertyId: string,
): Promise<Replanned> {
  const [prop] = await rawRows<{
    timezone: string;
    check_in: string | null;
    check_out: string | null;
  }>(
    tx,
    sql`select p.timezone, (select check_in_time from policy where property_id = p.id limit 1) as check_in, (select check_out_time from policy where property_id = p.id limit 1) as check_out from property p where p.id = ${propertyId}`,
  );
  const today = deps.clock.today(prop?.timezone ?? "UTC");
  return new DrizzleOperationsRepository(tx, orgId).replan(
    propertyId,
    today.minusDays(1).toString(),
    today.plusDays(PLAN_WINDOW_DAYS).toString(),
    { checkInTime: prop?.check_in ?? "15:00", checkOutTime: prop?.check_out ?? "10:00" },
  );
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
  deps: OpsDeps,
  tx: Tx,
  orgId: string,
  input: {
    propertyId: string;
    bookingId: string;
    unitId: string | null;
    type: "door_code" | "lockbox" | "smart_lock" | "key_handover";
    timezone: string;
    arrivalDate: string;
    departureDate: string;
    issuedBy: string;
  },
): Promise<{ id: string; value: string; validFrom: string; validTo: string }> {
  // the house's own hours: a code that ends before the check-out time locks a guest out
  const [hours] = await rawRows<{ checkIn: string | null; checkOut: string | null }>(
    tx,
    sql`select check_in_time as "checkIn", check_out_time as "checkOut" from policy where property_id = ${input.propertyId} limit 1`,
  );
  const window = credentialWindow({
    arrivalDate: input.arrivalDate,
    departureDate: input.departureDate,
    timezone: input.timezone,
    ...(hours?.checkIn ? { checkInTime: hours.checkIn.slice(0, 5) } : {}),
    ...(hours?.checkOut ? { checkOutTime: hours.checkOut.slice(0, 5) } : {}),
  });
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
  const today = deps.clock.now().toString().slice(0, 10);
  const orgs = await withoutTenant(deps.db, (tx) =>
    rawRows<{ org_id: string }>(
      tx,
      sql`select distinct org_id from turnover_task where is_same_day and assignee_id is null and state in ('planned','assigned') and date >= ${today}::date - 1`,
    ),
  );
  let escalated = 0;
  for (const { org_id: orgId } of orgs) {
    await asSystem(deps.db, orgId, async (tx) => {
      const ops = new DrizzleOperationsRepository(tx, orgId);
      const open = await ops.openSameDayTasks(today);
      for (const e of dueEscalations(open, deps.clock.now().toString())) {
        const cur = (e.task as (typeof open)[number]).escalatedLevel;
        if (cur === e.level || cur === "property_manager") continue;
        await ops.markEscalated(e.task.id, e.level);
        await notify(deps, tx, orgId, {
          kind: "turnover_escalation",
          to: null,
          text: `Same-day changeover on ${e.task.date} has no cleaner; ${String(Math.max(0, e.minutesLeft))} minutes left in its window (${e.level.replace("_", " ")})`,
          ref: { taskId: e.task.id, level: e.level },
        });
        escalated++;
      }
    });
  }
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
  let closed = 0;
  for (const p of props) {
    const yesterday = deps.clock.today(p.timezone).minusDays(1);
    const n = await asSystem(deps.db, p.org_id, async (tx) => {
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
    closed += n;
  }
  deps.log.info({ closed }, "daily_close.run");
  return { closed };
}
