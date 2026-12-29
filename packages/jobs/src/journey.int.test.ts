import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  createProperty,
  FakeClock,
  Id,
  ingestProperty,
  type AutomationTrigger,
  type Crypto,
  type RuleConditions,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  BookingRepositoryPerCall,
  DrizzleAccessRepository,
  DrizzleGuideRepository,
  DrizzleJourneyRepository,
  DrizzleMessagingRepository,
  DrizzlePropertyRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
  type MessageToSave,
  type Tx,
  type WayToSave,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import { planAccess, replaceCode } from "./access.js";
import { orgsWithAutomation, runAutomation } from "./journey.js";
import {
  dropAutomatic,
  guestJourney,
  momentPassed,
  sendAutomaticNow,
  tryMessage,
} from "./journey-view.js";
import { deliverOutbound } from "./messaging.js";

/**
 * The guest journey on real situations (spec 09 §9.5): booked months ahead or an hour before
 * arriving, dates changed, a question still open, a value nobody filled in, a new door code. What
 * a guest needs always reaches them, once; what is only friendly never gets in the way.
 */
let handle: DbHandle;
const ORG = Id.next();
const STAFF = Id.next();
const log = createLogger({ level: "error", service: "test" });
const clock = new FakeClock("2026-10-01T09:00:00Z");
/** A guest whose name cannot be read back: their message fails, the others go on. */
let unreadable: string | null = null;
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => {
    if (p.slice(2) === unreadable) throw new Error("the key does not fit");
    return p.slice(2);
  },
};
const fake = new FakeProvider({ seed: 11, rules: [] });
fake.nowSource = () => clock.now().toString();
const mails: Array<{ to: string; body: string }> = [];
const deps = () => ({
  db: handle.db,
  provider: fake,
  clock,
  crypto,
  log,
  mailer: {
    send: async (m: { to: string; params: Record<string, string> }) => {
      mails.push({ to: m.to, body: m.params.body ?? "" });
    },
  },
});
let propertyId: string;
let roomTypeId: string;
let ratePlanId: string;

const db = <T>(fn: (tx: Tx) => Promise<T>) => asSystem(handle.db, ORG, fn);
const journey = <T>(fn: (r: DrizzleJourneyRepository) => Promise<T>) =>
  db((tx) => fn(new DrizzleJourneyRepository(tx, ORG, crypto)));
const inbox = <T>(fn: (r: DrizzleMessagingRepository) => Promise<T>) =>
  db((tx) => fn(new DrizzleMessagingRepository(tx, ORG, crypto)));
const nowIso = () => clock.now().toString();
const run = () => runAutomation(deps(), ORG);

/** Switch a message on, from the beginning unless a day is given. */
async function message(
  trigger: AutomationTrigger,
  text: string | Record<string, string>,
  more: Partial<MessageToSave> & { since?: string } = {},
): Promise<string> {
  const { since, ...own } = more;
  return journey(async (r) => {
    const id = (await r.save(
      null,
      {
        name: trigger,
        trigger,
        offsetDays: null,
        atLocalTime: null,
        conditions: {},
        texts: typeof text === "string" ? { en: text } : text,
        mainLocale: "en",
        quietHours: null,
        ...own,
      },
      nowIso(),
    ))!;
    await r.setEnabled(id, true, since ?? null);
    return id;
  });
}

const nights = (from: string, to: string): Record<string, number> => {
  const out: Record<string, number> = {};
  for (let d = Date.parse(from); d < Date.parse(to); d += 86_400_000)
    out[new Date(d).toISOString().slice(0, 10)] = 9000;
  return out;
};

let guests = 0;
/** A booking that comes in now; the database's own clock is another one than the test's. */
async function book(
  arrivalDate: string,
  departureDate: string,
  more: {
    name?: string;
    language?: string;
    otaName?: string;
    email?: string | null;
  } = {},
): Promise<{ id: string; remote: string }> {
  const n = ++guests;
  const name = more.name ?? `Ana${"abcdefghijklmnopqrstuvwxyz"[n % 26]!}`;
  const b = fake.emitBooking({
    propertyId,
    roomTypeId,
    ratePlanId,
    arrivalDate,
    departureDate,
    days: nights(arrivalDate, departureDate),
    otaName: more.otaName ?? "Booking.com",
    customer: {
      name,
      surname: `Silva ${String(n)}`,
      ...(more.email === null ? {} : { email: more.email ?? `guest${String(n)}@example.com` }),
      ...(more.language ? { language: more.language } : {}),
    },
  });
  await ingest();
  const [row] = await db((tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`update booking set created_at = ${nowIso()}::timestamptz, updated_at = ${nowIso()}::timestamptz where channex_booking_id = ${b.bookingId} returning id`,
    ),
  );
  return { id: row!.id, remote: b.bookingId };
}

async function ingest(): Promise<void> {
  const r = new BookingRepositoryPerCall(handle.db, ORG, crypto);
  await ingestProperty({ provider: fake, repo: r, clock, orgId: ORG, log }, propertyId, {
    dedupeKey: `t:${String(clock.now().epochMilliseconds)}:${String(guests)}`,
    requestId: "t",
  });
}

const access = <T>(fn: (r: DrizzleAccessRepository) => Promise<T>) =>
  db((tx) => fn(new DrizzleAccessRepository(tx, ORG, crypto)));
