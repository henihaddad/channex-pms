import type { Crypto } from "@pms/core";
import { sql } from "drizzle-orm";
import { rawRows, type Tx } from "../tenant.js";
import { ofItsPlaces } from "./its-places.js";

/** One list of the bundle: the table it comes from and the columns that stay behind. */
interface Exported {
  table: string;
  without?: readonly string[];
  /** The column its rows are in order of, where the order says something. */
  by?: string;
  /** Kept per place and night, and found by place (`ofItsPlaces`). */
  nights?: boolean;
}

/** How a night's price and rooms got to the channels, beside what they are. */
const ON_ITS_WAY = ["sync_state", "attempts", "last_error", "version", "synced_at"];

/**
 * What leaves with an account (spec 12 §12.3), by the name it has in the bundle: everything the host
 * made or received. Sealed columns come out readable, because the host takes them somewhere else.
 */
export const EXPORTED: Readonly<Record<string, Exported>> = {
  property_groups: { table: "property_group" },
  property_group_members: { table: "property_group_membership" },
  properties: { table: "property", without: ["webhook_token", "webhook_secret_enc"] },
  property_templates: { table: "property_template" },
  guides: { table: "property_guide" },
  photos: { table: "photo" },
  room_types: { table: "room_type" },
  combined_listings: { table: "room_type_part" },
  units: { table: "unit" },
  blocks: { table: "unit_block" },
  rate_plans: { table: "rate_plan" },
  seasons: { table: "season" },
  policies: { table: "policy" },
  taxes: { table: "tax_set" },
  booking_rules: { table: "booking_rules" },
  availability_history: {
    table: "availability_day",
    without: ["synced_available", ...ON_ITS_WAY],
    nights: true,
  },
  rate_history: { table: "rate_day", without: ["synced_values", ...ON_ITS_WAY], nights: true },
  price_changes: { table: "rate_change", by: "changed_at" },
  price_settings: { table: "smart_pricing" },
  price_imports: { table: "rate_import_settings" },
  channels: { table: "channel_connection", without: ["settings_enc"] },
  channel_mappings: { table: "channel_mapping" },
  channel_markups: { table: "channel_markup" },
  calendar_links: { table: "calendar_link", without: ["url_hash", "etag", "last_modified"] },
  calendar_link_entries: { table: "calendar_link_entry" },
  ways_in: { table: "way_in", without: ["code_enc", "code_masked", "staff_note_enc"] },
  bookings: { table: "booking" },
  booking_revisions: { table: "booking_revision", without: ["raw_payload", "raw_sealed"] },
  booking_rooms: { table: "booking_room" },
  booking_nights: { table: "booking_room_day" },
  booking_terms: { table: "booking_terms" },
  booking_requests: { table: "booking_request" },
  stays: { table: "stay_state" },
  moves: { table: "stay_move" },
  channel_reports: { table: "channel_report" },
  registrations: { table: "pre_checkin", without: ["id_document_ref"] },
  guests: {
    table: "guest",
    without: ["dedupe_hash", "email_key", "phone_key", "name_key", "keys_version"],
  },
  guests_apart: { table: "guest_apart" },
  notes: { table: "note" },
  threads: { table: "message_thread" },
  messages: { table: "message" },
  message_templates: { table: "message_template" },
  automation_rules: { table: "automation_rule" },
  reviews: { table: "review" },
  review_replies: { table: "review_response" },
  folios: { table: "folio" },
  folio_lines: { table: "folio_line" },
  payments: { table: "payment" },
  payment_plans: { table: "payment_plan" },
  payment_schedules: {
    table: "payment_schedule",
    without: ["link_token_enc", "link_token_hash"],
  },
  deposits: { table: "deposit", without: ["link_token_enc", "link_token_hash"] },
  invoices: { table: "invoice" },
  extras: { table: "extra" },
  promo_codes: { table: "promo_code" },
  booking_site: { table: "booking_engine_settings" },
  owners: { table: "owner", without: ["payout_details_ref"] },
  owner_agreements: { table: "owner_agreement" },
  owner_expenses: { table: "owner_expense" },
  owner_statements: { table: "owner_statement" },
  owner_statement_lines: { table: "owner_statement_line" },
  owner_payouts: { table: "owner_payout" },
  crews: { table: "crew" },
  crew_members: { table: "crew_member" },
  checklists: { table: "checklist" },
  tasks: { table: "turnover_task" },
  maintenance_issues: { table: "maintenance_issue" },
  budgets: { table: "budget" },
  report_mails: { table: "report_schedule" },
  roles: { table: "custom_role" },
  audit_log: { table: "audit_log", without: ["prev_hash", "hash"], by: "seq" },
};

