import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  createProperty,
  DEFAULT_AUTOPILOT,
  FakeClock,
  FakeLockProvider,
  Id,
  ingestProperty,
  type AutopilotSettings,
  type Crypto,
  type DomainEvent,
  type GuideSection,
  type Mailer,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  BookingRepositoryPerCall,
  drainOutbox,
  DrizzleAutopilotRepository,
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
import { orgsWithAutopilot, runAutopilot } from "./autopilot.js";
import { deliverOutbound, runAutomation, syncThreads } from "./messaging.js";
import { deliverNotice, nearestTo, type Colleague } from "./notifications.js";
import { replanOperations } from "./operations.js";

/**
 * Spec 09 §9.11: the autopilot answers only in the host's own words, says why when it does
 * not, waits before it sends, and steps aside the moment a person does anything.
 */
let handle: DbHandle;
const ORG = Id.next();
const MANAGER = Id.next();
const OWNER = Id.next();
const CLEANER = Id.next();
const log = createLogger({ level: "silent", service: "test" });
const clock = new FakeClock("2026-10-06T09:00:00Z");
/** Like the real one: the same text never seals to the same bytes twice. */
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  seal: async (p) => `${randomBytes(4).toString("hex")}:${p}`,
  open: async (p) => p.slice(p.indexOf(":") + 1),
};
const fake = new FakeProvider({ seed: 3, rules: [] });
fake.nowSource = () => clock.now().toString();
const mails: Parameters<Mailer["send"]>[0][] = [];
let mailFails = 0;
const mailer: Mailer = {
  send: async (m) => {
    if (mailFails > 0) {
      mailFails--;
      throw new Error("mail transport failed: 503");
    }
    mails.push(m);
  },
};
const deps = { provider: fake, clock, crypto, log, mailer, appUrl: "https://pms.example" };
let propertyId: string;
let roomTypeId: string;
let ratePlanId: string;

const GUIDE: GuideSection[] = [
  {
    kind: "wifi",
    body: "The router is in the hall cupboard.",
    fields: { name: "CasaAtlantico", password: "bem-vindos-2026" },
  },
  { kind: "parking", body: "There is no private parking. The car park next door costs €14 a day." },
  {
    kind: "emergency",
    body: "For anything urgent in the house, call us at any hour.",
    fields: { phone: "+351 210 000 000" },
  },
];

const repo = <T>(fn: (r: DrizzleAutopilotRepository) => Promise<T>) =>
  asSystem(handle.db, ORG, (tx) => fn(new DrizzleAutopilotRepository(tx, ORG, crypto)));
const inbox = <T>(fn: (r: DrizzleMessagingRepository) => Promise<T>) =>
  asSystem(handle.db, ORG, (tx) => fn(new DrizzleMessagingRepository(tx, ORG, crypto)));
const query = <T>(q: ReturnType<typeof sql>) => asSystem(handle.db, ORG, (tx) => rawRows<T>(tx, q));
const settings = (more: Partial<AutopilotSettings>) =>
  repo((r) => r.saveSettings(null, { ...DEFAULT_AUTOPILOT, ...more }, MANAGER));
const run = () => runAutopilot({ db: handle.db, ...deps }, ORG);
const sync = () => syncThreads({ db: handle.db, ...deps }, { orgId: ORG, propertyId });
const decisions = async (threadId: string) => repo((r) => r.forThread(threadId));
const thread = async (threadId: string) =>
  (
    await query<{
      state: string;
      state_reason: string | null;
      due: string | null;
      replied: string | null;
      handover: boolean;
    }>(
      sql`select state, state_reason, first_response_due_at::text as due, last_outbound_at::text as replied, automation_handover as handover from message_thread where id = ${threadId}`,
    )
  )[0]!;
const outbound = (threadId: string) =>
  query<{ author_type: string; body_enc: string; delivery_state: string; is_holding: boolean }>(
    sql`select author_type, body_enc, delivery_state, is_holding from message where thread_id = ${threadId} and direction = 'outbound' order by sent_at, created_at`,
  );
const events = async (type: string): Promise<DomainEvent[]> => {
  const out: DomainEvent[] = [];
  await withoutTenant(handle.db, (tx) =>
    drainOutbox(tx, { publish: async (e) => void out.push(e) }, 1000),
  );
  return out.filter((e) => e.type.startsWith(type));
};

