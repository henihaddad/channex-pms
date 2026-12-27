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
import type { KeptWhy } from "@pms/core";
import { organization, property } from "./identity.js";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });
const now = () => sql`now()`;

export const roomType = pgTable(
  "room_type",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    channexRoomTypeId: text("channex_room_type_id"),
    title: text("title").notNull(),
    countOfRooms: integer("count_of_rooms").notNull().default(1),
    occAdults: integer("occ_adults").notNull().default(2),
    occChildren: integer("occ_children").notNull().default(0),
    occInfants: integer("occ_infants").notNull().default(0),
    maxOccupancy: integer("max_occupancy").notNull().default(2),
    defaultOccupancy: integer("default_occupancy").notNull().default(2),
    isSystemManaged: boolean("is_system_managed").notNull().default(false),
    content: jsonb("content").notNull().default({}),
    createdAt: ts("created_at").notNull().default(now()),
    updatedAt: ts("updated_at").notNull().default(now()),
    archivedAt: ts("archived_at"),
  },
  (t) => [index("room_type_property_idx").on(t.propertyId), index("room_type_org_idx").on(t.orgId)],
);

/**
 * What a room type is made of (spec 06 §6.2a): "Whole villa" takes one "Upstairs" and one "Garden
 * flat", so selling either way closes the other. The parts may belong to other properties of the
 * same organization, which is how two listings of one house are one house.
 */
export const roomTypePart = pgTable(
  "room_type_part",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    wholeId: uuid("whole_id")
      .notNull()
      .references(() => roomType.id),
    partId: uuid("part_id")
      .notNull()
      .references(() => roomType.id),
    /** How many of that part one of the whole takes. */
    units: integer("units").notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: ts("created_at").notNull().default(now()),
  },
  (t) => [
    primaryKey({ columns: [t.wholeId, t.partId] }),
    index("room_type_part_part_idx").on(t.partId),
    index("room_type_part_org_idx").on(t.orgId),
  ],
);

export const ratePlan = pgTable(
  "rate_plan",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    roomTypeId: uuid("room_type_id")
      .notNull()
      .references(() => roomType.id),
    channexRatePlanId: text("channex_rate_plan_id"),
    title: text("title").notNull(),
    currency: text("currency").notNull(),
    sellMode: text("sell_mode").notNull().default("per_room"),
    parentRatePlanId: uuid("parent_rate_plan_id"),
    derivedOption: jsonb("derived_option").$type<{
      kind: "percent" | "amount";
      direction: "increase" | "decrease";
      value: number;
    } | null>(),
    mealPlan: text("meal_plan"),
    /** Spec 10 §10.5: sold on the direct channel only, never mapped to an OTA. */
    directOnly: boolean("direct_only").notNull().default(false),
    taxSetId: uuid("tax_set_id"),
    policyId: uuid("policy_id"),
    createdAt: ts("created_at").notNull().default(now()),
    updatedAt: ts("updated_at").notNull().default(now()),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    index("rate_plan_property_idx").on(t.propertyId),
    index("rate_plan_room_type_idx").on(t.roomTypeId),
    index("rate_plan_org_idx").on(t.orgId),
  ],
);

/**
 * Availability per room type per date: desired + synced mirror (spec 03 §3.3, spec 05 §5.4.5).
 * Like `rateDay` it holds hundreds of rows for every place, and is indexed by place: a question
 * about an organization goes through its places (`ofItsPlaces`), or it reads everybody's nights.
 */