/** How guests get in from now on, and every stay that is still to come with it. */
async function getIn(...ways: Array<Partial<WayToSave>>): Promise<void> {
  await access((r) =>
    r.saveWays(
      propertyId,
      ways.map((w) => ({
        unitId: null,
        way: "per_guest" as const,
        opens: "door" as const,
        code: null,
        digits: 6,
        setter: "office" as const,
        notes: {},
        mainLocale: "en",
        staffNote: null,
        ...w,
      })),
      nowIso(),
    ),
  );
  await db((tx) => planAccess(deps(), tx, ORG, { propertyId }));
}
/** Somebody has put the guest's code on the door. */
const onTheDoor = (bookingId: string) =>
  access(async (r) => {
    const [c] = await r.ofStay(bookingId);
    await r.markSet(c!.id, nowIso());
    return (await r.codeOf(c!.id))!.code;
  });
/** The code a guest gets with their booking; the queue plans it right after. */
const code = async (bookingId: string, set = true): Promise<string> => {
  await db((tx) => planAccess(deps(), tx, ORG, { propertyId, bookingIds: [bookingId] }));
  if (set) return onTheDoor(bookingId);
  return access(async (r) => (await r.codeOf((await r.ofStay(bookingId))[0]!.id))!.code);
};

/** Everything the guest of a stay was sent, oldest first. */
const told = (bookingId: string) =>
  db(async (tx) =>
    (
      await rawRows<{ body: string }>(
        tx,
        sql`select m.body_enc as body from message m join message_thread t on t.id = m.thread_id
            where t.booking_id = ${bookingId} and m.direction = 'outbound' order by m.sent_at, m.created_at`,
      )
    ).map((m) => m.body.slice(2)),
  );
const runs = (bookingId: string) =>
  journey(async (r) =>
    [...(await r.runsOf(bookingId)).values()].map((x) => ({
      state: x.state,
      why: x.reason?.why ?? null,
      late: x.reason?.late ?? false,
      fields: x.reason?.fields ?? [],
    })),
  );
const asks = (bookingId: string, body: string) =>
  inbox(async (r) =>
    r.addInboundGuestMessage(await r.ensureThreadForBooking(bookingId), body, nowIso()),
  );
const answer = (bookingId: string, body: string) =>
  inbox(async (r) =>
    r.queueGuestMessage(await r.ensureThreadForBooking(bookingId), {
      authorType: "staff",
      authorId: STAFF,
      body,
      sentAt: nowIso(),
    }),
  );

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, async (tx) => {
    await tx
      .insert(schema.organization)
      .values({ id: ORG, name: "Sol", slug: "o-journey", country: "PT", defaultCurrency: "EUR" });
    await tx.insert(schema.user).values({
      id: STAFF,
      email: "staff-journey@example.com",
      name: "Sam Staff",
      passwordHash: "x",
      locale: "en",
    });
  });
  const created = await withTenant(
    handle.db,
    { orgId: ORG, actor: { type: "system", id: "t" } },
    (tx) =>
      createProperty(
        {
          repo: new DrizzlePropertyRepository(tx, ORG),
          clock,
          orgId: ORG,
          horizonDays: 120,
          webhookCredentials: async () => ({ token: "tok-journey", secretSealed: "s:x" }),
        },
        { title: "Alfama Loft", kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
      ),
  );
  if (!created.ok) throw new Error("no property");
  propertyId = created.value.property.id;
  roomTypeId = created.value.roomTypes[0]!.id;
  ratePlanId = created.value.ratePlans[0]!.id;
  await db((tx) =>
    tx.execute(
      // it was here long before any of the guests of these tests booked it
      sql`update property set state = 'live', channex_property_id = ${propertyId}, created_at = '2026-01-01T00:00:00Z' where id = ${propertyId}`,
    ),
  );
}, 60_000);

afterAll(async () => {
  await handle.close();
});

/** Every situation is about its own guests and its own messages. */
beforeEach(async () => {
  unreadable = null;
  await db(async (tx) => {
    await tx.execute(
      sql`update automation_rule set enabled = false, archived_at = now() where archived_at is null`,
    );
    await tx.execute(
      sql`update booking set mapping_state = 'unmapped' where mapping_state = 'mapped'`,
    );
  });
  await inbox((r) => r.setKillSwitch(propertyId, false));
  await getIn({});
});

