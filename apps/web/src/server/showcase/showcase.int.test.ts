import { createHash } from "node:crypto";
import { SystemClock, type Id } from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import {
  asSystem,
  type DbHandle,
  DrizzleAuditWriter,
  DrizzleSmartPricingRepository,
  rawRows,
  sql,
  type SQL,
  type Tx,
} from "@pms/db";
import { createTestDb } from "@pms/db/testing";
import { followMoney } from "@pms/jobs";
import { createCrypto, createLogger, DEV_MASTER_KEY, loadConfig } from "@pms/runtime";
import { createTranslator } from "next-intl";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as drainHook } from "@/app/api/v1/test/drain/route";
import en from "@/messages/en.json";
import type { WebContainer } from "../container";
import { showcaseStep } from "./steps";

/** The sample company, filled the way `pnpm sample` does it, in a database of its own. */
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set: () => undefined }),
  headers: async () => new Headers(),
}));
vi.mock("next-intl/server", () => ({
  getRequestConfig: (config: unknown) => config,
  getTranslations: async ({ namespace }: { namespace: string }) =>
    createTranslator({ locale: "en", messages: en as never, namespace: namespace as never }),
}));

const sha = (s: string): string => createHash("sha256").update(s).digest("hex");
/** Today where the places are. */
const HERE = sql`(now() at time zone 'Europe/Lisbon')::date`;
/** How many rows say the same `what`. */
const counted = async (tx: Tx, rows: SQL): Promise<Record<string, number>> =>
  Object.fromEntries(
    (
      await rawRows<{ what: string; n: number }>(
        tx,
        sql`select what, count(*)::int as n from (${rows}) x group by 1 order by 1`,
      )
    ).map((r) => [r.what, r.n]),
  );

let handle: DbHandle;
let orgId: string;
const at = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => asSystem(handle.db, orgId, fn);
const drain = async (more: object = {}): Promise<void> => {
  const res = await drainHook(
    new NextRequest("http://localhost/api/v1/test/drain", {
      ...{ method: "POST", body: JSON.stringify({ orgId, ...more }) },
    }),
    { params: Promise.resolve({}) },
  );
  expect(res.status, await res.clone().text()).toBe(200);
};

beforeAll(async () => {
  Object.assign(process.env, { PMS_ENV: "test", PMS_TEST_HOOKS: "1", LOG_LEVEL: "error" });
  handle = await createTestDb();
  const fake = new FakeProvider();
  const config = loadConfig();
  const log = createLogger({ level: "error", service: "test" });
  const { container } = await import("../container");
  const c = {
    ...(await container()),
    ...{ config, log, db: handle, provider: fake, fake, clock: new SystemClock() },
    crypto: createCrypto(DEV_MASTER_KEY),
    hasher: { hash: async () => "hashed", verify: async () => true },
    sha256Hex: sha,
  } as WebContainer;
  globalThis.__pmsContainer = Promise.resolve(c);
  ({ orgId } = (await showcaseStep({ step: "account", email: "maya@example.com" }, "")) as {
    orgId: string;
  });
  for (const step of ["places", "people", "latest"] as const) {
    await showcaseStep({ step, orgId }, "http://localhost");
    await drain(step === "latest" ? { rollups: true, statements: true } : {});
  }
}, 240_000);
afterAll(() => handle.close());

