"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import {
  averageDailyRateMinor,
  DomainError,
  guideCompleteness,
  Id,
  normaliseSections,
  occupancyBps,
  propertyAttention,
  sectionWritten,
  type GuideSection,
  type PropertyAttention,
} from "@pms/core";
import {
  combinables,
  DrizzleChannelRepository,
  DrizzlePropertyRepository,
  DrizzleRateImportRepository,
  loadSharing,
  lockInventory,
  rawRows,
  sql,
  type ConnectionRow,
  type InventoryFamily,
  type PortfolioInventory,
  type PropertyDetail,
  type PropertyOverviewExtras,
  type PropertyVitals,
  type RateImportSettings,
} from "@pms/db";
import { markAllPending, queueAriPush, recountNights, reopenProvisioningForPlans } from "@pms/jobs";
import { withPermission } from "@/server/with-permission";
import { container } from "@/server/container";
import { HttpProblem, Refusal } from "@/server/errors";
import { fieldsOf } from "@/server/fields";
import { propertyCurrency } from "@/server/property-currency";
import type { FormAnswer } from "@/components/checked-form";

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
  pricing: RateImportSettings;
  /** The guide in the locale with the most written, for the content list. */
  guide: { published: boolean; written: number; total: number; houseRules: boolean } | null;
  /** Listings that are the same rooms (spec 06 §6.2a), and whether there is any to combine with. */
  sharing: { family: InventoryFamily | null; possible: boolean };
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
      extras: await repo.overviewExtras(id, today),
      pricing: await new DrizzleRateImportRepository(ctx.tx, ctx.orgId).get(id),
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
      sharing: {
        family: await loadSharing(ctx.tx, id),
        possible: (await combinables(ctx.tx)).length > 1,
      },
    };
  },
);

const detailsSchema = z.object({
  propertyId: z.string().uuid(),
  title: z.string().trim().min(1).max(200),
  street: z.string().trim().max(200),
  postcode: z.string().trim().max(20),
  city: z.string().trim().max(100),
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
    const { propertyId, title, street, postcode, city, checkInTime, checkOutTime } = p.data;
    await repo.updateDetails(propertyId, { title, address: { street, postcode, city } });
    await repo.setPolicy(propertyId, { checkInTime, checkOutTime }, () => Id.next());
    revalidatePath(`/properties/${propertyId}`);
    revalidatePath("/properties");
  },
);

const derivedSchema = z.object({
  propertyId: z.uuid(),
  parentRatePlanId: z.uuid(),
  title: z.string().trim().min(1).max(200),
  kind: z.enum(["percent", "amount"]),
  direction: z.enum(["increase", "decrease"]),
});

/** Derived rate plan (spec 06 §6.1, INV-6): seeded from the parent for the whole horizon, then follows every parent edit. */
export const addDerivedPlanAction = withPermission<[FormAnswer, FormData], FormAnswer>(
  "rate_plan:create",
  {
    scope: "property",
    resolveScope: (_, fd) => ({ kind: "property", id: String(fd.get("propertyId")) }),
    subject: (_, fd) => ({ kind: "rate_plan", id: String(fd.get("title")) }),
    auditInput: (_, fd) => fd,
    refused: (error) => ({ error }),
  },
  async (ctx, _before, fd) => {
    const p = derivedSchema.safeParse(Object.fromEntries(fd.entries()));
    if (!p.success)
      throw new HttpProblem(422, "invalid", p.error.issues.map((i) => i.message).join("; "));
    const { propertyId, parentRatePlanId, title, kind, direction } = p.data;
    const typed = await fieldsOf(ctx, fd);
    const value =
      kind === "percent"
        ? typed.percentIn("value")
        : typed.amountIn("value", await propertyCurrency(ctx, propertyId));
    const option = { kind, direction, value };
    await new DrizzlePropertyRepository(ctx.tx, ctx.orgId)
      .addDerivedRatePlan({ id: Id.next(), propertyId, parentRatePlanId, title, option })
      .catch(async (e: unknown) => {
        const why = planTrouble(e);
        if (!why) throw e;
        const t = await getTranslations({ locale: ctx.locale, namespace: "properties.errors" });
        throw new Refusal(422, "rate_plan", t(why, { name: title }));
      });
    // a plan added after setup finished needs its provider counterpart: reopen setup for it
    await reopenProvisioningForPlans(ctx.tx, ctx.orgId, propertyId);
    await queueAriPush(ctx.tx, ctx.orgId, propertyId, Date.now(), "rate_plan.derived");
    revalidatePath(`/properties/${propertyId}`);
    return { saved: true };
  },
);

/** Why a plan can't follow another one, as a key of the words for it. */
function planTrouble(e: unknown): "samePlan" | "freeNights" | "planTooDeep" | null {
  if (e instanceof RangeError) return "planTooDeep";
  if (!(e instanceof DomainError)) return null;
  if (e.code === "rate_plan.same_name") return "samePlan";
  return e.code === "rate_plan.free" ? "freeNights" : null;
}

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
    await lockInventory(ctx.tx, [roomTypeId]);
    const [rt] = await rawRows<{ property_id: string }>(
      ctx.tx,
      sql`update room_type set count_of_rooms = ${count}, updated_at = now()
          where id = ${roomTypeId} and property_id = ${String(fd.get("propertyId"))} returning property_id`,
    );
    if (!rt) throw new HttpProblem(404, "not_found", "Room type not found");
    // counted again, not added to: on an overbooked night one more room is still not a free one
    await recountNights(
      ctx.tx,
      ctx.orgId,
      rt.property_id,
      c.clock.now().epochMilliseconds,
      "room_type.count",
    );
    revalidatePath(`/properties/${rt.property_id}`);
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