describe("what a guest needs", () => {
  it("is thanked for the booking once, however far ahead it is, in their own language", async () => {
    clock.set("2026-10-01T09:00:00Z");
    await message("booking_confirmed", {
      en: "Hi {{guest.first_name}}, thanks for booking {{property.name}} from {{booking.arrival}}.",
      fr: "Bonjour {{guest.first_name}}, merci pour {{property.name}}.",
    });
    expect(await orgsWithAutomation(handle.db)).toContain(ORG);
    // ten weeks before they arrive: this one used to be sent to nobody
    const far = await book("2026-12-12", "2026-12-14", { name: "MARIE", language: "fr" });
    const near = await book("2026-10-12", "2026-10-14", { name: "Jonas" });
    expect(await run()).toEqual({ sent: 2, held: 0, skipped: 0 });
    expect(await told(far.id)).toEqual(["Bonjour Marie, merci pour Alfama Loft."]);
    expect(await told(near.id)).toEqual([
      "Hi Jonas, thanks for booking Alfama Loft from Monday, 12 October 2026.",
    ]);
    expect(await run()).toEqual({ sent: 0, held: 0, skipped: 0 });
    // AUTO-4: it names the message and the version it was written from, and it left
    const [m] = await db((tx) =>
      rawRows<{ author: string; rule: string; version: number; state: string }>(
        tx,
        sql`select author_type as author, automation_rule_name as rule, automation_rule_version as version, m.delivery_state as state
            from message m join message_thread t on t.id = m.thread_id where t.booking_id = ${far.id}`,
      ),
    );
    expect(m).toEqual({
      author: "automation",
      rule: "booking_confirmed",
      version: 1,
      state: "sent",
    });
  });

  it("reaches somebody who books an hour before they arrive: everything, one after the other", async () => {
    clock.set("2026-10-05T13:00:00Z");
    await message("access_window", "Your code is {{access.code}}.");
    await message("before_arrival", "The address is on the map.", {
      offsetDays: 3,
      atLocalTime: "10:00",
    });
    await message("booking_confirmed", "Thank you!");
    const b = await book("2026-10-05", "2026-10-06");
    await code(b.id);
    const outcomes = [];
    for (let minute = 0; minute < 6; minute++) {
      outcomes.push((await run()).sent);
      clock.advance({ minutes: 1 });
    }
    expect(outcomes.reduce((x, y) => x + y, 0)).toBe(3);
    const all = await told(b.id);
    expect(all.slice(0, 2)).toEqual(["Thank you!", "The address is on the map."]);
    expect(all[2]).toMatch(/^Your code is \d{6}\.$/);
    const [cred] = await db((tx) =>
      rawRows<{ state: string }>(
        tx,
        sql`select delivery_state as state from access_credential where booking_id = ${b.id}`,
      ),
    );
    expect(cred!.state).toBe("delivered");
  });

  it("does not wait behind a question; what is only friendly does, and follows once it is answered", async () => {
    clock.set("2026-10-15T09:00:00Z");
    const b = await book("2026-10-20", "2026-10-24");
    await code(b.id);
    await message("access_window", "Your code is {{access.code}}.");
    await message("after_arrival", "Is everything all right?", {
      offsetDays: 1,
      atLocalTime: "10:00",
    });
    clock.set("2026-10-19T14:30:00Z");
    await asks(b.id, "Is there a hairdryer?");
    expect((await run()).sent).toBe(1);
    expect(await told(b.id)).toHaveLength(1);

    clock.set("2026-10-21T09:05:00Z");
    expect(await run()).toEqual({ sent: 0, held: 1, skipped: 0 });
    expect(await runs(b.id)).toContainEqual({
      state: "held",
      why: "question",
      late: false,
      fields: [],
    });
    clock.advance({ minutes: 2 });
    await answer(b.id, "Yes, in the bathroom.");
    // it is looked at again every five minutes, not every minute
    expect(await run()).toEqual({ sent: 0, held: 0, skipped: 0 });
    clock.advance({ minutes: 4 });
    expect((await run()).sent).toBe(1);
    expect((await told(b.id)).at(-1)).toBe("Is everything all right?");
  });

  it("goes out as soon as what was missing is filled in, and is given up when it is too late", async () => {
    clock.set("2026-10-25T09:00:00Z");
    const early = await book("2026-10-27", "2026-10-29");
    const never = await book("2026-10-26", "2026-10-27");
    await message("before_arrival", "Hi {{guest.first_name}}. Parking: {{guide.parking}}", {
      offsetDays: 3,
    });
    clock.advance({ minutes: 3 });
    expect(await run()).toEqual({ sent: 0, held: 2, skipped: 0 });
    expect(await runs(early.id)).toEqual([
      { state: "held", why: "missing", late: false, fields: ["guide.parking"] },
    ]);
    // the second guest has arrived by now: nobody needs the way any more
    clock.set("2026-10-27T01:00:00Z");
    expect(await run()).toEqual({ sent: 0, held: 1, skipped: 0 });
    expect(await runs(never.id)).toEqual([
      { state: "skipped", why: "missing", late: true, fields: ["guide.parking"] },
    ]);
    await db((tx) =>
      new DrizzleGuideRepository(tx, ORG).save(
        propertyId,
        "en",
        {
          sections: [{ kind: "parking", body: "Bay 4." }],
          published: true,
        },
        null,
      ),
    );
    clock.set("2026-10-27T08:30:00Z");
    expect(await run()).toEqual({ sent: 1, held: 0, skipped: 0 });
    expect((await told(early.id))[0]).toContain("Parking: Bay 4.");
    expect(await told(never.id)).toEqual([]);
    await db((tx) => new DrizzleGuideRepository(tx, ORG).setPublished(propertyId, "en", false));
  });

  it("follows the stay to its new dates, and forgets the old ones", async () => {
    clock.set("2026-11-01T09:00:00Z");
    await message("before_arrival", "See you on {{booking.arrival}}.", {
      offsetDays: 2,
      atLocalTime: "10:00",
    });
    await message("checkout_day", "Check-out on {{booking.departure}}, {{guide.departure}}", {
      offsetDays: 1,
      atLocalTime: "18:00",
    });
    const b = await book("2026-11-04", "2026-11-06");
    clock.set("2026-11-02T10:05:00Z");
    expect((await run()).sent).toBe(1);
    fake.modifyBooking(b.remote, {
      arrivalDate: "2026-11-11",
      departureDate: "2026-11-13",
      days: nights("2026-11-11", "2026-11-13"),
    });
    await ingest();
    clock.set("2026-11-05T18:05:00Z");
    expect(await run()).toEqual({ sent: 0, held: 0, skipped: 0 });
    clock.set("2026-11-09T10:05:00Z");
    expect((await run()).sent).toBe(1);
    expect(await told(b.id)).toEqual([
      "See you on Wednesday, 4 November 2026.",
      "See you on Wednesday, 11 November 2026.",
    ]);
    // the check-out note lacks something; then the guest stays on, and nothing waits about the old day
    clock.set("2026-11-12T18:05:00Z");
    expect(await run()).toEqual({ sent: 0, held: 1, skipped: 0 });
    fake.modifyBooking(b.remote, {
      departureDate: "2026-11-20",
      days: nights("2026-11-11", "2026-11-20"),
    });
    await ingest();
    clock.advance({ minutes: 6 });
    expect(await run()).toEqual({ sent: 0, held: 0, skipped: 0 });
    expect((await runs(b.id)).map((r) => r.state)).toEqual(["sent", "sent"]);
  });

  it("is a new door code whenever there is one, and never one the door does not know", async () => {
    clock.set("2026-11-14T09:00:00Z");
    await message("access_window", "Code {{access.code}}");
    const b = await book("2026-11-16", "2026-11-18");
    const first = await code(b.id, false);
    clock.set("2026-11-15T14:30:00Z");
    expect(await run()).toEqual({ sent: 0, held: 0, skipped: 0 });
    // somebody sets it on the door, later than the guest was meant to hear about it
    await onTheDoor(b.id);
    expect((await run()).sent).toBe(1);
    clock.set("2026-11-17T21:40:00Z");
    const at = { propertyId, bookingId: b.id, unitId: null };
    expect(await db((tx) => replaceCode(deps(), tx, ORG, at, null))).toBe(true);
    expect((await run()).sent).toBe(0);
    const second = await onTheDoor(b.id);
    expect(second).not.toBe(first);
    // at a quarter to ten at night, because they are standing at the door
    expect((await run()).sent).toBe(1);
    expect(await told(b.id)).toEqual([`Code ${first}`, `Code ${second}`]);
  });

  it("is the code of the place where everybody has the same, and the new one when it changes", async () => {
    clock.set("2026-11-20T09:00:00Z");
    await getIn({ way: "fixed", code: "C 4711" });
    await message("access_window", "Code {{access.code}}");
    const there = await book("2026-11-21", "2026-11-24");
    const later = await book("2026-11-28", "2026-11-30");
    for (const b of [there, later]) await code(b.id, false);
    clock.set("2026-11-20T14:30:00Z");
    expect((await run()).sent).toBe(1);
    // on their second evening the host has another one engraved
    clock.set("2026-11-22T20:00:00Z");
    await getIn({ way: "fixed", code: "C 2580" });
    expect((await run()).sent).toBe(1);
    expect(await told(there.id)).toEqual(["Code C 4711", "Code C 2580"]);
    // whoever has not been told anything yet hears the new one, at their own time
    expect(await told(later.id)).toEqual([]);
    clock.set("2026-11-27T14:30:00Z");
    expect((await run()).sent).toBe(1);
    expect(await told(later.id)).toEqual(["Code C 2580"]);
  });

  it("is told again when the days change, for the code they know opens on others now", async () => {
    clock.set("2026-12-01T09:00:00Z");
    await message("access_window", "Code {{access.code}} until {{booking.departure}}");
    const b = await book("2026-12-02", "2026-12-04");
    const known = await code(b.id);
    clock.set("2026-12-01T14:30:00Z");
    expect((await run()).sent).toBe(1);
    // one more night: the same moment has passed, so nobody writes again
    fake.modifyBooking(b.remote, {
      departureDate: "2026-12-05",
      days: nights("2026-12-02", "2026-12-05"),
    });
    await ingest();
    expect(await code(b.id)).toBe(known);
    expect((await run()).sent).toBe(0);
    // a week later instead: they were told the wrong days
    fake.modifyBooking(b.remote, {
      arrivalDate: "2026-12-09",
      departureDate: "2026-12-12",
      days: nights("2026-12-09", "2026-12-12"),
    });
    await ingest();
    expect(await code(b.id)).toBe(known);
    clock.set("2026-12-08T14:30:00Z");
    expect((await run()).sent).toBe(1);
    expect(await told(b.id)).toEqual([
      `Code ${known} until Friday, 4 December 2026`,
      `Code ${known} until Saturday, 12 December 2026`,
    ]);
  });

  it("tells whoever is let in who does it, and says nothing of codes", async () => {
    clock.set("2026-12-14T09:00:00Z");
    await getIn({
      way: "met",
      notes: { en: "Rui waits for you at the door.", fr: "Rui vous attend devant la porte." },
    });
    await message("access_window", {
      en: "Your code: {{access.code}}\nFrom {{property.check_in_time}}\n{{unit.access_instructions?}}",
      fr: "Votre code : {{access.code}}\nDès {{property.check_in_time}}\n{{unit.access_instructions?}}",
    });
    const b = await book("2026-12-15", "2026-12-17", { language: "fr" });
    expect(await db((tx) => planAccess(deps(), tx, ORG, { propertyId }))).toEqual({
      issued: 0,
      moved: 0,
      revoked: 0,
    });
    clock.set("2026-12-14T14:30:00Z");
    expect((await run()).sent).toBe(1);
    expect(await told(b.id)).toEqual(["Dès 15:00\nRui vous attend devant la porte."]);
  });

  it("waits, and says for what, while nobody has said how guests get in", async () => {
    clock.set("2027-01-04T09:00:00Z");
    await getIn();
    await message("access_window", "Code {{access.code}}");
    const b = await book("2027-01-05", "2027-01-07");
    await db((tx) => planAccess(deps(), tx, ORG, { propertyId }));
    clock.set("2027-01-04T14:30:00Z");
    expect(await run()).toEqual({ sent: 0, held: 0, skipped: 0 });
    const step = async () =>
      (await db((tx) => guestJourney({ tx, orgId: ORG, crypto, clock }, b.id)))!.messages[0]!.step;
    expect(await step()).toEqual({ do: "expect", why: "no_way_in" });
    await getIn({});
    expect(await step()).toEqual({ do: "expect", why: "code_not_set" });
    // the host says it at last, and the guest hears it within the minute
    await getIn({ way: "fixed", code: "1949" });
    expect((await run()).sent).toBe(1);
    expect(await told(b.id)).toEqual(["Code 1949"]);
  });

  it("still comes a week after they have left, when the host wants it then", async () => {
    clock.set("2026-10-06T09:00:00Z");
    const b = await book("2026-10-07", "2026-10-08");
    await message("after_departure", "How was it?", { offsetDays: 7, atLocalTime: "11:00" });
    clock.set("2026-10-15T09:30:00Z");
    expect((await run()).sent).toBe(0);
    clock.set("2026-10-15T10:30:00Z");
    expect((await run()).sent).toBe(1);
    expect(await told(b.id)).toEqual(["How was it?"]);
    // the review page counts who was asked, and who then left a review
    const asked = () => journey((r) => r.askedAfterwards("2026-10-15T10:00:00Z"));
    expect(await asked()).toEqual({ asked: 1, reviewed: 0 });
    await inbox((r) =>
      r.upsertReview(
        propertyId,
        {
          id: "review-1",
          bookingId: b.remote,
          rating: 9,
          text: "Lovely.",
          ota: "BookingCom",
          insertedAt: nowIso(),
        },
        nowIso(),
      ),
    );
    expect(await asked()).toEqual({ asked: 1, reviewed: 1 });
  });
});

