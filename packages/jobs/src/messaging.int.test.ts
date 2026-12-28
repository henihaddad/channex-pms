import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  AuthorizationError,
  createProperty,
  FakeClock,
  FakeLlmProvider,
  FakeLockProvider,
  Id,
  ingestProperty,
  NoteNeverSentError,
  assertSendable,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import { columnsWith, createTestDb } from "@pms/db/testing";
import {
  asSystem,
  BookingRepositoryPerCall,
  DrizzleChannelRepository,
  DrizzleGuideRepository,
  DrizzleMessagingRepository,
  DrizzlePropertyRepository,
  DrizzleReservationRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  writeAbsence,
  type DbHandle,
} from "@pms/db";
import { createCrypto, createLogger, DEV_MASTER_KEY } from "@pms/runtime";
import { issueCredential } from "./operations.js";
import {
  deliverOutbound,
  firstResponseKpi,
  runAutomation,
  syncReviews,
  syncRequests,
  deliverRequestDecision,
  pollThreads,
  suggestThreadReply,
  syncThreads,
} from "./messaging.js";

/**
 * M4 exit (spec 15): a guest message appears after sync with an unread count and
 * an SLA deadline; a duplicate webhook or a re-sync adds nothing; a failed
 * provider send renders `failed`, never delivered; a note has no path to the
 * provider (MSG-6); automation fires once per booking, delivers the door code
 * only inside its window and again after rotation, and never past the guest's
 * limits; the first-response KPI is measurable.
 */
let handle: DbHandle;
const ORG = Id.next();
const STAFF = Id.next();
const log = createLogger({ level: "silent", service: "test" });
const clock = new FakeClock("2026-10-01T09:00:00Z");
const crypto = createCrypto(DEV_MASTER_KEY);
const fake = new FakeProvider({
  seed: 7,
  // the third send to the provider fails hard (a 5xx that keeps failing until attempts run out)
  rules: [{ op: "messages.send", fault: "5xx", times: 0 }],
});
fake.nowSource = () => clock.now().toString();
const mails: Array<{ to: string; body: string }> = [];
const deps = {
  provider: fake,
  clock,
  crypto,
  log,
  mailer: {
    send: async (m: { to: string; params: Record<string, string> }) => {
      mails.push({ to: m.to, body: m.params.body ?? "" });
    },
  },
};
let propertyId: string;
let roomTypeId: string;
let ratePlanId: string;
let unitId: string;
let remotePropertyId: string;
const repo = <T>(fn: (r: DrizzleMessagingRepository) => Promise<T>) =>
  asSystem(handle.db, ORG, (tx) => fn(new DrizzleMessagingRepository(tx, ORG, crypto)));

async function ingest(): Promise<void> {
  const r = new BookingRepositoryPerCall(handle.db, ORG, crypto);
  await ingestProperty({ provider: fake, repo: r, clock, orgId: ORG, log }, propertyId, {
    dedupeKey: `t:${String(clock.now().epochMilliseconds)}`,
    requestId: "t",
  });
}
const messages = async (threadId: string) => {
  const all = await asSystem(handle.db, ORG, (tx) =>
    rawRows<{
      kind: string;
      direction: string | null;
      author_type: string;
      delivery_state: string | null;
      sealed: string;
      automation_rule_name: string | null;
    }>(
      tx,
      sql`select kind, direction, author_type, delivery_state, body_enc as sealed, automation_rule_name from message where thread_id = ${threadId} order by sent_at, created_at`,
    ),
  );
  return Promise.all(all.map(async (m) => ({ ...m, body: await crypto.open(m.sealed) })));
};

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, async (tx) => {
    await tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-msg", country: "PT", defaultCurrency: "EUR" });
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
          horizonDays: 60,
          webhookCredentials: async () => ({ token: "tok-msg", secretSealed: "s:x" }),
        },
        { title: "Alfama Loft", kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
      ),
  );
  if (!created.ok) throw created.error;
  propertyId = created.value.property.id;
  roomTypeId = created.value.roomTypes[0]!.id;
  ratePlanId = created.value.ratePlans[0]!.id;
  unitId = created.value.units[0]!.id;
  // the fake addresses threads by the provider-side property id; local ids double as remote ids here
  remotePropertyId = propertyId;
  await asSystem(handle.db, ORG, (tx) =>
    tx.update(schema.property).set({ state: "live", channexPropertyId: remotePropertyId }),
  );
});
afterAll(() => handle.close());

