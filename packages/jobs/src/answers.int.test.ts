import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  createProperty,
  FakeClock,
  Id,
  FakeAssistant,
  ingestProperty,
  writeDraft,
  type Crypto,
  type GuideSection,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  BookingRepositoryPerCall,
  DrizzleGuideRepository,
  DrizzleMessagingRepository,
  DrizzlePropertyRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import { answersFor, orgsWithInboxWork, refreshInboxReading, runInbox } from "./answers.js";
import { draftMaterial } from "./assistant.js";
import { recomputeAvailability } from "./availability.js";
import { deliverOutbound, syncThreads } from "./messaging.js";

/**
 * Spec 09 §9.2a: answers come from the calendar, the booking, the guide and what the house said
 * once; the ones without a decision may go out alone, inside their limits; replies can wait for a
 * time and are held back when the guest writes first.
 */
let handle: DbHandle;
const ORG = Id.next();
const STAFF = Id.next();
const log = createLogger({ level: "silent", service: "test" });
const clock = new FakeClock("2026-10-01T09:00:00Z");
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const fake = new FakeProvider({ seed: 11, rules: [] });
fake.nowSource = () => clock.now().toString();
let propertyId: string;
let roomTypeId: string;
let ratePlanId: string;
const parking: GuideSection = {
  kind: "parking",
  body: "Garage under the house, space 4.",
  fields: {},
  sensitive: false,
};
const wifi: GuideSection = {
  kind: "wifi",
  body: "",
  fields: { name: "Alfama", password: "saudade" },
  sensitive: true,
};
const deps = () => ({ db: handle.db, provider: fake, clock, crypto, log });
const now = () => clock.now().toString();
const repo = <T>(fn: (r: DrizzleMessagingRepository) => Promise<T>) =>
  asSystem(handle.db, ORG, (tx) => fn(new DrizzleMessagingRepository(tx, ORG, crypto)));

/** A stay sold on Booking.com, on the calendar. Returns the provider's booking id. */
async function sell(from: string, to: string): Promise<string> {
  const days: Record<string, number> = {};
  for (let d = Date.parse(from); d < Date.parse(to); d += 86_400_000)
    days[new Date(d).toISOString().slice(0, 10)] = 10000;
  fake.emitBooking({
    propertyId,
    roomTypeId,
    ratePlanId,
    arrivalDate: from,
    departureDate: to,
    days,
  });
  const r = new BookingRepositoryPerCall(handle.db, ORG, crypto);
  await ingestProperty({ provider: fake, repo: r, clock, orgId: ORG, log }, propertyId, {
    dedupeKey: `t:${from}:${to}`,
    requestId: "t",
  });
  await asSystem(handle.db, ORG, (tx) =>
    recomputeAvailability(tx, ORG, roomTypeId, from, to, clock.now().epochMilliseconds, "test"),
  );
  return fake.ledger.emitted.at(-1)!.bookingId;
}

async function guestWrites(
  bookingId: string,
  body: string,
  name = "Ana Guest",
  files: Array<{ filename: string; contentType: string; bytes: Uint8Array }> = [],
): Promise<string> {
  fake.emitGuestMessage({
    propertyId,
    bookingId,
    body,
    guestName: name,
    guestLanguage: "en",
    files,
  });
  await syncThreads(deps(), { orgId: ORG, propertyId });
  const [t] = await asSystem(handle.db, ORG, (tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`select t.id from message_thread t join booking b on b.id = t.booking_id where b.channex_booking_id = ${bookingId}`,
    ),
  );
  return t!.id;
}
const answers = (threadId: string) =>
  asSystem(handle.db, ORG, async (tx) => {
    const detail = await new DrizzleMessagingRepository(tx, ORG, crypto).detail(threadId, now());
    return answersFor({ tx, orgId: ORG, crypto, clock }, detail!);
  });
const states = (threadId: string) =>
  repo((r) => r.detail(threadId, now())).then((d) =>
    d!.messages.map((m) => [m.direction, m.deliveryState]),
  );