describe("what nobody should get", () => {
  it("thanks for a booking they made long before their channel was connected", async () => {
    clock.set("2026-10-08T09:00:00Z");
    await message("booking_confirmed", "Thank you!");
    await message("before_arrival", "On your way?", { offsetDays: 1 });
    const all = [];
    for (const day of [10, 12, 14, 16])
      all.push(
        await book(`2026-10-${String(day)}`, `2026-10-${String(day + 1)}`, { otaName: "Vrbo" }),
      );
    expect(await run()).toEqual({ sent: 0, held: 0, skipped: 0 });
    // the way to the place is something else: they need it like everybody
    clock.set("2026-10-09T10:00:00Z");
    expect((await run()).sent).toBe(1);
    expect(await told(all[0]!.id)).toEqual(["On your way?"]);
  });

  it("thanks for a booking that is older than its place here", async () => {
    const since = (iso: string) =>
      db((tx) => tx.execute(sql`update property set created_at = ${iso} where id = ${propertyId}`));
    clock.set("2026-10-08T12:00:00Z");
    await message("booking_confirmed", "Thank you!");
    await since("2026-10-08T12:30:00Z");
    const old = await book("2026-11-02", "2026-11-04");
    clock.set("2026-10-08T13:00:00Z");
    const fresh = await book("2026-11-05", "2026-11-07");
    expect(await run()).toEqual({ sent: 1, held: 0, skipped: 0 });
    expect([await told(old.id), await told(fresh.id)]).toEqual([[], ["Thank you!"]]);
    await since("2026-01-01T00:00:00Z");
  });

  it("how was your stay, after a stay that went wrong or never happened", async () => {
    clock.set("2026-10-09T12:00:00Z");
    await message("after_departure", "How was it?", { offsetDays: 1, atLocalTime: "11:00" });
    const unhappy = await book("2026-10-10", "2026-10-12");
    const absent = await book("2026-10-10", "2026-10-12");
    const fine = await book("2026-10-10", "2026-10-12");
    clock.set("2026-10-11T09:00:00Z");
    await asks(unhappy.id, "The heating does not work and it is freezing, this is unacceptable");
    await answer(unhappy.id, "We are on our way.");
    await db((tx) =>
      tx.execute(sql`insert into stay_state (booking_room_id, org_id, booking_id, state)
        select id, org_id, booking_id, 'no_show' from booking_room where booking_id = ${absent.id}
        on conflict (booking_room_id) do update set state = 'no_show'`),
    );
    clock.set("2026-10-13T10:05:00Z");
    expect(await run()).toEqual({ sent: 1, held: 0, skipped: 1 });
    expect(await told(fine.id)).toEqual(["How was it?"]);
    expect(await runs(unhappy.id)).toMatchObject([{ state: "skipped", why: "had_problem" }]);
    expect(await told(absent.id)).toEqual([]);
  });

  it("more than one friendly message a day", async () => {
    clock.set("2026-10-16T12:00:00Z");
    const b = await book("2026-10-17", "2026-10-25");
    await message("after_arrival", "All right?", { offsetDays: 2, atLocalTime: "09:00" });
    await message("mid_stay", "Half way!", { atLocalTime: "09:30" });
    await message("after_arrival", "A tip for tonight", { offsetDays: 2, atLocalTime: "09:10" });
    clock.set("2026-10-19T08:15:00Z");
    expect((await run()).sent).toBe(1);
    clock.advance({ minutes: 1 });
    expect(await run()).toEqual({ sent: 0, held: 1, skipped: 0 });
    // the second one of that day follows the next morning, while it still makes sense
    clock.set("2026-10-20T08:05:00Z");
    expect((await run()).sent).toBe(1);
    expect(await told(b.id)).toEqual(["All right?", "A tip for tonight"]);
  });

  it("anything while the place is stopped; what is still of use follows when it goes on", async () => {
    clock.set("2026-10-17T12:00:00Z");
    await message("booking_confirmed", "Thank you!");
    await inbox((r) => r.setKillSwitch(propertyId, true));
    const b = await book("2026-10-28", "2026-10-29");
    expect(await run()).toEqual({ sent: 0, held: 1, skipped: 0 });
    expect(await runs(b.id)).toMatchObject([{ state: "held", why: "stopped" }]);
    await inbox((r) => r.setKillSwitch(propertyId, false));
    clock.advance({ minutes: 5 });
    expect((await run()).sent).toBe(1);
  });

  it("a message whose moment was over before it was switched on, unless the host wants it", async () => {
    clock.set("2026-10-18T12:00:00Z");
    const b = await book("2026-10-19", "2026-10-21");
    const id = await message("before_arrival", "Coming?", {
      offsetDays: 1,
      atLocalTime: "09:00",
      since: "2026-10-18T14:00:00Z",
    });
    clock.set("2026-10-18T14:05:00Z");
    expect(await run()).toEqual({ sent: 0, held: 0, skipped: 0 });
    await journey((r) => r.setEnabled(id, true, null));
    expect((await run()).sent).toBe(1);
    expect(await told(b.id)).toEqual(["Coming?"]);
  });

  it("one more night that is taken", async () => {
    clock.set("2026-11-20T09:00:00Z");
    const alone = await book("2026-11-24", "2026-11-26");
    const followed = await book("2026-11-28", "2026-11-30");
    await book("2026-11-30", "2026-12-01");
    await db((tx) =>
      tx.execute(
        sql`update availability_day set available = case when date in ('2026-11-26', '2026-11-27') then 1 else 0 end
            where room_type_id = ${roomTypeId} and date between '2026-11-24' and '2026-11-30'`,
      ),
    );
    await message("checkout_day", "Stay one more night?", {
      offsetDays: 1,
      atLocalTime: "12:00",
      conditions: { freeAfter: true },
    });
    clock.set("2026-11-25T12:05:00Z");
    expect(await run()).toMatchObject({ sent: 1 });
    clock.set("2026-11-29T12:05:00Z");
    expect(await run()).toMatchObject({ sent: 0, skipped: 1 });
    expect(await told(alone.id)).toEqual(["Stay one more night?"]);
    expect(await runs(followed.id)).toMatchObject([{ state: "skipped", why: "not_free" }]);
  });
});

