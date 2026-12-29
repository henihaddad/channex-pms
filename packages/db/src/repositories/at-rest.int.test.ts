import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  byText,
  diffProjection,
  Id,
  projectRevision,
  type BookingRevisionPayload,
  type Crypto,
} from "@pms/core";
import { sql } from "drizzle-orm";
import type { DbHandle } from "../client.js";
import * as s from "../schema/index.js";
import { ORG_TABLES } from "../schema/registry.js";
import { asSystem, rawRows, withoutTenant, type Tx } from "../tenant.js";
import { columnsWith, createTestDb } from "../testing/index.js";
import { accountExport, EXPORTED, NOT_EXPORTED } from "./account-export.js";
import { DrizzleBookingEngineRepository } from "./booking-engine.js";
import { DrizzleBookingRepository } from "./bookings.js";
import { DrizzleMessagingRepository } from "./messaging.js";
import { DrizzleReservationRepository } from "./reservations.js";
import { saveArrivalHour, sealOldForms } from "./told.js";
import { trimOldWebhooks } from "./webhooks.js";

/**
 * Spec 13 PRIV-1 and spec 12 §12.3: who a guest is stands sealed in one place, rows from before that
 * was so are made like the others, and an account leaves with everything the host has.
 */
const ORG = Id.next();
const PROPERTY = Id.next();
const ROOM_TYPE = Id.next();
const PLAN = Id.next();
/** Not a cipher, only unreadable: the words are written backwards. */
const backwards = (x: string) => Array.from(x).reverse().join("");
const crypto: Crypto = {
  randomToken: () => "t",
  sha256Hex: (x) => `h${String(x.length)}`,
  fingerprint: (x) => `f:${backwards(x)}`,
  seal: async (p) => `s:${backwards(p)}`,
  open: async (p) => backwards(p.slice(2)),
};
let handle: DbHandle;
const run = <T>(fn: (tx: Tx) => Promise<T>) => asSystem(handle.db, ORG, fn);
const bookings = (tx: Tx) => new DrizzleBookingRepository(tx, ORG, crypto);

let n = 0;
/** What the channel says of a stay; `wrote` is its message as it came. */
function revision(over: Partial<BookingRevisionPayload> = {}): BookingRevisionPayload {
  n += 1;
  const night = { ...{ checkinDate: "2026-10-04", checkoutDate: "2026-10-05" } };
  const who = { name: "Zephyrine", surname: "Quillfeather" };
  return {
    ...{ revisionId: Id.next(), bookingId: "cx-1", systemId: String(n) },
    ...{ propertyId: PROPERTY, status: "new", currency: "EUR", amount: 10_000 },
    ...{ arrivalDate: "2026-10-04", departureDate: "2026-10-05" },
    ...{ otaName: "Booking.com", otaReservationCode: "ABC123" },
    insertedAt: "2026-09-01T10:00:00Z",
    rooms: [
      {
        ...{ ...night, roomTypeId: ROOM_TYPE, ratePlanId: PLAN, days: { "2026-10-04": 10_000 } },
        occupancy: { adults: 2, children: 0, infants: 0 },
        guests: [who],
        meta: { roomTypeCode: "R1" },
      },
    ],
    customer: { ...who, email: "zeph@quill.example", phone: "+351 911 222 333", country: "PT" },
    ...{ services: [], taxes: [] },
    raw: {
      id: "r",
      attributes: {
        customer: { ...who, mail: "zeph@quill.example" },
        guarantee: { card_number: "411111******1111" },
        rooms: [{ guests: [who], meta: { room_type_code: "R1" } }],
      },
    },
    ...over,
  };
}
async function apply(rev: BookingRevisionPayload): Promise<string> {
  return run(async (tx) => {
    const repo = bookings(tx);
    const prev = await repo.loadProjection(rev.bookingId);
    const next = projectRevision(rev, prev?.bookingId ?? Id.next(), prev);
    await repo.applyRevision({
      ...{ revision: rev, projection: next, diff: diffProjection(prev, next), events: [] },
      now: "2026-09-01T10:05:00Z",
    });
    return next.bookingId;
  });
}
const NAMES = ["Zephyrine", "Quillfeather", "zeph@quill", "911 222 333"];

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, async (tx) => {
    await tx.insert(s.organization).values({
      ...{ id: ORG, name: "Org", slug: "org-at-rest", country: "PT", defaultCurrency: "EUR" },
    });
    await tx.insert(s.property).values({
      ...{ id: PROPERTY, orgId: ORG, title: "Loft", kind: "single_unit", currency: "EUR" },
      ...{ timezone: "Europe/Lisbon", state: "live" },
      ...{ webhookToken: "the-token", webhookSecretEnc: "s:terces" },
    });
    await tx.insert(s.roomType).values({
      ...{ id: ROOM_TYPE, orgId: ORG, propertyId: PROPERTY, title: "Loft", countOfRooms: 1 },
    });
    await tx.insert(s.ratePlan).values({
      ...{ id: PLAN, orgId: ORG, propertyId: PROPERTY, roomTypeId: ROOM_TYPE, title: "Standard" },
      currency: "EUR",
    });
  });
});
afterAll(() => handle.close());

