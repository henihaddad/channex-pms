import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  FakeBillingProvider,
  FakeClock,
  FakeLockProvider,
  FakePaymentProvider,
  FakePayoutProvider,
  Id,
  nextSteps,
  stayMoney,
  type BookingReport,
  type ConnectivityProvider,
  type Crypto,
} from "@pms/core";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  DrizzleAnalyticsRepository,
  DrizzleGuestRepository,
  DrizzleIdentityRepository,
  DrizzleMessagingRepository,
  DrizzlePaymentPlanRepository,
  rawRows,
  sql,
  withoutTenant,
  type DbHandle,
  type Tx,
} from "@pms/db";
import { createLogger, QUEUES } from "@pms/runtime";
import { MemoryCircuitBreaker, TokenBucket } from "@pms/sync";
import { queueAriPush } from "../ari-events.js";
import { askChannel, tellChannel } from "../channel-reports.js";
import { collectPayments } from "../guest-money/collect.js";
import { moneyRepo } from "../guest-money/shared.js";
import { findOpportunities } from "../opportunities.js";
import { purgeOffboardedTenants, SAMPLE_KEPT_DAYS } from "../platform.js";
import { livePropertyIds } from "../worker/booking-process.js";
import { memoryLease } from "../worker/lease.js";
import { buildWorkerDeps, handleQueueJob, type WorkerWiring } from "../worker/runtime.js";
import { SAMPLE_REFUSAL } from "./provider.js";
import { connectivityFor, isSampleOrg, paymentsFor, payoutsFor } from "./sandbox.js";
import { createSampleWorkspace, type SampleWorkspace } from "./workspace.js";

/**
 * Spec 12 §12.3b: a sample portfolio behaves like a real one on every screen and lets nothing
 * out. The "real" provider here fails the test on any call at all.
 */
let handle: DbHandle;
let made: SampleWorkspace;
const USER = Id.next();
const clock = new FakeClock("2026-10-15T09:00:00Z");
const log = createLogger({ level: "silent", service: "test" });
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const touched: string[] = [];
const real = new Proxy({} as ConnectivityProvider, {
  get: (_t, name) =>
    name === "then"
      ? undefined
      : async () => {
          touched.push(String(name));
          throw new Error(`the sample reached the real provider: ${String(name)}`);
        },
});
let w: WorkerWiring;
const inOrg = <T>(fn: (tx: Tx) => Promise<T>) => asSystem(handle.db, made.orgId, fn);
const ctl = { id: "t", delay: async () => {} };

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, async (tx) => {
    await tx.execute(
      sql`insert into "user" (id, email, name) values (${USER}, 'sofia@example.com', 'Sofia')`,
    );
  });
  // a smaller portfolio in time, the same in shape
  made = await createSampleWorkspace(
    { db: handle.db, clock, crypto, log, mailer: { send: async () => {} } },
    { userId: USER, historyDays: 100, futureDays: 40 },
  );
  w = {
    db: handle.db,
    provider: real,
    clock,
    crypto,
    log,
    mailer: { send: async () => {} },
    lock: new FakeLockProvider(),
    payments: new FakePaymentProvider(),
    payouts: new FakePayoutProvider(),
    billing: new FakeBillingProvider(),
    limiter: new TokenBucket(clock, { baseRatePerSecond: 10, burst: 10 }),
    breaker: new MemoryCircuitBreaker(clock),
    lease: memoryLease(),
    sha256Hex: (v) => crypto.sha256Hex(v),
    appUrl: "http://localhost",
    sellerCountry: "PT",
    realtime: null,
  };
}, 120_000);
afterAll(() => handle.close());

