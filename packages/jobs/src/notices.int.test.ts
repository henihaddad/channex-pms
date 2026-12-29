import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  bookingNotTaken,
  createProperty,
  FakeClock,
  Id,
  ingestProperty,
  LocalDate,
  localToInstant,
  noticePath,
  noticeText,
  type Crypto,
  type DomainEvent,
  type Mailer,
  type PushMessage,
  type PushOutcome,
  type PushPayload,
  type PushTarget,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  BookingRepositoryPerCall,
  drainOutbox,
  DrizzleAnalyticsRepository,
  DrizzleCleaningRepository,
  DrizzleGuestRepository,
  DrizzleMessagingRepository,
  DrizzleNoticeRepository,
  DrizzleOperationsRepository,
  DrizzlePropertyRepository,
  DrizzlePushRepository,
  DrizzleRepairRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
  type Tx,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import { recomputeAvailability } from "./availability.js";
import { watchBarredGuests } from "./barred-guests.js";
import { syncRequests, syncThreads } from "./messaging.js";
import { moveStay } from "./moves.js";
import {
  forgetOldNotices,
  lookForNews,
  orgsToTell,
  sendNoticeMails,
  sendPushes,
  tellPeople,
  type NoticeDeps,
} from "./notices.js";
import { replanOperations } from "./operations.js";

/**
 * Notices (spec 09 §9.11), from what is written to what a phone shows. The clock starts at the
 * real hour, because the rows a look reads carry the database's own time.
 */
let handle: DbHandle;
const ORG = Id.next();
const log = createLogger({ level: "silent", service: "test" });
const clock = new FakeClock(new Date().toISOString());
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const fake = new FakeProvider({ seed: 5, rules: [] });
fake.nowSource = () => clock.now().toString();

const mails: Array<Parameters<Mailer["send"]>[0]> = [];
const pushed: Array<{ to: string; urgent: boolean; push: PushPayload }> = [];
let answer: (to: PushTarget) => PushOutcome = () => "sent";
let deps: NoticeDeps;

/** Who works here. */
const MAYA = Id.next(); // owner
const TOM = Id.next(); // reservations, the first place only
const RUI = Id.next(); // cleaner
const INES = Id.next(); // coordinates the cleaning
const NAMES: Record<string, string> = {
  [MAYA]: "Maya",
  [TOM]: "Tom",
  [RUI]: "Rui",
  [INES]: "Ines",
};
const LOUD = { quiet: { on: false, from: "21:00", to: "07:00" } };

let loft: { id: string; roomTypeId: string; ratePlanId: string; unitId: string };
let flat: typeof loft;

const org = <T>(fn: (tx: Tx) => Promise<T>) => asSystem(handle.db, ORG, fn);
const as = <T>(userId: string, fn: (tx: Tx) => Promise<T>) =>
  withTenant(handle.db, { orgId: ORG, actor: { type: "user", id: userId } }, fn);
const day = (plus: number): string => clock.today("Europe/Lisbon").plusDays(plus).toString();

/** What stands in everybody's list: "Maya booking_new". */
const told = async (): Promise<string[]> =>
  (
    await org((tx) =>
      rawRows<{ user_id: string; kind: string }>(
        tx,
        sql`select user_id, kind from notification where settled_at is null order by created_at, id`,
      ),
    )
  )
    .map((r) => `${NAMES[r.user_id]!} ${r.kind}`)
    .sort();
const clear = (): Promise<unknown> =>
  org(async (tx) => {
    // kept, so that what was told is not told again
    await tx.execute(
      sql`update notification set seen_at = now(), settled_at = now(), push_at = null, mail_at = null, mailed_at = null`,
    );
    mails.length = 0;
    pushed.length = 0;
  });

/** Everything the channel has is taken in, and the cleaning plan follows. */
async function ingest(propertyId: string): Promise<void> {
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
  const events: DomainEvent[] = [];
  await withoutTenant(handle.db, (tx) =>
    drainOutbox(tx, { publish: async (e) => void events.push(e) }, 500),
  );
  for (const e of events)
    if (e.type === "booking.revision_applied")
      await replanOperations({ db: handle.db, clock, crypto, log }, e);
}

async function book(
  place: typeof loft,
  from: number,
  nights: number,
  guest = "Clara",
): Promise<string> {
  const sent = fake.emitBooking({
    propertyId: place.id,
    roomTypeId: place.roomTypeId,
    ratePlanId: place.ratePlanId,
    arrivalDate: day(from),
    departureDate: day(from + nights),
    days: Object.fromEntries(Array.from({ length: nights }, (_, i) => [day(from + i), 12_000])),
    customer: { name: guest, surname: "Vidal", email: `${guest.toLowerCase()}@example.com` },
  });
  await ingest(place.id);
  const [b] = await org((tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`select id from booking where channex_booking_id = ${sent.bookingId}`,
    ),
  );
  return b!.id;
}

/** What guests wrote on the channel arrives. */
const hear = (propertyId: string) =>
  syncThreads(
    { provider: fake, db: handle.db, clock, crypto, log, mailer: deps.mailer },
    { orgId: ORG, propertyId },
  );

const tomAnswers = (threadId: string) =>
  as(TOM, (tx) =>
    new DrizzleMessagingRepository(tx, ORG, crypto).queueGuestMessage(threadId, {
      authorType: "staff",
      authorId: TOM,
      body: "Right in front of the house.",
      sentAt: clock.now().toString(),
    }),
  );