let nth = 0;
/** A new booking with a stay from `arrival`, and its first message. */
async function guest(
  body: string,
  stay: { arrival?: string; departure?: string; name?: string; language?: string } = {},
): Promise<{ threadId: string; remote: string; bookingId: string }> {
  const arrivalDate = stay.arrival ?? "2026-10-05";
  const departureDate = stay.departure ?? "2026-10-09";
  const emitted = fake.emitBooking({
    propertyId,
    roomTypeId,
    ratePlanId,
    arrivalDate,
    departureDate,
    days: { [arrivalDate]: 10000 },
  });
  await ingestProperty(
    {
      provider: fake,
      repo: new BookingRepositoryPerCall(handle.db, ORG, crypto),
      clock,
      orgId: ORG,
      log,
    },
    propertyId,
    { dedupeKey: `t:${String(nth++)}`, requestId: "t" },
  );
  const sent = fake.emitGuestMessage({
    propertyId,
    bookingId: emitted.bookingId,
    body,
    guestName: stay.name ?? "Clara Holm",
    guestLanguage: stay.language ?? "en",
  });
  await sync();
  const [t] = await query<{ id: string; booking_id: string }>(
    sql`select id, booking_id from message_thread where provider_thread_id = ${sent.threadId}`,
  );
  return { threadId: t!.id, remote: sent.threadId, bookingId: t!.booking_id };
}
const writes = async (remote: string, body: string) => {
  clock.advance("PT1M");
  fake.emitGuestMessage({ propertyId, threadId: remote, body });
  await sync();
};

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, async (tx) => {
    await tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-auto", country: "PT", defaultCurrency: "EUR" });
    await tx.insert(schema.user).values([
      { id: MANAGER, email: "ana@example.com", name: "Ana", passwordHash: "x", locale: "fr" },
      { id: OWNER, email: "owner@example.com", name: "Rui", passwordHash: "x", locale: "en" },
      { id: CLEANER, email: "dulce@example.com", name: "Dulce", passwordHash: "x", locale: "ar" },
    ]);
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
          horizonDays: 60,
          webhookCredentials: async () => ({ token: "tok-auto", secretSealed: "s:x" }),
        },
        { title: "Chiado Loft", kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
      ),
  );
  if (!created.ok) throw created.error;
  propertyId = created.value.property.id;
  roomTypeId = created.value.roomTypes[0]!.id;
  ratePlanId = created.value.ratePlans[0]!.id;
  await asSystem(handle.db, ORG, async (tx) => {
    await tx.update(schema.property).set({
      state: "live",
      channexPropertyId: propertyId,
      address: { street: "Rua Garrett 12", postcode: "1200-203", city: "Lisboa", country: "PT" },
      settings: { content: { amenities: ["Hair dryer", "Wifi"], email: "casa@example.com" } },
    });
    await new DrizzleGuideRepository(tx, ORG).save(
      propertyId,
      "en",
      { sections: GUIDE, published: true },
      MANAGER,
    );
    await tx.insert(schema.grant).values([
      {
        id: Id.next(),
        orgId: ORG,
        subjectType: "user",
        subjectId: OWNER,
        roleKey: "org_owner",
        scopeType: "organization",
        scopeId: ORG,
      },
      {
        id: Id.next(),
        orgId: ORG,
        subjectType: "user",
        subjectId: MANAGER,
        roleKey: "property_manager",
        scopeType: "property",
        scopeId: propertyId,
      },
    ]);
  });
});
afterAll(() => handle.close());
beforeEach(async () => {
  mails.length = 0;
  mailFails = 0;
  // every scenario starts a new day, so the answers of the last one do not count against it
  clock.advance("PT1H");
});