const reply = (threadId: string, body: string) =>
  repo((r) =>
    r.queueGuestMessage(threadId, { authorType: "staff", authorId: STAFF, body, sentAt: now() }),
  );

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, async (tx) => {
    await tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-ans", country: "PT", defaultCurrency: "EUR" });
    await tx.insert(schema.user).values({
      id: STAFF,
      email: "staff@example.com",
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
          horizonDays: 90,
          webhookCredentials: async () => ({ token: "tok-ans", secretSealed: "s:x" }),
        },
        { title: "Alfama Loft", kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
      ),
  );
  if (!created.ok) throw created.error;
  propertyId = created.value.property.id;
  roomTypeId = created.value.roomTypes[0]!.id;
  ratePlanId = created.value.ratePlans[0]!.id;
  await asSystem(handle.db, ORG, async (tx) => {
    await tx.update(schema.property).set({ state: "live", channexPropertyId: propertyId });
    await tx.execute(sql`update room_type set max_occupancy = 4 where id = ${roomTypeId}`);
    await new DrizzleGuideRepository(tx, ORG).save(
      propertyId,
      "en",
      { published: true, sections: [parking, wifi] },
      null,
    );
  });
});
afterAll(() => handle.close());

describe("answers from the calendar and the booking (§9.2a)", () => {
  it("offers the early arrival and the extra night when the calendar has room for them", async () => {
    const b = await sell("2026-10-12", "2026-10-15");
    const t = await guestWrites(
      b,
      "Hi! Could we check in at 12:00? And can we stay one more night? We would be one more person.",
    );
    const a = await answers(t);
    expect(a.cards.map((c) => [c.ask.kind, c.fact, c.state])).toEqual([
      ["arrival_time", "room_free_before", "choose"],
      ["extra_night", "night_free", "choose"],
      ["extra_guest", "sleeps", "choose"],
    ]);
    expect(a.cards[1]!.params).toEqual({ date: "2026-10-15", priceMinor: 10000 });
    expect(a.draft).toBe(
      [
        "Hi Ana,",
        "Yes, you can check in from 12:00.",
        "Yes, the night of 15 October is free. Please add it to your booking on Booking.com, and it is yours.",
        "Yes, one more person is fine: the place sleeps 4.",
        "Let me know if you need anything else.",
      ].join("\n\n"),
    );
    // a decision is involved, so nothing here goes out without a person
    expect(a.alone).toBe(false);
  });

  it("knows who leaves that morning and who comes next", async () => {
    await sell("2026-10-09", "2026-10-12");
    await sell("2026-10-15", "2026-10-18");
    const [t] = await repo((r) => r.list({ view: "needs_reply", userId: STAFF, nowIso: now() }));
    const a = await answers(t!.id);
    expect(a.cards.map((c) => [c.ask.kind, c.fact, c.params])).toEqual([
      ["arrival_time", "leaving_that_morning", { time: "11:00" }],
      ["extra_night", "night_taken", { date: "2026-10-15" }],
      ["extra_guest", "sleeps", { n: 4 }],
    ]);
    expect(a.draft).toContain("you can check in from 13:30");
    expect(a.draft).toContain("the night of 15 October is not available");
    // the hour agreed with the one who leaves moves what we can offer the next
    await asSystem(handle.db, ORG, (tx) =>
      tx.execute(
        sql`update booking set agreed_checkout = '09:00' where property_id = ${propertyId} and departure_date = '2026-10-12'`,
      ),
    );
    expect((await answers(t!.id)).cards[0]!.options[0]).toMatchObject({
      key: "yes",
      agree: { checkIn: "12:00" },
    });
    await reply(t!.id, "Noon is fine.");
    const after = await answers(t!.id);
    expect(after.cards).toEqual([]);
    expect(after.draft).toBe("");
  });
});

