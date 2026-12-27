import {
  credentialActionForDiff,
  credentialWindow,
  dueEscalations,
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
  DrizzleBillingRepository,
  DrizzleOperationsRepository,
  enqueueOutbox,
  rawRows,
  sql,
  withoutTenant,
  type Db,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { followMoney } from "./booking-money.js";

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
  const payload = event.payload as { propertyId: string; bookingId?: string; diff: RevisionDiff };
  return asSystem(deps.db, event.orgId, async (tx) => {
    if (!(await claimEvent(tx, event.orgId, "ops.replan", event.dedupeKey)))
      return { created: 0, cancelled: 0, changed: 0, credentials: "skipped" };
    const ops = new DrizzleOperationsRepository(tx, event.orgId);
    const [prop] = await rawRows<{ timezone: string }>(
      tx,
      sql`select timezone from property where id = ${payload.propertyId}`,
    );
    const today = deps.clock.today(prop?.timezone ?? "UTC");
    const r = await ops.replan(
      payload.propertyId,
      today.minusDays(1).toString(),
      today.plusDays(PLAN_WINDOW_DAYS).toString(),
    );
    for (const c of r.changed)
      if (c.assigneeId)
        await notify(deps, tx, event.orgId, {
          kind: "task_changed",
          to: c.assigneeId,
          text: `A turnover you are assigned to changed: ${c.change}`,
          ref: { taskId: c.id },
        });
    // INV-14: the credential follows the stay
    let credentials = "none";
    const bookingId = payload.bookingId ?? (await bookingIdFromEvent(tx, event));
    if (bookingId) {
      // PAY-6: so does the money, for a booking a channel changed: what a no-show it cancelled
      // still owes, and the amounts still to be paid here
      await followMoney(deps, tx, event.orgId, bookingId);
      const active = await ops.activeCredentials(bookingId);
      const action = credentialActionForDiff(payload.diff, active.length > 0);
      if (action !== "none") {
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
          // a stay that lost its room to the new dates gets its code with its next room
          const held = await rawRows<{ unit: string | null; only: boolean }>(
            tx,
            sql`select br.assigned_unit_id as unit, coalesce(rt.count_of_rooms, 1) <= 1 as only from booking_room br left join room_type rt on rt.id = br.room_type_id where br.booking_id = ${bookingId}`,
          );
          const keeps = (unitId: string | null): boolean =>
            unitId === null || held.some((h) => h.only || h.unit === unitId);
          if (b)
            for (const c of active.filter((x) => keeps(x.unitId)))
              await issueCredential(deps, tx, event.orgId, {
                propertyId: payload.propertyId,
                bookingId,
                unitId: c.unitId,
                type: c.type,
                timezone: prop?.timezone ?? "UTC",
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

/** A stay moved to another room, or out of its room (to null). */
export interface RoomChange {
  bookingId: string;
  from: string | null;
  to: string | null;
}

/** Why a code was taken back when its stay left the room; the next room brings a new one. */
const ROOM_CHANGED = "room changed";

/**
 * Consumer of booking.room_changed (CAL-12, INV-14): the code of the old room stops working and
 * the stay gets one for its new room. A stay taken out of its room gets the code with the next
 * room it is given. Bookings that never had a code are left alone.
 */
export async function followRoomChange(
  deps: OpsDeps,
  event: DomainEvent,
): Promise<{ revoked: number; issued: number }> {
  const { propertyId, changes } = event.payload as { propertyId: string; changes: RoomChange[] };
  return asSystem(deps.db, event.orgId, async (tx) => {
    const done = { revoked: 0, issued: 0 };
    if (!(await claimEvent(tx, event.orgId, "ops.room_changed", event.dedupeKey))) return done;
    const ops = new DrizzleOperationsRepository(tx, event.orgId);
    for (const ch of changes) {
      const [b] = await rawRows<{ arrival: string; departure: string; timezone: string }>(
        tx,
        sql`select b.arrival_date::text as arrival, b.departure_date::text as departure, p.timezone from booking b join property p on p.id = b.property_id where b.id = ${ch.bookingId} and b.property_id = ${propertyId} and b.status <> 'cancelled'`,
      );
      if (!b) continue;
      const active = await ops.activeCredentials(ch.bookingId);
      const types = new Set<(typeof active)[number]["type"]>();
      for (const c of active) {
        if (c.unitId === null || c.unitId !== ch.from) continue;
        await deps.lock.revoke({ unitRef: c.unitId, providerRef: c.providerRef });
        await ops.revokeCredential(c.id, ROOM_CHANGED);
        types.add(c.type);
        done.revoked++;
      }
      if (ch.to === null) continue;
      if (types.size === 0 && active.length === 0) {
        const [last] = await rawRows<{ type: (typeof active)[number]["type"]; reason: string }>(
          tx,
          sql`select type, revoke_reason as reason from access_credential where booking_id = ${ch.bookingId} order by issued_at desc, id desc limit 1`,
        );
        if (last && [ROOM_CHANGED, "dates changed"].includes(last.reason)) types.add(last.type);
      }
      for (const type of types) {
        await issueCredential(deps, tx, event.orgId, {
          propertyId,
          bookingId: ch.bookingId,
          unitId: ch.to,
          type,
          timezone: b.timezone,
          arrivalDate: b.arrival,
          departureDate: b.departure,
          issuedBy: "system:inv-14",
        });
        done.issued++;
      }
    }
    deps.log.info({ orgId: event.orgId, propertyId, ...done }, "ops.room_changed.done");
    return done;
  });
}

/**
 * Consumer of booking.times_agreed (spec 09 §9.2a): the code opens when the guest was told it
 * would. A code nobody programmed into a lock only has its window moved, so the guest keeps the
 * code they were sent; a lock that can move a window is asked to; any other gets a new code.
 */
export async function followAgreedTimes(
  deps: OpsDeps,
  event: DomainEvent,
): Promise<{ moved: number; issued: number }> {
  const { propertyId, bookingId } = event.payload as { propertyId: string; bookingId: string };
  return asSystem(deps.db, event.orgId, async (tx) => {
    const done = { moved: 0, issued: 0 };
    if (!(await claimEvent(tx, event.orgId, "ops.times_agreed", event.dedupeKey))) return done;
    const ops = new DrizzleOperationsRepository(tx, event.orgId);
    const [b] = await rawRows<{ arrival: string; departure: string; timezone: string }>(
      tx,
      sql`select b.arrival_date::text as arrival, b.departure_date::text as departure, p.timezone from booking b join property p on p.id = b.property_id where b.id = ${bookingId} and b.property_id = ${propertyId} and b.status <> 'cancelled'`,
    );
    if (!b) return done;
    const times = await ops.stayTimes(propertyId, bookingId);
    const window = credentialWindow({
      arrivalDate: b.arrival,
      departureDate: b.departure,
      timezone: b.timezone,
      checkInTime: times.checkIn,
      checkOutTime: times.checkOut,
    });
    for (const c of await ops.activeCredentials(bookingId)) {
      if (
        Date.parse(c.validFrom) === Date.parse(window.validFrom) &&
        Date.parse(c.validTo) === Date.parse(window.validTo)
      )
        continue;
      const unitRef = c.unitId ?? propertyId;
      if (c.providerRef === null || deps.lock.extend) {
        if (c.providerRef !== null)
          await deps.lock.extend!({ unitRef, providerRef: c.providerRef, window });
        await ops.moveCredentialWindow(c.id, window);
        done.moved++;
        continue;
      }
      await deps.lock.revoke({ unitRef, providerRef: c.providerRef });
      await ops.revokeCredential(c.id, "times changed");
      await issueCredential(deps, tx, event.orgId, {
        propertyId,
        bookingId,
        unitId: c.unitId,
        type: c.type,
        timezone: b.timezone,
        arrivalDate: b.arrival,
        departureDate: b.departure,
        issuedBy: "system:inv-14",
      });
      done.issued++;
    }
    deps.log.info({ orgId: event.orgId, propertyId, ...done }, "ops.times_agreed.done");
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
  // the code opens and closes with this guest's own hours, not with a fixed 15:00 and 10:00
  const times = await new DrizzleOperationsRepository(tx, orgId).stayTimes(
    input.propertyId,
    input.bookingId,
  );
  const window = credentialWindow({
    arrivalDate: input.arrivalDate,
    departureDate: input.departureDate,
    timezone: input.timezone,
    checkInTime: times.checkIn,
    checkOutTime: times.checkOut,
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

/** PCI-4: card metadata is purged after the retention window; the sweep is monitored and its failure is a P1. */
export async function purgeCardMetadata(
  deps: Pick<OpsDeps, "db" | "clock" | "log">,
  retentionDays = 30,
): Promise<{ purged: number }> {
  const r = await withoutTenant(deps.db, (tx) =>
    tx.execute(sql`update payment_instrument set masked_number = null, expiry = null, cardholder = null, provider_token_ref = null, vcc_balance_minor = null, purge_after = now()
    where purge_after is null and created_at < now() - make_interval(days => ${retentionDays}::int) and booking_id in (select id from booking where departure_date < current_date - ${retentionDays}::int)`),
  );
  const purged = Number((r as { rowCount?: number }).rowCount ?? 0);
  deps.log.info({ purged }, "retention.card_metadata");
  return { purged };
}
