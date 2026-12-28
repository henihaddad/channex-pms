"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  averageDailyRateMinor,
  guideCompleteness,
  Id,
  Money,
  normaliseSections,
  occupancyBps,
  parseMinor,
  parsePercentBps,
  propertyAttention,
  sectionWritten,
  type GuideSection,
  type PropertyAttention,
} from "@pms/core";
import {
  applyCountChange,
  DrizzleChannelRepository,
  DrizzlePropertyRepository,
  DrizzleRateImportRepository,
  DrizzleSmartPricingRepository,
  rawRows,
  sql,
  type ConnectionRow,
  type PortfolioInventory,
  type PropertyDetail,
  type PropertyOverviewExtras,
  type PropertyVitals,
  type RateImportSettings,
  type SmartPricingPlan,
} from "@pms/db";
import {
  followCheckInSettings,
  markAllPending,
  queueAriPush,
  reopenProvisioningForPlans,
} from "@pms/jobs";
import { withPermission } from "@/server/with-permission";
import { container } from "@/server/container";
import { HttpProblem } from "@/server/errors";
import { propertyCurrency } from "@/server/owners";

/** The plan of a home that smart pricing works on, or its first one while it is switched off. */
function smartAt(
  plans: SmartPricingPlan[],
): { ratePlanId: string; mode: SmartPricingPlan["settings"]["mode"] } | null {
  const plan = plans.find((p) => p.settings.mode !== "off") ?? plans[0];
  return plan ? { ratePlanId: plan.ratePlanId, mode: plan.settings.mode } : null;
}

const byProperty = {
  scope: "property" as const,
  resolveScope: (id: string) => ({ kind: "property" as const, id }),
};

export const loadProperty = withPermission<
  [string],
  PropertyDetail & {
    connections: ConnectionRow[];
    health: Record<string, number>;
    bulkOps: Array<{ id: string; cellCount: number; state: string; createdAt: string }>;
  }
>("property:read", { ...byProperty, audit: false }, async (ctx, id) => {
  const repo = new DrizzlePropertyRepository(ctx.tx, ctx.orgId);
  const d = await repo.get(id);
  if (!d) throw new HttpProblem(404, "not_found", "Property not found");
  const cells = await rawRows<{ sync_state: string; n: number }>(
    ctx.tx,
    sql`select sync_state, count(*)::int as n from (select sync_state from rate_day where property_id = ${id} union all select sync_state from availability_day where property_id = ${id}) x group by sync_state`,
  );
  return {
    ...d,
    connections: await new DrizzleChannelRepository(ctx.tx, ctx.orgId).listConnections(id),
    health: Object.fromEntries(cells.map((c) => [c.sync_state, c.n])),
    bulkOps: await repo.listBulkOperations(id, 10),
  };
});

const OVERVIEW_DAYS = 30;

export interface PropertyOverview {
  today: string;
  vitals: PropertyVitals;
  occupancyBps: number | null;
  adrMinor: number | null;
  attention: PropertyAttention;
  inventory: PortfolioInventory;
  extras: PropertyOverviewExtras;
  /** Who arrives, whose it is and who cleans take a right of their own; without it the part is empty. */
  shows: { bookings: boolean; owner: boolean; cleaning: boolean };
  pricing: RateImportSettings;
  /** Where smart pricing is set up for this home, and what it does there. */
  smart: ReturnType<typeof smartAt>;
  /** The guide in the locale with the most written, for the content list. */
  guide: { published: boolean; written: number; total: number; houseRules: boolean } | null;
}

