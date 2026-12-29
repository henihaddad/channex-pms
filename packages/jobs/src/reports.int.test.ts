import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  columnKind,
  createProperty,
  daysBetween,
  FakeClock,
  Id,
  ingestProperty,
  LocalDate,
  ACCOUNT_LANGUAGES,
  REPORT_KEYS,
  reportWords,
  splitCsvLine,
  TransientError,
  writeMail,
  type Cadence,
  type Cell,
  type ColumnKey,
  type Crypto,
  type Mailer,
  type PaymentState,
  type ReportKey,
  type ReportRow,
  type ReportTable,
} from "@pms/core";
import { FakeProvider, type BookingSpec } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  BookingRepositoryPerCall,
  DrizzleAnalyticsRepository,
  DrizzleIdentityRepository,
  DrizzlePropertyRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
  type Tx,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import { dashboardKpis, rollup } from "./analytics.js";
import { REPORT_FORMATS, reportFile, reportFileName } from "./report-files.js";
import { runReport } from "./reports.js";
import { sendScheduledReports } from "./scheduled-reports.js";

/**
 * The report catalogue (spec 11 §11.3) over one portfolio in two currencies: every report has
 * something to say, its totals are the sums of its rows, one night is the same night in all of them,
 * and a name is only shown to somebody who may read it. Then the reports that go out by mail.
 */
let handle: DbHandle;
const ORG = Id.next();
const log = createLogger({ level: "silent", service: "test" });
const clock = new FakeClock("2026-12-10T09:00:00Z");
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const fake = new FakeProvider({ seed: 5, rules: [] });
fake.nowSource = () => clock.now().toString();

type SentMail = Parameters<Mailer["send"]>[0];
const mails: SentMail[] = [];
/** What the mail service answers for an address that gets nothing. */
const refusing = new Map<string, Error>();
const deps = {
  clock,
  crypto,
  log,
  appUrl: "https://pms.example",
  hosted: true,
  mailer: {
    send: async (m: SentMail) => {
      const trouble = refusing.get(m.to);
      if (trouble) throw trouble;
      mails.push(m);
    },
  },
};
/** A mail as the person who gets it sees it. */
const read = (m: SentMail) => {
  const letter = writeMail(m, { appUrl: deps.appUrl, product: "OTAbridge" });
  const [file] = letter.files ?? [];
  return {
    ...letter,
    file: file && { ...file, text: Buffer.from(file.content, "base64").toString() },
  };
};
const run = <T>(fn: (tx: Tx) => Promise<T>) => asSystem(handle.db, ORG, fn);
const days = (first: string, prices: number[]): Record<string, number> =>
  Object.fromEntries(
    prices.map((p, i) => [LocalDate.parse(first).plusDays(i).toString(), p] as const),
  );

interface Place {
  id: string;
  currency: string;
  roomTypeId: string;
  ratePlanId: string;
}
async function listing(
  title: string,
  currency: string,
  timezone: string,
  rooms = 1,
): Promise<Place> {
  const made = await withTenant(
    handle.db,
    { orgId: ORG, actor: { type: "system", id: "t" } },
    (tx) =>
      createProperty(
        {
          repo: new DrizzlePropertyRepository(tx, ORG),
          clock,
          orgId: ORG,
          horizonDays: 60,
          webhookCredentials: async () => ({ token: `tok-${title}`, secretSealed: "s:x" }),
        },
        {
          title,
          currency,
          timezone,
          kind: rooms > 1 ? "multi_unit" : "single_unit",
          ...(rooms > 1
            ? {
                roomTypes: [{ title: "Double", countOfRooms: rooms, occAdults: 2, occChildren: 1 }],
                ratePlans: [{ title: "Standard", baseRateMinor: 10_000 }],
              }
            : {}),
        },
      ),
  );
  if (!made.ok) throw made.error;
  return {
    id: made.value.property.id,
    currency,
    roomTypeId: made.value.roomTypes[0]!.id,
    ratePlanId: made.value.ratePlans[0]!.id,
  };
}

async function take(propertyId: string): Promise<void> {
  const repo = new BookingRepositoryPerCall(handle.db, ORG, crypto);
  await ingestProperty({ provider: fake, repo, clock, orgId: ORG, log }, propertyId, {
    dedupeKey: `r:${propertyId}:${clock.now().toString()}`,
    requestId: "r",
  });
}

/** A reservation made at `at`, through the feed as every one comes; its id here. */
async function book(
  at: string,
  place: Place,
  arrival: string,
  prices: number[],
  more: Partial<BookingSpec> = {},
): Promise<{ id: string; ref: string }> {
  clock.set(at);
  const { bookingId } = fake.emitBooking({
    propertyId: place.id,
    roomTypeId: place.roomTypeId,
    ratePlanId: place.ratePlanId,
    currency: place.currency,
    arrivalDate: arrival,
    departureDate: LocalDate.parse(arrival).plusDays(prices.length).toString(),
    days: days(arrival, prices),
    ...more,
  });
  await take(place.id);
  const [row] = await run((tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`select id from booking where channex_booking_id = ${bookingId}`,
    ),
  );
  return { id: row!.id, ref: bookingId };
}

const report = (
  key: ReportKey,
  first: string,
  last: string,
  about: { propertyId?: string; names?: boolean } = {},
) =>
  run((tx) =>
    runReport(tx, ORG, crypto, {
      key,
      period: daysBetween(first, last),
      propertyId: about.propertyId ?? null,
      today: LocalDate.parse("2026-12-10"),
      names: about.names ?? true,
    }),
  );
const cellOf = (table: ReportTable, row: ReportRow, column: ColumnKey): Cell =>
  row.cells[table.columns.indexOf(column)] ?? null;