describe("the booking history (spec 13 PRIV-1, BK-4)", () => {
  let bookingId: string;

  it("names nobody and holds no card, and the channel's message is sealed without it", async () => {
    bookingId = await apply(
      revision({
        guarantee: { cardType: "visa", maskedNumber: "411111******1111", expiry: "10/2030" },
      }),
    );
    // the names of who sleeps in a room stay readable, without a way to reach anybody
    expect(await columnsWith(handle.db, NAMES)).toEqual(["booking_room.guest_names"]);
    expect(await columnsWith(handle.db, ["411111"])).toEqual(["payment_instrument.masked_number"]);
    const [row] = await run((tx) =>
      rawRows<{ raw: unknown; sealed: string }>(
        tx,
        sql`select raw_payload as raw, raw_sealed as sealed from booking_revision`,
      ),
    );
    expect(row?.raw).toBeNull();
    const message = JSON.parse(await crypto.open(row!.sealed)) as { attributes: object };
    expect(message.attributes).toMatchObject({ customer: { mail: "zeph@quill.example" } });
    expect(Object.keys(message.attributes)).not.toContain("guarantee");
  });

  it("what is changed or cancelled here continues the last word, whole again", async () => {
    const said = revision({ status: "modified", amount: 12_000 });
    await apply(said);
    const last = await run((tx) => bookings(tx).lastRevision(bookingId));
    expect(last).toEqual({ count: 2, revision: { ...said, raw: null } });
    expect(await run((tx) => bookings(tx).lastRevision(Id.next()))).toBeNull();
  });

  /** One as they were written before. */
  const oldRow = async (over: Partial<BookingRevisionPayload> = {}) => {
    const { raw, ...normalised } = revision(over);
    const id = Id.next();
    await run((tx) =>
      tx.insert(s.bookingRevision).values({
        ...{ id, orgId: ORG, propertyId: PROPERTY, bookingId, normalised, rawPayload: raw },
        ...{ channexRevisionId: normalised.revisionId, systemId: normalised.systemId },
        ...{ revisionType: "new", insertedAt: normalised.insertedAt, diffFromPrevious: null },
      }),
    );
    return id;
  };
  const change = (id: string, set: ReturnType<typeof sql>) =>
    run((tx) => tx.execute(sql`update booking_revision set ${set} where id = ${id}`));

  it("cannot be rewritten: a message can only be sealed, and later forgotten", async () => {
    const id = await oldRow();
    const refused = /append-only/;
    for (const set of [
      sql`system_id = 'x'`,
      sql`channex_revision_id = 'x'`,
      sql`booking_id = ${Id.next()}`,
      sql`raw_payload = '{}'::jsonb`,
      sql`normalised = '{}'::jsonb`,
      sql`raw_sealed = 's:x'`,
    ])
      await expect(change(id, set)).rejects.toThrow(refused);

    await change(
      id,
      sql`raw_payload = null, raw_sealed = 's:x', normalised = '{"rooms": []}'::jsonb`,
    );
    // sealed is sealed
    await expect(change(id, sql`raw_sealed = 's:y'`)).rejects.toThrow(refused);
    await expect(change(id, sql`raw_payload = '{}'::jsonb`)).rejects.toThrow(refused);
    await expect(change(id, sql`normalised = '{}'::jsonb`)).rejects.toThrow(refused);
    await change(id, sql`raw_sealed = null`);
    await expect(change(id, sql`raw_sealed = 's:x'`)).rejects.toThrow(refused);
  });

  it("rows from before are made like the ones written since, a part at a time", async () => {
    const ids = [await oldRow(), await oldRow(), await oldRow()];
    expect(await columnsWith(handle.db, NAMES)).toEqual([
      ...["booking_revision.normalised", "booking_revision.raw_payload"],
      "booking_room.guest_names",
    ]);
    const some = () => run((tx) => bookings(tx).sealOldRevisions(2));
    expect([await some(), await some(), await some()]).toEqual([2, 1, 0]);
    expect(await columnsWith(handle.db, NAMES)).toEqual(["booking_room.guest_names"]);
    const [row] = await run((tx) =>
      rawRows<{ code: string; amount: number; sealed: string }>(
        tx,
        sql`select normalised->'rooms'->0->'meta'->>'roomTypeCode' as code, (normalised->>'amount')::int as amount, raw_sealed as sealed
            from booking_revision where id = ${ids[0]!}`,
      ),
    );
    expect(row).toMatchObject({ code: "R1", amount: 10_000 });
    expect(await crypto.open(row!.sealed)).toContain("zeph@quill.example");
  });
});