describe("sample portfolio", () => {
  it("fills every part of the product and never sells a unit twice", async () => {
    expect(await isSampleOrg(handle.db, made.orgId)).toBe(true);
    const [n] = await inOrg((tx) =>
      rawRows<Record<string, number>>(
        tx,
        sql`select
          (select count(*)::int from property where state = 'live') as properties,
          (select count(*)::int from booking) as bookings,
          (select count(*)::int from message_thread) as threads,
          (select count(*)::int from review) as reviews,
          (select count(*)::int from turnover_task) as tasks,
          (select count(*)::int from maintenance_issue) as issues,
          (select count(*)::int from owner_statement where state = 'paid') as paid_statements,
          (select count(*)::int from owner_statement where state = 'draft') as draft_statements,
          (select count(*)::int from payment) as payments,
          (select count(*)::int from pre_checkin) as checkins,
          (select count(*)::int from pre_checkin where preferences_enc is not null) as written_forms,
          (select count(*)::int from booking where wishes_enc is not null) as wishes,
          (select count(*)::int from booking where arrival_hour is not null) as arrival_times,
          (select count(*)::int from booking where address_enc like '%company%') as companies,
          (select count(*)::int from note where visibility = 'cleaners') as told_to_cleaners,
          (select count(*)::int from fact_room_night) as facts`,
      ),
    );
    expect(n!.properties).toBe(11);
    for (const [k, v] of Object.entries(n!)) expect(v, k).toBeGreaterThan(0);
    const [twice] = await inOrg((tx) =>
      rawRows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from (
              select r.assigned_unit_id, d.date from booking_room_day d join booking_room r on r.id = d.booking_room_id
              where d.status = 'confirmed' and r.assigned_unit_id is not null group by 1, 2 having count(*) > 1) x`,
      ),
    );
    expect(twice!.n).toBe(0);
    // what is left is what nobody booked, less what the whole house and its rooms take from each other
    const [open] = await inOrg((tx) =>
      rawRows<{ wrong: number; twice: number; taken: number }>(
        tx,
        sql`select count(*) filter (where a.available + a.taken <> rt.count_of_rooms - (select count(*) from booking_room_day d
                where d.room_type_id = a.room_type_id and d.date = a.date and d.status = 'confirmed'))::int as wrong,
              count(*) filter (where a.overbooked > 0)::int as twice, count(distinct a.room_type_id) filter (where a.taken > 0)::int as taken
            from availability_day a join room_type rt on rt.id = a.room_type_id`,
      ),
    );
    expect(open).toEqual({ wrong: 0, twice: 0, taken: 4 });
  });

  it("prices Lisbon by rule, waits for a yes elsewhere, and says why", async () => {
    const rows = await inOrg((tx) =>
      rawRows<{ mode: string; listings: number; waiting: number; ruled: number }>(
        tx,
        sql`select coalesce(y.mode, 'off') as mode, count(*)::int as listings,
              coalesce(sum((y.summary->>'nights')::int), 0)::int as waiting, sum(d.ruled)::int as ruled
            from property p left join yield_settings y on y.property_id = p.id
            cross join lateral (select count(*) as ruled from rate_day r
              where r.property_id = p.id and jsonb_array_length(r.rules->'steps') > 0) d
            group by 1 order by 1`,
      ),
    );
    const by = Object.fromEntries(rows.map((r) => [r.mode, r]));
    expect(by.auto).toMatchObject({ listings: 5, waiting: 0 });
    expect(by.auto!.ruled).toBeGreaterThan(100);
    expect(by.suggest).toMatchObject({ listings: 4, ruled: 0 });
    expect(by.suggest!.waiting).toBeGreaterThan(100);
    expect(by.off!.listings).toBe(2);
  });

  it("has something to find on the opportunities page, and every night of it is free", async () => {
    const { opportunities, listings } = await inOrg((tx) =>
      findOpportunities(tx, made.orgId, clock),
    );
    const of = (kind: string) => opportunities.filter((o) => o.kind === kind);
    for (const kind of [
      "gap",
      "closed",
      "extend",
      "rules",
      "channel_off",
      "channel_missing",
      "unpaid",
    ])
      expect(of(kind).length, kind).toBeGreaterThan(0);
    const title = (o: { propertyId: string }) => listings.get(o.propertyId)!.title;
    expect(of("closed").map((o) => [title(o), o.nights.length])).toEqual([["Tavira Old Town", 4]]);
    expect([...new Set(of("gap").map(title))]).toEqual(["Tavira Old Town"]);
    // most of the houses earn on Booking.com and on Vrbo: one was forgotten there, the small ones here
    const missing = (channel: string) =>
      of("channel_missing")
        .filter((o) => o.facts.kind === "channel_missing" && o.facts.channel === channel)
        .map(title);
    expect(missing("booking_com")).toEqual(["Foz Beach House"]);
    expect(missing("vrbo")).toHaveLength(4);
    expect(of("channel_missing")).toHaveLength(5);
    // a gap or a closed night that somebody already sleeps in would be nonsense
    const [taken] = await inOrg((tx) =>
      rawRows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from booking_room_day d join booking_room r on r.id = d.booking_room_id
          join jsonb_to_recordset(${JSON.stringify(
            [...of("gap"), ...of("closed")].flatMap((o) =>
              o.nights.map((date) => ({ id: o.roomTypeId, date })),
            ),
          )}::jsonb) as f(id uuid, date date) on f.id = d.room_type_id and f.date = d.date
          where d.status = 'confirmed'`,
      ),
    );
    expect(taken!.n).toBe(0);
  });

  it("whoever came on an earlier day is checked in, and out again when they left", async () => {
    const today = clock.today("Europe/Lisbon").toString();
    const rows = await inOrg((tx) =>
      rawRows<{ state: string; from: number; to: number; ordered: boolean; n: number }>(
        tx,
        sql`select coalesce(ss.state, 'expected') as state,
              min(b.arrival_date - ${today}::date)::int as from,
              max(b.departure_date - ${today}::date)::int as to,
              bool_and(coalesce(ss.checked_in_at < coalesce(ss.checked_out_at, ${clock.now().toString()}::timestamptz), true)) as ordered,
              count(*)::int as n
            from booking b join booking_room br on br.booking_id = b.id
            left join stay_state ss on ss.booking_room_id = br.id
            where b.status <> 'cancelled' group by 1`,
      ),
    );
    const of = (state: string) => rows.find((r) => r.state === state)!;
    expect(rows).toHaveLength(4);
    expect(rows.every((r) => r.ordered)).toBe(true);
    // one was to come yesterday, or the day before, and never did
    expect(of("no_show")).toMatchObject({ n: 1 });
    expect(of("no_show").from).toBeGreaterThanOrEqual(-2);
    expect(of("no_show").to).toBeGreaterThan(0);
    expect(of("expected").from).toBeGreaterThanOrEqual(0);
    expect(of("checked_in").to).toBeGreaterThanOrEqual(0);
    expect(of("checked_out").to).toBeLessThan(0);
  });

  it("guests pay by their plan, and only the ones with a story owe or are owed anything", async () => {
    const now = clock.now().toString();
    const read = () =>
      inOrg(async (tx) => {
        const money = moneyRepo(tx, made.orgId);
        const owing = await money.owing(now);
        const history = await money.history(owing);
        return {
          back: await money.owedBack(now),
          plans: await new DrizzlePaymentPlanRepository(tx, made.orgId).list(),
          owing: owing.map((o) => {
            const m = stayMoney(o, o.today);
            const h = history.get(o.bookingId)!;
            return {
              id: o.bookingId,
              ota: o.otaName,
              missed: o.nobodyCame,
              inDays: Math.round((Date.parse(o.arrival) - Date.parse(o.today)) / 86_400_000),
              nowMinor: m.owed.nowMinor,
              late: m.instalmentsMinor,
              asks: h.asks,
              refusals: h.refusals,
              failure: h.lastFailure,
              next: nextSteps(m, h, { charge: h.refusals > 0, write: true }),
            };
          }),
        };
      });
    const before = await read();
    expect(before.plans.map((p) => [p.name, p.channels])).toEqual([
      ["Booked with us", ["direct"]],
      ["Booking.com, a week before", ["booking_com"]],
    ]);

    const by = (ok: (o: (typeof before.owing)[number]) => boolean) => before.owing.filter(ok);
    const [refused, ...noOther] = by((o) => o.refusals > 0);
    expect(noOther).toEqual([]);
    expect(refused).toMatchObject({ ota: "direct", failure: "insufficient_funds" });
    expect(refused!.inDays).toBeGreaterThan(7);
    expect(refused!.asks).toBeGreaterThan(0);
    const [waiting] = by((o) => o.ota === "Booking.com" && o.inDays > 0 && o.asks === 2);
    expect(waiting!.next?.askOn).not.toBeNull();
    // asked three times and in the house by now: nothing more happens by itself
    const [unpaid] = by((o) => o.asks === 3 && !o.missed && o !== refused);
    expect(unpaid).toMatchObject({ next: { askOn: null, chargeOn: null } });
    expect(unpaid!.inDays).toBeLessThan(0);
    const [tax] = by((o) => o.late === 0 && !o.missed);
    expect(tax!.inDays).toBeLessThan(0);
    expect(tax!.nowMinor).toBeLessThan(5_000);
    // who never came owes the fee, and only a person asks for that
    const [missed, ...others] = by((o) => o.missed);
    expect(others).toEqual([]);
    expect(missed).toMatchObject({ ota: "Booking.com", next: null });
    expect(missed!.nowMinor).toBeGreaterThan(5_000);
    // everybody else was asked this morning, for a stay in a week, and has the day to answer
    const known = [refused, waiting, unpaid, tax, missed].map((o) => o!.id);
    for (const o of by((x) => !known.includes(x.id)))
      expect(o).toMatchObject({ ota: "Booking.com", inDays: 7, asks: 1 });

    // cancelled in time, paid by bank transfer: a person sends it back
    expect(before.back).toHaveLength(1);
    expect(before.back[0]).toMatchObject({ status: "cancelled", otaName: "direct" });

    const [n] = await inOrg((tx) =>
      rawRows<Record<string, number>>(
        tx,
        sql`select
          (select count(*)::int from deposit where state = 'asked') as asked,
          (select count(*)::int from deposit where state = 'held') as held,
          (select count(*)::int from deposit where state = 'returned') as returned,
          (select count(*)::int from deposit where state = 'part_kept') as "partKept",
          (select count(*)::int from payment where state = 'refunded') as refunds,
          (select count(*)::int from payment_instrument where customer_ref is not null) as cards,
          (select count(*)::int from payment where received_at > ${now}::timestamptz) as "inTheFuture"`,
      ),
    );
    expect(n).toMatchObject({ partKept: 1, refunds: 1, inTheFuture: 0 });
    for (const k of ["asked", "held", "returned", "cards"]) expect(n![k], k).toBeGreaterThan(0);

    // the hourly round goes on from there: the bank says no again, and nobody is written to twice
    const round = { db: handle.db, clock, log, crypto, payments: w.payments, appUrl: w.appUrl };
    const first = await collectPayments(round);
    expect(first.charged).toBe(0);
    const again = await collectPayments(round);
    expect(again).toMatchObject({ charged: 0, refused: 0, asked: 0, noticed: 0 });
    expect((await read()).owing.map((o) => o.nowMinor)).toEqual(
      before.owing.map((o) => o.nowMinor),
    );
    expect(touched).toEqual([]);
  });

  it("guests come back, whichever way they book, and one is not welcome", async () => {
    const today = clock.today("Europe/Lisbon").toString();
    await inOrg(async (tx) => {
      const guests = new DrizzleGuestRepository(tx, made.orgId, crypto);
      const query = { today, pill: "returning", order: "stays", limit: 200 } as const;
      const { rows, counts } = await guests.list(query);
      // people, not bookings: about as many of each as a small portfolio has
      expect(counts.all).toBeGreaterThan(100);
      expect(counts.returning).toBeGreaterThan(10);
      expect(counts.returning).toBeLessThan(counts.all / 4);
      expect(counts.directAfterChannel).toBeGreaterThan(0);
      expect(rows.some((r) => r.figures.channels.length > 1)).toBe(true);
      expect(counts.news).toBeGreaterThan(5);
      expect(counts.noted).toBeGreaterThan(0);
      // nobody is in two places at once
      const [twice] = await rawRows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from booking a join guest ga on ga.id = a.guest_id join guest gb on coalesce(gb.same_as, gb.id) = coalesce(ga.same_as, ga.id)
            join booking b on b.guest_id = gb.id and b.id > a.id and b.arrival_date < a.departure_date and a.arrival_date < b.departure_date`,
      );
      expect(twice!.n).toBe(0);
      const doubts = await guests.pile();
      expect(doubts.length).toBeGreaterThan(0);
      expect(doubts.length).toBeLessThan(6);
      expect(new Set(doubts.map((d) => d.by))).toEqual(new Set(["name"]));

      expect(counts.barred).toBe(1);
      const [barred] = await guests.barred();
      const alerts = await new DrizzleAnalyticsRepository(tx, made.orgId).alerts("open");
      const mine = alerts.filter((a) => a.type === "barred_guest_booked");
      expect(mine.map((a) => [a.severity, a.facts.by])).toEqual([["critical", "guest"]]);
      const [row] = await guests.of([barred!.person], today);
      expect(row).toMatchObject({ barred: true, bookingId: mine[0]!.key });
      expect(row!.figures).toMatchObject({ stays: 2, toCome: 1 });
    });
  });

  it("every address in it is reserved, so no mail can leave", async () => {
    const rows = await inOrg((tx) =>
      rawRows<{ e: string }>(
        tx,
        sql`select email_enc as e from guest where email_enc is not null
            union all select email from owner where email is not null`,
      ),
    );
    expect(rows.length).toBeGreaterThan(10);
    for (const r of rows) expect(r.e).toMatch(/\.example$/);
  });

  it("a price change is confirmed without a push", async () => {
    const [cell] = await inOrg((tx) =>
      rawRows<{ property_id: string; rate_plan_id: string; date: string }>(
        tx,
        sql`update rate_day set values = values || '{"rate": 12345}', sync_state = 'pending', version = version + 1
            where (rate_plan_id, date) in (select rate_plan_id, date from rate_day order by date desc limit 1)
            returning property_id, rate_plan_id, date::text as date`,
      ),
    );
    await inOrg((tx) => queueAriPush(tx, made.orgId, cell!.property_id, Date.now(), "test"));
    await handleQueueJob(
      w,
      buildWorkerDeps(w),
      QUEUES.ariPush,
      "ari.changed",
      { orgId: made.orgId, propertyId: cell!.property_id },
      ctl,
      async () => {},
    );
    const [after] = await inOrg((tx) =>
      rawRows<{ sync_state: string; rate: number }>(
        tx,
        sql`select sync_state, (synced_values->>'rate')::int as rate from rate_day
            where rate_plan_id = ${cell!.rate_plan_id} and date = ${cell!.date}`,
      ),
    );
    expect(after).toEqual({ sync_state: "synced", rate: 12345 });
    expect(touched).toEqual([]);
  });

  it("a reply to a guest is delivered nowhere and shown as sent", async () => {
    const threadId = await inOrg(async (tx) => {
      const [t] = await rawRows<{ id: string }>(
        tx,
        sql`select id from message_thread where provider = 'airbnb' limit 1`,
      );
      await new DrizzleMessagingRepository(tx, made.orgId, crypto).queueGuestMessage(t!.id, {
        body: "See you at three!",
        authorType: "staff",
        authorId: USER,
        sentAt: clock.now().toString(),
      });
      return t!.id;
    });
    await handleQueueJob(
      w,
      buildWorkerDeps(w),
      QUEUES.messagesSync,
      "message.deliver",
      { type: "message.deliver", orgId: made.orgId, payload: {} },
      ctl,
      async () => {},
    );
    const [m] = await inOrg((tx) =>
      rawRows<{ delivery_state: string }>(
        tx,
        sql`select delivery_state from message where thread_id = ${threadId} order by sent_at desc limit 1`,
      ),
    );
    expect(m!.delivery_state).toBe("sent");
    expect(touched).toEqual([]);
  });

  it("is never polled, provisioned or verified against a channel", async () => {
    const d = buildWorkerDeps(w);
    expect((await livePropertyIds(handle.db)).filter((p) => p.orgId === made.orgId)).toEqual([]);
    const [p] = await inOrg((tx) =>
      rawRows<{ id: string }>(tx, sql`select id from property order by title limit 1`),
    );
    for (const [queue, name] of [
      [QUEUES.system, "provisioning.run"],
      [QUEUES.reconcileAri, "reconcile"],
    ] as const)
      await handleQueueJob(
        w,
        d,
        queue,
        name,
        { orgId: made.orgId, propertyId: p!.id, timezone: "UTC" },
        ctl,
        async () => {},
      );
    expect(touched).toEqual([]);
  });

  it("refuses a channel with a sentence, and charges nobody", async () => {
    const provider = await connectivityFor(handle.db, made.orgId, real);
    await expect(
      provider.createChannel(
        { adapterCode: "AirBNB", propertyId: "p", settings: {}, mappings: [] },
        {
          dedupeKey: "k",
          requestId: "r",
        },
      ),
    ).rejects.toThrow(SAMPLE_REFUSAL);
    const cards = new FakePaymentProvider();
    const card = await (
      await paymentsFor(handle.db, made.orgId, cards)
    ).createIntent({
      amountMinor: 10_000,
      currency: "EUR",
      paymentMethodToken: "tok",
      capture: "automatic",
      description: "Stay",
      idempotencyKey: "i",
      metadata: {},
    });
    expect(card.status).toBe("succeeded");
    expect(cards.intents.size).toBe(0);
    const banks = new FakePayoutProvider();
    const paid = await (
      await payoutsFor(handle.db, made.orgId, banks)
    ).createTransfer({
      payoutId: "p",
      ownerId: "o",
      destinationRef: "PT50",
      amountMinor: 1,
      currency: "EUR",
      description: "",
      idempotencyKey: "i",
    });
    expect(paid.state).toBe("paid");
    expect(banks.transfers.size).toBe(0);
    expect(touched).toEqual([]);
  });

  it("Booking.com has two things to hear about, and ends both reservations as it would", async () => {
    const reminders = () =>
      inOrg((tx) =>
        rawRows<{ type: string; state: string }>(
          tx,
          sql`select type, state from alert
              where type in ('no_show_not_told', 'channel_not_told', 'card_not_replaced') order by type`,
        ),
      );
    expect(await reminders()).toEqual([
      { type: "card_not_replaced", state: "open" },
      { type: "no_show_not_told", state: "open" },
    ]);
    const [stays] = await inOrg((tx) =>
      rawRows<{ missed: string; refused: string }>(
        tx,
        sql`select (select booking_id from stay_state where state = 'no_show') as missed,
              (select booking_id from channel_report where kind = 'invalid_card') as refused`,
      ),
    );
    const { missed, refused } = stays!;
    const provider = await connectivityFor(handle.db, made.orgId, real);
    const tell = async (bookingId: string, report: BookingReport) => {
      const asked = await inOrg((tx) =>
        askChannel({ clock }, tx, made.orgId, { bookingId, report, by: USER }),
      );
      return asked.ok
        ? tellChannel({ clock, crypto, log, provider }, made.orgId, asked.id, inOrg)
        : asked.why;
    };
    const told = { state: "told", answer: null };
    expect(await tell(missed, { kind: "no_show", waivedFees: false })).toEqual(told);
    expect(await tell(refused, { kind: "cancel_invalid_card" })).toEqual(told);

    const after = await inOrg((tx) =>
      rawRows<{ id: string; status: string; state: string | null; sold: number }>(
        tx,
        sql`select b.id, b.status, s.state, (select count(*)::int from booking_room_day d
                where d.booking_room_id = r.id and d.status = 'confirmed') as sold
            from booking b join booking_room r on r.booking_id = b.id
            left join stay_state s on s.booking_room_id = r.id
            where b.id in (${missed}, ${refused}) order by s.state nulls last`,
      ),
    );
    expect(after).toEqual([
      { id: missed, status: "cancelled", state: "no_show", sold: 0 },
      { id: refused, status: "cancelled", state: null, sold: 0 },
    ]);
    expect((await reminders()).every((a) => a.state === "resolved")).toBe(true);
    expect(touched).toEqual([]);
  });

  it("keeps its history from everybody but the purge", async () => {
    const line = await inOrg(async (tx) => {
      const [l] = await rawRows<{ id: string; folio_id: string }>(
        tx,
        sql`select l.id, l.folio_id from folio_line l limit 1`,
      );
      const invoice = Id.next();
      await tx.execute(
        sql`insert into invoice (id, org_id, property_id, folio_id, number, currency, total_minor)
            select ${invoice}, f.org_id, f.property_id, f.id, 'S-1', f.currency, 100 from folio f where f.id = ${l!.folio_id}`,
      );
      await tx.execute(sql`update folio_line set invoice_id = ${invoice} where id = ${l!.id}`);
      return l!.id;
    });
    // a tenant's own transaction cannot call itself a purge
    for (const [statement, reason] of [
      [sql`delete from booking_revision`, /append-only|permission denied/],
      [sql`delete from folio_line where id = ${line}`, /credit note/],
      [
        sql`delete from owner_statement_line where statement_id in (select id from owner_statement where state in ('sent', 'paid'))`,
        /immutable/,
      ],
    ] as const)
      await expect(
        inOrg(async (tx) => {
          await tx.execute(sql`select set_config('app.purge_org', ${made.orgId}, true)`);
          await tx.execute(statement);
        }),
      ).rejects.toMatchObject({ cause: { message: expect.stringMatching(reason) as string } });
  });

  it("comes after the person's own workspace, and deletes itself", async () => {
    const own = Id.next();
    await withoutTenant(handle.db, async (tx) => {
      const identity = new DrizzleIdentityRepository(tx);
      await identity.createOrganization({
        id: own,
        name: "Mine",
        slug: "mine",
        country: "PT",
        defaultCurrency: "EUR",
        locale: "en",
        state: "active",
      });
    });
    await asSystem(handle.db, own, (tx) =>
      new DrizzleIdentityRepository(tx).createGrant({
        id: Id.next(),
        orgId: own,
        subjectType: "user",
        subjectId: USER,
        roleKey: "org_owner",
        customRoleId: null,
        scopeType: "organization",
        scopeId: own,
        overrides: null,
        expiresAt: null,
        createdBy: USER,
      }),
    );
    const list = () =>
      withoutTenant(handle.db, (tx) => new DrizzleIdentityRepository(tx).listMemberships(USER));
    expect((await list()).map((o) => [o.name, o.sample])).toEqual([
      ["Mine", false],
      ["Sample portfolio", true],
    ]);
    const deps = buildWorkerDeps(w).platform;
    await purgeOffboardedTenants(deps);
    expect((await list()).length).toBe(2);
    clock.advance({ hours: 24 * (SAMPLE_KEPT_DAYS + 1) });
    // the row's own clock is the database's: age it instead of waiting
    await withoutTenant(handle.db, (tx) =>
      tx.execute(sql`update organization set created_at = '2026-10-15' where id = ${made.orgId}`),
    );
    await purgeOffboardedTenants(deps);
    expect((await list()).map((o) => o.name)).toEqual(["Mine"]);
  });
});