describe("thread sync (CXMSG-2/3)", () => {
  let threadId: string;
  let bookingId: string;

  it("a guest message arrives, is stored once, raises unread and starts the SLA clock", async () => {
    fake.emitBooking({
      propertyId,
      roomTypeId,
      ratePlanId,
      arrivalDate: "2026-10-05",
      departureDate: "2026-10-08",
      days: { "2026-10-05": 10000, "2026-10-06": 10000, "2026-10-07": 10000 },
    });
    await ingest();
    const channexBookingId = fake.ledger.emitted[0]!.bookingId;
    fake.emitGuestMessage({
      propertyId: remotePropertyId,
      bookingId: channexBookingId,
      body: "Hi! Can we check in early, around 11?",
      guestName: "Ana Guest",
      guestLanguage: "pt",
    });
    // duplicate webhook + a second pull: the second sync must add nothing
    const first = await syncThreads({ db: handle.db, ...deps }, { orgId: ORG, propertyId });
    const second = await syncThreads({ db: handle.db, ...deps }, { orgId: ORG, propertyId });
    expect(first).toEqual({ threads: 1, newInbound: 1 });
    expect(second.newInbound).toBe(0);
    const rows = await repo((r) =>
      r.list({
        view: "needs_reply",
        userId: STAFF,
        nowIso: clock.now().toString(),
        today: "2026-10-01",
      }),
    );
    expect(rows).toHaveLength(1);
    threadId = rows[0]!.id;
    bookingId = rows[0]!.bookingId!;
    expect(rows[0]!.unreadCount).toBe(1);
    expect(rows[0]!.guestName).toBe("Ana Guest");
    expect(rows[0]!.sla.needsReply).toBe(true);
    expect(rows[0]!.sla.remainingMinutes).toBe(30);
    expect(rows[0]!.arrivalDate).toBe("2026-10-05");
    expect(await messages(threadId)).toHaveLength(1);
  });

  it("finds the conversations of the guests who are staying right now", async () => {
    const found = (view: "in_house" | "arriving", nowIso: string) =>
      repo((r) => r.list({ view, userId: STAFF, nowIso, today: nowIso.slice(0, 10) })).then((x) =>
        x.map((row) => row.id),
      );
    const mark = (state: "checked_in" | "checked_out" | "no_show" | "came_after_all") =>
      asSystem(handle.db, ORG, async (tx) => {
        const r = new DrizzleReservationRepository(tx, ORG, crypto);
        const bookingRoomId = (await r.detail(bookingId))!.rooms[0]!.id;
        if (state === "checked_in" || state === "checked_out")
          await r.setStayState(bookingRoomId, state, STAFF);
        else
          await writeAbsence(tx, ORG, {
            ...{ bookingId, bookingRoomId, by: STAFF, at: clock.now().toString() },
            absent: state === "no_show",
          });
      });
    // Mon 5 to Thu 8 October
    expect(await found("in_house", "2026-10-04T12:00:00Z")).toEqual([]);
    expect(await found("arriving", "2026-10-04T12:00:00Z")).toEqual([threadId]);
    // not in yet on the day itself, unless somebody checked them in
    expect(await found("in_house", "2026-10-05T12:00:00Z")).toEqual([]);
    expect(await found("in_house", "2026-10-06T12:00:00Z")).toEqual([threadId]);
    await mark("checked_in");
    expect(await found("in_house", "2026-10-05T12:00:00Z")).toEqual([threadId]);
    await mark("checked_out");
    expect(await found("in_house", "2026-10-07T12:00:00Z")).toEqual([]);
    await mark("no_show");
    expect(await found("in_house", "2026-10-06T12:00:00Z")).toEqual([]);
    await mark("came_after_all");
    expect(await found("in_house", "2026-10-06T12:00:00Z")).toEqual([threadId]);
    expect(await found("in_house", "2026-10-08T12:00:00Z")).toEqual([]);
  });

  it("a staff reply is queued, delivered through the provider and matched on the next sync; the KPI sees it", async () => {
    clock.advance({ minutes: 7 });
    await repo((r) =>
      r.queueGuestMessage(threadId, {
        authorType: "staff",
        authorId: STAFF,
        body: "Olá Ana, early check-in at 11 is fine.",
        sentAt: clock.now().toString(),
      }),
    );
    const d = await deliverOutbound({ db: handle.db, ...deps }, ORG);
    expect(d).toEqual({ sent: 1, failed: 0, retried: 0 });
    expect(fake.ledger.messagesSent).toHaveLength(1);
    await syncThreads({ db: handle.db, ...deps }, { orgId: ORG, propertyId });
    const ms = await messages(threadId);
    expect(ms.map((m) => [m.direction, m.delivery_state])).toEqual([
      ["inbound", "received"],
      ["outbound", "sent"],
    ]);
    const kpi = await asSystem(handle.db, ORG, (tx) =>
      firstResponseKpi(tx, ORG, crypto, "2026-09-01T00:00:00Z"),
    );
    expect(kpi.overall).toBe(7);
    expect(kpi.byChannel[0]).toMatchObject({ provider: "booking_com", median: 7, n: 1 });
    const rows = await repo((r) =>
      r.list({
        view: "needs_reply",
        userId: STAFF,
        nowIso: clock.now().toString(),
        today: "2026-10-01",
      }),
    );
    expect(rows).toHaveLength(0);
  });

  it("drafts a reply from the property's guest guide, and says when the guide has no answer (spec 09 §9.3)", async () => {
    const phrases = {
      greeting: "Olá Ana,",
      closing: "Diga-me se precisar de mais alguma coisa.",
      fieldLabels: { wifi_name: "Rede", wifi_password: "Senha" },
    };
    const guideRepo = <T>(fn: (r: DrizzleGuideRepository) => Promise<T>) =>
      asSystem(handle.db, ORG, (tx) => fn(new DrizzleGuideRepository(tx, ORG)));
    const suggest = (llm?: Parameters<typeof suggestThreadReply>[6]) =>
      asSystem(handle.db, ORG, (tx) =>
        suggestThreadReply(tx, ORG, crypto, threadId, phrases, clock.now().toString(), llm),
      );
    const arrival = {
      kind: "arrival" as const,
      body: "Lockbox to the left of the door; code in the portal.",
    };
    const wifi = {
      kind: "wifi" as const,
      body: "",
      fields: { name: "Loft-Guest", password: "tejo2026" },
    };

    // GUIDE-1: an unpublished guide answers nothing, and the draft says exactly that
    await guideRepo((r) => r.save(propertyId, "en", { sections: [arrival, wifi] }, null));
    const draft = await suggest();
    expect(draft?.question).toBe("Hi! Can we check in early, around 11?");
    expect(draft?.intents[0]).toBe("arrival");
    expect(draft?.sources).toEqual([]);
    expect(draft?.warnings).toEqual(["unanswered_question"]);

    // published: the manager's own words answer it, and no other section is quoted
    await guideRepo((r) => r.setPublished(propertyId, "en", true));
    const answered = await suggest();
    expect(answered?.origin).toBe("guide");
    expect(answered?.sources).toEqual(["arrival"]);
    expect(answered?.body).toContain("Lockbox to the left of the door");
    expect(answered?.body).toContain("Olá Ana,");
    expect(answered?.body).not.toContain("tejo2026");
    expect(answered?.requiresHuman).toBe(true);

    // GUIDE-2: marked sensitive, and the stay is months out, so the draft warns
    await guideRepo((r) =>
      r.save(
        propertyId,
        "en",
        { sections: [{ ...arrival, sensitive: true }, wifi], published: true },
        null,
      ),
    );
    const guarded = await suggest();
    expect(guarded?.sources).toEqual(["arrival"]);
    expect(guarded?.warnings).toEqual(["sensitive_before_window"]);

    // a model, when one is wired, is handed the question and the guide — and no guest PII
    const llm = new FakeLlmProvider();
    const byModel = await suggest(llm);
    expect(byModel?.origin).toBe("llm");
    expect(byModel?.warnings).toEqual(["sensitive_before_window"]);
    expect(llm.calls[0]?.question).toBe("Hi! Can we check in early, around 11?");
    expect(llm.calls[0]?.guide.map((g) => g.kind)).toEqual(["arrival"]);
    expect(JSON.stringify(llm.calls[0])).not.toContain("Ana");

    await guideRepo((r) => r.setPublished(propertyId, "en", false));
  });

  it("a reply typed in the OTA's own app answers the guest: no needs-reply, no breach", async () => {
    const guest = fake.emitGuestMessage({
      propertyId: remotePropertyId,
      body: "Is late check-out possible?",
      guestName: "Bo Guest",
      provider: "airbnb",
    });
    await syncThreads({ db: handle.db, ...deps }, { orgId: ORG, propertyId });
    const waiting = await repo((r) =>
      r.list({
        view: "needs_reply",
        userId: STAFF,
        nowIso: clock.now().toString(),
        today: "2026-10-01",
      }),
    );
    expect(waiting.map((t) => t.id)).toContain(
      (
        await repo((r) =>
          r.list({
            view: "all",
            userId: STAFF,
            nowIso: clock.now().toString(),
            today: "2026-10-01",
          }),
        )
      ).find((t) => t.providerThreadId === guest.threadId)!.id,
    );
    clock.advance({ minutes: 9 });
    fake.emitHostReply({ threadId: guest.threadId, body: "Yes, until 13:00." });
    await syncThreads({ db: handle.db, ...deps }, { orgId: ORG, propertyId });
    const after = await repo((r) =>
      r.list({ view: "all", userId: STAFF, nowIso: clock.now().toString(), today: "2026-10-01" }),
    );
    const t = after.find((x) => x.providerThreadId === guest.threadId)!;
    expect(t.lastOutboundAt).not.toBeNull();
    expect(t.sla.needsReply).toBe(false);
    expect(t.sla.breached).toBe(false);
  });

  it("a failed provider send is rendered failed, never as delivered; a retry re-queues it", async () => {
    fake.plan.rules[0]!.times = 10;
    const id = await repo((r) =>
      r.queueGuestMessage(threadId, {
        authorType: "staff",
        authorId: STAFF,
        body: "The code follows shortly.",
        sentAt: clock.now().toString(),
      }),
    );
    let last = { sent: 0, failed: 0, retried: 0 };
    for (let i = 0; i < 6; i++) last = await deliverOutbound({ db: handle.db, ...deps }, ORG);
    expect(last).toEqual({ sent: 0, failed: 0, retried: 0 });
    const [m] = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ delivery_state: string; attempts: number; delivery_error: string }>(
        tx,
        sql`select delivery_state, attempts, delivery_error from message where id = ${id}`,
      ),
    );
    expect(m!.delivery_state).toBe("failed");
    expect(m!.attempts).toBe(5);
    expect(m!.delivery_error).toContain("5xx");
    expect(fake.ledger.messagesSent).toHaveLength(1);
    fake.plan.rules[0]!.times = 0;
    await repo((r) => r.retry(id));
    expect(await deliverOutbound({ db: handle.db, ...deps }, ORG)).toEqual({
      sent: 1,
      failed: 0,
      retried: 0,
    });
  });

  it("a reply whose answer got lost reaches the guest once and stands in the conversation once", async () => {
    const guest = fake.emitGuestMessage({
      propertyId: remotePropertyId,
      body: "Is there a garage?",
      guestName: "Di Driver",
      provider: "booking_com",
    });
    await syncThreads({ db: handle.db, ...deps }, { orgId: ORG, propertyId });
    const [thread] = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ id: string }>(
        tx,
        sql`select id from message_thread where provider_thread_id = ${guest.threadId}`,
      ),
    );
    const say = (body: string) =>
      repo((r) =>
        r.queueGuestMessage(thread!.id, {
          authorType: "staff",
          authorId: STAFF,
          body,
          sentAt: clock.now().toString(),
        }),
      );
    const outbound = async () =>
      (await messages(thread!.id))
        .filter((m) => m.direction === "outbound")
        .map((m) => [m.body, m.delivery_state]);
    const sent = () => fake.ledger.messagesSent.filter((m) => m.threadId === guest.threadId).length;

    // the channel took it and its yes never arrived: it is asked before the text goes out again
    fake.plan.rules.push({ op: "messages.send", fault: "lost_answer", times: 1 });
    await say("Yes, next to the house.");
    expect(await deliverOutbound({ db: handle.db, ...deps }, ORG)).toMatchObject({ retried: 1 });
    expect(sent()).toBe(1);
    expect(await deliverOutbound({ db: handle.db, ...deps }, ORG)).toEqual({
      sent: 0,
      failed: 0,
      retried: 0,
    });
    expect(sent()).toBe(1);
    expect(await outbound()).toEqual([["Yes, next to the house.", "sent"]]);

    // one that never got there does go out again
    fake.plan.rules.push({ op: "messages.send", fault: "5xx", times: 1 });
    await say("It is 12 euros a night.");
    expect(await deliverOutbound({ db: handle.db, ...deps }, ORG)).toMatchObject({ retried: 1 });
    expect(await deliverOutbound({ db: handle.db, ...deps }, ORG)).toMatchObject({ sent: 1 });
    expect(sent()).toBe(2);
    expect(await outbound()).toEqual([
      ["Yes, next to the house.", "sent"],
      ["It is 12 euros a night.", "sent"],
    ]);
  });

  it("MSG-6: an internal note is stored without direction or delivery state and no delivery path can pick it up", async () => {
    await repo((r) =>
      r.addNote(threadId, STAFF, "VIP: owner's cousin, be nice", clock.now().toString()),
    );
    const before = fake.ledger.messagesSent.length;
    expect(await deliverOutbound({ db: handle.db, ...deps }, ORG)).toEqual({
      sent: 0,
      failed: 0,
      retried: 0,
    });
    expect(fake.ledger.messagesSent).toHaveLength(before);
    expect(await repo((r) => r.queuedOutbound())).toHaveLength(0);
    // the storage layer refuses a note that looks deliverable
    await expect(
      asSystem(handle.db, ORG, (tx) =>
        tx.insert(schema.message).values({
          id: Id.next(),
          orgId: ORG,
          threadId,
          kind: "note",
          direction: "outbound",
          authorType: "staff",
          authorId: STAFF,
          bodyEnc: "sealed",
          deliveryState: "queued",
          sentAt: clock.now().toString(),
        }),
      ),
    ).rejects.toThrow();
    // and the domain layer refuses it too
    expect(() =>
      assertSendable({
        kind: "note",
        threadId,
        authorId: STAFF,
        body: "x",
        sentAt: clock.now().toString(),
      }),
    ).toThrow(NoteNeverSentError);
    const detail = await repo((r) => r.detail(threadId, clock.now().toString()));
    expect(detail!.messages.map((m) => m.kind)).toEqual([
      "guest_message",
      "guest_message",
      "guest_message",
      "note",
    ]);
    expect(detail!.booking).toMatchObject({ arrivalDate: "2026-10-05", previousStays: 0 });
  });

  it("automation: fires once per booking, labels the message with rule and version, delivers the door code only inside its window and again after rotation, and stops after a guest reply", async () => {
    const welcome = await repo((r) =>
      r.saveTemplate({
        name: "Welcome",
        category: "arrival",
        locale: "en",
        channelScope: null,
        body: "Hi {{guest.first_name}}, thanks for booking {{property.name}} from {{booking.arrival}}.",
        warnings: [],
        createdBy: STAFF,
      }),
    );
    await repo((r) =>
      r.saveTemplate({
        name: "Welcome",
        category: "arrival",
        locale: "pt",
        channelScope: null,
        body: "Olá {{guest.first_name}}, obrigado por reservar {{property.name}}.",
        warnings: [],
        createdBy: STAFF,
      }),
    );
    const code = await repo((r) =>
      r.saveTemplate({
        name: "Door code",
        category: "access",
        locale: "en",
        channelScope: null,
        body: "Your door code is {{access.code}}, valid from {{access.valid_from}}.",
        warnings: [],
        createdBy: STAFF,
      }),
    );
    const welcomeRule = await repo((r) =>
      r.saveRule({
        name: "Thank you on booking",
        trigger: "booking_confirmed",
        offsetDays: null,
        atLocalTime: null,
        conditions: {},
        templateId: welcome,
        quietFrom: null,
        quietTo: null,
        createdBy: STAFF,
      }),
    );
    const codeRule = await repo((r) =>
      r.saveRule({
        name: "Door code delivery",
        trigger: "access_window",
        offsetDays: null,
        atLocalTime: null,
        conditions: {},
        templateId: code,
        quietFrom: "22:00",
        quietTo: "08:00",
        createdBy: STAFF,
      }),
    );
    await repo((r) => r.setRuleEnabled(welcomeRule, true));
    await repo((r) => r.setRuleEnabled(codeRule, true));

    // a fresh booking (the first one is older than a day: enabling a rule never blasts history)
    fake.emitBooking({
      propertyId,
      roomTypeId,
      ratePlanId,
      arrivalDate: "2026-10-12",
      departureDate: "2026-10-14",
      days: { "2026-10-12": 9000, "2026-10-13": 9000 },
    });
    await ingest();
    // both bookings were confirmed within the last day: the older one (thread already answered by staff) and the new one
    const r1 = await runAutomation({ db: handle.db, ...deps }, ORG);
    expect(r1).toEqual({ sent: 2, skipped: 0, failed: 0 });
    const r2 = await runAutomation({ db: handle.db, ...deps }, ORG);
    expect(r2).toEqual({ sent: 0, skipped: 0, failed: 0 });
    const [b2] = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ id: string }>(tx, sql`select id from booking where arrival_date = '2026-10-12'`),
    );
    const t2 = (await repo((r) => r.threadForBooking(b2!.id)))!;
    let ms = await messages(t2.id);
    expect(ms).toHaveLength(1);
    expect(ms[0]).toMatchObject({
      author_type: "automation",
      delivery_state: "sent",
      automation_rule_name: "Thank you on booking",
    });
    expect(ms[0]!.body).toContain("thanks for booking Alfama Loft from 2026-10-12");
    // the provider opened a thread for the booking-addressed send and the next sync adopts it
    await syncThreads({ db: handle.db, ...deps }, { orgId: ORG, propertyId });
    expect((await repo((r) => r.threadForBooking(b2!.id)))!.providerThreadId).not.toMatch(
      /^booking:/,
    );

    // the door code: nothing before the window even though the credential exists
    await asSystem(handle.db, ORG, (tx) =>
      issueCredential(
        { db: handle.db, clock, crypto, lock: new FakeLockProvider(() => 0.3), log },
        tx,
        ORG,
        {
          propertyId,
          bookingId: b2!.id,
          unitId,
          type: "smart_lock",
          timezone: "Europe/Lisbon",
          arrivalDate: "2026-10-12",
          departureDate: "2026-10-14",
          issuedBy: "test",
        },
      ),
    );
    expect(await runAutomation({ db: handle.db, ...deps }, ORG)).toEqual({
      sent: 0,
      skipped: 0,
      failed: 0,
    });
    // 2026-10-11 14:00 Lisbon (13:00Z): window opened at 13:00Z the day before arrival
    clock.set("2026-10-11T13:30:00Z");
    expect(await runAutomation({ db: handle.db, ...deps }, ORG)).toEqual({
      sent: 1,
      skipped: 0,
      failed: 0,
    });
    ms = await messages(t2.id);
    expect(ms.at(-1)!.body).toMatch(/Your door code is \d{6}/);
    const [cred] = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ delivery_state: string }>(
        tx,
        sql`select delivery_state from access_credential where booking_id = ${b2!.id} and revoked_at is null`,
      ),
    );
    expect(cred!.delivery_state).toBe("delivered");
    // AUTO-2: a second automated message the same local day is refused (daily limit 1)
    expect(await runAutomation({ db: handle.db, ...deps }, ORG)).toEqual({
      sent: 0,
      skipped: 0,
      failed: 0,
    });

    // rotation: a new credential means a new window and a new delivery, next day
    await asSystem(handle.db, ORG, (tx) =>
      tx.execute(
        sql`update access_credential set revoked_at = now(), revoke_reason = 'rotated' where booking_id = ${b2!.id}`,
      ),
    );
    clock.set("2026-10-12T09:00:00Z");
    await asSystem(handle.db, ORG, (tx) =>
      issueCredential(
        { db: handle.db, clock, crypto, lock: new FakeLockProvider(() => 0.9), log },
        tx,
        ORG,
        {
          propertyId,
          bookingId: b2!.id,
          unitId,
          type: "smart_lock",
          timezone: "Europe/Lisbon",
          arrivalDate: "2026-10-12",
          departureDate: "2026-10-14",
          issuedBy: "test",
        },
      ),
    );
    expect(await runAutomation({ db: handle.db, ...deps }, ORG)).toEqual({
      sent: 1,
      skipped: 0,
      failed: 0,
    });

    // AUTO-3: the guest replies; the next scheduled automation hands over to a human
    const t2remote = (await repo((r) => r.threadForBooking(b2!.id)))!;
    fake.emitGuestMessage({
      propertyId: remotePropertyId,
      threadId: t2remote.providerThreadId,
      body: "Thanks! One more thing: is there parking?",
    });
    await syncThreads({ db: handle.db, ...deps }, { orgId: ORG, propertyId });
    const checkout = await repo((r) =>
      r.saveRule({
        name: "Checkout info",
        trigger: "checkout_day",
        offsetDays: null,
        atLocalTime: "08:00",
        conditions: {},
        templateId: welcome,
        quietFrom: null,
        quietTo: null,
        createdBy: STAFF,
      }),
    );
    await repo((r) => r.setRuleEnabled(checkout, true));
    clock.set("2026-10-14T08:30:00Z");
    const r3 = await runAutomation({ db: handle.db, ...deps }, ORG);
    expect(r3).toEqual({ sent: 0, skipped: 1, failed: 0 });
    const runs = await repo((r) => r.runs());
    expect(runs[0]).toMatchObject({ ruleName: "Checkout info", state: "skipped" });
    expect(runs[0]!.reason).toContain("AUTO-3");
    const stats = await repo((r) => r.automationStats("2026-01-01T00:00:00Z"));
    expect(stats.skipped).toBe(runs.filter((x) => x.state === "skipped").length);
    expect(stats.sent).toBe(runs.filter((x) => x.state === "sent").length);
    expect(stats.reviewRequests).toBe(0);
    // AUTO-4: every automated message names its rule and version
    const detail = await repo((r) => r.detail(t2.id, clock.now().toString()));
    expect(
      detail!.messages
        .filter((m) => m.authorType === "automation")
        .every((m) => m.automationRuleName && m.automationRuleVersion === 1),
    ).toBe(true);
  });

  it("AUTO-6: the property kill switch stops every automation instantly", async () => {
    await repo((r) => r.setKillSwitch(propertyId, true));
    fake.emitBooking({
      propertyId,
      roomTypeId,
      ratePlanId,
      arrivalDate: "2026-10-20",
      departureDate: "2026-10-21",
      days: { "2026-10-20": 9000 },
      otaName: "Website",
    });
    await ingest();
    const r = await runAutomation({ db: handle.db, ...deps }, ORG);
    expect(r.sent).toBe(0);
    expect(r.skipped).toBeGreaterThan(0);
    await repo((rr) => rr.setKillSwitch(propertyId, false));
  });

  it("a direct thread goes out over mail, not the provider", async () => {
    const [b] = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ id: string; channex_booking_id: string; guest_id: string }>(
        tx,
        sql`select id, channex_booking_id, guest_id from booking where arrival_date = '2026-10-20'`,
      ),
    );
    const direct = (await repo((r) => r.bookingsForAutomation("2026-10-14", 2, 14))).find(
      (x) => x.bookingId === b!.id,
    )!;
    expect(direct.provider).toBe("direct");
    const tid = await repo((r) => r.ensureThreadForBooking(direct));
    await repo((r) =>
      r.queueGuestMessage(tid, {
        authorType: "staff",
        authorId: STAFF,
        body: "See you soon",
        sentAt: clock.now().toString(),
      }),
    );
    const before = fake.ledger.messagesSent.length;
    expect(await deliverOutbound({ db: handle.db, ...deps }, ORG)).toEqual({
      sent: 1,
      failed: 0,
      retried: 0,
    });
    expect(fake.ledger.messagesSent).toHaveLength(before);
    expect(mails.at(-1)).toMatchObject({ body: "See you soon" });
  });

  it("CXMSG-1: a 403 on the thread list names the missing Messages app once, and the gap closes on the next good sync", async () => {
    const forbidden = new FakeProvider();
    forbidden.listThreads = async () => {
      throw new AuthorizationError("Forbidden", { op: "message_threads.list" });
    };
    const events = () =>
      asSystem(handle.db, ORG, (tx) =>
        new DrizzleChannelRepository(tx, ORG).listEvents({ propertyId, openOnly: true }),
      );
    await pollThreads({ db: handle.db, ...deps, provider: forbidden }, ORG);
    await pollThreads({ db: handle.db, ...deps, provider: forbidden }, ORG);
    const open = (await events()).filter((e) => e.type === "messages_app_missing");
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ severity: "p2", connectionId: null });
    expect(open[0]?.message).toContain("Alfama Loft");
    expect(open[0]?.message).toContain("Channex Messages");
    await pollThreads({ db: handle.db, ...deps }, ORG);
    expect((await events()).filter((e) => e.type === "messages_app_missing")).toHaveLength(0);
  });

  it("Airbnb requests mirror the live feed; a decision reaches Airbnb once and one made there lands here", async () => {
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    const { eventId } = fake.emitBookingRequest({
      propertyId: remotePropertyId,
      kind: "reservation_request",
      checkIn: day(10),
      checkOut: day(13),
      guests: 3,
      guestName: "Rui",
      payoutText: "€420",
    });
    const d = { db: handle.db, ...deps };
    expect(await syncRequests(d, { orgId: ORG, propertyId })).toEqual({ requests: 1, created: 1 });
    expect((await syncRequests(d, { orgId: ORG, propertyId })).created).toBe(0);
    const [open] = await repo((r) => r.listRequests({}));
    expect(open).toMatchObject({
      kind: "reservation_request",
      state: "open",
      providerEventId: eventId,
      guestName: "Rui",
      details: { checkIn: day(10), checkOut: day(13), nights: 3, guests: 3, payoutText: "€420" },
    });
    expect(open!.respondBy).not.toBeNull();
    // the console records the decision; the worker carries it, exactly once
    const now = new Date().toISOString();
    expect(
      await repo((r) =>
        r.markRequestDeciding(open!.id, {
          resolution: { kind: "reservation_request", accept: true },
          byUserId: STAFF,
          nowIso: now,
        }),
      ),
    ).toBe(true);
    expect(await deliverRequestDecision(d, ORG, open!.id)).toEqual({ state: "accepted" });
    expect(await deliverRequestDecision(d, ORG, open!.id)).toEqual({ state: "accepted" });
    expect(fake.ledger.requestResolutions).toEqual([
      { eventId, resolution: { kind: "reservation_request", accept: true } },
    ]);
    const [done] = await repo((r) => r.listRequests({ state: "all" }));
    expect(done).toMatchObject({ state: "accepted", resolvedBy: STAFF });
    // a later sync keeps our record; a request answered on Airbnb closes here
    await syncRequests(d, { orgId: ORG, propertyId });
    expect((await repo((r) => r.listRequests({ state: "all" })))[0]!.state).toBe("accepted");
    const second = fake.emitBookingRequest({
      propertyId: remotePropertyId,
      kind: "inquiry",
      checkIn: day(20),
      checkOut: day(22),
    });
    // the request may land before its thread; the next sync fills the link in
    await syncRequests(d, { orgId: ORG, propertyId });
    await pollThreads(d, ORG);
    await syncRequests(d, { orgId: ORG, propertyId });
    const inquiry = (await repo((r) => r.listRequests({}))).find(
      (r) => r.providerEventId === second.eventId,
    );
    expect(inquiry).toMatchObject({ kind: "inquiry", state: "open" });
    expect(inquiry!.threadId).not.toBeNull();
    expect(await repo((r) => r.requestForThread(inquiry!.threadId!))).toMatchObject({
      id: inquiry!.id,
    });
    await fake.resolveLiveFeedEvent(
      { id: second.eventId },
      { kind: "inquiry", type: "preapproval" },
      { dedupeKey: "t", requestId: "t" },
    );
    await syncRequests(d, { orgId: ORG, propertyId });
    expect(await repo((r) => r.request(inquiry!.id))).toMatchObject({
      state: "preapproved",
      resolvedBy: null,
    });
  });

  it("reviews sync once and a response reaches the OTA", async () => {
    fake.emitReview({
      propertyId: remotePropertyId,
      bookingId: fake.ledger.emitted[0]!.bookingId,
      rating: 9,
      text: "Lovely flat",
    });
    expect(await syncReviews({ db: handle.db, ...deps }, { orgId: ORG, propertyId })).toEqual({
      reviews: 1,
      created: 1,
    });
    expect(
      (await syncReviews({ db: handle.db, ...deps }, { orgId: ORG, propertyId })).created,
    ).toBe(0);
    const [rv] = await repo((r) => r.listReviews({}));
    expect(rv).toMatchObject({
      rating: 9,
      provider: "booking_com",
      responseState: "pending",
      bookingId,
    });
    await repo((r) => r.queueReviewResponse(rv!.id, "Thank you, Ana!", STAFF));
    await deliverOutbound({ db: handle.db, ...deps }, ORG);
    expect(fake.ledger.reviewResponses).toEqual([
      { reviewId: expect.any(String), body: "Thank you, Ana!" },
    ]);
    expect((await repo((r) => r.listReviews({})))[0]!.responseState).toBe("responded");
    // the OTA refuses the reply later (docs: reply_error, `updated_review`): the next sync says so
    fake.refuseReviewReply(fake.ledger.reviewResponses[0]!.reviewId, "window closed");
    await syncReviews({ db: handle.db, ...deps }, { orgId: ORG, propertyId });
    const refused = (await repo((r) => r.listReviews({}))).find((r) => r.id === rv!.id)!;
    expect(refused.responseState).toBe("failed");
    expect(refused.response).toMatchObject({ deliveryState: "failed" });
  });
  it("Airbnb: the host reviews the guest through the worker and the guest's review stops being hidden", async () => {
    const d = { db: handle.db, ...deps };
    const id = fake.emitReview({
      propertyId: remotePropertyId,
      rating: 10,
      text: "Hidden until reviewed",
      ota: "Airbnb",
      hidden: true,
    });
    await syncReviews(d, { orgId: ORG, propertyId });
    const mine = (await repo((r) => r.listReviews({}))).find(
      (r) => r.body === "Hidden until reviewed",
    );
    expect(mine).toMatchObject({ provider: "airbnb", hidden: true, guestReview: null });
    const review = {
      scores: [
        { category: "cleanliness" as const, rating: 5 },
        { category: "respect_house_rules" as const, rating: 5 },
        { category: "communication" as const, rating: 4 },
      ],
      publicReview: "Great guest",
      isRecommended: true,
    };
    expect(await repo((r) => r.queueGuestReview(mine!.id, review))).toBe(true);
    const out = await deliverOutbound(d, ORG);
    expect(out.failed).toBe(0);
    expect(fake.ledger.guestReviews).toEqual([{ reviewId: id, review }]);
    const after = (await repo((r) => r.listReviews({}))).find((r) => r.id === mine!.id);
    expect(after).toMatchObject({
      hidden: false,
      guestReview: { deliveryState: "sent", publicReview: "Great guest" },
    });
    expect(after!.guestReview!.reviewedAt).not.toBeNull();
    // sent once: a second queue attempt is refused and nothing else goes out
    expect(await repo((r) => r.queueGuestReview(mine!.id, review))).toBe(false);
    await deliverOutbound(d, ORG);
    expect(fake.ledger.guestReviews).toHaveLength(1);
    // the next sync keeps the reveal even though the fake's copy is authoritative
    await syncReviews(d, { orgId: ORG, propertyId });
    expect((await repo((r) => r.listReviews({}))).find((r) => r.id === mine!.id)!.hidden).toBe(
      false,
    );
  });
});