const column = (table: ReportTable, name: ColumnKey) =>
  table.rows.map((r) => cellOf(table, r, name));
const sum = (cells: readonly Cell[]) => cells.reduce<number>((a, c) => a + Number(c ?? 0), 0);
/** A column added up, per currency. */
const inTotal = (table: ReportTable, name: ColumnKey): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const r of table.rows)
    out[r.currency ?? "-"] = (out[r.currency ?? "-"] ?? 0) + Number(cellOf(table, r, name) ?? 0);
  return out;
};

let guesthouse: Place;
let beach: Place;
let dar: Place;
const ANA = { name: "Ana", surname: "Silva" };
const GUESTS = [
  ANA,
  { name: "Matteo", surname: "Ricci" },
  { name: "Leïla", surname: "Ben Salah" },
  { name: "Joan", surname: "Miller" },
];
/** The rows of a file of separated values, the names of the columns first. */
const rowsOf = (csv: string): string[][] =>
  csv
    .replace(/^\uFEFF/, "")
    .trim()
    .split(/\r?\n/)
    .map((line) => splitCsvLine(line));
/** A price above what fits in 32 bits, in dinars of three decimals. */
const PALACE = 2_500_000_000;

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, (tx) =>
    tx.insert(schema.organization).values({
      id: ORG,
      name: "Casas & Co",
      slug: "o-reports",
      country: "PT",
      defaultCurrency: "EUR",
      state: "active",
    }),
  );
  clock.set("2026-10-01T09:00:00Z");
  guesthouse = await listing("Casa do Largo", "EUR", "Europe/Lisbon", 3);
  beach = await listing("Foz House", "EUR", "Europe/Lisbon");
  dar = await listing("Dar Sidi", "TND", "Africa/Tunis");
  // the real clock wrote when they joined; here that was in October
  await run((tx) =>
    tx.update(schema.property).set({ state: "live", createdAt: clock.now().toString() }),
  );

  const ana = await book(
    "2026-11-01T09:00:00Z",
    guesthouse,
    "2026-11-10",
    [10_000, 10_000, 12_000],
    {
      customer: ANA,
      otaName: "Booking.com",
      taxes: [{ name: "City tax", amount: 1200, isInclusive: false, type: "city_tax" }],
    },
  );
  const palace = await book("2026-11-05T09:00:00Z", dar, "2026-11-29", [PALACE, PALACE, PALACE], {
    customer: GUESTS[2]!,
    otaName: "Airbnb",
    taxes: [
      {
        name: "Withheld",
        amount: 9000,
        isInclusive: false,
        withheldByOta: true,
        type: "City Tax",
      },
    ],
  });
  const vrbo = await book("2026-11-06T09:00:00Z", beach, "2026-11-20", [30_000, 30_000], {
    customer: GUESTS[1]!,
    otaName: "Vrbo",
  });
  const direct = await book("2026-12-01T09:00:00Z", beach, "2026-12-05", [20_000], {
    customer: ANA,
    otaName: "Offline",
  });
  const pounds = await book("2026-12-01T10:00:00Z", beach, "2026-12-08", [15_000], {
    customer: GUESTS[3]!,
    currency: "GBP",
    otaName: "Expedia",
  });
  const absent = await book("2026-11-20T09:00:00Z", guesthouse, "2026-12-01", [10_000], {
    otaName: "Agoda",
  });
  const gone = await book("2026-11-21T09:00:00Z", guesthouse, "2026-12-15", [10_000, 10_000], {
    otaName: "Booking.com",
  });
  clock.set("2026-12-02T09:00:00Z");
  fake.cancelBooking(gone.ref);
  await take(guesthouse.id);
  fake.plan.rules.push({ op: "booking.emit", times: 1, fault: "unmapped_booking" });
  await book("2026-12-03T09:00:00Z", guesthouse, "2026-12-20", [10_000], {
    otaName: "Booking.com",
  });
  const coming = await book("2026-12-04T09:00:00Z", guesthouse, "2026-12-31", [16_000, 16_000], {
    customer: GUESTS[1]!,
    otaName: "Booking.com",
    // whoever may not read names does not read them in a wish either
    told: { wishes: ["High chair for little Ricci", "late arrival"] },
  });
  clock.set("2026-12-10T09:00:00Z");

  await run(async (tx) => {
    const rooms = new Map(
      (
        await rawRows<{ id: string; booking_id: string }>(
          tx,
          sql`select id, booking_id from booking_room`,
        )
      ).map((r) => [r.booking_id, r.id]),
    );
    await tx.insert(schema.stayState).values({
      orgId: ORG,
      bookingRoomId: rooms.get(absent.id)!,
      bookingId: absent.id,
      state: "no_show",
    });
    await tx.execute(
      sql`update booking_room set occupancy = '{"adults": 2, "children": 1, "infants": 1}'::jsonb where booking_id = ${ana.id}`,
    );
    // the channel says what it takes from one of them only
    await tx.execute(sql`update booking set ota_commission_minor = 4800 where id = ${ana.id}`);
    // Ana came back, and the guest from Italy too
    await tx.execute(
      sql`update booking set guest_id = (select guest_id from booking where id = ${ana.id}) where id = ${direct.id}`,
    );
    await tx.execute(
      sql`update booking set guest_id = (select guest_id from booking where id = ${vrbo.id}) where id = ${coming.id}`,
    );
    await tx.execute(
      sql`update guest set country = 'PT' where id = (select guest_id from booking where id = ${ana.id})`,
    );
    await tx.insert(schema.preCheckin).values({
      orgId: ORG,
      bookingId: coming.id,
      arrivalTime: "18:30",
      completedAt: "2026-12-05T10:00:00Z",
    });

    // the money of two stays, in two currencies
    const [bill, dinars] = [Id.next(), Id.next()];
    await tx.insert(schema.folio).values([
      { id: bill, orgId: ORG, propertyId: guesthouse.id, bookingId: ana.id, currency: "EUR" },
      { id: dinars, orgId: ORG, propertyId: dar.id, bookingId: palace.id, currency: "TND" },
    ]);
    const invoices = [Id.next(), Id.next(), Id.next()] as const;
    await tx.insert(schema.invoice).values([
      {
        id: invoices[0],
        orgId: ORG,
        propertyId: guesthouse.id,
        folioId: bill,
        number: "CL-2026-1",
        currency: "EUR",
        totalMinor: 35_700,
        issuedAt: "2026-11-13T10:00:00Z",
      },
      {
        id: invoices[1],
        orgId: ORG,
        propertyId: guesthouse.id,
        folioId: bill,
        number: "CL-2026-2",
        kind: "credit_note",
        currency: "EUR",
        totalMinor: -2500,
        issuedAt: "2026-11-14T10:00:00Z",
        creditsInvoiceId: invoices[0],
      },
      {
        id: invoices[2],
        orgId: ORG,
        propertyId: dar.id,
        folioId: dinars,
        number: "DS-2026-1",
        currency: "TND",
        totalMinor: 3 * PALACE,
        issuedAt: "2026-12-02T10:00:00Z",
      },
    ]);
    const line = (
      folioId: string,
      kind: string,
      date: string,
      amountMinor: number,
      invoiceId: string | null = null,
    ) => ({
      id: Id.next(),
      orgId: ORG,
      folioId,
      kind,
      description: kind,
      date,
      amountMinor,
      invoiceId,
    });
    await tx
      .insert(schema.folioLine)
      .values([
        line(bill, "extra", "2026-11-11", 2500, invoices[0]),
        line(bill, "tourist_tax", "2026-11-10", 1200, invoices[0]),
        line(bill, "tax", "2026-11-10", 600, invoices[0]),
        line(dinars, "extra", "2026-11-30", 45_500),
      ]);
    const paid = (
      folioId: string,
      method: string,
      amountMinor: number,
      receivedAt: string,
      state: PaymentState = "captured",
    ) => ({ id: Id.next(), orgId: ORG, folioId, method, amountMinor, receivedAt, state });
    await tx.insert(schema.payment).values([
      paid(bill, "card", 32_000, "2026-11-13T10:00:00Z"),
      paid(bill, "cash", 3700, "2026-11-13T10:05:00Z"),
      paid(bill, "card", -2500, "2026-11-14T10:00:00Z", "refunded"),
      // a card that was refused is nobody's money
      paid(bill, "card", 32_000, "2026-11-12T10:00:00Z", "failed"),
      paid(dinars, "bank_transfer", 3 * PALACE, "2026-11-28T10:00:00Z"),
    ]);
    // a deposit stays the guest's money the whole time
    await tx.insert(schema.deposit).values({
      id: Id.next(),
      orgId: ORG,
      bookingId: ana.id,
      amountMinor: 20_000,
      currency: "EUR",
      opensDaysBefore: 2,
      returnDaysAfter: 1,
      state: "held",
      how: "charge",
      method: "card",
      heldAt: "2026-11-10T10:00:00Z",
    });

    await tx.insert(schema.review).values([
      {
        id: Id.next(),
        orgId: ORG,
        propertyId: guesthouse.id,
        providerReviewId: "rev-1",
        bookingId: ana.id,
        ota: "booking_com",
        rating: 9,
        body: "Lovely",
        insertedAt: "2026-11-15T10:00:00Z",
        receivedAt: "2026-11-14T10:00:00Z",
      },
      {
        id: Id.next(),
        orgId: ORG,
        propertyId: dar.id,
        providerReviewId: "rev-2",
        bookingId: palace.id,
        ota: "airbnb",
        rating: 0,
        body: "",
        insertedAt: "2026-12-03T10:00:00Z",
        hidden: true,
      },
    ]);
    const thread = Id.next();
    await tx.insert(schema.messageThread).values({
      id: thread,
      orgId: ORG,
      propertyId: guesthouse.id,
      providerThreadId: "th-1",
      provider: "booking_com",
      bookingId: ana.id,
      lastMessageAt: "2026-11-09T12:40:00Z",
    });
    const said = (who: "guest" | "staff", sentAt: string) => ({
      id: Id.next(),
      orgId: ORG,
      threadId: thread,
      kind: "guest_message",
      direction: who === "guest" ? "inbound" : "outbound",
      authorType: who,
      bodyEnc: "s:hello",
      deliveryState: who === "guest" ? "received" : "sent",
      sentAt,
    });
    await tx
      .insert(schema.message)
      .values([
        said("guest", "2026-11-09T10:00:00Z"),
        said("staff", "2026-11-09T10:20:00Z"),
        said("guest", "2026-11-09T12:00:00Z"),
        said("staff", "2026-11-09T12:40:00Z"),
      ]);
    const trouble = (type: string, occurredAt: string) => ({
      id: Id.next(),
      orgId: ORG,
      propertyId: dar.id,
      type,
      occurredAt,
    });
    await tx
      .insert(schema.channelEvent)
      .values([
        trouble("sync_error", "2026-11-08T10:00:00Z"),
        trouble("sync_error", "2026-11-08T11:00:00Z"),
        trouble("something_new", "2026-11-08T12:00:00Z"),
        trouble("something_newer", "2026-11-08T13:00:00Z"),
      ]);

    const owner = Id.next();
    await tx.insert(schema.owner).values({ id: owner, orgId: ORG, name: "Rui Costa" });
    const statement = Id.next();
    await tx.insert(schema.ownerStatement).values({
      id: statement,
      orgId: ORG,
      ownerId: owner,
      agreementKey: Id.next(),
      propertyId: beach.id,
      periodFrom: "2026-11-01",
      periodTo: "2026-12-01",
      currency: "EUR",
      totals: { netDue: 48_000 },
      inputHash: "x",
    });
    await tx.insert(schema.ownerStatementLine).values({
      id: Id.next(),
      orgId: ORG,
      statementId: statement,
      seq: 1,
      kind: "booking_revenue",
      date: "2026-11-20",
      description: "x",
      amountMinor: 60_000,
      agreementVersion: 1,
      bookingId: vrbo.id,
    });
    expect(pounds.id).toBeTruthy();

    const cost = (date: string, amountMinor: number, description: string, state = "submitted") => ({
      ...{ id: Id.next(), orgId: ORG, propertyId: beach.id, currency: "EUR" },
      ...{ date, category: "linen", vendor: "Lava & Seca", description, amountMinor, state },
    });
    await tx
      .insert(schema.ownerExpense)
      .values([
        cost("2026-11-21", 4500, "Four sets of sheets"),
        cost("2026-11-22", 9900, "Not ours", "rejected"),
      ]);
    const payout = (createdAt: string, state: string, method: string, paidAt?: string) => ({
      ...{ id: Id.next(), orgId: ORG, statementId: statement, ownerId: owner, currency: "EUR" },
      ...{ amountMinor: 48_000, method, state, createdAt, paidAt, reference: "November" },
    });
    await tx.insert(schema.ownerPayout).values([
      payout("2026-11-25T09:00:00Z", "failed", "stripe_connect"),
      // half past midnight on the 30th in Lisbon: the money left on that day
      payout("2026-11-26T09:00:00Z", "paid", "manual", "2026-11-30T00:30:00Z"),
    ]);
  });
  await rollup({ db: handle.db, ...deps }, ORG, "2026-10-01", "2027-02-28");
});
afterAll(() => handle.close());

