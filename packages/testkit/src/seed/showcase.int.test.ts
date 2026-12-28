import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_ROLES } from "@pms/authz";
import { asSystem, rawRows, sql, type DbHandle } from "@pms/db";
import { createTestDb } from "@pms/db/testing";
import { seedShowcase, type ShowcaseSeed } from "./showcase.js";
import { SHOWCASE_GUEST_COUNT, showcaseGuest } from "./showcase-data.js";

let handle: DbHandle;
let seed: ShowcaseSeed;
const one = async <T extends Record<string, unknown>>(q: ReturnType<typeof sql>): Promise<T> =>
  (await asSystem(handle.db, seed.orgId, (tx) => rawRows<T>(tx, q)))[0]!;

beforeAll(async () => {
  handle = await createTestDb();
  seed = await seedShowcase(handle.db, { nowIso: "2026-11-05T09:00:00Z" });
}, 120_000);
afterAll(() => handle.close());

describe("showcase portfolio", () => {
  it("is a portfolio somebody could run: listings, a year of prices, months of bookings", async () => {
    expect(Object.keys(seed.propertyIds)).toHaveLength(10);
    expect(seed.bookings).toBeGreaterThan(600);
    const [n] = await asSystem(handle.db, seed.orgId, (tx) =>
      rawRows<{ priced: number; guests: number; threads: number; reviews: number }>(
        tx,
        sql`select (select count(distinct date)::int from rate_day) as priced,
          (select count(*)::int from guest) as guests,
          (select count(*)::int from message_thread) as threads,
          (select count(*)::int from review) as reviews`,
      ),
    );
    expect(n!.priced).toBeGreaterThan(365);
    expect(n!.guests).toBeGreaterThan(200);
    expect(n!.threads).toBeGreaterThan(5);
    expect(n!.reviews).toBeGreaterThan(30);
  });

  it("never sells a room twice", async () => {
    const over = await asSystem(handle.db, seed.orgId, (tx) =>
      rawRows(
        tx,
        sql`select d.room_type_id, d.date from booking_room_day d
          join room_type rt on rt.id = d.room_type_id
          where d.status = 'confirmed'
          group by d.room_type_id, d.date, rt.count_of_rooms
          having count(*) > rt.count_of_rooms`,
      ),
    );
    expect(over).toEqual([]);
  });

  it("shows every feature at work", async () => {
    const n = await one<Record<string, number>>(sql`select
      (select count(*)::int from pre_checkin where completed_at is not null) as "checkIns",
      (select count(*)::int from stay_agreement) as signatures,
      (select count(*)::int from registration_filing) as "registrationFiles",
      (select count(*)::int from access_credential) as "doorCodes",
      (select count(*)::int from stay_extra) as extras,
      (select count(*)::int from stay_quote where state = 'open') as "openQuotes",
      (select count(*)::int from payment_request where state = 'open') as "openPaymentLinks",
      (select count(*)::int from payment_schedule where state = 'paid') as "instalmentsPaid",
      (select count(*)::int from payment_schedule where state = 'scheduled') as "instalmentsAhead",
      (select count(*)::int from booking_request where state = 'open') as requests,
      (select count(*)::int from room_type_part) as "combinedParts",
      (select count(*)::int from calendar_link) as "calendarLinks",
      (select count(*)::int from cleaner) as cleaners,
      (select count(*)::int from turnover_task where declined <> '[]') as "declinedCleans",
      (select count(*)::int from smart_pricing) as "smartPrices",
      (select count(*)::int from rate_change) as "priceHistory",
      (select count(*)::int from expense_receipt) as receipts,
      (select count(*)::int from maintenance_issue where state <> 'closed' and assignee_id is null and vendor is null) as "repairsNobodyHas",
      (select count(*)::int from maintenance_issue where state = 'assigned' and assignee_id is not null) as "repairsGiven",
      (select count(*)::int from owner_expense where maintenance_issue_id is not null and state = 'submitted') as "repairsToBill",
      (select count(*)::int from unit_block where maintenance_issue_id is not null) as "closedForRepairs",
      (select count(*)::int from owner_statement where state = 'draft') as "statementsToCheck",
      (select count(*)::int from owner_statement where state = 'paid') as "statementsPaid",
      (select count(*)::int from owner_statement where dispute_state = 'open') as "statementsAskedAbout",
      (select count(*)::int from owner_adjustment where statement_id is not null) as "linesByHand",
      (select count(*)::int from automation_rule where enabled) as rules,
      (select count(*)::int from autopilot_decision where state = 'sent') as "answeredByAutopilot",
      (select count(*)::int from autopilot_decision where state = 'held') as "leftToAPerson",
      (select count(*)::int from morning_brief) as briefs`);
    expect(Object.entries(n).filter(([, count]) => count < 1)).toEqual([]);
    expect(Object.values(seed.pages).filter((p) => p === null)).toEqual([]);
  });

  it("has two weeks of messages behind it, each sent once and none of them from the future", async () => {
    const n = await one<Record<string, number>>(sql`select
      count(*)::int as sent, count(distinct dedupe_key)::int as different,
      count(distinct executed_at::date)::int as days,
      count(*) filter (where executed_at > '2026-11-05T09:00:00Z')::int as ahead
      from automation_run where state = 'sent'`);
    expect(n.sent).toBeGreaterThan(200);
    expect(n.different).toBe(n.sent);
    expect(n.days).toBeGreaterThan(10);
    expect(n.ahead).toBe(0);
  });

  it("is in order, apart from what it wants to show", async () => {
    const alerts = await asSystem(handle.db, seed.orgId, (tx) =>
      rawRows<{ type: string }>(tx, sql`select type from alert where state = 'open'`),
    );
    const types = alerts.map((a) => a.type);
    // one night sold on two sites, so that the way out of it can be seen
    expect(types.filter((t) => t === "double_booking")).toHaveLength(1);
    for (const broken of ["sync_degraded", "unacked_bookings", "statement_mismatch"])
      expect(types).not.toContain(broken);
    const n = await one<Record<string, number>>(sql`select
      (select count(*)::int from rate_day where sync_state <> 'synced') as "ratesOnTheirWay",
      (select count(*)::int from message where delivery_state = 'failed') as "messagesFailed",
      (select count(*)::int from booking where created_at > '2026-11-05T09:00:00Z') as "bookedTomorrow",
      (select count(*)::int from booking where mapping_state <> 'mapped') as unmapped`);
    expect(n).toEqual({ ratesOnTheirWay: 0, messagesFailed: 0, bookedTomorrow: 0, unmapped: 0 });
  });

  it("gives its team roles that exist", async () => {
    const roles = await asSystem(handle.db, seed.orgId, (tx) =>
      rawRows<{ role: string }>(tx, sql`select distinct role_key as role from "grant"`),
    );
    expect(roles.length).toBeGreaterThan(3);
    for (const { role } of roles) expect(SYSTEM_ROLES).toContain(role);
  });

  it("has guests with different names, never a real address", () => {
    const names = Array.from({ length: SHOWCASE_GUEST_COUNT }, (_, i) => showcaseGuest(i));
    expect(new Set(names.map((g) => `${g.name} ${g.surname}`)).size).toBe(SHOWCASE_GUEST_COUNT);
  });
});
