import { sql } from "drizzle-orm";
import {
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { organization, property } from "./identity.js";
import { booking } from "./reservations.js";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });
const now = () => sql`now()`;

/**
 * What guests are asked before they arrive (spec 10 §10.6a). The row without a property is the
 * portfolio's; a property with a row of its own follows that one instead, all of it.
 */
export const checkInSettings = pgTable(
  "check_in_settings",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    propertyId: uuid("property_id").references(() => property.id),
    /** `CheckInSettings`, read back through `parseCheckIn`. */
    settings: jsonb("settings").notNull().$type<Record<string, unknown>>(),
    updatedBy: uuid("updated_by"),
    updatedAt: ts("updated_at").notNull().default(now()),
  },
  (t) => [unique("check_in_settings_scope").on(t.orgId, t.propertyId).nullsNotDistinct()],
);

/** What the authority calls a listing: its number there, and what its files say about it. */
export const registrationEstablishment = pgTable("registration_establishment", {
  propertyId: uuid("property_id")
    .primaryKey()
    .references(() => property.id),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organization.id),
  /** `Establishment`, read back through `parseEstablishment`. */
  data: jsonb("data").notNull().$type<Record<string, unknown>>(),
  updatedBy: uuid("updated_by"),
  updatedAt: ts("updated_at").notNull().default(now()),
});

/**
 * One guest of a stay, as they answered: everything about them is sealed in one piece, because
 * it is only ever read whole. Deleted on the day the law of the listing's country says.
 */
export const stayPerson = pgTable(
  "stay_person",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => booking.id),
    position: integer("position").notNull(),
    /** `StayPerson`, read back through `parsePerson`. */
    personEnc: text("person_enc").notNull(),
    updatedAt: ts("updated_at").notNull().default(now()),
  },
  (t) => [index("stay_person_booking_idx").on(t.bookingId, t.position)],
);

/**
 * The rules a guest signed: the words as they read them, who signed and when. The hash is of
 * the words, so that a copy can be compared with what was signed.
 */
export const stayAgreement = pgTable(
  "stay_agreement",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organization.id),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => booking.id),
    locale: text("locale").notNull(),
    textEnc: text("text_enc").notNull(),
    textHash: text("text_hash").notNull(),
    signerEnc: text("signer_enc").notNull(),
    /** The drawn signature as an SVG path; null when they only typed their name. */
    signatureEnc: text("signature_enc"),
    ipEnc: text("ip_enc"),
    userAgent: text("user_agent"),
    /** The stay it was signed for: other dates ask for another signature. */
    arrivalDate: date("arrival_date", { mode: "string" }).notNull(),
    departureDate: date("departure_date", { mode: "string" }).notNull(),
    signedAt: ts("signed_at").notNull().default(now()),
  },
  (t) => [index("stay_agreement_booking_idx").on(t.bookingId, t.signedAt)],
);

/** A stay the host has told the authority about; the content of the file is never kept. */
export const registrationFiling = pgTable(
  "registration_filing",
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
    authority: text("authority").notNull(), // siba|ses|alloggiati|police_form
    /** The unit's own count of its files, where the authority wants one. */
    fileNumber: integer("file_number"),
    people: integer("people").notNull(),
    /** Of what was sent; emptied together with the answers. */
    fingerprint: text("fingerprint").notNull(),
    filedAt: ts("filed_at").notNull(),
    filedBy: uuid("filed_by"),
  },
  (t) => [
    unique("registration_filing_stay").on(t.bookingId, t.authority),
    index("registration_filing_property_idx").on(t.propertyId, t.fileNumber),
  ],
);
