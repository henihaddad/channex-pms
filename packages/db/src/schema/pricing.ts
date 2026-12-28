import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import type { PriceStep, PricingToggle } from "@pms/core";
import { organization, property } from "./identity.js";
import { ratePlan } from "./inventory.js";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });

/**
 * Per-property rate import (spec 06 §6.5b): which engine prices this property, the guard
 * rails its recommendations must pass, and whether a scheduled pull applies them or only
 * records them for review (YR-4's shadow mode, which is the default).
 */
export const rateImportSettings = pgTable("rate_import_settings", {
  propertyId: uuid("property_id")
    .primaryKey()
    .references(() => property.id),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organization.id),
  /** The adapter's name; `csv` is the manual upload and needs no credentials. */
  provider: text("provider").notNull().default("csv"),
  /** The engine's own identifier for this property, for a scheduled pull. */
  providerRef: text("provider_ref"),
  /** A scheduled pull runs only when this is on. */
  enabled: boolean("enabled").notNull().default(false),
  /** YR-4: off by default, so a pull proposes and a human applies. */
  autoApply: boolean("auto_apply").notNull().default(false),
  floorMinor: integer("floor_minor"),
  ceilingMinor: integer("ceiling_minor"),
  maxChangeBps: integer("max_change_bps"),
  /** YR-5: hours a cell a human edited is left alone. */
  holdHours: integer("hold_hours").notNull().default(48),
  /** The engine's listing reference → one of this property's rate plan ids. */
  mapping: jsonb("mapping").notNull().default({}).$type<Record<string, string>>(),
  lastRunAt: ts("last_run_at"),
  lastError: text("last_error"),
  updatedAt: ts("updated_at")
    .notNull()
    .default(sql`now()`),
});

/**
 * Smart pricing per base rate plan (spec 06 §6.5c): what the host decided. `version` counts
 * the saves, so every priced night can say which settings priced it (YR-7).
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
    mode: text("mode").notNull().default("off"), // off|suggest|autopilot
    strategy: text("strategy").notNull().default("balanced"), // fill|balanced|earn
    baseMinor: integer("base_minor"),
    minMinor: integer("min_minor"),
    maxMinor: integer("max_minor"),
    maxStepBps: integer("max_step_bps"),
    /** Null: a price set by hand is kept for good. */
    holdHours: integer("hold_hours"),
    factors: jsonb("factors")
      .notNull()
      .default({})
      .$type<Partial<Record<PricingToggle, boolean>>>(),
    windowDays: integer("window_days").notNull().default(365),
    version: integer("version").notNull().default(1),
    /** Prices set by hand before this moment are the old prices, not a decision to keep. */
    enabledAt: ts("enabled_at"),
    lastRunAt: ts("last_run_at"),
    lastError: text("last_error"),
    updatedBy: uuid("updated_by"),
    updatedAt: ts("updated_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("smart_pricing_property_idx").on(t.propertyId)],
);

/**
 * One night as smart pricing sees it: the price, every step that led to it, and what became
 * of it. Kept after the night has passed, because "what it earned" is counted from here.
 */
export const priceSuggestion = pgTable(
  "price_suggestion",
  {
    ratePlanId: uuid("rate_plan_id")
      .notNull()
      .references(() => ratePlan.id),
    date: date("date", { mode: "string" }).notNull(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    /** open: waits for a person; applied: ours is on the calendar; steady: nothing to change; hand: a person's price stands; dismissed. */
    state: text("state").notNull().default("open"),
    priceMinor: integer("price_minor").notNull(),
    currentMinor: integer("current_minor"),
    /** The minimum stay to set with the price, when a gap needs one. */
    minStay: integer("min_stay"),
    /** The minimum stay before we opened a gap, to put back when it closes. */
    minStayBefore: integer("min_stay_before"),
    rail: text("rail"), // floor|ceiling|step
    steps: jsonb("steps").notNull().default([]).$type<PriceStep[]>(),
    settingsVersion: integer("settings_version").notNull().default(1),
    /** The price before we first changed the night: what it is measured against. */
    baselineMinor: integer("baseline_minor"),
    /** Every price of ours that was on the calendar, oldest first; `by` is null for autopilot. */
    applied: jsonb("applied")
      .notNull()
      .default([])
      .$type<Array<{ at: string; minor: number; by: string | null }>>(),
    /** The price a person waved away; the same one is not proposed again. */
    dismissedMinor: integer("dismissed_minor"),
    computedAt: ts("computed_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    primaryKey({ columns: [t.ratePlanId, t.date] }),
    index("price_suggestion_property_idx").on(t.propertyId, t.date),
    index("price_suggestion_open_idx")
      .on(t.orgId, t.date)
      .where(sql`state = 'open'`),
  ],
);