/** The numbers, people and content status on a property's overview (spec 03 §3.2a). */
export const loadPropertyOverview = withPermission<[string], PropertyOverview>(
  "property:read",
  { ...byProperty, audit: false },
  async (ctx, id) => {
    const c = await container();
    const repo = new DrizzlePropertyRepository(ctx.tx, ctx.orgId);
    const [p] = await rawRows<{ state: string; timezone: string; error: string | null }>(
      ctx.tx,
      sql`select p.state, p.timezone, pv.last_error as error from property p left join property_provisioning pv on pv.property_id = p.id where p.id = ${id}`,
    );
    if (!p) throw new HttpProblem(404, "not_found", "Property not found");
    const today = c.clock.today(p.timezone).toString();
    const [vitals] = await repo.vitals(today, OVERVIEW_DAYS, id);
    if (!vitals) throw new HttpProblem(404, "not_found", "Property not found");
    const guides = vitals.guides.map((g) => ({
      published: g.published,
      sections: normaliseSections(g.sections as GuideSection[]),
    }));
    const best = guides
      .map((g) => ({ ...g, done: guideCompleteness(g) }))
      .sort(
        (a, b) => Number(b.published) - Number(a.published) || b.done.written - a.done.written,
      )[0];
    const extras = await repo.overviewExtras(id, today);
    const shows = {
      bookings: ctx.may("booking:read"),
      owner: ctx.may("owner:read"),
      cleaning: ctx.may("turnover:read"),
    };
    return {
      today,
      vitals,
      occupancyBps: occupancyBps(vitals.nightsSold, vitals.nightsAvailable),
      adrMinor: averageDailyRateMinor(vitals.roomRevenueMinor, vitals.nightsSold),
      attention: propertyAttention({
        state: p.state,
        unmappedBookings: vitals.unmappedBookings,
        failedCells: vitals.failedCells,
        provisioningError: p.error,
      }),
      inventory: await repo.inventory(today, id),
      extras: {
        ...extras,
        nextArrival: shows.bookings ? extras.nextArrival : null,
        owner: shows.owner ? extras.owner : null,
        cleaner: shows.cleaning ? extras.cleaner : null,
      },
      shows,
      pricing: await new DrizzleRateImportRepository(ctx.tx, ctx.orgId).get(id),
      smart: smartAt(
        await new DrizzleSmartPricingRepository(ctx.tx, ctx.orgId).plans({ propertyId: id }),
      ),
      guide: best
        ? {
            published: best.published,
            written: best.done.written,
            total: best.done.total,
            houseRules: guides.some((g) =>
              g.sections.some((s) => s.kind === "house_rules" && sectionWritten(s)),
            ),
          }
        : null,
    };
  },
);

const detailsSchema = z.object({
  propertyId: z.string().uuid(),
  title: z.string().trim().min(1).max(200),
  street: z.string().trim().max(200),
  postcode: z.string().trim().max(20),
  city: z.string().trim().max(100),
  country: z.string().regex(/^(?:[A-Z]{2})?$/),
  checkInTime: z.string().regex(/^\d{2}:\d{2}$/),
  checkOutTime: z.string().regex(/^\d{2}:\d{2}$/),
});

/** The Details card: name, address and house times, kept locally (spec 03 §3.2a). */
export const updateDetailsAction = withPermission<[FormData], void>(
  "property:update",
  {
    scope: "property",
    resolveScope: (fd) => ({ kind: "property", id: String(fd.get("propertyId")) }),
    subject: (fd) => ({ kind: "property", id: String(fd.get("propertyId")) }),
  },
  async (ctx, fd) => {
    const p = detailsSchema.safeParse(Object.fromEntries(fd.entries()));
    if (!p.success)
      throw new HttpProblem(422, "invalid", p.error.issues.map((i) => i.message).join("; "));
    const repo = new DrizzlePropertyRepository(ctx.tx, ctx.orgId);
    const { propertyId, title, street, postcode, city, country, checkInTime, checkOutTime } =
      p.data;
    const address = { street, postcode, city, ...(country ? { country } : {}) };
    await repo.updateDetails(propertyId, { title, address });
    await repo.setHouseTimes(propertyId, { checkInTime, checkOutTime }, () => Id.next());
    // another country has another law about its guests
    const { clock, crypto } = await container();
    await followCheckInSettings({ clock, crypto }, ctx.tx, ctx.orgId);
    revalidatePath(`/properties/${propertyId}`);
    revalidatePath("/properties");
  },
);

const derivedSchema = z.object({
  propertyId: z.string(),
  parentRatePlanId: z.string(),
  title: z.string().min(1),
  kind: z.enum(["percent", "amount"]),
  direction: z.enum(["increase", "decrease"]),
  value: z.string().trim().min(1).max(20),
});

