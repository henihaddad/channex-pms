import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  bookingBalance,
  createProperty,
  FakeClock,
  Id,
  planPayments,
  READY_PLANS,
  stayBill,
  type PaymentRule,
} from "@pms/core";
import { createTestDb } from "../testing/index.js";
import type { DbHandle } from "../client.js";
import { rawRows, withoutTenant, withTenant, type Tx } from "../tenant.js";
import { sql } from "drizzle-orm";
import * as s from "../schema/index.js";
import { balanceSql, billSql, paidSql } from "./booking-money.js";
import { DrizzleGuestMoneyRepository } from "./guest-money.js";
import { DrizzlePaymentPlanRepository } from "./payment-plans.js";
import { DrizzlePropertyRepository } from "./properties.js";

let handle: DbHandle;
const ORG = Id.next();
const clock = new FakeClock("2026-09-01T12:00:00Z");
const run = <T>(fn: (tx: Tx) => Promise<T>) =>
  withTenant(handle.db, { orgId: ORG, actor: { type: "system", id: "t" } }, fn);
let propertyId: string;

const addBooking = async (
  tx: Tx,
  b: { status?: string; collect?: string | null; totalMinor: number; arrival?: string },
): Promise<string> => {
  const id = Id.next();
  await tx.execute(
    sql`insert into booking (id, org_id, property_id, channex_booking_id, ota_name, status, payment_collect, currency,
          total_amount_minor, arrival_date, departure_date, mapping_state, last_revision_inserted_at, created_at)
        values (${id}, ${ORG}, ${propertyId}, ${`cx-${id}`}, 'direct', ${b.status ?? "new"}, ${b.collect ?? null}, 'EUR',
          ${b.totalMinor}, ${b.arrival ?? "2026-10-04"}, ${"2026-10-07"}, 'mapped', '2026-09-01T10:00:00Z', '2026-09-01T10:00:00Z')`,
  );
  return id;
};
/** A room of a stay, night by night from the day of arrival; for an absent one nobody came. */
const addRoom = async (
  tx: Tx,
  bookingId: string,
  r: { absent: boolean; nights: readonly number[] },
): Promise<void> => {
  const id = Id.next();
  await tx.execute(
    sql`insert into booking_room (id, org_id, booking_id, checkin_date, checkout_date, occupancy, guest_names, amount_minor)
        values (${id}, ${ORG}, ${bookingId}, '2026-10-04', '2026-10-07', '{"adults": 2, "children": 0, "infants": 0}', '[]',
          ${r.nights.reduce((a, b) => a + b, 0)})`,
  );
  if (r.absent)
    await tx.execute(
      sql`insert into stay_state (org_id, booking_room_id, booking_id, state) values (${ORG}, ${id}, ${bookingId}, 'no_show')`,
    );
  for (const [i, minor] of r.nights.entries())
    await tx.execute(
      sql`insert into booking_room_day (org_id, booking_room_id, property_id, date, amount_minor, status)
          values (${ORG}, ${id}, ${propertyId}, ${`2026-10-0${String(4 + i)}`}, ${minor}, ${r.absent ? "no_show" : "confirmed"})`,
    );
};
const addFolio = async (tx: Tx, bookingId: string): Promise<string> => {
  const id = Id.next();
  await tx.execute(
    sql`insert into folio (id, org_id, property_id, booking_id, label, currency) values (${id}, ${ORG}, ${propertyId}, ${bookingId}, 'Main', 'EUR')`,
  );
  return id;
};

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, (tx) =>
    tx
      .insert(s.organization)
      .values({ id: ORG, name: "Org", slug: "org-gm", country: "PT", defaultCurrency: "EUR" }),
  );
  const created = await run((tx) =>
    createProperty(
      {
        repo: new DrizzlePropertyRepository(tx, ORG),
        clock,
        orgId: ORG,
        horizonDays: 5,
        webhookCredentials: async () => ({ token: "tgm", secretSealed: "s:x" }),
      },
      { title: "Loft", kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
    ),
  );
  if (!created.ok) throw created.error;
  propertyId = created.value.property.id;
});
afterAll(() => handle.close());