describe("whatever goes wrong", () => {
  it("one guest's message that cannot be written holds up nobody else, and is tried again", async () => {
    clock.set("2026-10-22T12:00:00Z");
    await message("booking_confirmed", "Hello {{guest.first_name}}");
    const broken = await book("2026-11-02", "2026-11-03", { name: "Broken" });
    const well = await book("2026-11-02", "2026-11-03", { name: "Well" });
    unreadable = "Broken";
    expect(await run()).toEqual({ sent: 1, held: 1, skipped: 0 });
    expect(await told(well.id)).toEqual(["Hello Well"]);
    expect(await runs(broken.id)).toMatchObject([{ state: "held", why: "error" }]);
    unreadable = null;
    clock.advance({ minutes: 5 });
    expect((await run()).sent).toBe(1);
    expect(await told(broken.id)).toEqual(["Hello Broken"]);
  });

  it("a guest without a name or an address is not called Guest, and their message waits for one", async () => {
    clock.set("2026-10-22T14:00:00Z");
    await message("booking_confirmed", "Hi {{guest.first_name}},\n\nthank you!");
    const b = await book("2026-11-05", "2026-11-06", {
      name: "Guest",
      otaName: "Website",
      email: null,
    });
    expect(await run()).toEqual({ sent: 0, held: 1, skipped: 0 });
    expect(await runs(b.id)).toMatchObject([{ why: "missing", fields: ["guest.email"] }]);
    await db((tx) =>
      tx.execute(
        sql`update guest set email_enc = 's:late@example.com' where id = (select guest_id from booking where id = ${b.id})`,
      ),
    );
    clock.advance({ minutes: 5 });
    expect((await run()).sent).toBe(1);
    expect(mails.at(-1)).toEqual({ to: "late@example.com", body: "Hi,\n\nthank you!" });
  });

  // PGlite has one connection: two transactions at once need the real thing
  it.skipIf(!process.env.TEST_DATABASE_URL && !process.env.DATABASE_URL)(
    "two looks at the same minute send it once, and two deliveries carry it once",
    async () => {
      clock.set("2026-10-23T12:00:00Z");
      await message("booking_confirmed", "Only once");
      const b = await book("2026-11-07", "2026-11-08");
      const before = fake.ledger.messagesSent.length;
      const ticks = await Promise.all([run(), run(), run()]);
      expect(ticks.reduce((n, r) => n + r.sent, 0)).toBe(1);
      expect(await told(b.id)).toEqual(["Only once"]);
      expect(fake.ledger.messagesSent.length - before).toBe(1);

      await answer(b.id, "See you soon");
      const carried = await Promise.all([
        deliverOutbound(deps(), ORG),
        deliverOutbound(deps(), ORG),
        deliverOutbound(deps(), ORG),
      ]);
      expect(carried.reduce((n, r) => n + r.sent, 0)).toBe(1);
      expect(fake.ledger.messagesSent.length - before).toBe(2);
    },
  );
});