/** Columns whose total is the sum of the rows above it. */
const ADDED_UP: ReadonlySet<ColumnKey> = new Set<ColumnKey>([
  ...(["nights_available", "nights_sold", "revenue", "all_revenue", "reservations"] as const),
  ...(["commission", "net_revenue", "extras", "withheld_tax", "nights", "value", "total"] as const),
  ...(["payments", "received", "given_back", "net_received", "stays", "adults"] as const),
  ...(["children", "adult_nights", "child_nights", "city_tax_here", "city_tax_channel"] as const),
  ...(["vat", "city_tax", "statement_revenue", "net_due", "guests", "guest_nights"] as const),
  ...(["times", "reviews", "answers", "nights_booked", "revenue_booked"] as const),
  ...(["days_0", "days_1_3", "days_4_7", "days_8_14", "days_15_30", "days_31_60"] as const),
  ...(["money_in", "money_out"] as const),
]);

describe("the report catalogue", () => {
  it.each(REPORT_KEYS)(
    "%s has something to say, in whole minor units, and adds up per currency",
    async (key) => {
      const table = await report(key, "2026-10-01", "2027-01-31");
      expect(table.rows.length).toBeGreaterThan(0);
      const currencies = new Set(table.rows.map((r) => r.currency).filter((c) => c !== null));
      expect(table.columns[0] === "currency").toBe(currencies.size > 1);
      for (const r of [...table.rows, ...table.totals]) {
        expect(r.cells).toHaveLength(table.columns.length);
        for (const [i, c] of table.columns.entries())
          if (columnKind(c) === "money" && r.cells[i] !== null) {
            expect(r.currency).not.toBeNull();
            expect(Number.isSafeInteger(r.cells[i])).toBe(true);
          }
      }
      // one line of totals for every currency there is, never one for two
      if (table.totals.length > 0)
        expect(new Set(table.totals.map((t) => t.currency))).toEqual(
          new Set(table.rows.map((r) => r.currency)),
        );
      for (const t of table.totals)
        for (const c of table.columns.filter((x) => ADDED_UP.has(x))) {
          const own = table.rows.filter((r) => r.currency === t.currency);
          expect([c, cellOf(table, t, c)]).toEqual([c, sum(own.map((r) => cellOf(table, r, c)))]);
        }
    },
  );

  it("counts the same nights and the same money wherever they are told apart", async () => {
    const [first, last] = ["2026-11-01", "2026-12-31"];
    const own = { EUR: 128_000, TND: 3 * PALACE };
    for (const key of ["by_month", "production_by_day", "kpi_summary"] as const) {
      const table = await report(key, first, last);
      // Ana 3, the palace 3, Vrbo 2, one direct, one in pounds, and New Year's Eve
      expect([key, sum(column(table, "nights_sold"))]).toEqual([key, 11]);
      expect([key, inTotal(table, "revenue")]).toEqual([key, own]);
    }
    // by room and by channel the reservation in pounds has a line of its own
    for (const key of ["room_types", "channel_performance"] as const) {
      const table = await report(key, first, last);
      expect([key, sum(column(table, "nights_sold"))]).toEqual([key, 11]);
      expect([key, inTotal(table, "revenue")]).toEqual([key, { ...own, GBP: 15_000 }]);
    }
    const daily = await report("daily_revenue", first, last);
    expect(inTotal(daily, "revenue")).toEqual(own);
    // what a guest bought is revenue, the taxes on the bill are not
    expect(inTotal(daily, "extras")).toEqual({ EUR: 2500, TND: 45_500 });
  });

  it("holds both ends of the period", async () => {
    const eve = await report("arrivals", "2026-12-31", "2026-12-31");
    expect(eve.rows.map((r) => r.cells)).toEqual([
      [
        "2026-12-31",
        "Matteo Ricci",
        "Casa do Largo",
        "Double",
        2,
        2,
        "2027-01-02",
        "18:30",
        "High chair for little Ricci; late arrival",
        "booking_com",
        expect.stringMatching(/^OTA-/) as unknown as string,
        "expected",
      ],
    ]);
    expect((await report("arrivals", "2026-12-21", "2026-12-30")).rows).toHaveLength(0);
    expect((await report("departures", "2026-11-13", "2026-11-13")).rows).toHaveLength(1);
    // the night before they leave, and not the day they leave
    expect((await report("in_house", "2026-11-12", "2026-11-12")).rows).toHaveLength(1);
    expect((await report("in_house", "2026-11-13", "2026-11-13")).rows).toHaveLength(0);
    // a guest who did not come is on the list, as one who did not come
    const absent = await report("arrivals", "2026-12-01", "2026-12-01");
    expect(column(absent, "state")).toEqual(["no_show"]);
  });

  it("is about one listing when one is asked for", async () => {
    for (const key of REPORT_KEYS) {
      const table = await report(key, "2026-10-01", "2027-01-31", { propertyId: dar.id });
      expect(new Set(table.rows.map((r) => r.currency ?? "TND")).size).toBeLessThanOrEqual(1);
      expect(table.columns).not.toContain("currency");
      if (table.columns.includes("property"))
        expect([key, new Set(column(table, "property")).size]).toEqual([
          key,
          table.rows.length > 0 ? 1 : 0,
        ]);
    }
  });

  it("estimates a commission only where the channel did not say it and somebody knows the rate", async () => {
    const table = await report("commission_reconciliation", "2026-11-01", "2026-12-31");
    const said = table.rows.map((r) =>
      (["channel", "total", "commission", "commission_basis"] as const).map((c) =>
        cellOf(table, r, c),
      ),
    );
    expect(said).toEqual([
      ["booking_com", 32_000, 4800, "reported"],
      // Vrbo keeps 12 % of what is booked since 29 October 2026
      ["vrbo", 60_000, 7200, "estimated"],
      ["airbnb", 3 * PALACE, 1_162_500_000, "estimated"],
      ["agoda", 10_000, null, "not_known"],
      ["expedia", 15_000, 2700, "estimated"],
      ["booking_com", 32_000, 4800, "estimated"],
    ]);
    // what nobody knows is not part of the share either
    const euros = table.totals.find((t) => t.currency === "EUR")!;
    expect(cellOf(table, euros, "commission_share")).toBe(Math.round((16_800 * 10_000) / 124_000));
  });

  it("counts money that moved, not a deposit that is held or a card that was refused", async () => {
    const table = await report("payments_by_method", "2026-11-01", "2026-11-30");
    expect(table.rows.map((r) => r.cells)).toEqual([
      ["EUR", "card", 2, 32_000, -2500, 29_500],
      ["EUR", "cash", 1, 3700, 0, 3700],
      ["TND", "bank_transfer", 1, 3 * PALACE, 0, 3 * PALACE],
    ]);
  });

  it("writes down everything that moved, for the books: in and out, who, for what and how", async () => {
    const table = await report("transactions", "2026-11-01", "2026-11-30");
    const stays = await report("arrivals", "2026-11-01", "2026-11-30");
    const codeOf = (guest: string) =>
      cellOf(
        stays,
        stays.rows.find((r) => cellOf(stays, r, "guest") === guest)!,
        "reference",
      );
    const [ana, leila] = [codeOf("Ana Silva"), codeOf("Leïla Ben Salah")];
    const casa = ["Ana Silva", "Casa do Largo", ana, null, null];
    expect(table.rows.map((r) => r.cells)).toEqual([
      ["EUR", "2026-11-13", "payment", ...casa, "card", 32_000, null],
      ["EUR", "2026-11-13", "payment", ...casa, "cash", 3700, null],
      ["EUR", "2026-11-14", "refund", ...casa, "card", null, 2500],
      ...[["EUR", "2026-11-21", "expense", "Lava & Seca", "Foz House", null, "linen"]].map((r) => [
        ...r,
        ...["Four sets of sheets", null, null, 4500],
      ]),
      ...[["TND", "2026-11-28", "payment", "Leïla Ben Salah", "Dar Sidi", leila, null, null]].map(
        (r) => [...r, "bank_transfer", 3 * PALACE, null],
      ),
      ...[["EUR", "2026-11-30", "owner_payout", "Rui Costa", "Foz House", null, null]].map((r) => [
        ...r,
        ...["November", "bank_transfer", null, 48_000],
      ]),
    ]);
    // each way of paying adds up to the same as in "Payments by method"
    const by = await report("payments_by_method", "2026-11-01", "2026-11-30");
    expect(inTotal(table, "money_in")).toEqual(inTotal(by, "received"));
    // who may not read guests' names still reads those of suppliers and owners
    const hidden = await report("transactions", "2026-11-01", "2026-11-30", { names: false });
    expect(column(hidden, "who")).toEqual([null, null, null, "Lava & Seca", null, "Rui Costa"]);
  });

  it("says what a town asks for: who slept there, and who collected the tax", async () => {
    const table = await report("city_tax", "2026-11-01", "2026-12-31");
    const line = (property: string) =>
      table.rows.find((r) => cellOf(table, r, "property") === property)!.cells;
    // Ana's family of four for three nights, and the couple that still waits for a room: the tax
    // is the one on the bill, not once more what the channel sent, and an infant is a child here
    expect(line("Casa do Largo")).toEqual([
      ...["EUR", "Casa do Largo", "booking_com"],
      ...[2, 4, 2, 8, 6, 1200, 0],
    ]);
    expect(line("Dar Sidi")).toEqual(["TND", "Dar Sidi", "airbnb", 1, 2, 0, 6, 0, 0, 9000]);
    // somebody who did not come slept nowhere
    expect(column(table, "channel")).not.toContain("agoda");
  });

  it("names what the channels reported, and puts what it has no word for on one line a day", async () => {
    const table = await report("sync_health_history", "2026-11-08", "2026-11-08");
    expect(table.rows.map((r) => r.cells)).toEqual([
      ["2026-11-08", "Dar Sidi", "sync_error", 2],
      ["2026-11-08", "Dar Sidi", "other_event", 2],
    ]);
  });

  it("knows who came back, where they are from, and what they thought", async () => {
    const back = await report("guest_repeat", "2026-11-01", "2026-12-31");
    expect(column(back, "guest").sort()).toEqual(["Ana Silva", "Matteo Ricci"]);
    expect(back.facts).toEqual([
      { key: "guests", value: 5 },
      { key: "returning_guests", value: 2 },
      { key: "returning_share", value: 4000 },
    ]);
    const from = await report("guest_countries", "2026-11-01", "2026-11-30");
    expect(from.rows.map((r) => r.cells.slice(0, 4))).toEqual([
      ["PT", 1, 4, 12],
      [null, 2, 4, 10],
    ]);
    // a review that Airbnb still hides is not a zero
    const scores = await report("review_scores", "2026-10-01", "2026-12-31");
    expect(scores.rows.map((r) => r.cells)).toEqual([
      ["2026-11", "Casa do Largo", "booking_com", 1, 9],
    ]);
    const waits = await report("message_response", "2026-11-01", "2026-11-30");
    expect(waits.rows.map((r) => r.cells)).toEqual([["Casa do Largo", "booking_com", 2, 30]]);
    const lost = await report("unmapped_history", "2026-12-01", "2026-12-31");
    expect(column(lost, "state")).toEqual(["waiting"]);
  });

  it("opens no guest's name for somebody who may not read them", async () => {
    let shown = 0;
    for (const key of REPORT_KEYS) {
      const open = JSON.stringify(await report(key, "2026-10-01", "2027-01-31"));
      const closed = JSON.stringify(
        await report(key, "2026-10-01", "2027-01-31", { names: false }),
      );
      for (const g of GUESTS) {
        if (open.includes(g.surname)) shown += 1;
        expect([key, closed.includes(g.surname)]).toEqual([key, false]);
      }
    }
    expect(shown).toBeGreaterThan(8);
  });

  it("becomes a file in every format and language", async () => {
    const period = daysBetween("2026-10-01", "2027-01-31");
    for (const key of REPORT_KEYS) {
      const table = await report(key, "2026-10-01", "2027-01-31");
      for (const language of ACCOUNT_LANGUAGES)
        for (const format of REPORT_FORMATS) {
          const file = reportFile(table, format, language, {
            period,
            property: null,
            madeOn: "2026-12-10",
          });
          expect(file.name).toBe(`${reportFileName(key, period)}.${format}`);
          expect(file.content.length).toBeGreaterThan(50);
          if (format === "csv") {
            const [names, ...rows] = rowsOf(String(file.content));
            expect([key, rows.length]).toEqual([key, table.rows.length]);
            expect(names).toContain(reportWords(language).columns[table.columns.at(-1)!]);
          }
        }
    }
    const large = await report("daily_revenue", "2026-11-29", "2026-11-29");
    const csv = reportFile(large, "csv", "en", {
      period: daysBetween("2026-11-29", "2026-11-29"),
      property: null,
      madeOn: "2026-12-10",
    });
    expect(csv.name).toBe("daily-revenue-2026-11-29.csv");
    // two and a half million dinars, with the three decimals of a dinar
    expect(String(csv.content)).toContain("2026-11-29,Dar Sidi,2500000.000,0.000,387500.000");
  });
});