describe("one definition of what a guest owes (spec 08 §8.9)", () => {
  it("the SQL a list is built from says what core says, for any mix of charges, payments, refunds and no-shows", async () => {
    const amount = fc.integer({ min: -30_000, max: 60_000 });
    const stay = fc.record({
      status: fc.constantFrom("new", "modified", "cancelled"),
      collect: fc.constantFrom(null, "property", "ota"),
      totalMinor: fc.integer({ min: 0, max: 200_000 }),
      rooms: fc.array(
        fc.record({
          absent: fc.boolean(),
          nights: fc.array(fc.integer({ min: 0, max: 40_000 }), { minLength: 1, maxLength: 3 }),
        }),
        { maxLength: 2 },
      ),
      // up to two folios: a company pays the room, the guest the bar
      folios: fc.array(
        fc.record({
          lines: fc.array(
            fc.record({
              kind: fc.constantFrom("room", "extra", "tourist_tax", "adjustment", "damage"),
              minor: amount,
            }),
            { maxLength: 4 },
          ),
          payments: fc.array(
            fc.record({
              state: fc.constantFrom(
                "captured",
                "held",
                "released",
                "refunded",
                "refunding",
                "failed",
              ),
              minor: amount.filter((n) => n !== 0),
            }),
            { maxLength: 5 },
          ),
        }),
        { maxLength: 2 },
      ),
    });
    const stays = fc.sample(stay, { numRuns: 120, seed: 8 });
    const seen = new Map<string, number>();
    await run(async (tx) => {
      const ids: string[] = [];
      for (const b of stays) {
        const id = await addBooking(tx, b);
        ids.push(id);
        for (const r of b.rooms) await addRoom(tx, id, r);
        for (const f of b.folios) {
          const folio = await addFolio(tx, id);
          for (const l of f.lines)
            await tx.execute(
              sql`insert into folio_line (id, org_id, folio_id, kind, description, date, amount_minor) values (${Id.next()}, ${ORG}, ${folio}, ${l.kind}, 'x', '2026-10-04', ${l.minor})`,
            );
          for (const p of f.payments)
            await tx.execute(
              sql`insert into payment (id, org_id, folio_id, method, amount_minor, state) values (${Id.next()}, ${ORG}, ${folio}, 'card', ${p.minor}, ${p.state})`,
            );
        }
      }
      const repo = new DrizzleGuestMoneyRepository(tx, ORG);
      for (const id of ids) {
        const facts = (await repo.facts(id, clock.now().toString()))!;
        const [row] = await rawRows<{ bill: number; paid: number; balance: number }>(
          tx,
          sql`select ${billSql()}::float8 as bill, ${paidSql()}::float8 as paid, ${balanceSql()}::float8 as balance from booking b where b.id = ${id}`,
        );
        expect(row!.bill).toBe(stayBill(facts));
        if (facts.unusedMinor > 0)
          seen.set("absent", (seen.get("absent") ?? 0) + Number(facts.status !== "cancelled"));
        expect(row!.paid).toBe(facts.paidMinor);
        const b = bookingBalance(facts);
        seen.set(b.kind, (seen.get(b.kind) ?? 0) + 1);
        // the sign of the SQL balance is what every list filters on
        expect(row!.balance > 0).toBe(b.kind === "due");
        if (b.kind === "due") expect(row!.balance).toBe(b.dueMinor);
        if (b.kind === "back") expect(row!.balance).toBe(-b.backMinor);
      }
      // core and SQL agreeing on what a payment counts for is checked against the raw rows
      const [sum] = await rawRows<{ paid: number }>(
        tx,
        sql`select coalesce(sum(case state when 'captured' then amount_minor when 'refunded' then least(amount_minor, 0) else 0 end), 0)::float8 as paid from payment`,
      );
      const [all] = await rawRows<{ paid: number }>(
        tx,
        sql`select sum(${paidSql()})::float8 as paid from booking b`,
      );
      expect(all!.paid).toBe(sum!.paid);
    });
    // every answer there is came up often enough to mean something
    for (const kind of ["due", "back", "ota", "absent"])
      expect([kind, (seen.get(kind) ?? 0) > 8]).toEqual([kind, true]);
  });

  it("nobody pays for the room of a guest who never came, and all of the price goes when nobody came", async () => {
    const bill = (rooms: Array<{ absent: boolean; nights: readonly number[] }>, collect?: string) =>
      run(async (tx) => {
        // 5,000 of the price are for something beside the nights
        const id = await addBooking(tx, { totalMinor: 65_000, collect: collect ?? null });
        for (const r of rooms) await addRoom(tx, id, r);
        const facts = (await new DrizzleGuestMoneyRepository(tx, ORG).facts(
          id,
          clock.now().toString(),
        ))!;
        return stayBill(facts);
      });
    const [here, away] = [false, true].map((absent) => ({
      absent,
      nights: [10_000, 10_000, 10_000],
    })) as [{ absent: boolean; nights: number[] }, { absent: boolean; nights: number[] }];
    expect(await bill([here, here])).toBe(65_000);
    expect(await bill([here, away])).toBe(35_000);
    expect(await bill([away, away])).toBe(0);
    expect(await bill([here, away], "ota")).toBe(0);
  });

  it("owedBack leaves out what is on its way already", async () => {
    const id = await run(async (tx) => {
      const b = await addBooking(tx, { totalMinor: 10_000 });
      const folio = await addFolio(tx, b);
      for (const [minor, state] of [
        [16_000, "captured"],
        [-2_500, "refunding"],
      ] as const)
        await tx.execute(
          sql`insert into payment (id, org_id, folio_id, method, amount_minor, state) values (${Id.next()}, ${ORG}, ${folio}, 'card', ${minor}, ${state})`,
        );
      return b;
    });
    const owed = await run((tx) =>
      new DrizzleGuestMoneyRepository(tx, ORG).owedBack(clock.now().toString()),
    );
    expect(owed.find((o) => o.bookingId === id)?.backMinor).toBe(3_500);
  });
});