describe("what else named a guest in the open", () => {
  it("a notice keeps what it is about, and not what the guest wrote", async () => {
    const kept = async (event: string, state: string, payload: unknown) => {
      const id = Id.next();
      const body = {
        event,
        property_id: PROPERTY,
        user_id: null,
        timestamp: "2026-09-01",
        payload,
      };
      await run((tx) =>
        tx.insert(s.inboundWebhook).values({
          ...{ id, orgId: ORG, propertyId: PROPERTY, event, state, payload: body, dedupeKey: id },
        }),
      );
      return id;
    };
    const said = { id: "m1", message: "It is Zephyrine Quillfeather", message_thread_id: "t1" };
    await kept("message", "processed", said);
    const night = [{ rate_plan_id: "x", date: "2026-10-04", rate: "1.00" }];
    const done = await kept("ari", "processed", night);
    const waits = await kept("ari", "received", night);
    expect(await run((tx) => trimOldWebhooks(tx, 10))).toBe(3);
    expect(await run((tx) => trimOldWebhooks(tx, 10))).toBe(0);
    expect(await columnsWith(handle.db, NAMES)).toEqual(["booking_room.guest_names"]);
    const lists = await run((tx) =>
      rawRows<{ id: string; has: boolean }>(
        tx,
        sql`select id, payload ? 'payload' as has from inbound_webhook where event = 'ari'`,
      ),
    );
    // a list somebody has looked through is of no more use
    expect(new Map(lists.map((l) => [l.id, l.has]))).toEqual(
      new Map([
        [done, false],
        [waits, true],
      ]),
    );
  });

  it("a request says when and how many, and who is sealed beside it", async () => {
    const messaging = (tx: Tx) => new DrizzleMessagingRepository(tx, ORG, crypto);
    const details = { checkIn: "2026-10-04", checkOut: "2026-10-05", guests: 2 };
    const asked = (id: string, guestName?: string) => ({
      ...{ id, kind: "inquiry" as const, insertedAt: "2026-09-01T10:00:00Z", resolved: false },
      details: { ...details, ...(guestName ? { guestName } : {}) },
    });
    const now = "2026-09-01T10:00:00Z";
    await run((tx) => messaging(tx).upsertRequest(PROPERTY, asked("e1", "Zephyrine"), now));
    // the feed says it again, without a name this time
    await run((tx) => messaging(tx).upsertRequest(PROPERTY, asked("e1"), now));
    // one from before they were sealed
    await run((tx) =>
      tx.insert(s.bookingRequest).values({
        ...{ id: Id.next(), orgId: ORG, propertyId: PROPERTY, providerEventId: "e2" },
        ...{ kind: "inquiry", details: { ...details, guestName: "Quillfeather" } },
        providerInsertedAt: "2026-09-01T09:00:00Z",
      }),
    );
    const names = async () =>
      (await run((tx) => messaging(tx).listRequests())).map((r) => r.guestName);
    expect(await names()).toEqual(["Zephyrine", "Quillfeather"]);
    expect(await run((tx) => messaging(tx).sealOldRequests(10))).toBe(1);
    expect(await names()).toEqual(["Zephyrine", "Quillfeather"]);
    expect(await columnsWith(handle.db, NAMES)).toEqual(["booking_room.guest_names"]);
  });
});