describe("reports by mail", () => {
  const somebody = async (roleKey: string): Promise<string> => {
    const id = Id.next();
    await withoutTenant(handle.db, (tx) =>
      tx.insert(schema.user).values({
        id,
        email: `${id.slice(-6)}@example.com`,
        name: roleKey,
        passwordHash: "x",
        locale: "en",
      }),
    );
    await run((tx) =>
      new DrizzleIdentityRepository(tx).createGrant({
        id: Id.next(),
        orgId: ORG,
        subjectType: "user",
        subjectId: id,
        roleKey,
        customRoleId: null,
        scopeType: "organization",
        scopeId: ORG,
        overrides: null,
        expiresAt: null,
        createdBy: null,
      }),
    );
    return id;
  };
  const schedule = async (
    by: string,
    x: {
      report: ReportKey;
      cadence: Cadence;
      to?: string[];
      language?: "en" | "fr" | "ar";
      format?: "csv" | "xlsx" | "pdf";
      propertyId?: string;
      at?: string;
    },
  ): Promise<string> =>
    run((tx) =>
      new DrizzleAnalyticsRepository(tx, ORG).saveSchedule({
        reportKey: x.report,
        name: "",
        filters: x.propertyId ? { propertyId: x.propertyId } : {},
        recipients: x.to ?? ["boss@example.com"],
        cadence: x.cadence,
        format: x.format ?? "csv",
        language: x.language ?? "en",
        createdBy: by,
        createdAt: x.at ?? clock.now().toString(),
      }),
    );
  /** The hour strikes; what went out. */
  const strike = async (at: string): Promise<SentMail[]> => {
    clock.set(at);
    mails.length = 0;
    await sendScheduledReports({ db: handle.db, ...deps }, ORG);
    return [...mails];
  };
  const stop = (id: string) =>
    run((tx) => new DrizzleAnalyticsRepository(tx, ORG).deleteSchedule(id));
  const find = async (id: string) =>
    (await run((tx) => new DrizzleAnalyticsRepository(tx, ORG).schedules())).find(
      (s) => s.id === id,
    )!;

  it("goes out at six where the listings are, once, in the language of whoever asked for it", async () => {
    clock.set("2026-12-30T09:00:00Z");
    const id = await schedule(await somebody("org_owner"), {
      report: "arrivals",
      cadence: "daily",
      language: "fr",
      format: "xlsx",
    });
    // this morning's was before anybody asked
    expect(await strike("2026-12-30T10:00:00Z")).toHaveLength(0);
    expect(await strike("2026-12-31T05:59:00Z")).toHaveLength(0);
    const [mail, ...others] = await strike("2026-12-31T06:00:00Z");
    expect(others).toHaveLength(0);
    expect(mail).toMatchObject({
      to: "boss@example.com",
      template: "scheduled_report",
      locale: "fr",
    });
    const letter = read(mail!);
    expect(letter.fromName).toBe("Casas & Co");
    expect(letter.subject).toContain(reportWords("fr").reports.arrivals.name);
    expect(letter.text).toContain("Matteo Ricci");
    expect(letter.html).toContain('lang="fr"');
    expect(letter.html).toContain("18:30");
    expect(letter.html).toContain(
      "https://pms.example/reports/arrivals?from=2026-12-31&amp;to=2026-12-31",
    );
    // and where to change or stop it
    expect(letter.html).toContain("https://pms.example/reports#mails");
    expect(letter.file?.filename).toBe("arrivals-2026-12-31.xlsx");
    // once a morning, and again the next one, also when nobody arrives
    expect(await strike("2026-12-31T07:00:00Z")).toHaveLength(0);
    const [empty] = await strike("2027-01-01T06:00:00Z");
    expect(read(empty!).text).toContain(reportWords("fr").nothing);
    await stop(id);
  });

  it("covers the week or the month that is over, where the one listing it is about is", async () => {
    const owner = await somebody("org_owner");
    clock.set("2026-11-28T09:00:00Z");
    const week = await schedule(owner, { report: "daily_revenue", cadence: "weekly" });
    const month = await schedule(owner, {
      report: "city_tax",
      cadence: "monthly",
      propertyId: dar.id,
    });
    // Monday 30 November, six in Lisbon
    const [monday] = await strike("2026-11-30T06:00:00Z");
    expect(read(monday!).file?.filename).toBe("daily-revenue-2026-11-23-to-2026-11-29.csv");
    // the 1st begins an hour earlier in Tunis
    const [first] = await strike("2026-12-01T05:00:00Z");
    expect(read(first!).subject).toContain("November 2026 · Dar Sidi");
    expect(read(first!).file?.filename).toBe("city-tax-2026-11.csv");
    expect(await strike("2026-12-01T06:00:00Z")).toHaveLength(0);
    await stop(week);
    await stop(month);
  });

  it("says no more than whoever set it up may see", async () => {
    clock.set("2026-12-30T09:00:00Z");
    // compares prices and occupancy all day, and does not read who the guests are
    const revenue = await somebody("revenue_manager");
    const list = await schedule(revenue, { report: "arrivals", cadence: "daily" });
    const [mail] = await strike("2026-12-31T06:00:00Z");
    const letter = read(mail!);
    expect(letter.text).toContain("Casa do Largo");
    expect(letter.file!.text).toContain("Casa do Largo");
    expect(`${letter.text}${letter.html}${letter.file!.text}`).not.toContain("Ricci");
    await stop(list);

    // somebody whose role reads no money, or who left since, does not go on sending it
    const desk = await somebody("guest_relations");
    const money = await schedule(desk, { report: "payments_by_method", cadence: "daily" });
    const gone = await somebody("org_owner");
    const left = await schedule(gone, { report: "arrivals", cadence: "daily" });
    await run((tx) =>
      tx.execute(sql`update "grant" set revoked_at = now() where subject_id = ${gone}`),
    );
    expect(await strike("2027-01-02T06:00:00Z")).toHaveLength(0);
    expect((await find(money)).enabled).toBe(false);
    expect((await find(left)).enabled).toBe(false);
    // until somebody who may see it answers for it
    const boss = await somebody("org_owner");
    await run((tx) => new DrizzleAnalyticsRepository(tx, ORG).resumeSchedule(left, boss));
    expect(await strike("2027-01-02T07:00:00Z")).toHaveLength(1);
    await stop(money);
    await stop(left);
  });

  it("reaches the others when one address is refused, and tries again when the mail service was away", async () => {
    clock.set("2026-12-30T09:00:00Z");
    const id = await schedule(await somebody("org_owner"), {
      report: "arrivals",
      cadence: "daily",
      to: ["gone@example.com", "boss@example.com"],
    });
    refusing.set("gone@example.com", new Error("550 no such mailbox"));
    expect((await strike("2026-12-31T06:00:00Z")).map((m) => m.to)).toEqual(["boss@example.com"]);
    expect(await strike("2026-12-31T07:00:00Z")).toHaveLength(0);
    for (const to of ["gone@example.com", "boss@example.com"])
      refusing.set(to, new TransientError("mail service away"));
    expect(await strike("2027-01-01T06:00:00Z")).toHaveLength(0);
    refusing.clear();
    expect(await strike("2027-01-01T07:00:00Z")).toHaveLength(2);
    // nobody lives at either address any more: once a morning is enough to find that out
    for (const to of ["gone@example.com", "boss@example.com"])
      refusing.set(to, new Error("550 no such mailbox"));
    expect(await strike("2027-01-02T06:00:00Z")).toHaveLength(0);
    refusing.clear();
    expect(await strike("2027-01-02T07:00:00Z")).toHaveLength(0);
    await stop(id);
  });

  it("sends nothing for an account whose console is closed, and goes on when it opens again", async () => {
    clock.set("2026-12-30T09:00:00Z");
    const id = await schedule(await somebody("org_owner"), {
      report: "arrivals",
      cadence: "daily",
    });
    const become = (state: string) =>
      run((tx) => tx.execute(sql`update organization set state = ${state} where id = ${ORG}`));
    await become("suspended");
    expect(await strike("2026-12-31T06:00:00Z")).toHaveLength(0);
    expect((await find(id)).enabled).toBe(true);
    await become("active");
    expect(await strike("2026-12-31T07:00:00Z")).toHaveLength(1);
    // where nobody sells plans, a trial that ran out closes nothing (spec 12 §12.5)
    await become("expired");
    expect(await strike("2027-01-01T06:00:00Z")).toHaveLength(0);
    deps.hosted = false;
    expect(await strike("2027-01-01T07:00:00Z")).toHaveLength(1);
    deps.hosted = true;
    await become("active");
    await stop(id);
  });
});