describe("automatic answers (§9.2a)", () => {
  let booking: string;
  let thread: string;
  const run = () => runInbox(deps(), ORG);

  it("stays silent until the property switches it on, and then waits its minutes", async () => {
    booking = await sell("2026-11-02", "2026-11-05");
    thread = await guestWrites(booking, "Hello, is there parking at the apartment?");
    clock.advance({ minutes: 30 });
    expect(await run()).toEqual({ released: 0, answered: 0 });
    expect(await orgsWithInboxWork(handle.db, now())).toEqual([]);
    await repo((r) => r.setAutoAnswer(propertyId, { on: true, minutes: 40 }));
    expect(await orgsWithInboxWork(handle.db, now())).toEqual([ORG]);
    expect(await run()).toEqual({ released: 0, answered: 0 });
    // somebody is typing: a colleague comes before the machine
    clock.advance({ minutes: 11 });
    await repo((r) => r.saveDraft(thread, STAFF, "Yes, there"));
    await asSystem(handle.db, ORG, (tx) =>
      tx.execute(sql`update message_draft set updated_at = ${now()}`),
    );
    expect((await run()).answered).toBe(0);
    await repo((r) => r.saveDraft(thread, STAFF, ""));
    await repo((r) => r.setKillSwitch(propertyId, true));
    expect((await run()).answered).toBe(0);
    await repo((r) => r.setKillSwitch(propertyId, false));
    expect((await run()).answered).toBe(1);
    const d = await repo((r) => r.detail(thread, now()));
    const sent = d!.messages.at(-1)!;
    expect(sent).toMatchObject({
      authorType: "automation",
      deliveryState: "sent",
      assist: { by: "guide", asks: ["parking"], automatic: true },
    });
    expect(sent.body).toContain("Garage under the house, space 4.");
    expect(sent.body).toContain("sent automatically");
    // the guest has an answer: the clock stopped and the thread left the queue
    expect(d!.sla.needsReply).toBe(false);
    expect((await run()).answered).toBe(0);
  });

  it("does not repeat itself: the same question again goes to a person", async () => {
    clock.advance({ minutes: 60 });
    await guestWrites(booking, "Where is the parking exactly? I can't find the garage");
    clock.advance({ minutes: 45 });
    expect((await run()).answered).toBe(0);
    const d = await repo((r) => r.detail(thread, now()));
    expect(d!.sla.needsReply).toBe(true);
    await reply(thread, "I will call you.");
  });

  it("puts the hour the guest named on the booking, and not that of their plane (BK-12)", async () => {
    const stay = await sell("2026-11-12", "2026-11-14");
    const expected = async () =>
      (await repo(async (r) => r.detail(await guest, now())))!.booking!.arrivalHour;
    const guest = guestWrites(stay, "Hi! Our flight lands at 17:40.");
    await guest;
    clock.advance({ minutes: 45 });
    expect((await run()).answered).toBe(1);
    expect(await expected()).toBeNull();
    clock.advance({ minutes: 60 });
    await guestWrites(stay, "We will be at the door around 19:15.");
    clock.advance({ minutes: 45 });
    // asked again after an automatic answer: a person takes it, and the answer notes the hour
    expect((await run()).answered).toBe(0);
    const [card] = (await answers(await guest)).cards;
    expect(card!.options[0]).toMatchObject({ key: "reply", expect: "19:15" });
    await reply(await guest, "See you then!");
    const other = await sell("2026-11-16", "2026-11-18");
    const thread2 = await guestWrites(other, "Good morning, we will arrive around 18:30.");
    clock.advance({ minutes: 45 });
    expect((await run()).answered).toBe(1);
    expect((await repo((r) => r.detail(thread2, now())))!.booking!.arrivalHour).toBe("18:30");
  });

  it("leaves a question to people when a photo came with it (MSG-30)", async () => {
    const stay = await sell("2026-11-20", "2026-11-22");
    const asked = "Hello, is there parking at the apartment?";
    const van = { filename: "van.jpg", contentType: "image/jpeg", bytes: new Uint8Array(20) };
    const t = await guestWrites(stay, asked, "Ana Guest", [van]);
    clock.advance({ minutes: 45 });
    expect((await run()).answered).toBe(0);
    await reply(t, "It will not fit into the garage.");
    // the same words without a photo are what the guide is for
    const other = await sell("2026-11-23", "2026-11-25");
    await guestWrites(other, asked);
    clock.advance({ minutes: 45 });
    expect((await run()).answered).toBe(1);
  });

  it("leaves decisions, problems and upset guests to people", async () => {
    clock.advance({ minutes: 60 });
    for (const body of [
      "Is there parking? And could we check in at noon?",
      "There is no hot water and where can we park?",
      "This is unacceptable, nobody answers. Is there parking?",
      "Do you accept pets?",
    ]) {
      const t = await guestWrites(booking, body);
      clock.advance({ minutes: 45 });
      expect((await run()).answered, body).toBe(0);
      await reply(t, "ok");
      clock.advance({ minutes: 5 });
    }
    // answered once by the house, it is a fact from then on
    await repo((r) => r.setHouseAnswer(propertyId, "pets", "no"));
    expect((await repo((r) => r.inboxSettings(propertyId))).houseAnswers).toEqual({ pets: "no" });
    await guestWrites(booking, "Do you accept pets?");
    clock.advance({ minutes: 45 });
    expect((await run()).answered).toBe(1);
    expect(fake.ledger.messagesSent.at(-1)!.body).toContain("we cannot take pets");
    await repo((r) => r.setHouseAnswer(propertyId, "pets", null));
    expect((await repo((r) => r.inboxSettings(propertyId))).houseAnswers).toEqual({});
  });

  it("says that the Wi-Fi password comes later, and not what it is (GUIDE-2)", async () => {
    await guestWrites(await sell("2026-11-27", "2026-11-29"), "What is the wifi password?");
    clock.advance({ minutes: 45 });
    expect((await run()).answered).toBe(1);
    const { body } = fake.ledger.messagesSent.at(-1)!;
    expect(body).toContain("You get the name and the password shortly before you arrive.");
    expect(body).not.toContain("saudade");
  });
});