export const availabilityDay = pgTable(
  "availability_day",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    roomTypeId: uuid("room_type_id")
      .notNull()
      .references(() => roomType.id),
    date: date("date", { mode: "string" }).notNull(),
    /** Rooms nobody is in and nothing closes: what the host can still sell by hand (INV-2). */
    available: integer("available").notNull(),
    /** Rooms the booking rules take off sale for guests, and why (spec 06 §6.4). */
    kept: integer("kept").notNull().default(0),
    keptWhy: text("kept_why").$type<KeptWhy>(),
    /** Rooms offered on the host's own site only, on top of `kept`. */
    keptDirect: integer("kept_direct").notNull().default(0),
    /** What a guest can book on the host's own site, and what the channels are sent. */
    openDirect: integer("open_direct").generatedAlwaysAs(sql`greatest(available - kept, 0)`),
    openChannels: integer("open_channels").generatedAlwaysAs(
      sql`greatest(available - kept - kept_direct, 0)`,
    ),
    /**
     * How many of it are gone because the place was sold, held or closed another way (spec 06
     * §6.2a). They are not empty rooms, so occupancy, reports and price rules know better.
     */
    taken: integer("taken").notNull().default(0),
    /** How many more were sold, held or closed than there are: a night somebody has to sort out. */
    overbooked: integer("overbooked").notNull().default(0),
    syncedAvailable: integer("synced_available"),
    syncState: text("sync_state").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    version: integer("version").notNull().default(1),
    updatedBy: text("updated_by"),
    updatedAt: ts("updated_at").notNull().default(now()),
    syncedAt: ts("synced_at"),
  },
  (t) => [
    primaryKey({ columns: [t.roomTypeId, t.date] }),
    index("availability_day_pending_idx").on(t.propertyId, t.syncState),
    // when a channel last took something from this place, and how much in the last day
    index("availability_day_synced_idx")
      .on(t.propertyId, t.syncedAt)
      .where(sql`synced_at is not null`),
    index("availability_day_taken_idx")
      .on(t.propertyId, t.date)
      .where(sql`taken > 0`),
    index("availability_day_overbooked_idx")
      .on(t.orgId, t.date)
      .where(sql`overbooked > 0`),
  ],
);

/** Rates and restrictions per rate plan per date, as a JSON values object (spec 05 §5.4 fields). */
export const rateDay = pgTable(
  "rate_day",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    ratePlanId: uuid("rate_plan_id")
      .notNull()
      .references(() => ratePlan.id),
    date: date("date", { mode: "string" }).notNull(),
    values: jsonb("values").notNull().$type<Record<string, unknown>>(),
    syncedValues: jsonb("synced_values").$type<Record<string, unknown>>(),
    syncState: text("sync_state").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    source: text("source").notNull().default("manual"),
    version: integer("version").notNull().default(1),
    updatedBy: text("updated_by"),
    updatedAt: ts("updated_at").notNull().default(now()),
    syncedAt: ts("synced_at"),
  },
  (t) => [
    primaryKey({ columns: [t.ratePlanId, t.date] }),
    index("rate_day_pending_idx").on(t.propertyId, t.syncState),
    index("rate_day_synced_idx")
      .on(t.propertyId, t.syncedAt)
      .where(sql`synced_at is not null`),
  ],
);

/** Outbound ARI unit of work, coalescable (spec 03 §3.4). */
export const syncOperation = pgTable(
  "sync_operation",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    kind: text("kind").notNull(), // availability|restrictions|reconcile|provision
    dedupeKey: text("dedupe_key").notNull().unique(),
    payloadHash: text("payload_hash"),
    dateFrom: date("date_from", { mode: "string" }),
    dateTo: date("date_to", { mode: "string" }),
    state: text("state").notNull().default("queued"), // queued|running|done|failed|dead
    attempts: integer("attempts").notNull().default(0),
    entries: integer("entries").notNull().default(0),
    accepted: integer("accepted").notNull().default(0),
    rejected: integer("rejected").notNull().default(0),
    lastError: text("last_error"),
    requestId: text("request_id"),
    createdAt: ts("created_at").notNull().default(now()),
    finishedAt: ts("finished_at"),
  },
  (t) => [
    index("sync_operation_property_idx").on(t.propertyId, t.createdAt),
    index("sync_operation_org_idx").on(t.orgId, t.createdAt),
  ],
);
