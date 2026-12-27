import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import type { RuleAction, RuleCondition } from "@pms/core";
import { organization, property } from "./identity.js";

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
 * Pricing rules (spec 06 §6.5, YR-1): one sentence each, for the whole organization or for
 * chosen properties. `version` goes up with every change to what the rule does, so a price can
 * always be traced to the rule as it was (YR-7).
 */
export const yieldRule = pgTable(
  "yield_rule",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    name: text("name").notNull(),
    condition: jsonb("condition").notNull().$type<RuleCondition>(),
    action: jsonb("action").notNull().$type<RuleAction>(),
    /** Null: every property of the organization, today's and tomorrow's. */
    propertyIds: jsonb("property_ids").$type<string[] | null>(),
    /** The order of the list; it settles a tie between two equally precise rules. */
    position: integer("position").notNull().default(0),
    enabled: boolean("enabled").notNull().default(true),
    version: integer("version").notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: ts("created_at")
      .notNull()
      .default(sql`now()`),
    updatedAt: ts("updated_at")
      .notNull()
      .default(sql`now()`),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    index("yield_rule_org_idx")
      .on(t.orgId, t.position)
      .where(sql`${t.archivedAt} is null`),
  ],
);

/**
 * What the last run found, so a list of listings can say it without running the rules again. As
 * kept with a listing it counts what is still waiting for a person: nothing, once it is applied.
 */
export interface YieldSummary {
  nights: number;
  raised: number;
  lowered: number;
  minStay: number;
  /** What those changes add if every one of these nights sells. */
  upliftMinor: number;
  /** Nights left alone because a person priced them. */
  held: number;
  /** Nights that stopped at a price limit (YR-2). */
  stopped: { floor: number; ceiling: number; max_change: number };
}

/**
 * Whether the rules run on a property, and what the last run did. No row means off: switching
 * on is a decision, never a default (YR-3, YR-6).
 */
export const yieldSettings = pgTable(
  "yield_settings",
  {
    propertyId: uuid("property_id")
      .primaryKey()
      .references(() => property.id),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    mode: text("mode").notNull().default("off"), // off|suggest|auto
    /** YR-5: hours a night somebody priced by hand is left alone. Null: for good. */
    holdHours: integer("hold_hours").default(48),
    /** When something the rules read last changed; null once a run has seen it. */
    dueAt: ts("due_at").default(sql`now()`),
    lastRunAt: ts("last_run_at"),
    lastError: text("last_error"),
    summary: jsonb("summary").$type<YieldSummary | null>(),
    updatedAt: ts("updated_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("yield_settings_run_idx")
      .on(t.lastRunAt)
      .where(sql`${t.mode} <> 'off'`),
    index("yield_settings_org_idx").on(t.orgId),
  ],
);