describe("replies that wait for their time (§9.3)", () => {
  it("goes out when its time comes, and is held back when the guest writes first", async () => {
    clock.set("2026-10-20T20:00:00Z");
    const b = await sell("2026-11-20", "2026-11-22");
    const t = await guestWrites(b, "Is there a lift?", "Rui Guest");
    const later = (body: string, hold: boolean) =>
      repo((r) =>
        r.queueGuestMessage(t, {
          authorType: "staff",
          authorId: STAFF,
          body,
          sentAt: now(),
          scheduledFor: "2026-10-21T08:00:00Z",
          holdIfReply: hold,
        }),
      );
    await later("Yes, there is one.", true);
    const row = async () =>
      (await repo((r) => r.list({ view: "all", userId: STAFF, nowIso: now() }))).find(
        (x) => x.id === t,
      )!;
    // written, not sent: nobody owes an answer, and the list can say when it leaves
    expect((await row()).sla.needsReply).toBe(false);
    expect((await row()).scheduledReplyAt).toMatch(/^2026-10-21 08:00/);
    clock.set("2026-10-21T07:59:00Z");
    expect((await runInbox(deps(), ORG)).released).toBe(0);
    clock.set("2026-10-21T08:00:00Z");
    expect((await runInbox(deps(), ORG)).released).toBe(1);
    expect(await states(t)).toEqual([
      ["inbound", "received"],
      ["outbound", "sent"],
    ]);

    clock.set("2026-10-21T20:00:00Z");
    await guestWrites(b, "And a balcony?", "Rui Guest");
    await repo((r) =>
      r.queueGuestMessage(t, {
        authorType: "staff",
        authorId: STAFF,
        body: "There is a small one.",
        sentAt: now(),
        scheduledFor: "2026-10-22T08:00:00Z",
      }),
    );
    clock.advance({ minutes: 30 });
    await guestWrites(b, "Never mind, I found it in the photos. Is it south facing?", "Rui Guest");
    expect((await states(t)).at(-1)).toEqual(["outbound", "held"]);
    clock.set("2026-10-22T08:00:00Z");
    expect((await runInbox(deps(), ORG)).released).toBe(0);
    expect((await row()).sla.needsReply).toBe(true);
    const held = (await repo((r) => r.detail(t, now())))!.messages.at(-1)!;
    expect(await repo((r) => r.withdrawScheduled(held.id))).toMatchObject({
      threadId: t,
      body: "There is a small one.",
    });
    expect((await states(t)).at(-1)).toEqual(["inbound", "received"]);
    await deliverOutbound(deps(), ORG);
  });

  it("reads waiting conversations again when the word lists change", async () => {
    await asSystem(handle.db, ORG, (tx) =>
      tx.execute(sql`update message_thread set triage = null where provider <> 'direct'`),
    );
    expect(await refreshInboxReading(deps(), 1)).toBe(1);
    expect(await refreshInboxReading(deps(), 1)).toBe(0);
  });
});

