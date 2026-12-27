import { sql } from "drizzle-orm";
import {
  bigint,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { organization, property } from "./identity.js";
import { ratePlan } from "./inventory.js";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });
const now = () => sql`now()`;

/**
 * Smart pricing per base rate plan (spec 06 §6.5). `settings` is read through
 * `parseSmartPricing` in core, so an old row can never produce a strange price.
 */
export const smartPricing = pgTable(
  "smart_pricing",
  {
    ratePlanId: uuid("rate_plan_id")
      .primaryKey()
      .references(() => ratePlan.id),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    settings: jsonb("settings").notNull().default({}).$type<Record<string, unknown>>(),
    /** YR-7: bumped on every save, and written next to each price it produced. */
    version: integer("version").notNull().default(1),
    /** When automatic mode took over; prices typed by hand after this are kept (YR-5). */
    startedAt: ts("started_at"),
    lastRunAt: ts("last_run_at"),
    /** What the last run changed, or would change (`SmartRunSummary`). */
    lastRun: jsonb("last_run").$type<Record<string, unknown> | null>(),
    updatedBy: uuid("updated_by"),
    updatedAt: ts("updated_at").notNull().default(now()),
  },
  (t) => [index("smart_pricing_property_idx").on(t.propertyId)],
);

/** Why a night has the price smart pricing gave it: the steps of the sum, as applied. */
export const smartPriceNight = pgTable(
  "smart_price_night",
  {
    ratePlanId: uuid("rate_plan_id")
      .notNull()
      .references(() => ratePlan.id),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    date: date("date", { mode: "string" }).notNull(),
    priceMinor: bigint("price_minor", { mode: "number" }).notNull(),
    minStay: integer("min_stay"),
    usualMinStay: integer("usual_min_stay"),
    factors: jsonb("factors").notNull().$type<unknown[]>(),
    settingsVersion: integer("settings_version").notNull(),
    appliedAt: ts("applied_at").notNull().default(now()),
  },
  (t) => [
    primaryKey({ columns: [t.ratePlanId, t.date] }),
    index("smart_price_night_property_idx").on(t.propertyId, t.date),
  ],
);