describe("what a guest leaves empty", () => {
  it("a photo without a word, from somebody with one name, takes no page down", async () => {
    const at = "2026-11-02";
    const { bookingId } = fake.emitBooking({
      propertyId,
      roomTypeId,
      ratePlanId,
      arrivalDate: at,
      departureDate: "2026-11-03",
      days: { [at]: 10000 },
      guest: { name: "Sukarno", surname: "", email: "sukarno@example.com" },
    });
    await ingest();
    // docs: messages-collection, `message` "Can be empty, if `attachments` is present"
    fake.emitGuestMessage({ propertyId: remotePropertyId, bookingId, body: "", guestName: "" });
    await syncThreads({ db: handle.db, ...deps }, { orgId: ORG, propertyId });
    const today = "2026-10-01";
    const stays = await asSystem(handle.db, ORG, (tx) =>
      new DrizzleReservationRepository(tx, ORG, crypto).list({ from: at, to: at }, today),
    );
    expect(stays.rows.map((r) => r.guestFullName)).toEqual(["Sukarno"]);
    const rows = await repo((r) =>
      r.list({ view: "all", userId: STAFF, nowIso: clock.now().toString(), today }),
    );
    const mine = rows.find((r) => r.arrivalDate === at)!;
    expect(mine.preview).toBe("");
    expect((await messages(mine.id)).map((m) => m.body)).toEqual([""]);
    const open = await repo((r) => r.detail(mine.id, clock.now().toString()));
    expect(open!.messages.map((m) => m.body)).toEqual([""]);
  });
});

