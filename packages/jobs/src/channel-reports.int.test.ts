import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  createProperty,
  FakeClock,
  FakeLockProvider,
  Id,
  ingestProperty,
  TransientError,
  type ConnectivityProvider,
  type Crypto,
  type DomainEvent,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  BookingRepositoryPerCall,
  drainOutbox,
  DrizzleBillingRepository,
  DrizzleChannelReportRepository,
  DrizzlePropertyRepository,
  DrizzleReservationRepository,
  DrizzleTermsRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import { stayCost } from "./booking-money.js";
import { sendChannelReport, tellChannel } from "./channel-reports.js";
import { markNoShow } from "./no-show.js";
import { replanOperations } from "./operations.js";

/**
 * Spec 08 §8.4: Booking.com is told that nobody came or that the card does not work. It answers
 * with a cancellation, and the fee the guest was told about is still what they owe.
 */
let handle: DbHandle;
const ORG = Id.next();
const log = createLogger({ level: "silent", service: "test" });
const clock = new FakeClock("2026-10-01T09:00:00Z");
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const fake = new FakeProvider({ seed: 5, rules: [] });
fake.nowSource = () => clock.now().toString();
let propertyId: string;
let roomTypeId: string;
let ratePlanId: string;
const lock = new FakeLockProvider(() => 0.42);
const run = <T>(fn: (tx: Parameters<Parameters<typeof asSystem>[2]>[0]) => Promise<T>) =>
  asSystem(handle.db, ORG, fn);

/** The queue: what was written since the last look, each event handled as the worker does. */
async function work(provider: ConnectivityProvider = fake): Promise<string[]> {
  const events: DomainEvent[] = [];
  await withoutTenant(handle.db, (tx) =>
    drainOutbox(tx, { publish: async (e) => void events.push(e) }, 100),
  );
  const said: string[] = [];
  for (const e of events)
    if (e.type === "channel.report") {
      const r = await sendChannelReport({ db: handle.db, provider, clock, log }, e);
      said.push(r.error ? `${r.state}: ${r.error}` : r.state);
    } else if (e.type === "booking.revision_applied")
      await replanOperations({ db: handle.db, clock, crypto, lock, log }, e);
  return said;
}

async function pull(): Promise<void> {
  await ingestProperty(
    {
      provider: fake,
      repo: new BookingRepositoryPerCall(handle.db, ORG, crypto),
      clock,
      orgId: ORG,
      log,
    },
    propertyId,
    { dedupeKey: `t:${Id.next()}`, requestId: "t" },
  );
  await work();
}

async function booked(from: string, to: string, days: Record<string, number>, card = true) {
  const rev = fake.emitBooking({
    propertyId,
    roomTypeId,
    ratePlanId,
    arrivalDate: from,
    departureDate: to,
    days,
    paymentCollect: "property",
  });
  await pull();
  return run(async (tx) => {
    const [b] = await rawRows<{ id: string; room: string }>(
      tx,
      sql`select b.id, br.id as room from booking b join booking_room br on br.booking_id = b.id where b.channex_booking_id = ${rev.bookingId}`,
    );
    if (card)
      await tx.insert(schema.paymentInstrument).values({
        id: Id.next(),
        orgId: ORG,
        bookingId: b!.id,
        type: "card",
        cardType: "visa",
        maskedNumber: "411111******1111",
      });
    return { ...b!, remoteId: rev.bookingId };
  });
}
const owes = (bookingId: string) =>
  run((tx) => new DrizzleTermsRepository(tx, ORG).stay(bookingId)).then((s) => stayCost(s!));
const lines = (bookingId: string) =>
  run(async (tx) =>
    (await new DrizzleBillingRepository(tx, ORG).foliosForBooking(bookingId)).flatMap((f) =>
      f.lines.map((l) => [l.kind, l.amountMinor]),
    ),
  );
const status = (bookingId: string) =>
  run((tx) => new DrizzleReservationRepository(tx, ORG, crypto).detail(bookingId)).then((d) => ({
    status: d!.status,
    stays: d!.rooms.map((r) => r.stayState),
  }));
const reports = (bookingId: string) =>
  run((tx) => new DrizzleChannelReportRepository(tx, ORG).stay(bookingId)).then((s) => s!.reports);
const tell = (
  bookingId: string,
  kind: "no_show" | "invalid_card" | "cancel_invalid_card",
  waivedFees = false,
) => run((tx) => tellChannel({ clock }, tx, ORG, { bookingId, kind, waivedFees, by: "u:1" }));
const absent = (bookingId: string, bookingRoomId: string, waiveFee = false) =>
  run((tx) =>
    markNoShow({ clock, crypto, lock }, tx, ORG, { bookingId, bookingRoomId, by: "u:1", waiveFee }),
  );

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, (tx) =>
    tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-reports", country: "PT", defaultCurrency: "EUR" }),
  );
  const created = await withTenant(
    handle.db,
    { orgId: ORG, actor: { type: "system", id: "t" } },
    (tx) =>
      createProperty(
        {
          repo: new DrizzlePropertyRepository(tx, ORG),
          clock,
          orgId: ORG,
          horizonDays: 60,
          webhookCredentials: async () => ({ token: "tok-reports", secretSealed: "s:x" }),
        },
        { title: "Graça Flat", kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
      ),
  );
  if (!created.ok) throw created.error;
  propertyId = created.value.property.id;
  roomTypeId = created.value.roomTypes[0]!.id;
  ratePlanId = created.value.ratePlans[0]!.id;
  await run(async (tx) => {
    await tx.update(schema.property).set({ state: "live" });
    await tx.insert(schema.policy).values({
      id: Id.next(),
      orgId: ORG,
      propertyId,
      title: "Standard",
      cancellation: { type: "first_night" },
    });
  });
});
afterAll(() => handle.close());

