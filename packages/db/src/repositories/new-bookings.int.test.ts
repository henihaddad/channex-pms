import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { byText, diffProjection, Id, projectRevision } from "@pms/core";
import { sql } from "drizzle-orm";
import { rawRows } from "../tenant.js";
import { ANA, GuestBook, type Said } from "../testing/guest-book.js";
import { DrizzleBookingRepository, type Word } from "./bookings.js";

/** Spec 12 §12.3b: a company that is made with its history stands there like one that has lived it. */
let lived: GuestBook;
let made: GuestBook;

beforeAll(async () => {
  lived = await GuestBook.open("lived");
  made = await GuestBook.open("made");
});
afterAll(async () => {
  await lived.close();
  await made.close();
});

const LENT = { ...ANA, email: "ana.1234@guest.booking.com" };
const BRUNO = { name: "Bruno", surname: "Costa" };

/** Somebody who comes back, somebody who cancels, two rooms at once, and one for a room nobody knows. */
function history(book: GuestBook): Array<[Word, ...Word[]]> {
  const word = (customer: typeof LENT | typeof BRUNO, over: Said & { at: string }): Word => ({
    revision: book.revision(customer, over),
    at: over.at,
  });
  const card = { cardType: "visa", maskedNumber: "**** 4242", expiry: "11/2028" };
  const virtualCard = { balanceMinor: 18_000, currency: "EUR", effectiveDate: "2026-10-04" };
  const first = word(LENT, {
    at: "2026-08-01T09:00:00.000Z",
    more: {
      ...{ arrivalHour: "22:00", wishes: ["Quiet room"], otaCommission: 3_000 },
      ...{ paymentCollect: "property", paymentType: "credit_card" },
      ...{ guarantee: { ...card, isVirtual: true, virtualCard } },
      customer: { ...LENT, address: { line: "Rua Nova 7", city: "Porto" } },
    },
  });
  const twoRooms = word(BRUNO, { at: "2026-08-03T09:00:00.000Z", from: "2026-11-01" });
  const [room] = twoRooms.revision.rooms;
  twoRooms.revision.rooms = [
    room!,
    { ...room!, days: { "2026-11-01": 7_000, "2026-11-02": 9_000 } },
  ];
  const unknown = word(BRUNO, { at: "2026-08-04T09:00:00.000Z", ota: "Vrbo" });
  unknown.revision.rooms = [{ ...room!, roomTypeId: null, ratePlanId: null }];
  const off = { id: "cx-off", from: "2026-12-01", to: "2026-12-04" };
  return [
    // the later one stands first: who came first is known by the hour
    [
      word(
        { ...ANA, country: "", language: "" },
        { at: "2026-09-01T09:00:00.000Z", ota: "Expedia" },
      ),
    ],
    [first],
    [
      word(BRUNO, { ...off, at: "2026-08-02T09:00:00.000Z" }),
      word(BRUNO, { ...off, at: "2026-08-20T09:00:00.000Z", status: "cancelled" }),
    ],
    [twoRooms],
    [unknown],
  ];
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const TABLES = [
  ...["guest", "booking", "booking_revision", "booking_room", "booking_room_day"],
  "payment_instrument",
];

/** Every row there is, opened, with a number in place of each id. */
async function rowsOf(book: GuestBook): Promise<Record<string, string[]>> {
  const ids = new Map<string, string>();
  const numbered = (text: string): string =>
    text.replace(UUID, (id) => {
      if (!ids.has(id)) ids.set(id, `#${String(ids.size)}`);
      return ids.get(id)!;
    });
  const out: Record<string, string[]> = {};
  for (const table of TABLES) {
    const rows = await book.run((tx) =>
      rawRows<{ row: Record<string, unknown> }>(
        tx,
        sql`select to_jsonb(t) as row from ${sql.identifier(table)} t`,
      ),
    );
    const opened: string[] = [];
    for (const { row } of rows) {
      const said: Record<string, unknown> = {};
      for (const [column, value] of Object.entries(row)) {
        // when the row was written: one of them was written today
        if (column === "created_at" || column === "updated_at") continue;
        const sealed = /_(enc|sealed)$/.test(column) && typeof value === "string";
        said[column] = sealed ? await book.crypto.open(value) : value;
      }
      opened.push(JSON.stringify(said));
    }
    out[table] = opened
      .sort((a, b) => byText(a.replace(UUID, ""), b.replace(UUID, "")))
      .map(numbered);
  }
  return out;
}

describe("a company that comes with its history", () => {
  it("has the rows it would have if every word had come by itself", async () => {
    const each = history(lived)
      .flat()
      .sort((a, b) => byText(a.at, b.at));
    for (const { revision, at } of each)
      await lived.run(async (tx) => {
        const repo = new DrizzleBookingRepository(tx, lived.org, lived.crypto);
        const prev = await repo.loadProjection(revision.bookingId);
        const projection = projectRevision(revision, prev?.bookingId ?? Id.next(), prev);
        const diff = diffProjection(prev, projection);
        await repo.applyRevision({ revision, projection, diff, events: [], now: at, bookedAt: at });
        await repo.markAcked([revision.revisionId], at);
      });
    const kept = await made.run((tx) =>
      new DrizzleBookingRepository(tx, made.org, made.crypto).takeInNew(history(made)),
    );
    expect(kept.size).toBe(5);
    const off = await made.run((tx) =>
      rawRows<{ bookingId: string; guestId: string; roomIds: string[] }>(
        tx,
        sql`select b.id as "bookingId", b.guest_id as "guestId", array_agg(br.id::text) as "roomIds" from booking b join booking_room br on br.booking_id = b.id
            where b.channex_booking_id = 'cx-off' group by b.id`,
      ),
    );
    expect(kept.get("cx-off")).toEqual(off[0]);
    const all = await rowsOf(made);
    expect(all).toEqual(await rowsOf(lived));
    expect(all.booking).toHaveLength(5);
    expect(all.booking_revision).toHaveLength(6);
  });

  it("knows who came back, and when each of them booked", async () => {
    const { rows } = await made.see();
    expect(rows.map((r) => [r.name, r.figures.stays])).toContainEqual(["Ana Silva", 2]);
    const booked = await made.run((tx) =>
      rawRows<{ day: string }>(
        tx,
        sql`select (created_at at time zone 'utc')::date::text as day from booking order by created_at`,
      ),
    );
    expect(booked.map((b) => b.day)).toEqual([
      ...["2026-08-01", "2026-08-02", "2026-08-03", "2026-08-04", "2026-09-01"],
    ]);
    // and one who books with us next month is somebody we have met
    await made.run((tx) =>
      new DrizzleBookingRepository(tx, made.org, made.crypto).takeInNew([
        [{ revision: made.revision(ANA, { ota: "Direct" }), at: "2026-10-01T09:00:00.000Z" }],
      ]),
    );
    const again = await made.see();
    expect(again.rows.find((r) => r.name === "Ana Silva")?.figures.stays).toBe(3);
  });
});