describe("answers in the host's own words", () => {
  it("does nothing until somebody switches it on", async () => {
    const g = await guest("What is the wifi password?");
    expect(await orgsWithAutopilot(handle.db)).toEqual([]);
    expect(await run()).toMatchObject({ read: 0, sent: 0 });
    expect(await decisions(g.threadId)).toEqual([]);
    await inbox((r) => r.setState(g.threadId, "closed", null, clock.now().toString()));
  });

  it("writes a draft and sends nothing in the first step", async () => {
    await settings({ mode: "draft" });
    expect(await orgsWithAutopilot(handle.db)).toEqual([ORG]);
    const g = await guest("What is the wifi password?");
    expect(await run()).toMatchObject({ read: 1, sent: 0 });
    const [d] = await decisions(g.threadId);
    expect(d).toMatchObject({ action: "answer", state: "ready", topics: ["wifi"] });
    expect(d!.draft).toContain("bem-vindos-2026");
    expect(await outbound(g.threadId)).toEqual([]);
    expect((await thread(g.threadId)).replied).toBeNull();

    // the same message is read once, however often the job runs
    expect(await run()).toMatchObject({ read: 0 });
    expect(await decisions(g.threadId)).toHaveLength(1);

    // sending the draft as it is counts as unchanged; that is what the nudge is built on
    await inbox((r) =>
      r.queueGuestMessage(g.threadId, {
        authorType: "staff",
        authorId: MANAGER,
        body: d!.draft!,
        sentAt: clock.now().toString(),
        draftOf: d!.id,
      }),
    );
    expect((await decisions(g.threadId))[0]).toMatchObject({ state: "used", edited: false });
    expect((await repo((r) => r.stats("2026-10-01T00:00:00Z"))).drafts).toEqual({
      used: 1,
      unchanged: 1,
    });
  });

  it("waits, then sends; the copy the channel sends back is not a second message", async () => {
    await settings({ mode: "send", waitMinutes: 2 });
    const g = await guest("Hi! What's the wifi password? And is there parking?");
    expect(await run()).toMatchObject({ read: 1, sent: 0 });
    const [d] = await decisions(g.threadId);
    expect(d).toMatchObject({ state: "waiting", topics: ["wifi", "parking"] });
    clock.advance("PT1M");
    expect(await run()).toMatchObject({ sent: 0 });
    clock.advance("PT1M");
    expect(await run()).toMatchObject({ sent: 1 });
    const [sent, ...more] = await outbound(g.threadId);
    expect(more).toEqual([]);
    expect(sent).toMatchObject({ author_type: "automation", delivery_state: "sent" });
    const text = await crypto.open(sent!.body_enc);
    expect(text).toContain("bem-vindos-2026");
    expect(text).toContain("The car park next door costs €14 a day.");
    expect((await decisions(g.threadId))[0]).toMatchObject({ state: "sent" });

    clock.advance("PT5M");
    await sync();
    await sync();
    expect(await outbound(g.threadId)).toHaveLength(1);
    // answered in full: no longer waiting for the team
    const t = await thread(g.threadId);
    expect(t.replied).not.toBeNull();
    expect(t.handover).toBe(false);
  });

  it("steps aside when a person answers first, wherever they write", async () => {
    const inConsole = await guest("What's the wifi password?");
    const inTheApp = await guest("Is there parking?");
    await run();
    await inbox((r) =>
      r.queueGuestMessage(inConsole.threadId, {
        authorType: "staff",
        authorId: MANAGER,
        body: "Let me check for you.",
        sentAt: clock.now().toString(),
      }),
    );
    fake.emitHostReply({ threadId: inTheApp.remote, body: "Yes, next door." });
    clock.advance("PT5M");
    await sync();
    expect(await run()).toMatchObject({ sent: 0 });
    expect((await decisions(inConsole.threadId))[0]).toMatchObject({ state: "passed" });
    expect((await decisions(inTheApp.threadId))[0]).toMatchObject({ state: "passed" });
  });

  it("answers everything unanswered at once when the guest writes again", async () => {
    const g = await guest("What's the wifi password?");
    await run();
    await writes(g.remote, "And is there parking?");
    await run();
    const [first, second] = await decisions(g.threadId);
    expect(first).toMatchObject({ state: "passed" });
    expect(second).toMatchObject({ state: "waiting", topics: ["wifi", "parking"] });
    clock.advance("PT3M");
    expect(await run()).toMatchObject({ sent: 1 });
    expect(await outbound(g.threadId)).toHaveLength(1);
  });

  it("keeps the answer for a person when it is paused or stopped while it waits", async () => {
    const paused = await guest("What's the wifi password?");
    await run();
    await repo((r) =>
      r.pause(paused.threadId, new Date(Date.parse("2026-10-08T00:00:00Z")).toISOString()),
    );
    const switchedOff = await guest("Is there parking?");
    await run();
    await settings({ mode: "draft" });
    clock.advance("PT5M");
    expect(await run()).toMatchObject({ sent: 0 });
    expect((await decisions(paused.threadId))[0]).toMatchObject({ state: "ready" });
    expect((await decisions(switchedOff.threadId))[0]).toMatchObject({ state: "ready" });
    await settings({ mode: "send" });

    const killed = await guest("What's the wifi password?");
    await run();
    await inbox((r) => r.setKillSwitch(propertyId, true));
    clock.advance("PT5M");
    expect(await run()).toMatchObject({ sent: 0, read: 0 });
    expect((await decisions(killed.threadId))[0]).toMatchObject({ state: "ready" });
    await inbox((r) => r.setKillSwitch(propertyId, false));
  });

  it("follows the property's own setting before the portfolio's", async () => {
    await repo((r) => r.saveSettings(propertyId, { ...DEFAULT_AUTOPILOT, mode: "off" }, MANAGER));
    const g = await guest("What's the wifi password?");
    expect(await run()).toMatchObject({ read: 0 });
    await repo((r) => r.clearSettings(propertyId));
    expect(await run()).toMatchObject({ read: 1 });
    expect(await decisions(g.threadId)).toHaveLength(1);
  });

  it("leaves a message from yesterday to a person", async () => {
    await settings({ mode: "off" });
    const g = await guest("What's the wifi password?", { departure: "2026-10-20" });
    clock.advance("PT25H");
    await settings({ mode: "send" });
    expect(await run()).toMatchObject({ read: 0 });
    expect(await decisions(g.threadId)).toEqual([]);
  });
});