/** Derived rate plan (spec 06 §6.1, INV-6): seeded from the parent for the whole horizon, then follows every parent edit. */
export const addDerivedPlanAction = withPermission<[FormData], void>(
  "rate_plan:create",
  {
    scope: "property",
    resolveScope: (fd) => ({ kind: "property", id: String(fd.get("propertyId")) }),
    subject: (fd) => ({ kind: "rate_plan", id: String(fd.get("title")) }),
  },
  async (ctx, fd) => {
    const p = derivedSchema.safeParse(Object.fromEntries(fd.entries()));
    if (!p.success)
      throw new HttpProblem(422, "invalid", p.error.issues.map((i) => i.message).join("; "));
    // typed as a percentage or an amount in the property's currency; kept in basis points or minor units
    const value =
      p.data.kind === "percent"
        ? parsePercentBps(p.data.value)
        : parseMinor(p.data.value, Money.exponent(await propertyCurrency(ctx, p.data.propertyId)));
    if (value === null)
      throw new HttpProblem(422, "invalid", "The percentage or amount is unreadable");
    try {
      await new DrizzlePropertyRepository(ctx.tx, ctx.orgId).addDerivedRatePlan({
        id: Id.next(),
        propertyId: p.data.propertyId,
        parentRatePlanId: p.data.parentRatePlanId,
        title: p.data.title,
        option: { kind: p.data.kind, direction: p.data.direction, value },
      });
    } catch (e) {
      if (e instanceof RangeError) throw new HttpProblem(422, "derivation", e.message);
      throw e;
    }
    // a plan added after setup finished needs its provider counterpart: reopen setup for it
    await reopenProvisioningForPlans(ctx.tx, ctx.orgId, p.data.propertyId);
    await queueAriPush(ctx.tx, ctx.orgId, p.data.propertyId, Date.now(), "rate_plan.derived");
    revalidatePath(`/properties/${p.data.propertyId}`);
  },
);

export const updateRoomTypeCountAction = withPermission<[FormData], void>(
  "room_type:update",
  {
    scope: "property",
    resolveScope: (fd) => ({ kind: "property", id: String(fd.get("propertyId")) }),
    subject: (fd) => ({ kind: "room_type", id: String(fd.get("roomTypeId")) }),
  },
  async (ctx, fd) => {
    const c = await container();
    const roomTypeId = String(fd.get("roomTypeId"));
    const count = Number(fd.get("countOfRooms"));
    if (!Number.isInteger(count) || count < 1)
      throw new HttpProblem(422, "invalid", "count must be a positive integer");
    const [rt] = await rawRows<{ count_of_rooms: number; timezone: string; property_id: string }>(
      ctx.tx,
      sql`select rt.count_of_rooms, p.timezone, rt.property_id from room_type rt join property p on p.id = rt.property_id where rt.id = ${roomTypeId}`,
    );
    if (!rt) throw new HttpProblem(404, "not_found", "Room type not found");
    await ctx.tx.execute(
      sql`update room_type set count_of_rooms = ${count}, updated_at = now() where id = ${roomTypeId}`,
    );
    await applyCountChange(
      ctx.tx,
      roomTypeId,
      count - rt.count_of_rooms,
      c.clock.today(rt.timezone).toString(),
    );
    await queueAriPush(ctx.tx, ctx.orgId, rt.property_id, Date.now(), "room_type.count");
    revalidatePath(`/properties/${rt.property_id}`);
  },
);

export const addPolicyAction = withPermission<[FormData], void>(
  "property:update",
  {
    scope: "property",
    resolveScope: (fd) => ({ kind: "property", id: String(fd.get("propertyId")) }),
    subject: (fd) => ({ kind: "policy", id: String(fd.get("title")) }),
  },
  async (ctx, fd) => {
    const propertyId = String(fd.get("propertyId"));
    await new DrizzlePropertyRepository(ctx.tx, ctx.orgId).insertPolicy({
      id: Id.next(),
      propertyId,
      title: String(fd.get("title")),
      checkInTime: String(fd.get("checkInTime") || "15:00"),
      checkOutTime: String(fd.get("checkOutTime") || "11:00"),
      cancellation: { type: String(fd.get("cancellation") || "flexible") },
    });
    revalidatePath(`/properties/${propertyId}`);
  },
);

/** CX-7 force resync: every cell back to pending and a push queued; the audit log records who asked. */
export const forceResyncAction = withPermission<[FormData], void>(
  "ari:force_resync",
  {
    scope: "property",
    resolveScope: (fd) => ({ kind: "property", id: String(fd.get("propertyId")) }),
    subject: (fd) => ({ kind: "property", id: String(fd.get("propertyId")) }),
  },
  async (ctx, fd) => {
    const propertyId = String(fd.get("propertyId"));
    // plans the provider does not hold yet are created by the setup sweep; the push follows
    await reopenProvisioningForPlans(ctx.tx, ctx.orgId, propertyId);
    const now = Date.now();
    await markAllPending(ctx.tx, propertyId, now);
    await queueAriPush(ctx.tx, ctx.orgId, propertyId, now, "force_resync");
    revalidatePath(`/properties/${propertyId}`);
    revalidatePath("/sync-health");
  },
);
