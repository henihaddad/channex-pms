import { FakeClock, Id, type RepairChange } from "@pms/core";
import { asSystem, DrizzleOperationsRepository, rawRows, sql, type Tx } from "@pms/db";
import { recomputeAvailability, updateRepair } from "@pms/jobs";
import { dayFrom, listingOf, type Kit } from "./showcase-kit.js";

interface Told {
  /** Who of the team wrote it down; null when a guest did. */
  by: "dulce" | "nuno" | "rui" | null;
  daysAgo: number;
  severity: "low" | "normal" | "high" | "urgent";
  category: string;
  what: string;
  /** Tiago has it. */
  tiago?: true;
  then?: RepairChange;
  /** When it was done. */
  doneDaysAgo?: number;
}

const REPAIRS: ReadonlyArray<Told & { home: string }> = [
  {
    home: "alfama",
    by: "dulce",
    daysAgo: 0,
    severity: "normal",
    category: "furniture",
    what: "One terrace chair is broken, the left back leg is loose.",
  },
  {
    home: "cascais",
    by: "nuno",
    daysAgo: 1,
    severity: "high",
    category: "pool",
    what: "The pool pump stops after an hour and the water is getting cloudy.",
    tiago: true,
  },
  {
    home: "lagos",
    by: "nuno",
    daysAgo: 2,
    severity: "low",
    category: "electricity",
    what: "The light over the pool flickers in the evening.",
  },
  {
    home: "chiado",
    by: null,
    daysAgo: 6,
    severity: "normal",
    category: "plumbing",
    what: "The shower drains slowly, the water stays in the tray.",
    tiago: true,
    then: { step: "closed" },
    doneDaysAgo: 5,
  },
  {
    home: "alfama",
    by: "rui",
    daysAgo: 4,
    severity: "high",
    category: "electricity",
    what: "The socket next to the stove gives no power.",
    tiago: true,
    then: { step: "closed", costMinor: 6_400, rebillToOwner: true },
    doneDaysAgo: 3,
  },
];

/**
 * What is broken in the homes (spec 08 §8.8): some that nobody has yet, one the technician was given,
 * one with a company in the house and its nights off sale, and two that are done, of which one waits as a
 * bill for the owner.
 */
export async function seedRepairs(k: Kit): Promise<void> {
  await asSystem(k.db, k.orgId, async (tx) => {
    for (const r of REPAIRS) {
      const l = listingOf(k, r.home);
      const id = await write(k, tx, { propertyId: l.id, unitId: l.roomTypes[0]!.unitIds[0]! }, r);
      const change = { ...(r.tiago ? { assigneeId: k.team.tiago!.id } : {}), ...r.then };
      if (Object.keys(change).length > 0) await go(k, tx, id, change, r.doneDaysAgo ?? 0);
    }
    await heating(k, tx);
  });
}

const past = (k: Kit, days: number): string =>
  new Date(Date.parse(k.nowIso) - days * 86_400_000).toISOString();

async function write(
  k: Kit,
  tx: Tx,
  at: { propertyId: string; unitId: string },
  r: Told,
): Promise<string> {
  const id = Id.next();
  await new DrizzleOperationsRepository(tx, k.orgId).insertIssue({
    id,
    propertyId: at.propertyId,
    unitId: at.unitId,
    ...(r.by ? { reportedBy: k.team[r.by]!.id } : {}),
    reportedVia: r.by === "rui" ? "staff" : r.by ? "cleaner" : "guest",
    severity: r.severity,
    category: r.category,
    description: r.what,
  });
  await tx.execute(
    sql`update maintenance_issue set created_at = ${past(k, r.daysAgo)}::timestamptz where id = ${id}`,
  );
  return id;
}

const go = (k: Kit, tx: Tx, id: string, change: RepairChange, daysAgo: number) =>
  updateRepair(
    { clock: new FakeClock(past(k, daysAgo)), crypto: k.crypto },
    tx,
    k.orgId,
    id,
    change,
    {
      userId: k.team.rui!.id,
      onlyOwn: false,
    },
  );

/** The first home that is free tonight and tomorrow: a company works in it, and it is off sale until then. */
async function heating(k: Kit, tx: Tx): Promise<void> {
  const [from, to] = [dayFrom(k, 0), dayFrom(k, 2)];
  const [free] = await rawRows<{ unitId: string; roomTypeId: string; propertyId: string }>(
    tx,
    sql`select u.id as "unitId", u.room_type_id as "roomTypeId", u.property_id as "propertyId"
        from unit u join property p on p.id = u.property_id
        where u.room_type_id not in (select part_id from room_type_part union select whole_id from room_type_part)
          and (select count(*) from availability_day d where d.room_type_id = u.room_type_id and d.available > 0
            and d.date >= ${from} and d.date < ${to}) = 2
          and not exists (select 1 from booking_room r join booking b on b.id = r.booking_id
            where r.assigned_unit_id = u.id and b.status <> 'cancelled' and r.checkin_date < ${to} and r.checkout_date > ${from})
          and not exists (select 1 from unit_block x
            where x.unit_id = u.id and x.cancelled_at is null and x.date_from < ${to} and x.date_to > ${from})
        order by (select count(*) from unit o where o.property_id = u.property_id), p.title, u.name limit 1`,
  );
  if (!free) return;
  const id = await write(k, tx, free, {
    by: "rui",
    daysAgo: 1,
    severity: "urgent",
    category: "heating",
    what: "The radiator in the bedroom stays cold.",
  });
  await go(k, tx, id, { step: "in_progress", vendor: "Calor da Serra" }, 0);
  await new DrizzleOperationsRepository(tx, k.orgId).insertBlock({
    id: Id.next(),
    ...free,
    dateFrom: from,
    dateTo: to,
    reason: "maintenance",
    reducesAvailability: true,
    maintenanceIssueId: id,
    createdBy: k.team.rui!.id,
  });
  await recomputeAvailability(
    tx,
    k.orgId,
    free.propertyId,
    free.roomTypeId,
    from,
    to,
    Date.parse(k.nowIso),
    "maintenance_block",
  );
}