describe("what a guest told beside their name (spec 05 BK-12)", () => {
  const SAID = ["Quiet room", "Quill Lane", "Quill Ltd", "cot please"];
  const home = {
    address: { line: "Quill Lane 7", postcode: "1100-001", city: "Lisboa" },
    company: { name: "Quill Ltd", number: "PT123" },
  };
  const about =
    (bookingId: string) =>
    (over: Partial<BookingRevisionPayload> = {}) => {
      const rev = revision({ bookingId, ...over });
      return { ...rev, customer: { ...rev.customer, ...home } };
    };
  const detail = async (id: string) =>
    (await run((tx) => new DrizzleReservationRepository(tx, ORG, crypto).detail(id)))!;
  const diffs = (id: string) =>
    run((tx) =>
      rawRows<{ diff: object }>(
        tx,
        sql`select diff_from_previous as diff from booking_revision where booking_id = ${id} order by system_id::int`,
      ),
    ).then((rows) => rows.map((r) => r.diff));
  const engine = (tx: Tx) => new DrizzleBookingEngineRepository(tx, ORG, crypto);

  it("stands on the booking, sealed, and the channel repeating itself changes nothing", async () => {
    const says = about("cx-told");
    const id = await apply(says({ arrivalHour: "22:00", wishes: ["Quiet room", "cot please"] }));
    expect(await columnsWith(handle.db, SAID)).toEqual([]);
    let d = await detail(id);
    expect(d).toMatchObject({
      arrivalHour: "22:00",
      wishes: { booking: ["Quiet room", "cot please"], form: [] },
      guest: { hasAddress: true },
    });
    expect(
      await run((tx) => new DrizzleReservationRepository(tx, ORG, crypto).guestHome(id)),
    ).toEqual(home);

    // the guest rings, and the channel still says what it said before
    await run((tx) => saveArrivalHour(tx, id, "23:30"));
    await apply(says({ status: "modified", amount: 11_000, arrivalHour: "22:00" }));
    d = await detail(id);
    expect(d).toMatchObject({
      arrivalHour: "23:30",
      wishes: { booking: ["Quiet room", "cot please"] },
    });

    // something new counts, whoever says it
    await apply(says({ status: "modified", arrivalHour: "21:15", wishes: ["Quiet room"] }));
    d = await detail(id);
    expect(d).toMatchObject({ arrivalHour: "21:15", wishes: { booking: ["Quiet room"] } });
    const [first, second, third] = await diffs(id);
    for (const diff of [first, second])
      expect(Object.keys(diff!)).not.toEqual(
        expect.arrayContaining([expect.stringMatching(/^(arrivalHour|wishes)Changed$/)]),
      );
    // the history says that it changed, never to which words
    expect(third).toMatchObject({
      arrivalHourChanged: { from: "23:30", to: "21:15" },
      wishesChanged: true,
    });
    expect(await columnsWith(handle.db, SAID)).toEqual([]);
  });

  it("comes from the arrival form as well, and a wish said twice stands once", async () => {
    const id = await apply(about("cx-form")({ arrivalHour: "22:00", wishes: ["Quiet room"] }));
    // the form shows what is known already
    expect(await run((tx) => engine(tx).preCheckin(id))).toEqual({
      ...{ arrivalTime: "22:00", preferences: null, guests: [], idDocumentRef: null },
      completedAt: null,
    });
    const form = { idDocumentRef: null, guests: [{ name: "Z", surname: "Q" }] };
    const preferences = "quiet room\ncot please";
    await run((tx) =>
      engine(tx).savePreCheckin(id, { ...form, arrivalTime: "20:15", preferences }),
    );
    expect(await columnsWith(handle.db, SAID)).toEqual([]);
    expect(await run((tx) => engine(tx).preCheckin(id))).toMatchObject({
      ...form,
      ...{ arrivalTime: "20:15", preferences },
    });
    expect(await detail(id)).toMatchObject({
      arrivalHour: "20:15",
      wishes: { booking: ["Quiet room"], form: ["cot please"] },
    });
    // once they are there the form no longer asks when they come: what was known stays
    await run((tx) => engine(tx).savePreCheckin(id, { ...form, preferences: null }));
    expect(await detail(id)).toMatchObject({ arrivalHour: "20:15", wishes: { form: [] } });
    // nobody knows any more; who takes it back is told what was known
    expect(await run((tx) => saveArrivalHour(tx, id, null))).toBe("20:15");
    expect(await detail(id)).toMatchObject({ arrivalHour: null });
    expect(await run((tx) => saveArrivalHour(tx, id, "20:15"))).toBeNull();
  });

  it("is moved out of the messages and forms from before, the newest word first", async () => {
    const id = await apply(about("cx-old")());
    const old = async (at: string, attributes: object) => {
      const { raw: _, ...normalised } = revision({ bookingId: "cx-old", insertedAt: at });
      const message = { id: "r", attributes: { rooms: [], ...attributes } };
      await run((tx) =>
        tx.insert(s.bookingRevision).values({
          ...{ id: Id.next(), orgId: ORG, propertyId: PROPERTY, bookingId: id, normalised },
          ...{ channexRevisionId: normalised.revisionId, systemId: normalised.systemId },
          ...{ revisionType: "new", insertedAt: at, diffFromPrevious: null, rawPayload: message },
        }),
      );
    };
    await run((tx) => tx.execute(sql`update booking set address_enc = null where id = ${id}`));
    await old("2026-08-01T10:00:00Z", {
      ...{ notes: "Quiet room", arrival_hour: "17:00" },
      customer: { address: "Quill Lane 1", city: "Lisboa" },
    });
    await old("2026-08-02T10:00:00Z", { notes: "cot please\n4111 1111 1111 1111" });
    await run((tx) =>
      tx.insert(s.preCheckin).values({
        ...{ bookingId: id, orgId: ORG, arrivalTime: "18:30", preferences: "Near Quill Lane" },
      }),
    );
    // before the night job: the guest's own time counts, and their words are read where they stand
    expect(await detail(id)).toMatchObject({
      ...{ arrivalHour: "18:30", wishes: { booking: [], form: ["Near Quill Lane"] } },
    });
    const { registrations } = await run((tx) => accountExport(tx, ORG, crypto));
    expect(registrations).toContainEqual(
      expect.objectContaining({ booking_id: id, preferences: "Near Quill Lane" }),
    );

    expect(await run((tx) => bookings(tx).sealOldRevisions(10))).toBe(2);
    expect(await run((tx) => sealOldForms(tx, crypto, 10))).toBe(1);
    expect(await run((tx) => sealOldForms(tx, crypto, 10))).toBe(0);
    expect(await columnsWith(handle.db, SAID)).toEqual([]);
    expect(await columnsWith(handle.db, ["4111 1111"])).toEqual([]);
    expect(await detail(id)).toMatchObject({
      arrivalHour: "18:30",
      wishes: { booking: ["cot please", "**** 1111"], form: ["Near Quill Lane"] },
      guest: { hasAddress: true },
    });
  });

  it("keeps what an old form said instead of a time", async () => {
    const id = await apply(about("cx-late")({ wishes: ["Quiet room"] }));
    await run((tx) =>
      tx.insert(s.preCheckin).values({ bookingId: id, orgId: ORG, arrivalTime: "after midnight" }),
    );
    expect(await run((tx) => sealOldForms(tx, crypto, 10))).toBe(1);
    expect(await detail(id)).toMatchObject({
      ...{ arrivalHour: null, wishes: { booking: ["Quiet room"], form: ["after midnight"] } },
    });
  });
});