describe("payment plans (spec 10 §10.4c)", () => {
  const plans = (tx: Tx) => new DrizzlePaymentPlanRepository(tx, ORG);
  const RULES: PaymentRule[] = [
    {
      id: Id.next(),
      name: "Deposit",
      trigger: "confirmation",
      offsetDays: 0,
      amount: { kind: "percent", percentBps: 2500 },
      propertyIds: [],
      channels: [],
      enabled: true,
      position: 0,
    },
    {
      id: Id.next(),
      name: "Balance",
      trigger: "before_arrival",
      offsetDays: 14,
      amount: { kind: "remainder" },
      propertyIds: [],
      channels: [],
      enabled: true,
      position: 1,
    },
  ];

  it("rules from before plans still decide what a guest pays, and become a plan with the first change", async () => {
    await run((tx) =>
      tx.insert(s.paymentRule).values(
        RULES.map((r) => ({
          id: r.id,
          orgId: ORG,
          name: r.name,
          trigger: r.trigger,
          offsetDays: r.offsetDays,
          amountKind: r.amount.kind,
          amountValue: r.amount.kind === "percent" ? r.amount.percentBps : 0,
          propertyIds: r.propertyIds,
          channels: r.channels,
          enabled: r.enabled,
          position: r.position,
        })),
      ),
    );
    const stay = { propertyId, channel: "direct", currency: "EUR" };
    const plan = (await run((tx) => plans(tx).for(stay)))!;
    const pays = (p: typeof plan) =>
      planPayments({
        plan: p,
        totalMinor: 40_000,
        currency: "EUR",
        arrival: "2026-10-20",
        bookedOn: "2026-09-01",
      }).map((i) => [i.dueOn, i.amountMinor]);
    const before = pays(plan);
    expect(before).toEqual([
      ["2026-09-01", 10_000],
      ["2026-10-06", 30_000],
    ]);
    await run((tx) => plans(tx).save({ ...plan, name: "A quarter now" }));
    const after = await run((tx) => plans(tx).list());
    expect(after).toHaveLength(1);
    expect(after[0]!.name).toBe("A quarter now");
    expect(pays(after[0]!)).toEqual(before);
    const [rules] = await run((tx) =>
      rawRows<{ n: number }>(tx, sql`select count(*)::int as n from payment_rule`),
    );
    expect(rules!.n).toBe(0);
    await run((tx) => plans(tx).remove(plan.id));
    expect(await run((tx) => plans(tx).for(stay))).toBeNull();
  });

  it("an amount keeps its currency and stays out of listings that sell in another one", async () => {
    const plan = {
      id: Id.next(),
      name: "200 now, the rest on arrival",
      parts: [
        {
          trigger: "confirmation" as const,
          offsetDays: 0,
          amount: { kind: "fixed" as const, amountMinor: 20_000 },
        },
      ],
      keepCard: true,
      deposit: null,
      currency: "EUR",
      propertyIds: [],
      channels: [],
      enabled: true,
      position: 0,
    };
    const used = (currency: string) =>
      run((tx) => plans(tx).for({ propertyId, channel: "BookingCom", currency }));
    await run((tx) => plans(tx).save(plan));
    expect(await used("EUR")).toEqual(plan);
    expect(await used("TND")).toBeNull();
    // shares belong to every currency, whatever the form sent along
    const shares = { ...plan, parts: READY_PLANS.part_now };
    await run((tx) => plans(tx).save(shares));
    expect(await used("TND")).toEqual({ ...shares, currency: null });
    await run((tx) => plans(tx).remove(plan.id));
  });

  it("keeps the reminders switch and the host's words on how to pay", async () => {
    expect(await run((tx) => plans(tx).reminders())).toBe(true);
    await run((tx) => plans(tx).setReminders(false));
    expect(await run((tx) => plans(tx).reminders())).toBe(false);
    expect(await run((tx) => plans(tx).howToPay())).toBeNull();
    await run((tx) => plans(tx).setHowToPay("  IBAN PT50 …  "));
    expect(await run((tx) => plans(tx).howToPay())).toBe("IBAN PT50 …");
    await run((tx) => plans(tx).setHowToPay(" "));
    expect(await run((tx) => plans(tx).howToPay())).toBeNull();
  });

  it("two parts due on the same day are both kept", async () => {
    const plan = {
      id: Id.next(),
      name: "x",
      parts: [
        {
          trigger: "before_arrival" as const,
          offsetDays: 60,
          amount: { kind: "percent" as const, percentBps: 5000 },
        },
        {
          trigger: "before_arrival" as const,
          offsetDays: 40,
          amount: { kind: "remainder" as const },
        },
      ],
    };
    const lines = await run(async (tx) => {
      const id = await addBooking(tx, { totalMinor: 20_000, arrival: "2026-09-10" });
      const repo = new DrizzleGuestMoneyRepository(tx, ORG);
      await repo.saveAgreement(
        id,
        "EUR",
        planPayments({
          plan,
          totalMinor: 20_000,
          currency: "EUR",
          arrival: "2026-09-10",
          bookedOn: "2026-09-01",
        }),
      );
      return (await repo.facts(id, clock.now().toString()))!.agreed;
    });
    expect(lines.map((l) => [l.dueOn, l.amountMinor])).toEqual([
      ["2026-09-01", 10_000],
      ["2026-09-01", 10_000],
    ]);
  });
});