describe("somebody who writes", () => {
  const writes = async (
    body: string,
    kind: "inquiry" | "booking",
    language?: string,
  ): Promise<string> => {
    const id = Id.next();
    await db(async (tx) => {
      await tx.insert(schema.messageThread).values({
        id,
        orgId: ORG,
        propertyId,
        providerThreadId: `t-${id}`,
        provider: "airbnb",
        kind,
        state: "open",
        guestNameEnc: "s:Lena Vogt",
        guestLanguage: language ?? null,
      });
      await new DrizzleMessagingRepository(tx, ORG, crypto).addInboundGuestMessage(
        id,
        body,
        nowIso(),
      );
    });
    return id;
  };
  const said = (threadId: string) =>
    db(async (tx) =>
      (
        await rawRows<{ body: string }>(
          tx,
          sql`select body_enc as body from message where thread_id = ${threadId} and direction = 'outbound' order by sent_at`,
        )
      ).map((m) => m.body.slice(2)),
    );

  it("is told at night that everybody is asleep, once a night, and by day thanked for asking", async () => {
    await message("message_outside_hours", "We answer in the morning, {{guest.first_name}}.", {
      quietHours: { from: "22:00", to: "08:00" },
    });
    await message("inquiry_received", {
      en: "Thank you for asking about {{property.name}}!",
      de: "Danke für Ihre Frage zu {{property.name}}!",
    });
    clock.set("2026-10-24T09:00:00Z");
    const day = await writes("Hallo, ist die Wohnung im Dezember noch frei?", "inquiry");
    expect((await run()).sent).toBe(1);
    // an inquiry has no booking, and still the place has its name and the guest their language
    expect(await said(day)).toEqual(["Danke für Ihre Frage zu Alfama Loft!"]);
    clock.advance({ minutes: 1 });
    expect((await run()).sent).toBe(0);

    clock.set("2026-10-24T22:30:00Z");
    const night = await writes("Is it still free in December?", "inquiry");
    expect((await run()).sent).toBe(1);
    expect(await said(night)).toEqual(["We answer in the morning, Lena."]);
    clock.advance({ minutes: 20 });
    await inbox((r) => r.addInboundGuestMessage(night, "And is there a lift?", nowIso()));
    expect((await run()).sent).toBe(0);
    // it answers nothing: the conversation still waits for a person
    const [t] = await db((tx) =>
      rawRows<{ waits: boolean }>(
        tx,
        sql`select answer_needed as waits from message_thread where id = ${night}`,
      ),
    );
    expect(t!.waits).toBe(true);
  });
});