describe("what it leaves to a person", () => {
  it("says which words it did not know, and what is written nowhere", async () => {
    await settings({ mode: "send", acknowledge: false });
    const g = await guest("My grandmother collects antique violins", {
      departure: "2026-10-20",
    });
    await run();
    const [d] = await decisions(g.threadId);
    expect(d).toMatchObject({ action: "hold", state: "held" });
    expect(d!.reasons[0]).toMatchObject({
      kind: "unclear",
      words: expect.arrayContaining(["violins"]) as unknown,
    });
    const missing = await guest("Is there a hob?", { departure: "2026-10-20" });
    await run();
    expect((await decisions(missing.threadId))[0]).toMatchObject({
      state: "held",
      reason: "not_written",
    });
    const stats = await repo((r) => r.stats("2026-10-01T00:00:00Z"));
    expect(stats.missing[0]).toMatchObject({ key: "amenities:hob", propertyIds: [propertyId] });
    expect(await outbound(g.threadId)).toEqual([]);
  });

  it("opens one issue for one leak, tells the nearest person, and the guest is not left in silence", async () => {
    await settings({ mode: "send", acknowledge: true });
    const g = await guest("The shower is leaking, there is water on the floor", {
      departure: "2026-10-20",
    });
    await events("notify.");
    expect(await run()).toMatchObject({ read: 1, held: 1, acknowledged: 1 });
    const issues = await query<{ description: string; reported_via: string; state: string }>(
      sql`select description, reported_via, state from maintenance_issue`,
    );
    expect(issues).toEqual([
      {
        description: "The shower is leaking, there is water on the floor",
        reported_via: "guest",
        state: "open",
      },
    ]);
    // the holding message went out, and the conversation still waits for a person
    const [holding] = await outbound(g.threadId);
    expect(holding).toMatchObject({ is_holding: true, delivery_state: "sent" });
    expect((await thread(g.threadId)).replied).toBeNull();

    const notices = await events("notify.");
    expect(notices.map((n) => n.type)).toEqual(["notify.guest_reported_problem"]);
    const noticeDeps = { db: handle.db, clock, crypto, log, mailer, appUrl: "https://pms.example" };
    expect(await deliverNotice(noticeDeps, notices[0]!)).toBe(1);
    expect(mails).toEqual([
      expect.objectContaining({
        to: "ana@example.com",
        locale: "fr",
        template: "staff_notice",
        params: expect.objectContaining({
          kind: "guest_reported_problem",
          property: "Chiado Loft",
          url: `https://pms.example/inbox?view=all&thread=${g.threadId}`,
        }) as unknown,
      }),
    ]);
    // the queue delivers it a second time: nobody gets a second mail
    expect(await deliverNotice(noticeDeps, notices[0]!)).toBe(0);
    expect(mails).toHaveLength(1);

    await writes(g.remote, "The shower is still leaking");
    await run();
    expect(await query(sql`select id from maintenance_issue`)).toHaveLength(1);
    expect((await decisions(g.threadId)).map((d) => d.issueId)).toHaveLength(2);
    expect(await events("notify.")).toEqual([]);
    // one holding message is enough
    expect(await outbound(g.threadId)).toHaveLength(1);
  });

  it("tries the mail again when it failed, and only for whoever did not get it", async () => {
    await asSystem(handle.db, ORG, (tx) =>
      tx.insert(schema.grant).values({
        id: Id.next(),
        orgId: ORG,
        subjectType: "user",
        subjectId: CLEANER,
        roleKey: "ops_coordinator",
        scopeType: "property",
        scopeId: propertyId,
      }),
    );
    const event: DomainEvent = {
      id: Id.next(),
      type: "notify.owner_issue",
      orgId: ORG,
      aggregate: { kind: "notification", id: Id.next() },
      payload: { kind: "owner_issue", to: null, propertyId, params: { owner: "Marta" } },
      occurredAt: clock.now().toString(),
      dedupeKey: "notify:owner_issue:test",
    };
    const noticeDeps = { db: handle.db, clock, crypto, log, mailer, appUrl: "https://pms.example" };
    mailFails = 0;
    const flaky: Mailer = {
      send: async (m) => {
        if (m.to === "dulce@example.com" && mails.length === 1) throw new Error("503");
        await mailer.send(m);
      },
    };
    await expect(deliverNotice({ ...noticeDeps, mailer: flaky }, event)).rejects.toThrow("503");
    expect(mails.map((m) => m.to)).toEqual(["ana@example.com"]);
    expect(await deliverNotice(noticeDeps, event)).toBe(1);
    expect(mails.map((m) => m.to)).toEqual(["ana@example.com", "dulce@example.com"]);
  });

  it("does not tell anybody today about something of last week", async () => {
    const event: DomainEvent = {
      id: Id.next(),
      type: "notify.owner_issue",
      orgId: ORG,
      aggregate: { kind: "notification", id: Id.next() },
      payload: { kind: "owner_issue", to: null, propertyId, params: { owner: "Marta" } },
      occurredAt: new Date(clock.now().epochMilliseconds - 7 * 86_400_000).toISOString(),
      dedupeKey: "notify:owner_issue:old",
    };
    const noticeDeps = { db: handle.db, clock, crypto, log, mailer, appUrl: "https://pms.example" };
    expect(await deliverNotice(noticeDeps, event)).toBe(0);
    expect(mails).toEqual([]);
  });

  it("asks the closest people first", () => {
    const who = (id: string, role: string, scope = "organization"): Colleague => ({
      id,
      role,
      scope,
      email: `${id}@x`,
      name: id,
      locale: "en",
    });
    const all = [
      who("owner", "org_owner"),
      who("everywhere", "property_manager"),
      who("here", "property_manager", "property"),
      who("money", "finance"),
      who("cleaner", "cleaner"),
    ];
    const ids = (kind: string, c: Colleague[]) => nearestTo(kind, c).map((x) => x.id);
    expect(ids("guest_reported_problem", all)).toEqual(["here"]);
    expect(ids("statement_dispute", all)).toEqual(["money"]);
    expect(ids("owner_stay", [all[0]!, all[4]!])).toEqual(["owner"]);
    expect(ids("owner_stay", [all[4]!])).toEqual([]);
  });
});