/** What stays behind, and why. A new table is in one of the two lists, or the test says so. */
export const NOT_EXPORTED: Readonly<Record<string, string>> = {
  ...because("signs somebody in, opens a door or charges a card", [
    "access_credential",
    "api_key",
    "assistant_connection",
    "channel_account",
    "grant",
    "guest_session",
    "invitation",
    "oauth_grant",
    "org_key",
    "payment_instrument",
    "personal_link",
    "plugin",
    "service_account",
    "support_access_grant",
  ]),
  ...because("worked out from what is in the bundle", [
    "agg_daily_kpi",
    "alert",
    "daily_close",
    "fact_booking",
    "fact_room_night",
    "invoice_sequence",
    "otb_snapshot",
    "owner_statement_night",
    "price_suggestion",
  ]),
  ...because("how this product does its work, of no use elsewhere", [
    "auto_answer",
    "automation_run",
    "booking_acknowledgement",
    "booking_hold",
    "bulk_operation",
    "channel_event",
    "data_export",
    "impersonation_session",
    "inbound_webhook",
    "listing_fees",
    "message_draft",
    "notification",
    "notification_settings",
    "notification_watch",
    "opportunity_decision",
    "outbox_event",
    "payment_attempt",
    "plugin_delivery",
    "processed_event",
    "property_provisioning",
    "saved_view",
    "sync_operation",
  ]),
  ...because("our bill to the host, on the plan page", [
    "billing_invoice",
    "subscription",
    "usage_record",
  ]),
  ...because("a file: only its name would be in the bundle", [
    "attachment",
    "clean_photo",
    "owner_document",
  ]),
};

function because(why: string, tables: readonly string[]): Record<string, string> {
  return Object.fromEntries(tables.map((t) => [t, why]));
}

/** The lists of an account's bundle, each with all its rows. */
export async function accountExport(
  tx: Tx,
  orgId: string,
  crypto: Pick<Crypto, "open">,
): Promise<Record<string, unknown[]>> {
  const out: Record<string, unknown[]> = {
    organization: await rawRows(
      tx,
      sql`select id, name, slug, country, default_currency, locale, created_at from organization where id = ${orgId}`,
    ),
    team: await rawRows(
      tx,
      sql`select u.id, u.name, coalesce(u.email, l.email) as email, l.phone,
            (select coalesce(jsonb_agg(jsonb_build_object('role', g.role_key, 'scope', g.scope_type, 'scope_id', g.scope_id)), '[]'::jsonb)
              from "grant" g where g.org_id = ${orgId} and g.subject_type = 'user' and g.subject_id = u.id and g.revoked_at is null) as roles
          from org_membership m join "user" u on u.id = m.user_id left join personal_link l on l.org_id = m.org_id and l.user_id = u.id
          where m.org_id = ${orgId}`,
    ),
  };
  for (const [name, { table, without = [], by, nights }] of Object.entries(EXPORTED)) {
    const left = sql.join(
      ["org_id", ...without].map((column) => sql`${column}`),
      sql`, `,
    );
    const rows = await rawRows<{ row: Record<string, unknown> }>(
      tx,
      sql`select to_jsonb(t) - array[${left}]::text[] as row from ${sql.identifier(table)} t
          where ${nights ? ofItsPlaces(orgId) : sql`t.org_id = ${orgId}`}
          ${by ? sql`order by t.${sql.identifier(by)}` : sql``}`,
    );
    out[name] = [];
    for (const { row } of rows) out[name].push(await readable(row, crypto));
  }
  return out;
}

const SEALED = "_enc";
/** Sealed columns that hold a list or a record, not a text. */
const RECORDS = new Set(["guest_enc", "wishes_enc", "address_enc"]);

/**
 * The same row with its sealed columns opened under their plain name. Where a column of that name is
 * still there from before it was sealed, it counts until the night job has emptied it.
 */
async function readable(
  row: Record<string, unknown>,
  crypto: Pick<Crypto, "open">,
): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [column, value] of Object.entries(row)) {
    if (!column.endsWith(SEALED)) {
      out[column] ??= value;
      continue;
    }
    const plain = column.slice(0, -SEALED.length);
    if (typeof value !== "string") out[plain] ??= null;
    else {
      const opened = await crypto.open(value);
      out[plain] = RECORDS.has(column) ? (JSON.parse(opened) as unknown) : opened;
    }
  }
  return out;
}