const nights = (from: number, n: number, minor = 12_000): Record<string, number> =>
  Object.fromEntries(
    Array.from({ length: n }, (_, i) => [
      `2026-10-${String(from + i).padStart(2, "0")}`,
      minor + i * 1_000,
    ]),
  );

describe("a no-show told to Booking.com", () => {
  it("keeps the fee when Booking.com cancels the booking because of it", async () => {
    const b = await booked("2026-10-03", "2026-10-06", nights(3, 3));
    expect(await owes(b.id)).toBe(39_000);
    clock.set("2026-10-04T08:00:00Z");
    await absent(b.id, b.room);
    expect(await owes(b.id)).toBe(12_000);
    expect(await tell(b.id, "no_show")).toBe(true);
    // once is enough
    expect(await tell(b.id, "no_show")).toBe(false);
    expect(await work()).toEqual(["accepted"]);
    expect(fake.ledger.bookingReports).toEqual([
      { bookingId: b.remoteId, kind: "no_show", waivedFees: false },
    ]);
    await pull();
    expect(await status(b.id)).toEqual({ status: "cancelled", stays: ["no_show"] });
    expect(await lines(b.id)).toEqual([["no_show_fee", 12_000]]);
    expect(await owes(b.id)).toBe(12_000);
    expect(await reports(b.id)).toMatchObject([
      { kind: "no_show", state: "accepted", waivedFees: false },
    ]);
  });

  it("does not charge the first night twice when the day was closed before the cancellation", async () => {
    clock.set("2026-10-06T09:00:00Z");
    const b = await booked("2026-10-07", "2026-10-09", nights(7, 2));
    clock.set("2026-10-08T07:00:00Z");
    await run((tx) => new DrizzleBillingRepository(tx, ORG).closeDay(propertyId, "2026-10-07"));
    await absent(b.id, b.room);
    expect(await owes(b.id)).toBe(12_000);
    await tell(b.id, "no_show");
    await work();
    await pull();
    // the night that was posted is the fee
    expect(await lines(b.id)).toEqual([["room", 12_000]]);
    expect(await owes(b.id)).toBe(12_000);
  });

  it("owes nothing when the fee is waived, and Booking.com hears that too", async () => {
    clock.set("2026-10-09T09:00:00Z");
    const b = await booked("2026-10-10", "2026-10-12", nights(10, 2));
    clock.set("2026-10-11T07:00:00Z");
    await run((tx) => new DrizzleBillingRepository(tx, ORG).closeDay(propertyId, "2026-10-10"));
    await absent(b.id, b.room, true);
    await tell(b.id, "no_show", true);
    await work();
    expect(fake.ledger.bookingReports.at(-1)).toMatchObject({ waivedFees: true });
    await pull();
    expect(await owes(b.id)).toBe(0);
  });
});

describe("a card that does not work", () => {
  it("is reported, and the booking cancelled for it only once the guest had their day", async () => {
    clock.set("2026-10-12T09:00:00Z");
    const b = await booked("2026-10-20", "2026-10-22", nights(20, 2));
    expect(await tell(b.id, "cancel_invalid_card")).toBe(false);
    expect(await tell(b.id, "invalid_card")).toBe(true);
    expect(await work()).toEqual(["accepted"]);
    clock.set("2026-10-13T08:00:00Z");
    expect(await tell(b.id, "cancel_invalid_card")).toBe(false);
    clock.set("2026-10-13T09:01:00Z");
    expect(await tell(b.id, "cancel_invalid_card")).toBe(true);
    await work();
    await pull();
    expect((await status(b.id)).status).toBe("cancelled");
    expect(await owes(b.id)).toBe(0);
  });

  it("is not offered when the guest gave none", async () => {
    const b = await booked("2026-10-24", "2026-10-25", nights(24, 1), false);
    expect(await tell(b.id, "invalid_card")).toBe(false);
  });
});

describe("when Booking.com does not take it", () => {
  it("says why, and lets it be sent again", async () => {
    clock.set("2026-10-13T10:00:00Z");
    const b = await booked("2026-10-26", "2026-10-28", nights(26, 2));
    // cancelled over there a moment ago; the news has not reached us
    fake.cancelBooking(b.remoteId);
    await tell(b.id, "invalid_card");
    expect(await work()).toEqual(["refused: not_supported"]);
    expect(await reports(b.id)).toMatchObject([{ state: "refused", error: "not_supported" }]);
    expect(await tell(b.id, "invalid_card")).toBe(true);
  });

  it("keeps trying a channel that cannot be reached, for half an hour", async () => {
    clock.set("2026-10-13T12:00:00Z");
    const b = await booked("2026-10-29", "2026-10-30", nights(29, 1));
    const down = {
      reportBooking: async () => {
        throw new TransientError("down");
      },
    } as unknown as ConnectivityProvider;
    await tell(b.id, "invalid_card");
    const [event] = await run((tx) =>
      rawRows<{ payload: { reportId: string } }>(
        tx,
        sql`select jsonb_build_object('reportId', id) as payload from channel_report where booking_id = ${b.id}`,
      ),
    );
    const job = {
      type: "channel.report",
      orgId: ORG,
      payload: event!.payload,
      dedupeKey: "t",
    } as unknown as DomainEvent;
    const send = () => sendChannelReport({ db: handle.db, provider: down, clock, log }, job);
    await expect(send()).rejects.toThrow("down");
    expect(await reports(b.id)).toMatchObject([{ state: "sending" }]);
    clock.advance({ minutes: 31 });
    expect(await send()).toEqual({ state: "refused", error: "unreachable" });
    // a late second delivery of the same job does nothing
    expect(await send()).toEqual({ state: "gone" });
  });
});