describe("what a guest sends along (MSG-7)", () => {
  const PHOTO = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const photo = { filename: "caldeira 2.jpg", contentType: "image/jpeg", bytes: PHOTO };
  const manual = {
    filename: "manual.pdf",
    contentType: "application/pdf",
    bytes: new TextEncoder().encode("%PDF-1.7 how it works"),
  };
  const sync = () => syncThreads({ db: handle.db, ...deps }, { orgId: ORG, propertyId });
  const open = (id: string) => repo((r) => r.detail(id, clock.now().toString()));
  const inbox = () =>
    repo((r) =>
      r.list({
        view: "all",
        userId: STAFF,
        nowIso: clock.now().toString(),
        today: "2026-10-01",
      }),
    );
  let threadId: string;
  let remoteThreadId: string;

  beforeAll(async () => {
    clock.advance({ hours: 1 });
    remoteThreadId = fake.emitGuestMessage({
      propertyId: remotePropertyId,
      provider: "airbnb",
      body: "Look at this",
      guestName: "Rosa",
      files: [photo, manual],
    }).threadId;
    await sync();
    threadId = (await inbox()).find((r) => r.guestName === "Rosa")!.id;
  });

  it("stands under its message, and can be read from the channel manager", async () => {
    const [m] = (await open(threadId))!.messages;
    expect(m!.body).toBe("Look at this");
    expect(m!.attachments.map((a) => [a.filename, a.contentType])).toEqual([
      ["caldeira 2.jpg", "image/jpeg"],
      ["manual.pdf", "application/pdf"],
    ]);
    const kept = await repo((r) => r.file(m!.attachments[0]!.id));
    expect(kept).toMatchObject({ filename: "caldeira 2.jpg", contentType: "image/jpeg" });
    const file = await fake.downloadAttachment(
      { id: kept!.providerRef },
      { dedupeKey: "t", requestId: "t" },
    );
    expect(file.bytes).toEqual(PHOTO);
    expect(await repo((r) => r.file(Id.next()))).toBeNull();
  });

  it("the list says that somebody sent a photo when they wrote nothing", async () => {
    const row = async () => (await inbox()).find((r) => r.id === threadId)!;
    expect(await row()).toMatchObject({ preview: "Look at this", previewFile: null });
    for (const [file, says] of [
      [photo, "photo"],
      [manual, "file"],
    ] as const) {
      clock.advance({ minutes: 1 });
      fake.emitGuestMessage({
        propertyId: remotePropertyId,
        threadId: remoteThreadId,
        body: "",
        files: [file],
      });
      await sync();
      expect(await row()).toMatchObject({ preview: "", previewFile: says });
    }
    // read twice, it is there once
    await sync();
    const all = (await open(threadId))!.messages.flatMap((m) => m.attachments);
    expect(all.map((a) => a.filename)).toEqual([
      "caldeira 2.jpg",
      "manual.pdf",
      "caldeira 2.jpg",
      "manual.pdf",
    ]);
  });

  it("the question stays what they wrote before the photo", async () => {
    const draft = await asSystem(handle.db, ORG, (tx) =>
      suggestThreadReply(
        tx,
        ORG,
        crypto,
        threadId,
        { greeting: "Hi,", closing: "Bye", fieldLabels: {} },
        clock.now().toString(),
      ),
    );
    expect(draft?.question).toBe("Look at this");
  });

  it("a file kept before files knew their message finds it, and one that cannot is given up", async () => {
    const before = (await open(threadId))!.messages.map((m) => m.attachments.length);
    await asSystem(handle.db, ORG, async (tx) => {
      await tx.execute(sql`update attachment set message_id = null where thread_id = ${threadId}`);
      await tx.insert(schema.attachment).values({
        id: Id.next(),
        orgId: ORG,
        threadId,
        filename: "gone.jpg",
        contentType: "image/jpeg",
        storageRef: "provider:attachments/1/gone.jpg",
        providerRef: "attachments/1/gone.jpg",
      });
    });
    expect((await open(threadId))!.messages.flatMap((m) => m.attachments)).toEqual([]);
    const listed = vi.spyOn(fake, "listThreads");
    // nothing new was written, and still everything is read once
    clock.advance({ hours: 2 });
    await sync();
    expect((await open(threadId))!.messages.map((m) => m.attachments.length)).toEqual(before);
    clock.advance({ minutes: 2 });
    await sync();
    expect(listed.mock.calls.map(([q]) => q.updatedSince)).toEqual([undefined, expect.any(String)]);
    listed.mockRestore();
  });

  it("is gone with what the guest wrote when their data is erased", async () => {
    const [m] = (await open(threadId))!.messages;
    const { id } = m!.attachments[0]!;
    await asSystem(handle.db, ORG, (tx) =>
      tx.execute(
        sql`update message_thread set erased_at = ${clock.now().toString()} where id = ${threadId}`,
      ),
    );
    expect(await repo((r) => r.file(id))).toBeNull();
    await asSystem(handle.db, ORG, (tx) =>
      tx.execute(sql`update message_thread set erased_at = null where id = ${threadId}`),
    );
  });
});

describe("who the guests are and what they write, at rest (spec 13 PRIV-1)", () => {
  it("is readable nowhere", async () => {
    const said = ["Ana Guest", "Bo Guest", "Can we check in early"];
    expect(await columnsWith(handle.db, said)).toEqual([]);
  });
});
