import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  AuthorizationError,
  createProperty,
  FakeClock,
  Id,
  ingestProperty,
  NoteNeverSentError,
  assertSendable,
  TransientError,
  ValidationError,
  type LiveFeedResolution,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import { columnsWith, createTestDb } from "@pms/db/testing";
import {
  asSystem,
  BookingRepositoryPerCall,
  DrizzleChannelRepository,
  DrizzleMessagingRepository,
  DrizzleReservationRepository,
  DrizzlePropertyRepository,
  rawRows,
  schema,
  sql,
  uuids,
  withoutTenant,
  withTenant,
  type DbHandle,
} from "@pms/db";
import { createCrypto, createLogger, DEV_MASTER_KEY } from "@pms/runtime";
import {
  deliverOutbound,
  firstResponseKpi,
  syncReviews,
  syncRequests,
  deliverRequestDecision,
  pollThreads,
  syncThreads,
} from "./messaging.js";

/**
 * M4 exit (spec 15): a guest message appears after sync with an unread count and
 * an SLA deadline; a duplicate webhook or a re-sync adds nothing; a failed
 * provider send renders `failed`, never delivered; a note has no path to the
 * provider (MSG-6); the first-response KPI is measurable. The messages that go
 * out by themselves are in journey.int.test.ts.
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
      firstResponseKpi(tx, ORG, crypto, {
        sinceIso: "2026-09-01T00:00:00Z",
        nowIso: clock.now().toString(),
      }),
    );
    expect(kpi).toMatchObject({ overall: 7, withinHour: 1, withinDay: 1, waiting: 0 });
    expect(kpi.byChannel[0]).toMatchObject({ provider: "booking_com", median: 7, n: 1 });
    const rows = await repo((r) =>
      r.list({
        view: "needs_reply",
        userId: STAFF,
        nowIso: clock.now().toString(),
      }),
    );
    expect(rows).toHaveLength(0);
  });

  const replyTimes = (nowIso = clock.now().toString()) =>
    asSystem(handle.db, ORG, (tx) =>
      firstResponseKpi(tx, ORG, crypto, { sinceIso: "2026-09-01T00:00:00Z", nowIso }),
    );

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
      }),
    );
    expect(waiting.map((t) => t.id)).toContain(
      (
        await repo((r) =>
          r.list({
            view: "all",
            userId: STAFF,
            nowIso: clock.now().toString(),
          }),
        )
      ).find((t) => t.providerThreadId === guest.threadId)!.id,
    );
    // a guest who waits counts as late once the hour, or the day, is over; never before
    expect(await replyTimes()).toMatchObject({ waiting: 1, waitingLong: 0, withinHour: 1 });
    expect(await replyTimes("2026-10-02T12:00:00Z")).toMatchObject({
      overall: 7,
      waiting: 1,
      waitingLong: 1,
      withinHour: 0.5,
      withinDay: 0.5,
    });
    clock.advance({ minutes: 9 });
    fake.emitHostReply({ threadId: guest.threadId, body: "Yes, until 13:00." });
    await syncThreads({ db: handle.db, ...deps }, { orgId: ORG, propertyId });
    const after = await repo((r) =>
      r.list({ view: "all", userId: STAFF, nowIso: clock.now().toString() }),
    );
    const t = after.find((x) => x.providerThreadId === guest.threadId)!;
    expect(t.lastOutboundAt).not.toBeNull();
    expect(t.sla.needsReply).toBe(false);
    expect(t.sla.breached).toBe(false);
    const kpi = await replyTimes();
    expect(kpi).toMatchObject({ overall: 8, waiting: 0, withinDay: 1 });
    expect(kpi.byAgent).toContainEqual({
      agentId: null,
      name: null,
      automatic: false,
      median: 9,
      n: 1,
    });
  });

  it("an automatic answer counts as an answer, a message a rule sends on its own does not", async () => {
    const at = (minutes: number) =>
      new Date(clock.now().epochMilliseconds + minutes * 60_000).toISOString();
    const say = (minutes: number, x: Partial<typeof schema.message.$inferInsert>) => ({
      id: Id.next(),
      orgId: ORG,
      threadId,
      kind: "guest_message",
      bodyEnc: "s:…",
      sentAt: new Date(at(minutes)),
      ...x,
    });
    const rows = [
      say(1, { direction: "inbound", authorType: "guest", deliveryState: "received" }),
      say(2, { direction: "outbound", authorType: "automation", deliveryState: "sent" }),
      say(4, {
        direction: "outbound",
        authorType: "automation",
        deliveryState: "sent",
        assist: { by: "guide", automatic: true },
      }),
    ] as Array<typeof schema.message.$inferInsert>;
    await asSystem(handle.db, ORG, (tx) => tx.insert(schema.message).values(rows));
    const kpi = await replyTimes(at(5));
    expect(kpi.byAgent.find((a) => a.automatic)).toMatchObject({ median: 3, n: 1 });
    expect(kpi.waiting).toBe(0);
    await asSystem(handle.db, ORG, (tx) =>
      tx.execute(sql`delete from message where id = any(${uuids(rows.map((r) => r.id))})`),
    );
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
    expect(await repo((r) => r.queuedOutbound(clock.now().toString()))).toHaveLength(0);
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

  // docs: api-v.1-documentation/messages-collection
  it.each([
    ["who booked here", "Website", "2026-10-20"],
    ["whose channel has no messages", "Vrbo", "2026-10-24"],
  ])("a guest %s is written to by mail, not through the provider", async (_, otaName, night) => {
    fake.emitBooking({
      propertyId,
      roomTypeId,
      ratePlanId,
      arrivalDate: night,
      departureDate: `${night.slice(0, 8)}${String(Number(night.slice(8)) + 1)}`,
      days: { [night]: 9000 },
      otaName,
    });
    await ingest();
    const [b] = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ id: string }>(tx, sql`select id from booking where arrival_date = ${night}`),
    );
    const tid = await repo((r) => r.ensureThreadForBooking(b!.id));
    expect(await repo((r) => r.ensureThreadForBooking(b!.id))).toBe(tid);
    await repo((r) =>
      r.queueGuestMessage(tid, {
        authorType: "staff",
        authorId: STAFF,
        body: `See you soon, ${otaName}`,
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
    expect(mails.at(-1)).toMatchObject({ body: `See you soon, ${otaName}` });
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

  it("an answer Airbnb will not take comes back with its reason; who decided there first is believed; time runs out", async () => {
    const d = { db: handle.db, ...deps };
    const ask = async (from: string, to: string, kind: "inquiry" | "reservation_request") => {
      const { eventId } = fake.emitBookingRequest({
        propertyId: remotePropertyId,
        kind,
        checkIn: from,
        checkOut: to,
        guestName: "Mina",
      });
      await syncRequests(d, { orgId: ORG, propertyId });
      const row = (await repo((r) => r.listRequests({}))).find(
        (r) => r.providerEventId === eventId,
      );
      return { eventId, id: row!.id };
    };
    const decide = (id: string, resolution: LiveFeedResolution) =>
      repo((r) =>
        r.markRequestDeciding(id, {
          resolution: { ...resolution },
          byUserId: STAFF,
          nowIso: deps.clock.now().toString(),
        }),
      );
    const state = (id: string) => repo((r) => r.request(id));
    const answering = (error: Error) => ({
      ...d,
      provider: Object.assign(Object.create(fake) as FakeProvider, {
        resolveLiveFeedEvent: () => Promise.reject(error),
      }),
    });

    // refused for good: open again, with the reason, and free for another answer
    const offer = await ask("2027-05-03", "2027-05-06", "inquiry");
    await decide(offer.id, { kind: "inquiry", type: "special_offer", totalPrice: 5 });
    const no = new ValidationError("live_feed.resolve: total_price: is too low");
    expect(await deliverRequestDecision(answering(no), ORG, offer.id)).toEqual({ state: "open" });
    expect(await state(offer.id)).toMatchObject({
      state: "open",
      resolvedBy: null,
      resolution: { refused: "live_feed.resolve: total_price: is too low" },
    });
    expect(await decide(offer.id, { kind: "inquiry", type: "preapproval" })).toBe(true);
    // Airbnb out of reach: the answer waits, the queue tries again, and later the poll does
    const gone = new TransientError("live_feed.resolve: HTTP 503");
    await expect(deliverRequestDecision(answering(gone), ORG, offer.id)).rejects.toThrow("503");
    await syncRequests(d, { orgId: ORG, propertyId });
    expect(await state(offer.id)).toMatchObject({ state: "deciding" });
    deps.clock.advance({ minutes: 11 });
    await syncRequests(d, { orgId: ORG, propertyId });
    expect(await state(offer.id)).toMatchObject({ state: "preapproved", resolvedBy: STAFF });

    // somebody declined in the Airbnb app a moment before: their decision stands, not ours
    const both = await ask("2027-05-10", "2027-05-12", "reservation_request");
    await fake.resolveLiveFeedEvent(
      { id: both.eventId },
      { kind: "reservation_request", accept: false },
      { dedupeKey: "app", requestId: "app" },
    );
    await decide(both.id, { kind: "reservation_request", accept: true });
    expect(await deliverRequestDecision(d, ORG, both.id)).toEqual({ state: "declined" });
    expect(await state(both.id)).toMatchObject({ state: "declined", resolvedBy: null });

    // nobody answered: it stops waiting here too, until Airbnb says what became of it
    const late = await ask("2027-05-20", "2027-05-22", "reservation_request");
    const until = Date.parse((await state(late.id))!.respondBy!);
    deps.clock.set(new Date(until + 5 * 60_000).toISOString());
    await syncRequests(d, { orgId: ORG, propertyId });
    expect(await state(late.id)).toMatchObject({ state: "open" });
    deps.clock.advance({ minutes: 10 });
    await syncRequests(d, { orgId: ORG, propertyId });
    expect(await state(late.id)).toMatchObject({ state: "expired" });
    expect((await repo((r) => r.listRequests({}))).map((r) => r.id)).not.toContain(late.id);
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
      customer: { name: "Sukarno", surname: "", email: "sukarno@example.com" },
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
      r.list({ view: "all", userId: STAFF, nowIso: clock.now().toString() }),
    );
    const mine = rows.find((r) => r.arrivalDate === at)!;
    expect(mine.preview).toBe("");
    expect((await messages(mine.id)).map((m) => m.body)).toEqual([""]);
    const open = await repo((r) => r.detail(mine.id, clock.now().toString()));
    expect(open!.messages.map((m) => m.body)).toEqual([""]);
  });
});

describe("what a guest sends along (MSG-30)", () => {
  const photo = {
    filename: "caldeira 2.jpg",
    contentType: "image/jpeg",
    bytes: Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9]),
  };
  const manual = {
    filename: "manual.pdf",
    contentType: "application/pdf",
    bytes: new TextEncoder().encode("%PDF-1.7 how it works"),
  };
  const sync = () => syncThreads({ db: handle.db, ...deps }, { orgId: ORG, propertyId });
  const now = () => clock.now().toString();
  const inbox = (view: "all" | "needs_reply" = "all") =>
    repo((r) => r.list({ view, userId: STAFF, nowIso: now() }));
  const row = async () => (await inbox()).find((r) => r.id === threadId)!;
  const open = async () => (await repo((r) => r.detail(threadId, now())))!;
  const sends = async (body: string, files: Array<typeof photo> = []) => {
    clock.advance({ minutes: 1 });
    fake.emitGuestMessage({
      propertyId: remotePropertyId,
      threadId: remoteThreadId,
      body,
      files,
    });
    await sync();
  };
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
    const [m] = (await open()).messages;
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
    expect(file.bytes).toEqual(photo.bytes);
    expect(await repo((r) => r.file(Id.next()))).toBeNull();
  });

  it("the list says that somebody sent a photo when they wrote nothing", async () => {
    expect(await row()).toMatchObject({ preview: "Look at this", previewFile: null });
    await sends("", [photo]);
    expect(await row()).toMatchObject({ preview: "", previewFile: "photo" });
    await sends("", [manual]);
    expect(await row()).toMatchObject({ preview: "", previewFile: "file" });
    // read twice, it is there once
    await sync();
    const all = (await open()).messages.flatMap((m) => m.attachments);
    expect(all.map((a) => a.filename)).toEqual([
      "caldeira 2.jpg",
      "manual.pdf",
      "caldeira 2.jpg",
      "manual.pdf",
    ]);
  });

  it("a photo waits for an answer, by itself and after a thank you", async () => {
    const waits = async () => (await inbox("needs_reply")).some((r) => r.id === threadId);
    const answer = async () => {
      clock.advance({ minutes: 1 });
      await repo((r) =>
        r.queueGuestMessage(threadId, {
          authorType: "staff",
          authorId: STAFF,
          body: "Somebody is on the way.",
          sentAt: now(),
        }),
      );
      expect(await waits()).toBe(false);
    };
    await answer();
    await sends("Thank you!");
    expect(await waits()).toBe(false);
    await sends("", [photo]);
    expect(await waits()).toBe(true);
    await answer();
    await sends("", [photo]);
    expect(await waits()).toBe(true);
  });

  it("a file kept before files knew their message finds it, and one that cannot is given up", async () => {
    const before = (await open()).messages.map((m) => m.attachments.length);
    await asSystem(handle.db, ORG, async (tx) => {
      await tx.execute(sql`update attachment set message_id = null where thread_id = ${threadId}`);
      await tx.execute(sql`update message_thread set answer_needed = false where id = ${threadId}`);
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
    expect((await open()).messages.flatMap((m) => m.attachments)).toEqual([]);
    const listed = vi.spyOn(fake, "listThreads");
    // nothing new was written, and still everything is read once
    clock.advance({ hours: 2 });
    await sync();
    expect((await open()).messages.map((m) => m.attachments.length)).toEqual(before);
    expect((await row()).answerNeeded).toBe(true);
    clock.advance({ minutes: 2 });
    await sync();
    expect(listed.mock.calls.map(([q]) => q.updatedSince)).toEqual([undefined, expect.any(String)]);
    listed.mockRestore();
  });

  it("is out of reach once what the guest wrote is erased", async () => {
    const { id } = (await open()).messages[0]!.attachments[0]!;
    const erased = (at: string | null) =>
      asSystem(handle.db, ORG, (tx) =>
        tx.execute(sql`update message_thread set erased_at = ${at} where id = ${threadId}`),
      );
    await erased(now());
    expect(await repo((r) => r.file(id))).toBeNull();
    await erased(null);
    expect(await repo((r) => r.file(id))).not.toBeNull();
  });
});

describe("who the guests are and what they write, at rest (spec 13 PRIV-1)", () => {
  it("is readable nowhere", async () => {
    const said = ["Ana Guest", "Bo Guest", "Can we check in early"];
    expect(await columnsWith(handle.db, said)).toEqual([]);
  });
});