describe("the journey of one guest", () => {
  const conditions: RuleConditions = {};
  it("shows what went out and what is still to come, and a person can send, drop and take back", async () => {
    clock.set("2026-10-26T09:00:00Z");
    const jd = (tx: Tx) => ({ tx, orgId: ORG, crypto, clock });
    const b = await book("2026-11-10", "2026-11-14", { name: "Rosa" });
    await message("booking_confirmed", "Thank you {{guest.first_name}}!", { conditions });
    const way = await message("before_arrival", "The way: {{guide.arrival}}", { offsetDays: 3 });
    const tip = await message("after_arrival", "All right?", { offsetDays: 1 });
    await message("access_window", "Code {{access.code}}");
    await message("booking_cancelled", "What a pity.");
    await run();
    const plan = (await db((tx) => guestJourney(jd(tx), b.id)))!;
    expect(
      plan.messages.map((m) => [m.message.trigger, m.run?.state ?? null, m.step?.do ?? null]),
    ).toEqual([
      ["booking_confirmed", "sent", null],
      ["before_arrival", null, "wait"],
      ["access_window", null, "expect"],
      ["after_arrival", null, "wait"],
    ]);
    // what is missing shows long before the message is due
    expect(plan.messages[1]).toMatchObject({ missing: ["guide.arrival"], locale: "en" });
    expect(plan.messages[0]).toMatchObject({ text: "Thank you Rosa!" });

    const now = (id: string) => db((tx) => sendAutomaticNow(jd(tx), id, b.id));
    expect(await now(way)).toEqual({ done: false, why: "missing", fields: ["guide.arrival"] });
    expect(await now(tip)).toMatchObject({ done: true });
    expect(await now(tip)).toEqual({ done: false, why: "sent" });
    await deliverOutbound(deps(), ORG);
    expect(await told(b.id)).toEqual(["Thank you Rosa!", "All right?"]);

    const drop = (id: string, on: boolean) => db((tx) => dropAutomatic(jd(tx), id, b.id, on));
    expect(await drop(way, true)).toBe(true);
    expect(await drop(tip, true)).toBe(false);
    clock.set("2026-11-07T10:05:00Z");
    expect(await run()).toEqual({ sent: 0, held: 0, skipped: 0 });
    expect(await runs(b.id)).toContainEqual({
      state: "skipped",
      why: "by_hand",
      late: false,
      fields: [],
    });
    expect(await drop(way, false)).toBe(true);
    expect(await run()).toEqual({ sent: 0, held: 1, skipped: 0 });
  });

  it("can be read before anybody has booked", async () => {
    clock.set("2026-10-26T09:00:00Z");
    await message("booking_confirmed", {
      en: "Thank you {{guest.first_name}}!",
      fr: "Merci {{guest.first_name}} !",
    });
    await message("access_window", "Code {{access.code}}, bill {{booking.balance}}");
    await message("before_arrival", "Hills: {{guide.heating}}", { offsetDays: 3 });
    const plan = (await db((tx) =>
      guestJourney(
        { tx, orgId: ORG, crypto, clock },
        { propertyId: null, name: "Léa", language: "fr" },
      ),
    ))!;
    expect(plan).toMatchObject({ invented: true, stay: { arrivalDate: "2026-11-01" } });
    expect(plan.messages.map((m) => [m.text, m.missing, m.step?.do])).toEqual([
      ["Merci Léa !", [], "send"],
      ["Hills: {{guide.heating}}", ["guide.heating"], "wait"],
      ["Code ••••••, bill €120.00", [], "wait"],
    ]);
  });
});

