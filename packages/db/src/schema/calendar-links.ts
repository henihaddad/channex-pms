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
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { organization, property } from "./identity.js";
import { roomType } from "./inventory.js";
import { booking } from "./reservations.js";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });
const now = () => sql`now()`;

/**
 * A listing that shares calendars with a site that has no connection (spec 06 §6.7a): we read
 * theirs, and the address of ours that belongs to this link leaves their own nights out.
 */
export const calendarLink = pgTable(
  "calendar_link",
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
    /** What the host calls the site. */
    name: text("name").notNull(),
    /** `CalendarSite`. */
    site: text("site").notNull(),
    /** Whoever has the address can read the stays, so it is sealed; host and hash are not secret. */
    urlEnc: text("url_enc").notNull(),
    urlHost: text("url_host").notNull(),
    urlHash: text("url_hash").notNull(),
    /** Whether nights the site only keeps closed are closed here too. */
    takeClosed: boolean("take_closed").notNull().default(true),
    state: text("state").notNull().default("active"), // active|paused|removed
    nextReadAt: ts("next_read_at").notNull().default(now()),
    /** The last reading that worked. */
    readAt: ts("read_at"),
    triedAt: ts("tried_at"),
    failingSince: ts("failing_since"),
    /** `CalendarProblem` of the last try. */
    problem: text("problem"),
    /** Since when the calendar says that nobody stays, though it had stays before. */
    emptySince: ts("empty_since"),
    /** What the last reading left out (`CalendarRead["left"]`). */
    leftOut: jsonb("left_out").$type<Record<string, number>>(),
    etag: text("etag"),
    lastModified: text("last_modified"),
    /** When the site last fetched our calendar through this link's address. */
    fetchedAt: ts("fetched_at"),
    createdBy: uuid("created_by"),
    createdAt: ts("created_at").notNull().default(now()),
    updatedAt: ts("updated_at").notNull().default(now()),
    removedAt: ts("removed_at"),
  },
  (t) => [
    index("calendar_link_room_type_idx").on(t.roomTypeId),
    index("calendar_link_property_idx").on(t.propertyId),
    index("calendar_link_due_idx")
      .on(t.orgId, t.nextReadAt)
      .where(sql`${t.state} = 'active'`),
    uniqueIndex("calendar_link_address_uq")
      .on(t.roomTypeId, t.urlHash)
      .where(sql`${t.state} <> 'removed'`),
  ],
);

/** One range of nights in such a calendar, and what it means here (`EntryOutcome`). */
export const calendarLinkEntry = pgTable(
  "calendar_link_entry",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    linkId: uuid("link_id")
      .notNull()
      .references(() => calendarLink.id),
    dateFrom: date("date_from", { mode: "string" }).notNull(),
    /** Exclusive. */
    dateTo: date("date_to", { mode: "string" }).notNull(),
    kind: text("kind").notNull(), // stay|closed|taken
    /** What the site wrote; it can hold a guest's name. */
    summaryEnc: text("summary_enc"),
    outcome: text("outcome").notNull(), // adds|same|clash|left
    /** The stay here it equals or clashes with. */
    bookingId: uuid("booking_id").references(() => booking.id),
    /** The closed nights it stands behind (`unit_block`), while it holds any. */
    blockId: uuid("block_id"),
    firstSeenAt: ts("first_seen_at").notNull().default(now()),
    /** Since when the stay it mirrored is gone. */
    aloneSince: ts("alone_since"),
    /** Somebody here said "it is the same guest". */
    settledAt: ts("settled_at"),
    settledBy: uuid("settled_by"),
    /** When it was no longer in the calendar. */
    goneAt: ts("gone_at"),
  },
  (t) => [
    index("calendar_link_entry_link_idx").on(t.linkId, t.dateTo),
    index("calendar_link_entry_booking_idx").on(t.bookingId),
  ],
);

/** Listings made of other listings (spec 06 §6.7b): a stay in the whole takes its parts. */
export const roomTypePart = pgTable(
  "room_type_part",
  {
    wholeId: uuid("whole_id")
      .notNull()
      .references(() => roomType.id),
    partId: uuid("part_id")
      .notNull()
      .references(() => roomType.id),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    /** Rooms of the part that one stay in the whole takes. */
    needs: integer("needs").notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: ts("created_at").notNull().default(now()),
  },
  (t) => [
    primaryKey({ columns: [t.wholeId, t.partId] }),
    index("room_type_part_part_idx").on(t.partId),
    index("room_type_part_org_idx").on(t.orgId),
  ],
);