async function place(title: string): Promise<typeof loft> {
  const r = await org((tx) =>
    createProperty(
      {
        repo: new DrizzlePropertyRepository(tx, ORG),
        clock,
        orgId: ORG,
        horizonDays: 60,
        webhookCredentials: async () => ({ token: `tok-${title}`, secretSealed: "s:x" }),
      },
      { title, kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
    ),
  );
  if (!r.ok) throw r.error;
  const { property, roomTypes, ratePlans, units } = r.value;
  await org((tx) =>
    tx.execute(
      sql`update property set state = 'live', channex_property_id = id where id = ${property.id}`,
    ),
  );
  return {
    id: property.id,
    roomTypeId: roomTypes[0]!.id,
    ratePlanId: ratePlans[0]!.id,
    unitId: units[0]!.id,
  };
}

/** A phone of theirs, signed in now. */
const phone = async (userId: string, name: string): Promise<void> =>
  withoutTenant(handle.db, async (tx) => {
    const sessionId = Id.next();
    await tx.insert(schema.session).values({
      id: sessionId,
      userId,
      refreshHash: `r-${name}`,
      deviceFingerprint: name,
      expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    });
    await new DrizzlePushRepository(tx, crypto).add({
      userId,
      sessionId,
      target: { endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, p256dh: "k", auth: "a" },
      name,
    });
  });

beforeAll(async () => {
  handle = await createTestDb();
  deps = {
    db: handle.db,
    clock,
    crypto,
    log,
    appUrl: "https://app.example.com",
    mailer: {
      send: async (m) => {
        mails.push(m);
      },
    },
    push: {
      newKey: async () => ({ publicKey: "pub", privateKey: "priv" }),
      send: async (to: PushTarget, m: PushMessage) => {
        const outcome = answer(to);
        if (outcome === "sent")
          pushed.push({
            to: to.endpoint.split("/").at(-1)!,
            urgent: m.urgent,
            push: JSON.parse(m.payload) as PushPayload,
          });
        return outcome;
      },
    },
  };
  await withoutTenant(handle.db, async (tx) => {
    await tx.insert(schema.organization).values({
      id: ORG,
      name: "Saudade Stays",
      slug: "o-notices",
      country: "PT",
      defaultCurrency: "EUR",
      // not a new customer: its past is no news
      createdAt: "2026-01-01T00:00:00Z",
    });
    for (const [id, name] of Object.entries(NAMES))
      await tx.insert(schema.user).values({
        id,
        email: `${name.toLowerCase()}@example.com`,
        name,
        locale: name === "Rui" ? "fr" : "en",
      });
  });
  loft = await place("Alfama Loft");
  flat = await place("Foz Beach Flat");
  await org(async (tx) => {
    const grant = (subjectId: string, roleKey: string, on?: string) => ({
      id: Id.next(),
      orgId: ORG,
      subjectType: "user",
      subjectId,
      roleKey,
      scopeType: on ? "property" : "organization",
      scopeId: on ?? ORG,
    });
    await tx
      .insert(schema.grant)
      .values([
        grant(MAYA, "org_owner"),
        grant(TOM, "reservations_agent", loft.id),
        grant(RUI, "cleaner"),
        grant(INES, "ops_coordinator"),
      ]);
    const repo = new DrizzleNoticeRepository(tx, ORG, crypto);
    for (const id of Object.keys(NAMES)) await repo.saveSettings(id, LOUD as never);
  });
  // the first look starts the watch
  expect(await lookForNews(deps, ORG)).toBe(0);
});
afterAll(() => handle.close());
/** Each case starts with nothing new and nobody told of anything. */
afterEach(async () => {
  answer = () => "sent";
  await lookForNews(deps, ORG);
  await clear();
});

describe("a look", () => {
  it("tells a booking from a channel to the people who look after bookings there, once", async () => {
    await book(loft, 20, 3);
    expect(await lookForNews(deps, ORG)).toBe(2);
    expect(await told()).toEqual(["Maya booking_new", "Tom booking_new"]);
    // a second look, or the same event delivered twice, says nothing new
    expect(await lookForNews(deps, ORG)).toBe(0);
    await clear();
    await book(flat, 20, 3);
    await lookForNews(deps, ORG);
    // Tom works at the loft only
    expect(await told()).toEqual(["Maya booking_new"]);
  });

  it("hears two looks at the same moment as one", async () => {
    await book(loft, 30, 2);
    const both = await Promise.all([lookForNews(deps, ORG), lookForNews(deps, ORG)]);
    expect(both.sort()).toEqual([0, 2]);
  });

  it("puts many bookings of one look on one line", async () => {
    for (let i = 0; i < 4; i++) await book(flat, 24 + 4 * i, 2, `Guest${String(i)}`);
    await lookForNews(deps, ORG);
    expect(await told()).toEqual(["Maya bookings_new"]);
    const [n] = await org((tx) =>
      rawRows<{ facts: { count: number } }>(
        tx,
        sql`select facts from notification where settled_at is null`,
      ),
    );
    expect(n!.facts.count).toBe(4);
    // told as one of four, they are not told again on their own
    expect(await lookForNews(deps, ORG)).toBe(0);
  });

  it("tells of rooms booked twice at once, until one of the guests has another place", async () => {
    await book(loft, 95, 2);
    await lookForNews(deps, ORG);
    await clear();
    const last = await book(loft, 96, 3, "Iris");
    // the worker counts the rooms again with every booking
    const now = clock.now().epochMilliseconds;
    await org((tx) =>
      recomputeAvailability(tx, ORG, loft.roomTypeId, day(96), day(98), now, "booking"),
    );
    await lookForNews(deps, ORG);
    expect(await told()).toEqual([
      "Maya booking_new",
      "Maya double_booked",
      "Tom booking_new",
      "Tom double_booked",
    ]);
    const double = (userId: string) =>
      org(async (tx) => {
        const repo = new DrizzleNoticeRepository(tx, ORG, crypto);
        const [reader] = await repo.people([userId]);
        return (await repo.list(reader!, { limit: 10 })).find((n) => n.kind === "double_booked")!;
      });
    const n = await double(MAYA);
    expect(noticePath(n, n.propertyId, () => true)).toBe(`/reservations/${last}/move`);
    expect(noticeText(n, n.names, "en", now).title).toBe("Booked twice: Alfama Loft");
    // the one night both are there
    expect([n.facts.from, n.facts.to]).toEqual([day(96), day(97)]);
    // told once, however often somebody looks
    expect(await lookForNews(deps, ORG)).toBe(0);

    const moved = await as(MAYA, (tx) =>
      moveStay({ db: handle.db, clock, crypto, log }, tx, ORG, {
        bookingId: last,
        roomTypeId: flat.roomTypeId,
        by: MAYA,
      }),
    );
    expect(moved.ok).toBe(true);
    await lookForNews(deps, ORG);
    expect((await double(MAYA)).settledAt).not.toBeNull();
    expect((await double(TOM)).settledAt).not.toBeNull();
  });

  it("tells of a booking that could not be read at once, until it is in", async () => {
    await lookForNews(deps, ORG);
    await clear();
    const raise = (tx: Tx) => {
      const alert = bookingNotTaken({
        ...{ propertyId: loft.id, propertyTitle: "Alfama Loft" },
        booking: {
          ...{ revisionId: "odd-1", bookingId: "odd", status: "new", reason: "no currency" },
          ...{ otaName: "Booking.com", arrivalDate: day(40), departureDate: day(42) },
        },
      });
      return new DrizzleAnalyticsRepository(tx, ORG).raise([alert], day(0));
    };
    await org(raise);
    await lookForNews(deps, ORG);
    // a row on the feed at once, whatever the hour: every other channel still sells the nights
    expect(await told()).toEqual(["Maya booking_unread", "Tom booking_unread"]);
    const mine = () =>
      org(async (tx) => {
        const repo = new DrizzleNoticeRepository(tx, ORG, crypto);
        const [reader] = await repo.people([MAYA]);
        return (await repo.list(reader!, { limit: 10 })).find((n) => n.kind === "booking_unread")!;
      });
    const n = await mine();
    const { title } = noticeText(n, n.names, "en", clock.now().epochMilliseconds);
    expect(title).toBe("A booking is missing here: Alfama Loft");
    expect(noticePath(n, n.propertyId, () => true)).toBe(
      `/calendar?propertyId=${loft.id}&from=${day(40)}`,
    );
    // the feed is read every minute; this is said once
    await org(raise);
    expect(await lookForNews(deps, ORG)).toBe(0);

    await org((tx) =>
      new DrizzleAnalyticsRepository(tx, ORG).resolveStale("booking_not_taken", [], loft.id),
    );
    await lookForNews(deps, ORG);
    expect((await mine()).settledAt).not.toBeNull();
  });

  it("tells of a guest who is not wanted back, and not to whoever has just said so (GST-5)", async () => {
    const coming = await book(loft, 110, 2, "Olaf");
    await lookForNews(deps, ORG);
    await clear();
    const guests = <T>(work: (g: DrizzleGuestRepository, person: string) => Promise<T>) =>
      as(MAYA, async (tx) => {
        const repo = new DrizzleGuestRepository(tx, ORG, crypto);
        const [b] = await rawRows<{ guest: string }>(
          tx,
          sql`select guest_id as guest from booking where id = ${coming}`,
        );
        const done = await work(repo, (await repo.personOf(b!.guest))!);
        await watchBarredGuests(tx, ORG, { clock, crypto });
        return done;
      });
    // they are on their way already, and she knows that
    await guests((g, person) =>
      g.bar(person, { why: "Broke the door", by: MAYA, at: new Date().toISOString() }),
    );
    await lookForNews(deps, ORG);
    expect(await told()).toEqual(["Tom barred_guest"]);

    const again = await book(loft, 114, 2, "Olaf");
    await lookForNews(deps, ORG);
    expect(await told()).toEqual([
      ...["Maya barred_guest", "Maya booking_new"],
      ...["Tom barred_guest", "Tom barred_guest", "Tom booking_new"],
    ]);
    const mine = () =>
      org(async (tx) => {
        const repo = new DrizzleNoticeRepository(tx, ORG, crypto);
        const [reader] = await repo.people([MAYA]);
        return (await repo.list(reader!, { limit: 10 })).find((n) => n.kind === "barred_guest")!;
      });
    const n = await mine();
    const { title, body } = noticeText(n, n.names, "en", clock.now().epochMilliseconds);
    expect(title).toBe("Booked by a guest you do not want back: Alfama Loft");
    // a phone lies on a table
    expect(`${title} ${body} ${JSON.stringify(n.facts)}`).not.toMatch(/Olaf|door/);
    expect(noticePath(n, n.propertyId, () => true)).toBe(`/reservations/${again}`);
    expect(await lookForNews(deps, ORG)).toBe(0);

    await guests((g, person) => g.welcomeBack(person));
    await lookForNews(deps, ORG);
    expect((await mine()).settledAt).not.toBeNull();
    await clear();
  });

  it("names whoever asks for a stay, also before there is a conversation with them", async () => {
    fake.emitBookingRequest({
      propertyId: loft.id,
      kind: "reservation_request",
      checkIn: day(70),
      checkOut: day(73),
      guestName: "Rui Costa",
    });
    await syncRequests(
      { provider: fake, db: handle.db, clock, crypto, log, mailer: deps.mailer },
      { orgId: ORG, propertyId: loft.id },
    );
    await lookForNews(deps, ORG);
    expect(await told()).toContain("Maya request_new");
    const [n] = await org(async (tx) => {
      const repo = new DrizzleNoticeRepository(tx, ORG, crypto);
      const [maya] = await repo.people([MAYA]);
      return repo.list(maya!, { limit: 1 });
    });
    expect(n).toMatchObject({ kind: "request_new", names: { guest: "Rui C." } });
    await clear();
  });

  it("asks for an answer to a guest, and stops when somebody has given it", async () => {
    const guest = fake.emitGuestMessage({
      propertyId: loft.id,
      body: "Where can we park the car?",
      guestName: "Bo Lind",
      provider: "airbnb",
    });
    await hear(loft.id);
    await lookForNews(deps, ORG);
    // the coordinator and the cleaner do not read guests' messages
    expect(await told()).toEqual(["Maya message_new", "Tom message_new"]);

    // she writes on: one line, about the last one
    const [t] = await org((tx) =>
      rawRows<{ id: string }>(
        tx,
        sql`select id from message_thread where provider_thread_id = ${guest.threadId}`,
      ),
    );
    clock.advance({ seconds: 20 });
    await org((tx) =>
      new DrizzleMessagingRepository(tx, ORG, crypto).addInboundGuestMessage(
        t!.id,
        "It is a van, by the way",
        clock.now().toString(),
      ),
    );
    const before = await org((tx) =>
      rawRows<{ mail: string }>(
        tx,
        sql`select mail_at::text as mail from notification where user_id = ${MAYA} and settled_at is null`,
      ),
    );
    await lookForNews(deps, ORG);
    expect(await told()).toEqual(["Maya message_new", "Tom message_new"]);
    const list = await org(async (tx) => {
      const repo = new DrizzleNoticeRepository(tx, ORG, crypto);
      const [maya] = await repo.people([MAYA]);
      return repo.list(maya!, { limit: 10 });
    });
    const open = list.filter((n) => n.settledAt === null);
    expect(open.map((n) => [n.kind, n.names.guest, n.names.words])).toEqual([
      ["message_new", "Bo L.", "It is a van, by the way"],
    ]);
    // the second message does not make the first one wait longer
    const after = await org((tx) =>
      rawRows<{ mail: string }>(
        tx,
        sql`select mail_at::text as mail from notification where user_id = ${MAYA} and settled_at is null`,
      ),
    );
    expect(after).toEqual(before);

    await tomAnswers(t!.id);
    await lookForNews(deps, ORG);
    expect(await told()).toEqual([]);
  });

  it("tells a cleaner what is theirs, when it moves and when it is gone", async () => {
    const booking = await book(loft, 10, 3);
    await lookForNews(deps, ORG);
    await clear();
    const [task] = await org((tx) =>
      rawRows<{ id: string }>(
        tx,
        sql`select id from turnover_task where departing_booking_id = ${booking} and state = 'planned'`,
      ),
    );
    await as(INES, (tx) => new DrizzleOperationsRepository(tx, ORG).assign(task!.id, RUI, null));
    await lookForNews(deps, ORG);
    expect(await told()).toEqual(["Rui clean_given"]);

    // looked at, then the clean moves by two hours
    await org((tx) =>
      new DrizzleNoticeRepository(tx, ORG, crypto).seen(RUI, "all", clock.now().toString()),
    );
    await org((tx) =>
      tx.execute(
        sql`update turnover_task set window_from = '13:00', window_to = '17:00' where id = ${task!.id}`,
      ),
    );
    await lookForNews(deps, ORG);
    expect(await told()).toContain("Rui clean_changed");
    // a colleague takes the clean away again
    await clear();
    await as(INES, (tx) =>
      new DrizzleOperationsRepository(tx, ORG).takeBack([{ taskId: task!.id, cleanerId: RUI }]),
    );
    await lookForNews(deps, ORG);
    expect(await told()).toEqual(["Rui clean_gone"]);
  });

  it("tells whoever cleans there regularly what comes by itself, two weeks ahead (CLN-3)", async () => {
    const regular = (who: string | null) =>
      as(INES, async (tx) => {
        const c = new DrizzleCleaningRepository(tx, ORG);
        const before = await c.regulars(flat.id);
        await c.setHabits(flat.id, { who });
        return c.followRegular(before, clock.now().toString());
      });
    const news = async () => {
      await lookForNews(deps, ORG);
      const heard = (await told()).filter((x) => x.includes("clean"));
      await clear();
      return heard;
    };
    await book(flat, 40, 2);
    await news();
    await regular(RUI);
    // weeks ahead it stands on their page
    expect(await news()).toEqual([]);
    await book(flat, 3, 2);
    expect(await news()).toEqual(["Rui clean_given"]);
    await book(flat, 6, 2);
    await book(flat, 9, 2);
    await news();
    // she plans the cleans herself, so she hears nothing of those that come to her by themselves
    expect((await regular(INES)).moved).toBeGreaterThan(3);
    expect(await news()).toEqual(["Rui cleans_gone"]);
    await regular(RUI);
    expect(await news()).toEqual(["Rui cleans_given"]);
    await regular(null);
  });

  it("leaves out who did it", async () => {
    await as(MAYA, (tx) =>
      new DrizzleOperationsRepository(tx, ORG).insertIssue({
        id: Id.next(),
        propertyId: loft.id,
        unitId: null,
        reportedBy: INES,
        reportedVia: "cleaner",
        severity: "high",
        category: "general",
        description: "The boiler shows E5",
      }),
    );
    await lookForNews(deps, ORG);
    expect(await told()).toEqual(["Maya problem_reported"]);
  });

  it("tells the team when somebody cannot do a clean, until somebody has it again", async () => {
    await clear();
    const id = await as(INES, async (tx) => {
      const ops = new DrizzleOperationsRepository(tx, ORG);
      return (await ops.addClean({
        propertyId: flat.id,
        unitId: flat.unitId,
        date: day(6),
        type: "deep",
        from: "10:00",
        to: "13:00",
        notes: null,
        assigneeId: RUI,
        crewId: null,
      }))!;
    });
    await lookForNews(deps, ORG);
    await as(RUI, (tx) =>
      new DrizzleOperationsRepository(tx, ORG).decline(id, {
        userId: RUI,
        why: "My child is ill",
        nowIso: new Date().toISOString(),
      }),
    );
    await lookForNews(deps, ORG);
    // the person whose job it is, first; Rui knows what Rui said, and hears nothing more of it
    expect(await told()).toEqual(["Ines clean_declined"]);
    const [n] = await org((tx) =>
      new DrizzleNoticeRepository(tx, ORG, crypto).list(
        { id: INES, can: () => true },
        { limit: 1 },
      ),
    );
    expect(noticeText(n!, n!.names, "en", Date.now())).toMatchObject({
      title: "Rui cannot clean Foz Beach Flat",
      body: expect.stringMatching(
        /10:00–13:00 · My child is ill\. Nobody has it now\.$/,
      ) as unknown,
    });
    await as(INES, (tx) => new DrizzleOperationsRepository(tx, ORG).reassign(id, MAYA, null));
    await lookForNews(deps, ORG);
    expect(await told()).toEqual(["Maya clean_given"]);
    await clear();
  });

  it("follows a repair from the person it is given to until it is done", async () => {
    const issue = Id.next();
    const change = (userId: string, to: Parameters<DrizzleRepairRepository["change"]>[1]) =>
      as(userId, (tx) => new DrizzleRepairRepository(tx, ORG).change(issue, to));
    // the team's own words are no news to the team, giving it to somebody is news to them
    await as(MAYA, (tx) =>
      new DrizzleOperationsRepository(tx, ORG).insertIssue({
        id: issue,
        propertyId: loft.id,
        unitId: null,
        reportedBy: MAYA,
        reportedVia: "staff",
        severity: "normal",
        category: "general",
        description: "The boiler shows E9",
      }),
    );
    await change(MAYA, { assigneeId: RUI, state: "assigned" });
    await lookForNews(deps, ORG);
    expect(await told()).toEqual(["Rui repair_given"]);

    await change(RUI, { state: "closed", outcome: "New ignition", costMinor: 8000 });
    await lookForNews(deps, ORG);
    // what Rui was asked is over; the two who give repairs out hear how it went
    expect(await told()).toEqual(["Ines repair_done", "Maya repair_done"]);
    const [done] = await org((tx) =>
      new DrizzleNoticeRepository(tx, ORG, crypto).list(
        { id: MAYA, can: () => true },
        { limit: 1 },
      ),
    );
    expect(done).toMatchObject({
      kind: "repair_done",
      subjectId: issue,
      facts: { minor: 8000, currency: "EUR" },
      names: { place: "Alfama Loft", who: "Rui", words: "New ignition" },
    });

    // it broke again: nobody reads of a repair that is not one
    await change(MAYA, { state: "assigned" });
    await lookForNews(deps, ORG);
    expect((await told()).filter((x) => x.endsWith("repair_done"))).toEqual([]);
  });
});

describe("the bell", () => {
  /** What Maya's page asks for, as she. */
  const maya = <T>(fn: (repo: DrizzleNoticeRepository) => Promise<T>) =>
    as(MAYA, (tx) => fn(new DrizzleNoticeRepository(tx, ORG, crypto)));
  const reader = { id: MAYA, can: () => true };
  const minutesAgo = (n: number) =>
    new Date(clock.now().epochMilliseconds - n * 60_000).toISOString();
  const now = () => minutesAgo(0);
  const kinds = (list: Array<{ kind: string }>) => list.map((n) => n.kind);

  it("counts what nobody looked at, and shows on the page only what came in since it opened", async () => {
    const id = await book(loft, 52, 2, "Vera");
    await lookForNews(deps, ORG);
    expect(await maya((r) => r.waiting(MAYA, minutesAgo(1)))).toEqual({ unseen: 1, untold: 1 });
    // a page opened later than that does not make an appearance of it
    expect(await maya((r) => r.waiting(MAYA, minutesAgo(-1)))).toEqual({ unseen: 1, untold: 0 });
    const [line] = await maya((r) => r.list(reader, { limit: 20, untoldSince: minutesAgo(1) }));
    expect(line).toMatchObject({
      kind: "booking_new",
      facts: { bookingId: id },
      names: { place: "Alfama Loft", guest: "Vera V." },
    });
    // a date as every browser reads it, not as the database writes it
    expect(line!.createdAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/);

    // shown on the page she works on: it stays new on the bell, and goes nowhere else
    await maya((r) => r.shown(MAYA, [line!.id], now()));
    expect(await maya((r) => r.waiting(MAYA, minutesAgo(1)))).toEqual({ unseen: 1, untold: 0 });
    expect(await maya((r) => r.list(reader, { limit: 20, untoldSince: minutesAgo(1) }))).toEqual(
      [],
    );
    const due = await org((tx) =>
      rawRows<{ name: string; due: boolean }>(
        tx,
        sql`select u.name, coalesce(n.push_at, n.mail_at) is not null as due
          from notification n join "user" u on u.id = n.user_id where n.settled_at is null order by u.name`,
      ),
    );
    expect(due).toEqual([
      { name: "Maya", due: false },
      { name: "Tom", due: true },
    ]);
  });

  it("takes as seen what stood in the list, not what came in meanwhile", async () => {
    await book(loft, 54, 2, "Lea");
    await lookForNews(deps, ORG);
    const [first] = await maya((r) => r.list(reader, { limit: 1 }));
    await book(flat, 54, 2, "Max");
    await lookForNews(deps, ORG);
    await maya((r) => r.seen(MAYA, { upTo: first!.id }, now()));
    expect((await maya((r) => r.waiting(MAYA))).unseen).toBe(1);
    const [newer, older] = await maya((r) => r.list(reader, { limit: 2 }));
    expect(newer).toMatchObject({ seenAt: null, names: { guest: "Max V." } });
    // seen is not read: the line stays bold until it was opened
    expect(older).toMatchObject({ id: first!.id, readAt: null });
    expect(older!.seenAt).not.toBeNull();
    expect((await maya((r) => r.open(reader, newer!.id, now())))?.readAt).not.toBeNull();
    expect((await maya((r) => r.waiting(MAYA))).unseen).toBe(0);
    // the next page begins after the last line of this one
    const page = await maya((r) => r.list(reader, { limit: 1, before: newer!.id }));
    expect(page.map((n) => n.id)).toEqual([older!.id]);
  });

  it("stays quiet about a guest whose conversation is open", async () => {
    fake.emitGuestMessage({
      propertyId: loft.id,
      body: "Is there a lift?",
      guestName: "Noa Berg",
      provider: "airbnb",
    });
    await hear(loft.id);
    await book(loft, 57, 2, "Kai");
    await lookForNews(deps, ORG);
    expect(kinds(await maya((r) => r.list(reader, { limit: 2 }))).sort()).toEqual([
      "booking_new",
      "message_new",
    ]);
    const thread = (await maya((r) => r.list(reader, { limit: 2 }))).find(
      (n) => n.kind === "message_new",
    )!;
    await maya((r) => r.seenThread(MAYA, thread.subjectId, now()));
    expect((await maya((r) => r.waiting(MAYA))).unseen).toBe(1);
    // and only for her: her colleague has not seen it
    const tom = await as(TOM, (tx) => new DrizzleNoticeRepository(tx, ORG, crypto).waiting(TOM));
    expect(tom.unseen).toBe(2);
    await tomAnswers(thread.subjectId);
  });

  it("shows nobody a colleague's notice", async () => {
    await book(loft, 60, 2, "Per");
    await lookForNews(deps, ORG);
    const [mine] = await maya((r) => r.list(reader, { limit: 1 }));
    const tom = { id: TOM, can: () => true };
    const asTom = <T>(fn: (repo: DrizzleNoticeRepository) => Promise<T>) =>
      as(TOM, (tx) => fn(new DrizzleNoticeRepository(tx, ORG, crypto)));
    expect(await asTom((r) => r.open(tom, mine!.id, now()))).toBeNull();
    await asTom((r) => r.seen(TOM, [mine!.id], now(), true));
    expect((await maya((r) => r.waiting(MAYA))).unseen).toBe(1);
  });
});

describe("what goes out", () => {
  beforeAll(async () => {
    await phone(MAYA, "maya-phone");
    await phone(MAYA, "maya-laptop");
    await phone(RUI, "rui-phone");
  });

  it("puts a booking on every device of a person, and mails whoever has none", async () => {
    await book(loft, 40, 3, "Yuki");
    const r = await tellPeople(deps, ORG);
    expect(r).toMatchObject({ told: 2, pushed: 1, mailed: 0 });
    expect(pushed.map((p) => p.to).sort()).toEqual(["maya-laptop", "maya-phone"]);
    expect(pushed[0]).toMatchObject({ urgent: false, push: { web_push: 8030, app_badge: 1 } });
    const { notification } = pushed[0]!.push;
    expect(notification.lang).toBe("en");
    expect(`${notification.title} ${notification.body}`).toMatch(/Yuki V\..*|.*Yuki V\./);
    expect(notification.navigate).toMatch(/^https:\/\/app\.example\.com\/n\/[0-9a-f-]{36}$/);
    // Tom has no device: a mail, two minutes later
    expect(r.nextMs! - clock.now().epochMilliseconds).toBeLessThanOrEqual(120_000);
    clock.advance({ minutes: 3 });
    expect((await tellPeople(deps, ORG)).mailed).toBe(1);
    expect(mails.map((m) => m.to)).toEqual(["tom@example.com"]);
    expect(mails[0]).toMatchObject({ template: "notices", locale: "en" });
    expect(mails[0]!.params).toMatchObject({
      org: "Saudade Stays",
      url: `https://app.example.com/n?org=${ORG}`,
    });
    const items = JSON.parse(mails[0]!.params.items!) as Array<{ url: string }>;
    expect(items).toHaveLength(1);
    expect(items[0]!.url).toMatch(/^https:\/\/app\.example\.com\/n\/[0-9a-f-]{36}$/);
    // Maya had ten minutes to look, and did not
    clock.advance({ minutes: 9 });
    expect((await tellPeople(deps, ORG)).mailed).toBe(1);
    // and that is all of it
    expect(await tellPeople(deps, ORG)).toEqual({ told: 0, pushed: 0, mailed: 0, nextMs: null });
  });

  it("keeps the link on a phone good when a later notice takes the first one's place", async () => {
    const booking = await book(loft, 42, 2, "Ida");
    await lookForNews(deps, ORG);
    await clear();
    const [task] = await org((tx) =>
      rawRows<{ id: string }>(
        tx,
        sql`select id from turnover_task where departing_booking_id = ${booking} and state = 'planned'`,
      ),
    );
    await as(INES, (tx) => new DrizzleOperationsRepository(tx, ORG).assign(task!.id, RUI, null));
    await tellPeople(deps, ORG);
    const first = pushed[0]!.push.notification;
    pushed.length = 0;
    // moved before he looked at it: one notice, with the hours of now
    await org((tx) =>
      tx.execute(
        sql`update turnover_task set window_from = '13:00', window_to = '17:00' where id = ${task!.id}`,
      ),
    );
    await tellPeople(deps, ORG);
    const second = pushed[0]!.push.notification;
    expect(second.body).toContain("13");
    expect(second).toMatchObject({ navigate: first.navigate, tag: first.tag });
    await clear();
  });

  it("sends nothing for what was looked at in the meantime", async () => {
    await book(loft, 45, 2, "Freja");
    await lookForNews(deps, ORG);
    await org(async (tx) => {
      const repo = new DrizzleNoticeRepository(tx, ORG, crypto);
      for (const id of [MAYA, TOM]) await repo.seen(id, "all", clock.now().toString());
    });
    clock.advance({ minutes: 30 });
    expect(await tellPeople(deps, ORG)).toMatchObject({ pushed: 0, mailed: 0, nextMs: null });
  });

  it("keeps the phone quiet at night and the next mail at a distance", async () => {
    const hhmm = (plusHours: number): string =>
      new Date(clock.now().epochMilliseconds + plusHours * 3_600_000).toLocaleTimeString("en-GB", {
        timeZone: "Europe/Lisbon",
        hour: "2-digit",
        minute: "2-digit",
      });
    await org((tx) =>
      new DrizzleNoticeRepository(tx, ORG, crypto).saveSettings(MAYA, {
        quiet: { on: true, from: hhmm(-1), to: hhmm(3) },
      } as never),
    );
    await book(flat, 50, 2, "Ada");
    await tellPeople(deps, ORG);
    expect(pushed).toEqual([]);
    const [n] = await org((tx) =>
      rawRows<{ wait: number }>(
        tx,
        sql`select extract(epoch from push_at - created_at)::int / 60 as wait from notification where user_id = ${MAYA} and settled_at is null`,
      ),
    );
    expect(n!.wait).toBeGreaterThan(150);
    await org((tx) =>
      new DrizzleNoticeRepository(tx, ORG, crypto).saveSettings(MAYA, LOUD as never),
    );
    await clear();

    await book(loft, 53, 2, "Eva");
    await lookForNews(deps, ORG);
    clock.advance({ minutes: 3 });
    await sendNoticeMails(deps, ORG);
    expect(mails.map((m) => m.to)).toEqual(["tom@example.com"]);
    await book(loft, 56, 2, "Mia");
    await lookForNews(deps, ORG);
    clock.advance({ minutes: 3 });
    await sendNoticeMails(deps, ORG);
    // three minutes after the last mail is too soon for one more booking
    expect(mails).toHaveLength(1);
    clock.advance({ minutes: 13 });
    await sendNoticeMails(deps, ORG);
    expect(mails.filter((m) => m.to === "tom@example.com")).toHaveLength(2);
  });

  it("forgets a browser that is gone, and tries again when a service is down", async () => {
    answer = (to) => (to.endpoint.endsWith("laptop") ? "gone" : "later");
    await book(loft, 60, 2, "Zoe");
    await lookForNews(deps, ORG);
    expect(await sendPushes(deps, ORG)).toBe(0);
    const devices = () =>
      withoutTenant(handle.db, (tx) => new DrizzlePushRepository(tx, crypto).of(MAYA));
    expect((await devices()).map((d) => d.name)).toEqual(["maya-phone"]);
    // taken for two minutes, so nobody else sends it too
    expect(await sendPushes(deps, ORG)).toBe(0);
    expect(pushed).toEqual([]);
    answer = () => "sent";
    clock.advance({ minutes: 3 });
    expect(await sendPushes(deps, ORG)).toBe(1);
    expect(pushed.map((p) => p.to)).toEqual(["maya-phone"]);
  });

  it("speaks a cleaner's language and shows several cleans as one line", async () => {
    const tasks: string[] = [];
    for (let i = 0; i < 3; i++) {
      const b = await book(loft, 63 + 4 * i, 2, `C${String(i)}`);
      const [t] = await org((tx) =>
        rawRows<{ id: string }>(
          tx,
          sql`select id from turnover_task where departing_booking_id = ${b} and state = 'planned'`,
        ),
      );
      tasks.push(t!.id);
    }
    await lookForNews(deps, ORG);
    await clear();
    await as(INES, async (tx) => {
      for (const id of tasks) await new DrizzleOperationsRepository(tx, ORG).assign(id, RUI, null);
    });
    await tellPeople(deps, ORG);
    expect(pushed.map((p) => p.to)).toEqual(["rui-phone"]);
    expect(pushed[0]!.push.notification).toMatchObject({
      lang: "fr",
      title: "3 nouveaux ménages",
    });
  });

  it("leads whoever works with a link of their own through that link, in their language", async () => {
    const [NUNO, EVA] = [Id.next(), Id.next()];
    await withoutTenant(handle.db, async (tx) => {
      for (const [id, name] of [
        [NUNO, "Nuno"],
        [EVA, "Eva"],
      ] as const)
        await tx.insert(schema.user).values({ id, name, locale: "pt" });
    });
    await org(async (tx) => {
      for (const [userId, email] of [
        [NUNO, "nuno@example.com"],
        [EVA, null],
      ] as const) {
        await tx.insert(schema.grant).values({
          ...{ id: Id.next(), orgId: ORG, subjectType: "user", subjectId: userId },
          ...{ roleKey: "cleaner", scopeType: "organization", scopeId: ORG },
        });
        await tx.insert(schema.personalLink).values({
          ...{ userId, orgId: ORG, email, tokenHash: `h-${userId}`, tokenEnc: `s:key-${userId}` },
        });
        await new DrizzleNoticeRepository(tx, ORG, crypto).saveSettings(userId, LOUD as never);
      }
      await new DrizzlePushRepository(tx, crypto).add({
        ...{ userId: EVA, sessionId: null, name: "eva-phone" },
        target: {
          endpoint: "https://fcm.googleapis.com/fcm/send/eva-phone",
          p256dh: "k",
          auth: "a",
        },
      });
    });
    for (const [i, who] of [NUNO, EVA].entries()) {
      const booking = await book(loft, 76 + 3 * i, 2, `L${String(i)}`);
      await as(INES, async (tx) => {
        const [t] = await rawRows<{ id: string }>(
          tx,
          sql`select id from turnover_task where departing_booking_id = ${booking} and state = 'planned'`,
        );
        await new DrizzleOperationsRepository(tx, ORG).assign(t!.id, who, null);
      });
    }
    await tellPeople(deps, ORG);
    const toEva = pushed.filter((p) => p.to === "eva-phone");
    expect(toEva).toHaveLength(1);
    expect(toEva[0]!.push.notification).toMatchObject({
      lang: "pt",
      title: "Nova limpeza: Alfama Loft",
      navigate: expect.stringMatching(
        new RegExp(`^https://app\\.example\\.com/cleaner/key-${EVA}/n/[0-9a-f-]{36}$`),
      ) as string,
    });
    clock.advance({ minutes: 20 });
    await tellPeople(deps, ORG);
    // nobody knows an address of Eva's: her phone is all there is
    const letters = mails.filter((m) =>
      ["Nuno", "Eva"].some((x) => m.to.startsWith(x.toLowerCase())),
    );
    expect(letters.map((m) => m.to)).toEqual(["nuno@example.com"]);
    const door = `https://app.example.com/cleaner/key-${NUNO}`;
    expect(letters[0]).toMatchObject({
      locale: "pt",
      params: { url: `${door}/n?org=${ORG}`, choose: `${door}/n/settings?org=${ORG}` },
    });
    const items = JSON.parse(letters[0]!.params.items!) as Array<{ url: string }>;
    expect(items[0]!.url.startsWith(`${door}/n/`)).toBe(true);
    await org((tx) =>
      tx.execute(sql`update "grant" set revoked_at = now() where subject_id in (${NUNO}, ${EVA})`),
    );
  });

  it("does nothing for somebody who left", async () => {
    await book(loft, 84, 2, "Lea");
    await lookForNews(deps, ORG);
    await org((tx) =>
      tx.execute(sql`update "grant" set revoked_at = now() where subject_id = ${TOM}`),
    );
    clock.advance({ minutes: 3 });
    await tellPeople(deps, ORG);
    expect(mails.map((m) => m.to)).not.toContain("tom@example.com");
    const left = await org((tx) =>
      rawRows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from notification where user_id = ${TOM} and settled_at is null`,
      ),
    );
    expect(left[0]!.n).toBe(0);
  });
});

describe("the minute tick", () => {
  it("finds organizations whose notices are due, and old notices go", async () => {
    await book(flat, 85, 2, "Kim");
    await lookForNews(deps, ORG);
    clock.advance({ minutes: 30 });
    expect(await orgsToTell(handle.db, clock.now().toString())).toContain(ORG);
    await org((tx) =>
      tx.execute(
        sql`update notification set push_at = null, mail_at = null, created_at = now() - interval '61 days'`,
      ),
    );
    // each organization has its own minute in every quarter of an hour
    const seen = new Set<number>();
    for (let m = 0; m < 15; m++) {
      const at = new Date(Date.UTC(2027, 0, 5, 10, m)).toISOString();
      if ((await orgsToTell(handle.db, at)).includes(ORG)) seen.add(m);
    }
    expect(seen.size).toBe(1);
    expect(await forgetOldNotices(deps)).toBeGreaterThan(0);
    expect(await told()).toEqual([]);
  });

  it("keeps one organization's notices from another", async () => {
    const other = Id.next();
    await withoutTenant(handle.db, (tx) =>
      tx.insert(schema.organization).values({
        id: other,
        name: "Else",
        slug: "o-else",
        country: "FR",
        defaultCurrency: "EUR",
      }),
    );
    await book(flat, 90, 2, "Ola");
    await lookForNews(deps, ORG);
    const theirs = await asSystem(handle.db, other, (tx) =>
      rawRows<{ n: number }>(tx, sql`select count(*)::int as n from notification`),
    );
    expect(theirs[0]!.n).toBe(0);
  });
});

describe("the evening before (CLN-3)", () => {
  /** The clock of the places, on a day from the first of these tests on. */
  const start = day(1);
  const on = (plus: number): string => LocalDate.parse(start).plusDays(plus).toString();
  const at = async (plus: number, time: string): Promise<string[]> => {
    clock.set(new Date(localToInstant(on(plus), time, "Europe/Lisbon")).toISOString());
    await lookForNews(deps, ORG);
    const heard = await told();
    return heard.filter((x) => x.includes("clean"));
  };
  const give = (place: typeof loft, date: string, to: string, who = RUI) =>
    as(INES, async (tx) => {
      const id = await new DrizzleOperationsRepository(tx, ORG).addClean({
        ...{ propertyId: place.id, unitId: place.unitId, date, type: "deep" },
        ...{ from: "10:00", to, notes: null, assigneeId: who, crewId: null },
      });
      return id!;
    });
  const says = async (): Promise<{ title: string; body: string }> => {
    const [n] = await org((tx) =>
      new DrizzleNoticeRepository(tx, ORG, crypto).list(
        { id: RUI, can: () => false },
        { limit: 1 },
      ),
    );
    return noticeText(n!, n!.names, "en", clock.now().epochMilliseconds);
  };

  it("says once what tomorrow brings, in the order of the day, and what became of it", async () => {
    await clear();
    const later = await give(flat, on(1), "23:59");
    const first = await give(loft, on(1), "13:00");
    expect(await at(0, "16:40")).toEqual(["Rui clean_given", "Rui clean_given"]);
    await clear();
    expect(await at(0, "17:05")).toEqual(["Rui cleans_tomorrow"]);
    expect(await says()).toEqual({
      title: "Tomorrow: 2 cleans",
      body: "10:00–13:00 Alfama Loft, from 10:00 Foz Beach Flat. 2 still need your yes or no.",
    });
    await as(RUI, (tx) => new DrizzleOperationsRepository(tx, ORG).setState(first, "accepted"));
    // somebody else does one of them: the message names what is left, and is not sent again
    await as(INES, (tx) => new DrizzleOperationsRepository(tx, ORG).reassign(later, MAYA, null));
    expect(await at(0, "17:20")).toEqual([
      "Maya cleans_tomorrow",
      "Rui clean_gone",
      "Rui cleans_tomorrow",
    ]);
    const mine = await org((tx) =>
      new DrizzleNoticeRepository(tx, ORG, crypto).list(
        { id: RUI, can: () => false },
        { limit: 9 },
      ),
    );
    const evening = mine.filter((n) => n.kind === "cleans_tomorrow");
    expect(evening).toHaveLength(1);
    expect(evening[0]!.names.cleans).toEqual([
      {
        place: "Alfama Loft",
        clean: { date: on(1), from: "10:00", to: "13:00" },
        sameDay: false,
        open: false,
      },
    ]);
    // done: it asks for nothing any more
    await as(RUI, async (tx) => {
      for (const to of ["on_site", "done"] as const)
        await new DrizzleOperationsRepository(tx, ORG).setState(first, to);
    });
    expect(await at(1, "12:00")).toEqual(["Maya cleans_tomorrow", "Rui clean_gone"]);
  });

  it("says nothing before the evening, after it, or to whoever has nothing", async () => {
    await clear();
    await give(loft, on(4), "13:00");
    await at(2, "12:00");
    await clear();
    // that is not tomorrow yet
    expect(await at(2, "18:00")).toEqual([]);
    expect(await at(3, "16:59")).toEqual([]);
    expect(await at(3, "20:00")).toEqual([]);
    expect(await at(3, "19:59")).toEqual(["Rui cleans_tomorrow"]);
  });
});

vi.setConfig({ testTimeout: 30_000 });