describe("messages that ask for nothing", () => {
  it("takes thanks off the list, tells the channel, and opens again with the next message", async () => {
    await settings({ mode: "send" });
    await events("");
    const g = await guest("Thank you so much!", { departure: "2026-10-20" });
    expect(await run()).toMatchObject({ closed: 1, sent: 0 });
    expect(await thread(g.threadId)).toMatchObject({
      state: "no_reply_needed",
      state_reason: "autopilot",
    });
    expect((await events("thread.")).map((e) => e.payload)).toEqual([
      { threadId: g.threadId, reason: "no_reply_needed" },
    ]);
    await writes(g.remote, "Is there parking?");
    expect(await thread(g.threadId)).toMatchObject({ state: "open", state_reason: null });
    expect(await run()).toMatchObject({ read: 1 });
    expect((await decisions(g.threadId)).at(-1)).toMatchObject({ state: "waiting" });
  });

  it("notes an arrival time and lets the cleaner know when the flat is empty", async () => {
    await settings({ mode: "send", waitMinutes: 0 });
    const coming = await guest("We will arrive around 22:30", {
      arrival: "2026-10-12",
      departure: "2026-10-14",
    });
    await run();
    expect(
      await query(sql`select arrival_time from pre_checkin where booking_id = ${coming.bookingId}`),
    ).toEqual([{ arrival_time: "22:30" }]);

    clock.set("2026-10-14T08:10:00Z");
    for (const e of await events("booking.revision_applied"))
      await replanOperations(
        { db: handle.db, clock, crypto, lock: new FakeLockProvider(() => 0.4), log },
        e,
      );
    await asSystem(handle.db, ORG, async (tx) => {
      const bookings = await rawRows<{ id: string; property_id: string }>(
        tx,
        sql`select id, property_id from booking where id = ${coming.bookingId}`,
      );
      expect(bookings).toHaveLength(1);
      // the plan covers every stay; this one gets a cleaner
      await tx.execute(
        sql`update turnover_task set assignee_id = ${CLEANER}, state = 'assigned' where departing_booking_id = ${coming.bookingId}`,
      );
    });
    await events("");
    await writes(coming.remote, "We just left, thank you!");
    await run();
    const [stay] = await query<{ left: string | null; state: string }>(
      sql`select guest_left_at::text as left, state from stay_state where booking_id = ${coming.bookingId}`,
    );
    expect(stay!.left).not.toBeNull();
    // the guest said so; checking the stay out is the team's
    expect(stay!.state).toBe("expected");
    const told = (await events("notify.")).filter((e) => e.type === "notify.guests_left");
    expect(told.map((e) => (e.payload as { to: string }).to)).toEqual([CLEANER]);
  });
});