describe("before a message is switched on", () => {
  const jd = (tx: Tx) => ({ tx, orgId: ORG, crypto, clock });
  const draft = async (id: string) => (await journey((r) => r.message(id)))!;

  it("it is tried on the guests of the last weeks, with what it lacks and who comes next", async () => {
    clock.set("2026-12-01T09:00:00Z");
    // a month of guests: one speaks Polish, one stayed a single night, one came through Vrbo's import
    const gone = [
      await book("2026-12-03", "2026-12-05", { language: "de" }),
      await book("2026-12-06", "2026-12-08", { language: "pl" }),
      await book("2026-12-09", "2026-12-10"),
    ];
    const there = await book("2026-12-20", "2026-12-23", { name: "Ines" });
    const later = await book("2026-12-28", "2026-12-30", { name: "Joao" });
    clock.set("2026-12-21T12:00:00Z");
    const id = await message(
      "after_arrival",
      { en: "All right? {{guide.emergency_phone}}", de: "Alles gut?" },
      { offsetDays: 1, atLocalTime: "10:00" },
    );
    const trial = (await db(async (tx) => tryMessage(jd(tx), await draft(id))))!;
    expect(trial).toMatchObject({
      days: 30,
      guests: 3,
      read: 3,
      complete: 1,
      missing: [{ field: "guide.emergency_phone", guests: 2, places: [{ id: propertyId }] }],
      without: [{ why: "too_short", guests: 1 }],
      languages: expect.arrayContaining([
        { language: "de", guests: 1, written: true },
        { language: "pl", guests: 1, written: false },
        { language: "en", guests: 1, written: true },
      ]) as unknown,
      next: [{ bookingId: later.id, name: expect.stringMatching(/^Joao Silva/) as unknown }],
      passed: [{ bookingId: there.id }],
    });
    expect(gone).toHaveLength(3);
    // those that answer somebody who writes have no such day
    const night = await message("message_outside_hours", "Asleep.");
    expect(await db(async (tx) => tryMessage(jd(tx), await draft(night)))).toBeNull();
  });

  it("guests whose moment has passed and who can still use it are named", async () => {
    clock.set("2026-12-21T09:00:00Z");
    const soon = await book("2026-12-24", "2026-12-27", { name: "Vera" });
    await book("2027-01-10", "2027-01-12");
    const way = await message("before_arrival", "The way", { offsetDays: 7 });
    const thanks = await message("booking_confirmed", "Thanks", {
      conditions: { providers: ["airbnb"] },
    });
    clock.advance({ minutes: 5 });
    const both = [await draft(way), await draft(thanks)];
    expect(await db((tx) => momentPassed(jd(tx), both))).toEqual([
      {
        messageId: way,
        bookingId: soon.id,
        name: expect.stringMatching(/^Vera Silva/) as unknown,
      },
    ]);
    await run();
    expect(await db((tx) => momentPassed(jd(tx), both))).toEqual([]);
  });
});