describe("budgets", () => {
  it("stand next to the revenue of the same days, and only where every listing has one", async () => {
    const save = (
      place: Place,
      months: Array<{ month: string; roomRevenueMinor: number | null }>,
    ) => run((tx) => new DrizzleAnalyticsRepository(tx, ORG).saveBudgets(place.id, months, ORG));
    const budgets = async (key: ReportKey, first: string, last: string, place?: Place) => {
      const table = await report(key, first, last, place ? { propertyId: place.id } : {});
      const euros = table.rows.filter((r) => r.currency === "EUR");
      return euros.map((r) => cellOf(table, r, "budget"));
    };
    await save(beach, [
      { month: "2026-11", roomRevenueMinor: 90_000 },
      { month: "2026-12", roomRevenueMinor: 62_000 },
    ]);
    // one listing by itself: all of November and ten days of December
    expect(await budgets("by_month", "2026-11-01", "2026-12-10", beach)).toEqual([90_000, 20_000]);
    // the guesthouse has none: its revenue against the budget of the beach house would mislead
    expect(await budgets("by_month", "2026-11-01", "2026-12-31")).toEqual([null, null]);
    expect(await budgets("kpi_summary", "2026-12-01", "2026-12-10")).toEqual([null, 20_000]);
    await save(guesthouse, [{ month: "2026-12", roomRevenueMinor: 100_000 }]);
    expect(await budgets("by_month", "2026-11-01", "2026-12-31")).toEqual([null, 162_000]);
    // typed again, and taken away again
    await save(guesthouse, [{ month: "2026-12", roomRevenueMinor: 110_000 }]);
    expect(await budgets("by_month", "2026-12-01", "2026-12-31")).toEqual([172_000]);
    await save(guesthouse, [{ month: "2026-12", roomRevenueMinor: null }]);
    expect(await budgets("by_month", "2026-12-01", "2026-12-31")).toEqual([null]);
  });
});