describe("an account's export (spec 12 §12.3)", () => {
  it("every table of an account is in it, or says why it is not", async () => {
    const inIt = Object.values(EXPORTED).map((e) => e.table);
    const known = [...inIt, ...Object.keys(NOT_EXPORTED)];
    expect(new Set(known).size).toBe(known.length);
    expect(known.sort(byText)).toEqual([...ORG_TABLES].sort(byText));

    const columns = await withoutTenant(handle.db, (tx) =>
      rawRows<{ t: string; c: string }>(
        tx,
        sql`select table_name as t, column_name as c from information_schema.columns where table_schema = 'public'`,
      ),
    );
    const there = new Set(columns.map(({ t, c }) => `${t}.${c}`));
    for (const { table, without = [], by } of Object.values(EXPORTED))
      for (const c of [...without, ...(by ? [by] : [])]) expect(there).toContain(`${table}.${c}`);
    // whatever opens something is sealed: only what the host can use elsewhere is opened for them
    const secrets =
      /token|secret|password|settings_enc|code_enc|code_masked|dedupe_hash|url_hash|(email|phone|name)_key/;
    const open = columns.filter(({ t, c }) => {
      const list = Object.values(EXPORTED).find((e) => e.table === t);
      return list && secrets.test(c) && !list.without?.includes(c);
    });
    expect(open).toEqual([]);
  });

  it("leaves with the guests, readable, and which booking is whose", async () => {
    const all = await run((tx) => accountExport(tx, ORG, crypto));
    expect(Object.keys(all)).toEqual(["organization", "team", ...Object.keys(EXPORTED)]);
    const rows = (list: string) => all[list] as Array<Record<string, unknown>>;
    const told = rows("bookings").find((b) => b.channex_booking_id === "cx-told");
    expect(told).toMatchObject({
      ...{ arrival_hour: "21:15", wishes: ["Quiet room"] },
      address: { company: { name: "Quill Ltd", number: "PT123" } },
    });
    // every booking says who made it, and every guest which one of them stands for the person
    const guest = rows("guests").find((g) => g.id === told!.guest_id);
    expect(guest).toMatchObject({
      ...{ name: "Zephyrine", surname: "Quillfeather", email: "zeph@quill.example" },
    });
    expect(new Set(rows("guests").map((g) => g.same_as ?? g.id)).size).toBe(1);
    const text = JSON.stringify(all);
    expect(text).not.toMatch(/the-token|terces|"s:|"f:|org_id|dedupe_hash|_enc"|_key"/);
  });
});
