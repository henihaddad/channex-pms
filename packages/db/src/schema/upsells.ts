import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { extra } from "./booking-engine.js";
import { organization, property } from "./identity.js";
import { unitBlock } from "./operations.js";
import { booking } from "./reservations.js";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });
const now = () => sql`now()`;

/**
 * What guests can add to a stay (spec 10 §10.5a). The row without a property is the
 * portfolio's; a property with a row of its own follows that one instead, all of it.
 */
export const stayOfferSettings = pgTable(
  "stay_offer_settings",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id").references(() => property.id),
    /** `StayOfferSettings`, read back through `parseStayOffers`. */
    settings: jsonb("settings").notNull().$type<Record<string, unknown>>(),
    updatedBy: uuid("updated_by"),
    updatedAt: ts("updated_at").notNull().default(now()),
  },
  (t) => [unique("stay_offer_settings_scope").on(t.orgId, t.propertyId).nullsNotDistinct()],
);

/** One thing a guest asked for or was given on top of the booking, and what became of it. */
export const stayExtra = pgTable(
  "stay_extra",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => property.id),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => booking.id),
    kind: text("kind").notNull(), // early_check_in|late_check_out|extra_night|extra
    /** The host's own extra, and its name on that day. */
    extraId: uuid("extra_id").references(() => extra.id),
    name: text("name"),
    quantity: integer("quantity").notNull().default(1),
    /** The arrival or departure day an agreed time is for; a stay that moved needs a new one. */
    day: date("day", { mode: "string" }),
    /** The agreed time, property-local `HH:MM`. */
    time: text("time"),
    /** Added nights: the side of the stay they are on, and each night with its price. */
    side: text("side"), // before|after
    nightly: jsonb("nightly").$type<Record<string, number>>(),
    /** What the guest pays, and the taxes that are part of it. */
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    vatMinor: bigint("vat_minor", { mode: "number" }).notNull().default(0),
    cityTaxMinor: bigint("city_tax_minor", { mode: "number" }).notNull().default(0),
    currency: text("currency").notNull(),
    // requested|confirmed|declined|withdrawn|cancelled|lapsed (`ExtraState`)
    state: text("state").notNull(),
    source: text("source").notNull(), // guest|staff|api
    /** The night next to the stay that came off sale with it. */
    closesNight: boolean("closes_night").notNull().default(false),
    blockId: uuid("block_id").references(() => unitBlock.id),
    folioLineId: uuid("folio_line_id"),
    requestedAt: ts("requested_at").notNull().default(now()),
    decidedAt: ts("decided_at"),
    decidedBy: uuid("decided_by"),
    updatedAt: ts("updated_at").notNull().default(now()),
  },
  (t) => [
    index("stay_extra_booking_idx").on(t.bookingId),
    index("stay_extra_property_idx").on(t.propertyId, t.requestedAt),
    index("stay_extra_open_idx")
      .on(t.orgId, t.requestedAt)
      .where(sql`${t.state} = 'requested'`),
    // a stay has one agreed check-in and one agreed check-out for a day
    uniqueIndex("stay_extra_one_time_idx")
      .on(t.bookingId, t.kind, t.day)
      .where(
        sql`${t.state} in ('requested', 'confirmed') and ${t.kind} in ('early_check_in', 'late_check_out')`,
      ),
  ],
);