describe("the language of a conversation (§9.2a)", () => {
  it("keeps answering in the language the guest wrote in, when a short message says none", async () => {
    const b = await sell("2026-11-20", "2026-11-22");
    const t = await guestWrites(b, "Bonjour, y a-t-il un parking près de l’appartement ?");
    expect((await answers(t)).language).toBe("fr");
    await reply(t, "Oui !");
    clock.advance({ minutes: 1 });
    await guestWrites(b, "ok, 14:00 ?");
    const a = await answers(t);
    expect(a.read.language).toBeNull();
    expect(a.language).toBe("fr");
    expect(a.greeting).toBe("Bonjour Ana,");

    // whoever reads the inbox in English sees what the French sentences say
    await guestWrites(b, "Et pourrions-nous arriver à 13h ?");
    const read = await asSystem(handle.db, ORG, async (tx) => {
      const detail = await new DrizzleMessagingRepository(tx, ORG, crypto).detail(t, now());
      return answersFor({ tx, orgId: ORG, crypto, clock }, detail!, "en");
    });
    const options = read.cards.flatMap((c) => c.options).filter((o) => o.phrase);
    expect(options.length).toBeGreaterThan(0);
    for (const o of options) {
      expect(o.meaning).toBeDefined();
      expect(o.meaning).not.toBe(o.text);
    }
    const plain = (await answers(t)).cards.flatMap((c) => c.options);
    expect(plain.every((o) => o.meaning === undefined)).toBe(true);
  });
});

describe("what a model is given to write from (§9.3a)", () => {
  const material = (threadId: string, decided: string[] = []) =>
    asSystem(handle.db, ORG, async (tx) => {
      const detail = await new DrizzleMessagingRepository(tx, ORG, crypto).detail(threadId, now());
      return draftMaterial({ tx, orgId: ORG, crypto, clock }, detail!, decided);
    });

  it("is the question, the stay, the open guide and what was decided, in the guest's own language", async () => {
    const b = await sell("2026-12-10", "2026-12-12");
    const t = await guestWrites(
      b,
      "Cześć, czy możemy zaparkować samochód? Jestem Ana Guest, mój numer to +48 512 345 678.",
    );
    const m = await material(t, ["Parking is free.", "  "]);
    expect(m.facts.guest).toHaveLength(1);
    // we have no sentences in Polish; a model has
    expect([m.language, m.sure]).toEqual(["pl", true]);
    expect(m.facts.guestName).toBe("Ana");
    expect(m.facts.decided).toEqual(["Parking is free."]);
    expect(m.facts.propertyName).toBe("Alfama Loft");
    expect(m.facts.stay.join("\n")).toContain("Stay: 2026-12-10 to 2026-12-12, 2 nights");
    // GUIDE-2: the Wi-Fi waits for the access window, here as on the guest's own page
    expect(m.facts.guide).toEqual([{ kind: "parking", text: "Garage under the house, space 4." }]);
    expect(m.known.secrets).toContain("saudade");

    const port = new FakeAssistant();
    const w = await writeDraft(port, "m", m.facts, {
      known: m.known,
      language: m.language,
      sure: m.sure,
      staffLanguage: "en",
      style: { tone: "friendly", instructions: null },
    });
    expect(w).toMatchObject({ ok: true, check: [] });
    const sent = JSON.stringify(port.calls);
    for (const secret of ["Ana", "512 345", "saudade"]) expect(sent).not.toContain(secret);
    expect(sent).toContain("space 4");
    expect(sent).toContain("Write in Polish.");
  });

  it("lets the model read the language when no word list of ours knows it", async () => {
    const b = await sell("2026-12-14", "2026-12-15");
    const m = await material(await guestWrites(b, "Moi, onko siellä pysäköintiä?", "Aino Guest"));
    expect([m.language, m.sure]).toEqual(["en", false]);
    const port = new FakeAssistant();
    await writeDraft(port, "m", m.facts, {
      ...m,
      staffLanguage: "en",
      style: { tone: "formal", instructions: null },
    });
    expect(port.calls[0]!.system).toContain(
      "Write in English, or in the language of the guest's message if that is clearly another one.",
    );
  });
});