describe("since when a listing counts", () => {
  it("from the day it joined, or from its first stay when that was earlier, and only a whole year ago is compared with", async () => {
    // it joined in October and brought its reservations of the last year along
    const mill = await listing("Old Mill", "EUR", "Europe/Lisbon");
    await run((tx) =>
      tx.execute(
        sql`update property set state = 'live', created_at = '2026-10-01T09:00:00Z' where id = ${mill.id}`,
      ),
    );
    await book("2026-12-10T10:00:00Z", mill, "2025-12-10", [10_000, 10_000]);
    await book("2026-12-10T11:00:00Z", mill, "2026-12-12", [15_000, 15_000]);
    await rollup({ db: handle.db, ...deps }, ORG, "2025-11-01", "2026-12-31");

    const months = await report("by_month", "2025-11-01", "2026-12-31", { propertyId: mill.id });
    // nothing is said about November 2025, and December 2025 begins with the first guest
    expect(column(months, "month")[0]).toBe("2025-12");
    expect(column(months, "nights_available").slice(0, 2)).toEqual([22, 31]);
    // the others joined in October: before that they are not empty, they are not there
    const beachMonths = await report("by_month", "2025-11-01", "2026-12-31", {
      propertyId: beach.id,
    });
    expect(column(beachMonths, "month")).toEqual(["2026-10", "2026-11", "2026-12"]);

    const compared = async (first: string) => {
      const table = await report("kpi_summary", first, "2026-12-31");
      const row = table.rows.find((r) => r.about?.id === mill.id)!;
      expect(cellOf(table, table.totals[0]!, "last_year_revenue")).toBeNull();
      return [cellOf(table, row, "last_year_revenue"), cellOf(table, row, "change")];
    };
    expect(await compared("2026-12-01")).toEqual([null, null]);
    expect(await compared("2026-12-10")).toEqual([20_000, 5000]);
    // a month against last year's says the same as the listings next to each other
    const december = async (first: string) => {
      const table = await report("by_month", first, "2026-12-31", { propertyId: mill.id });
      return [
        cellOf(table, table.rows[0]!, "last_year_revenue"),
        cellOf(table, table.rows[0]!, "change"),
      ];
    };
    expect(await december("2026-12-01")).toEqual([null, null]);
    expect(await december("2026-12-10")).toEqual([20_000, 5000]);

    // and the tiles leave the days before out when the listing was not there for all of them
    const before = async (from: string, to: string) =>
      (await run((tx) => dashboardKpis(tx, ORG, { from, to, propertyIds: [mill.id] }))).previous;
    expect(await before("2025-12-20", "2026-01-01")).toBeNull();
    expect((await before("2025-12-20", "2025-12-30"))?.roomRevenueMinor).toBe(20_000);
  });
});