describe("the sample company", () => {
  it("holds what the jobs would have made of it: following the money again changes nothing", async () => {
    const [changed, looked] = await at(async (tx) => {
      const state = () =>
        rawRows<{ row: string }>(
          tx,
          sql`select row_to_json(p)::text as row from payment_schedule p union all
              select row_to_json(d)::text from deposit d union all
              select (row_to_json(l)::jsonb - 'id' - 'created_at')::text from folio_line l order by 1`,
        );
      const before = (await state()).map((r) => r.row);
      const direct = await rawRows<{ id: string }>(
        tx,
        sql`select booking_id as id from booking_terms order by 1`,
      );
      for (const { id } of direct) await followMoney({ clock: new SystemClock() }, tx, orgId, id);
      const after = (await state()).map((r) => r.row);
      return [
        [...after.filter((r) => !before.includes(r)), ...before.filter((r) => !after.includes(r))],
        direct.length,
      ] as const;
    });
    expect(looked).toBeGreaterThan(50);
    expect(changed).toEqual([]);
  });

  it("has guests in every state of their money", async () => {
    const money = await at(async (tx) => ({
      open: await counted(
        tx,
        sql`select p.state || case when p.asked_at is not null and p.state = 'scheduled' then ', asked' else '' end as what from payment_schedule p`,
      ),
      deposits: await counted(tx, sql`select state as what from deposit`),
      payments: await counted(
        tx,
        sql`select state || case when provider_ref is not null then ' online' else ' by hand' end as what from payment`,
      ),
      cards: await counted(tx, sql`select kind || ' ' || state as what from channel_report`),
      // a guest of a channel pays by the plan of the host as well, once there is one
      planned: await counted(
        tx,
        sql`select b.ota_name as what from payment_schedule p join booking b on b.id = p.booking_id`,
      ),
    }));
    expect(Object.keys(money.open).sort()).toEqual([
      "cancelled",
      "paid",
      "scheduled",
      "scheduled, asked",
    ]);
    expect(Object.keys(money.deposits)).toEqual(
      expect.arrayContaining(["asked", "held", "part_kept", "returned", "waived"]),
    );
    expect(money.payments).toMatchObject({
      "captured by hand": expect.any(Number),
      "captured online": expect.any(Number),
      "refunded online": expect.any(Number),
    });
    expect(money.cards).toEqual({ "invalid_card accepted": 1 });
    expect(money.planned["Booking.com"]).toBeGreaterThan(2);
  });

  it("owes its owners what a month of work leaves open", async () => {
    const found = await at(async (tx) => ({
      statements: await counted(tx, sql`select state as what from owner_statement`),
      asked: await rawRows<{ place: string; state: string }>(
        tx,
        sql`select p.title as place, st.state from owner_statement st join property p on p.id = st.property_id where st.dispute_state = 'open'`,
      ),
      payouts: await counted(tx, sql`select state as what from owner_payout`),
      expenses: await counted(tx, sql`select state as what from owner_expense`),
    }));
    expect(Object.keys(found.statements).sort()).toEqual(["approved", "draft", "paid", "sent"]);
    expect(found.asked).toEqual([{ place: "Sintra Forest Cottage", state: "sent" }]);
    expect(found.payouts["awaiting_approval"]).toBe(1);
    expect(found.expenses["submitted"]).toBe(2);
    expect(found.expenses["approved"]).toBeGreaterThan(200);
  });

  it("has talked with its guests, and nobody waits for days", async () => {
    const talk = await at(async (tx) => ({
      automatic: await counted(
        tx,
        sql`select r.trigger as what from automation_rule r join automation_run u on u.rule_id = r.id where u.state = 'sent'`,
      ),
      lost: await counted(
        tx,
        sql`select delivery_error as what from message where delivery_state = 'failed'`,
      ),
      by: await counted(
        tx,
        sql`select distinct author_id::text as what from message where author_type = 'staff'`,
      ),
      nobody: await counted(
        tx,
        sql`select 'message' as what from message where author_type = 'staff' and author_id is null`,
      ),
      // what the guide answered at night, and what it left to a person, with the reason
      guide: await counted(tx, sql`select state as what from auto_answer`),
      waiting: await rawRows<{ hours: number }>(
        tx,
        sql`select (extract(epoch from now() - last_inbound_at) / 3600)::int as hours from message_thread
            where state = 'open' and answer_needed and last_inbound_at > coalesce(last_outbound_at, '-infinity') order by 1`,
      ),
      reviews: await counted(tx, sql`select response_state as what from review`),
      late: await counted(
        tx,
        sql`select ota as what from review where response_state = 'pending' and reply_expires_at < now()`,
      ),
    }));
    expect(Object.keys(talk.automatic).sort()).toEqual([
      "access_window",
      "after_arrival",
      "after_departure",
      "before_arrival",
      "booking_confirmed",
      "checkout_day",
    ]);
    expect(Math.min(...Object.values(talk.automatic))).toBeGreaterThan(50);
    expect(talk.lost).toEqual({});
    expect(Object.keys(talk.by).length).toBeGreaterThan(1);
    expect(talk.nobody).toEqual({});
    expect(talk.guide["sent"]).toBeGreaterThan(4);
    expect(talk.guide["left"]).toBeGreaterThan(1);
    expect(talk.waiting.length).toBeGreaterThan(3);
    expect(talk.waiting.at(-1)!.hours).toBeLessThan(30);
    expect(talk.reviews).toMatchObject({
      ...{ pending: 5, responded: expect.any(Number) },
      ...{ expired: expect.any(Number), not_supported: expect.any(Number) },
    });
    expect(talk.late).toEqual({});
  });

  it("is as far with its day as the clock is", async () => {
    const day = await at(async (tx) => ({
      before: await counted(
        tx,
        sql`select state as what from turnover_task t where t.date < ${HERE}`,
      ),
      now: await rawRows<{ who: string; busy: number }>(
        tx,
        sql`select assignee_id as who, count(*)::int as busy from turnover_task t where state = 'on_site' group by 1`,
      ),
      // every step that asks for a photo has its own, as long as photos are kept with the cleans
      without: await rawRows(
        tx,
        sql`select t.id from turnover_task t where t.state = 'done' and t.date > ${HERE} - 14 and t.type <> 'mid_stay'
            and (select count(*) from clean_photo f where f.task_id = t.id) < 2`,
      ),
      // nobody is still in who said they would leave this morning, once it is evening there
      stayed: await rawRows(
        tx,
        sql`select br.id from booking_room br join stay_state st on st.booking_room_id = br.id
            where br.checkout_date <= ${HERE} and st.state = 'checked_in' and (now() at time zone 'Europe/Lisbon')::time > time '11:00'`,
      ),
      ahead: await rawRows(
        tx,
        sql`select booking_room_id from stay_state where greatest(checked_in_at, checked_out_at) > now()`,
      ),
    }));
    expect(Object.keys(day.before)).toEqual(["done"]);
    expect(day.before["done"]).toBeGreaterThan(100);
    expect(day.now.every((x) => x.busy === 1)).toBe(true);
    expect([day.without, day.stayed, day.ahead]).toEqual([[], [], []]);
  });

  it("earns about what it planned to, and a little more by its smart prices", async () => {
    const { plan, sold } = await at(async (tx) => ({
      plan: await rawRows<{ place: string; planned: number; earned: number }>(
        tx,
        sql`select p.title as place, sum(b.room_revenue_minor)::float8 as planned, sum(k.earned)::float8 as earned
            from budget b join property p on p.id = b.property_id
              join lateral (select sum(room_revenue_minor) as earned from agg_daily_kpi k where k.property_id = b.property_id and date_trunc('month', k.date) = b.month) k on true
            where b.month < date_trunc('month', now()) and b.month >= date_trunc('month', now()) - interval '6 months' group by 1`,
      ),
      sold: await new DrizzleSmartPricingRepository(tx, orgId as Id).sold(),
    }));
    expect(plan.length).toBe(10);
    for (const { place, planned, earned } of plan)
      expect(Math.abs(earned / planned - 1), place).toBeLessThan(0.3);
    const more = sold.reduce((n, x) => n + x.priceMinor - (x.baselineMinor ?? x.priceMinor), 0);
    expect(sold.length).toBeGreaterThan(50);
    expect(more).toBeGreaterThan(0);
  });

  it("vouches for its log, in the order of time, and has nothing left to send", async () => {
    const { log, chain, open, bill } = await at(async (tx) => ({
      log: await rawRows<{ action: string; at: string }>(
        tx,
        sql`select action, occurred_at::text as at from audit_log order by seq`,
      ),
      chain: await new DrizzleAuditWriter(tx, sha).verify(orgId),
      open: await counted(
        tx,
        sql`select type as what from outbox_event where published_at is null and type not in ('ari.changed', 'notify.look')`,
      ),
      bill: await counted(tx, sql`select state as what from billing_invoice`),
    }));
    expect(log[0]?.action).toBe("org:create");
    expect(log.length).toBeGreaterThan(80);
    expect(log.map((e) => e.at)).toEqual(log.map((e) => e.at).sort());
    expect(chain).toMatchObject({ ok: true });
    expect(open).toEqual({});
    expect(bill).toEqual({ paid: 6 });
  });
});