describe("the inbox it works in", () => {
  it("keeps a scheduled message from counting as an answer to a guest who is waiting", async () => {
    await settings({ mode: "send", acknowledge: true });
    const g = await guest("The heating is not working and we are freezing", {
      departure: "2026-10-30",
    });
    await run();
    expect(await outbound(g.threadId)).toHaveLength(1);
    // the holding message comes back from the channel: still nobody has answered
    clock.advance("PT2M");
    await sync();
    const t = await thread(g.threadId);
    expect(t.replied).toBeNull();
    await runAutomation({ db: handle.db, ...deps }, ORG);
    expect((await decisions(g.threadId))[0]).toMatchObject({ state: "held" });
  });

  it("writes to a direct guest in their language, from the place, with a page to answer on", async () => {
    const g = await guest("Bonjour, y a-t-il un parking ?", { language: "fr" });
    await asSystem(handle.db, ORG, async (tx) => {
      await tx.execute(sql`update message_thread set provider = 'direct' where id = ${g.threadId}`);
      await tx.execute(
        sql`update guest set email_enc = ${await crypto.seal("clara@example.com")} where id = (select guest_id from message_thread where id = ${g.threadId})`,
      );
    });
    await inbox((r) =>
      r.queueGuestMessage(g.threadId, {
        authorType: "staff",
        authorId: MANAGER,
        body: "Oui, juste à côté.",
        sentAt: clock.now().toString(),
      }),
    );
    await deliverOutbound({ db: handle.db, ...deps }, ORG);
    const mail = mails.find((m) => m.template === "guest_message")!;
    expect(mail).toMatchObject({
      to: "clara@example.com",
      locale: "fr",
      replyTo: "casa@example.com",
      params: { property: "Chiado Loft", body: "Oui, juste à côté." },
    });
    const token = new URL(mail.params.portalUrl!).searchParams.get("token")!;
    expect(
      await query(
        sql`select booking_id from guest_session where token_hash = ${crypto.sha256Hex(token)}`,
      ),
    ).toEqual([{ booking_id: g.bookingId }]);
  });
});
