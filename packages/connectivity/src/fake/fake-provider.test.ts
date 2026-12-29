import { describe, expect, it } from "vitest";
import {
  roomTerms,
  ThrottleError,
  toldWhenBooking,
  TransientError,
  whereFrom,
  type BookingRevisionPayload,
} from "@pms/core";
import { FakeProvider } from "./fake-provider.js";

const meta = { dedupeKey: "k", requestId: "r" };

describe("FakeProvider", () => {
  it("serves the feed until acked, and records the ledger", async () => {
    const fake = new FakeProvider();
    const rev = fake.emitBooking({
      propertyId: "p",
      roomTypeId: "rt",
      ratePlanId: "rp",
      arrivalDate: "2026-10-01",
      departureDate: "2026-10-03",
      days: { "2026-10-01": 10000, "2026-10-02": 10000 },
    });
    const page = await fake.listBookingRevisions("p", undefined, meta);
    expect(page.revisions.map((r) => r.revisionId)).toEqual([rev.revisionId]);
    await fake.ackBookingRevisions([rev.revisionId], meta);
    expect((await fake.listBookingRevisions("p", undefined, meta)).revisions).toEqual([]);
    expect(fake.ledger.acks).toHaveLength(1);
    fake.modifyBooking(rev.bookingId, {
      departureDate: "2026-10-04",
      days: { "2026-10-01": 10000, "2026-10-02": 10000, "2026-10-03": 9000 },
    });
    fake.cancelBooking(rev.bookingId);
    expect(fake.ledger.emitted.map((r) => r.status)).toEqual(["new", "modified", "cancelled"]);
    expect(fake.pendingWebhookCount).toBe(3);
  });

  it("lists bookings whether they are acknowledged or not, and names what cannot be read", async () => {
    const fake = new FakeProvider();
    const emit = (night: number) =>
      fake.emitBooking({
        ...{ propertyId: "p", roomTypeId: "rt", ratePlanId: "rp" },
        arrivalDate: `2026-10-${String(night).padStart(2, "0")}`,
        departureDate: `2026-10-${String(night + 1).padStart(2, "0")}`,
        days: { [`2026-10-${String(night).padStart(2, "0")}`]: 100 },
      });
    const revs = Array.from({ length: 12 }, (_, i) => emit(i + 1));
    fake.acknowledgeElsewhere(revs[0]!);
    fake.emitUnreadable("p", { revisionId: "odd", reason: "no arrival date" });
    const feed = await fake.listBookingRevisions("p", undefined, meta);
    expect(feed.revisions[0]!.revisionId).toBe(revs[1]!.revisionId);
    expect(feed.unreadable).toEqual([{ revisionId: "odd", reason: "no arrival date" }]);
    // the list turns pages, and leaves out what is over
    const query = { propertyId: "p", departureFrom: "2026-10-03" };
    const first = await fake.listBookings(query, undefined, meta);
    const rest = await fake.listBookings(query, first.nextCursor, meta);
    expect([...first.bookings, ...rest.bookings].map((b) => b.id)).toEqual(
      revs.slice(1).map((r) => r.bookingId),
    );
    expect(rest.nextCursor).toBeUndefined();
  });

  it("writes a booking as Channex does: read again, it says the same (BK-12)", () => {
    const fake = new FakeProvider();
    const guest = {
      ...{ name: "Ines", surname: "Marques", email: "ines@example.com" },
      address: { line: "Rua do Sol 5", postcode: "4000-123", city: "Porto" },
      company: { name: "Marques Lda", number: "PT501", numberKind: "VAT" },
    };
    const terms: BookingRevisionPayload["rooms"][number]["meta"] = {
      ...{ mealPlan: "Breakfast included", promotions: ["genius rate", "Early booker"] },
      ...{ paymentInstruction: "Hotel Collects Payment", roomTypeCode: "77", ratePlanCode: "9" },
      cancelling: [
        { from: "2026-09-01", amountMinor: 0 },
        { from: "2026-09-28", amountMinor: 12_345 },
      ],
    };
    const told = { arrivalHour: "22:00", wishes: ["A quiet room", "A cot"] };
    const rev = fake.emitBooking({
      ...{ propertyId: "p", roomTypeId: "rt", ratePlanId: "rp", currency: "KWD" },
      ...{ arrivalDate: "2026-10-01", departureDate: "2026-10-02", days: { "2026-10-01": 12_345 } },
      ...{ customer: guest, told, terms },
    });
    const { attributes } = rev.raw as {
      attributes: { customer: Record<string, unknown>; rooms: Array<{ meta: unknown }> };
    };
    expect(toldWhenBooking(attributes)).toEqual(told);
    expect(whereFrom(attributes.customer)).toEqual({
      ...{ address: guest.address, company: guest.company },
    });
    expect(roomTerms(attributes.rooms[0]!.meta, "KWD")).toEqual(terms);
    // a change says it all again, unless the channel leaves it out this time
    expect(fake.modifyBooking(rev.bookingId, {})).toMatchObject(told);
    expect(fake.modifyBooking(rev.bookingId, { told: {} })).not.toHaveProperty("wishes");
  });

  it("makes another property for another request, unless the answer to it was lost", async () => {
    const fake = new FakeProvider({
      seed: 1,
      rules: [{ op: "ensureProperty", times: 1, fault: "lost_answer" }],
    });
    const spec = { title: "Loft", currency: "EUR", timezone: "UTC" };
    await expect(fake.ensureProperty(spec, meta)).rejects.toBeInstanceOf(TransientError);
    const taken = new Set<string>();
    const isFree = async (id: string) => !taken.has(id);
    const again = await fake.ensureProperty({ ...spec, isFree }, meta);
    taken.add(again.id);
    const other = await fake.ensureProperty(spec, meta);
    const third = await fake.ensureProperty({ ...spec, isFree: async () => false }, meta);
    expect(new Set([again.id, other.id, third.id]).size).toBe(3);
  });

  it("injects faults deterministically from the seed", async () => {
    const plan = {
      seed: 42,
      rules: [
        { op: "push", probability: 0.5, fault: "429" as const },
        { op: "feed", times: 1, fault: "5xx" as const },
      ],
    };
    const outcomes = async () => {
      const fake = new FakeProvider(plan);
      const out: string[] = [];
      for (let i = 0; i < 6; i++) {
        try {
          await fake.pushAvailability(
            {
              propertyId: "p",
              entries: [
                { roomTypeId: "rt", dateFrom: "2026-10-01", dateTo: "2026-10-01", availability: 1 },
              ],
            },
            meta,
          );
          out.push("ok");
        } catch (e) {
          out.push(e instanceof ThrottleError ? "429" : "?");
        }
      }
      await expect(fake.listBookingRevisions("p", undefined, meta)).rejects.toBeInstanceOf(
        TransientError,
      );
      expect((await fake.listBookingRevisions("p", undefined, meta)).revisions).toEqual([]);
      return out;
    };
    const a = await outcomes();
    expect(a).toEqual(await outcomes());
    expect(a).toContain("429");
    expect(a).toContain("ok");
  });

  it("takes a conversation or a review it has not heard of for one it has forgotten", async () => {
    const p = new FakeProvider();
    const { id } = await p.sendMessage({ threadId: "before", body: "Hello" }, meta);
    expect(id).toBeTruthy();
    // a booking of before gets one thread, however often it is written to
    await p.sendMessage({ threadId: "booking:b1", body: "Welcome" }, meta);
    await p.sendMessage({ threadId: "booking:b1", body: "See you soon" }, meta);
    const threads = p.ledger.messagesSent.map((m) => m.threadId);
    expect(new Set(threads).size).toBe(2);
    await p.closeThread({ id: "before" }, "resolved", meta);
    expect(p.thread("before")?.state).toBe("closed");
    await p.respondToReview({ id: "r1" }, "Thank you!", meta);
    expect(p.ledger.reviewResponses).toEqual([{ reviewId: "r1", body: "Thank you!" }]);
  });

  it("authorises an account on Airbnb once more without making another channel of it", async () => {
    const p = new FakeProvider();
    const back = "https://host.example/back";
    const spec = { propertyIds: ["p1"], redirectUri: back, failureRedirectUri: back };
    const channelOf = async (again: { channelId?: string }) => {
      const link = { ...spec, ...again, token: "t", title: "Airbnb" };
      const { url } = await p.createAirbnbConnectionLink(link, meta);
      return new URL(url).searchParams.get("channel_id");
    };
    expect(await channelOf({ channelId: "kept" })).toBe("kept");
    expect(await channelOf({})).not.toBe("kept");
  });

  it("partial 422 rejects every other entry and applies the rest", async () => {
    const fake = new FakeProvider({
      seed: 1,
      rules: [{ op: "push.restrictions", times: 1, fault: "partial_422" }],
    });
    const r = await fake.pushRatesAndRestrictions(
      {
        propertyId: "p",
        entries: [
          { ratePlanId: "rp", dateFrom: "2026-10-01", dateTo: "2026-10-01", rate: 100 },
          { ratePlanId: "rp", dateFrom: "2026-10-02", dateTo: "2026-10-02", rate: 200 },
          { ratePlanId: "rp", dateFrom: "2026-10-03", dateTo: "2026-10-03", rate: 300 },
        ],
      },
      meta,
    );
    expect(r.accepted).toBe(2);
    expect(r.rejected.map((x) => x.index)).toEqual([1]);
    const snap = await fake.readAri(
      { propertyId: "p", dateFrom: "2026-10-01", dateTo: "2026-10-03" },
      meta,
    );
    expect(snap.restrictions.map((x) => x.date)).toEqual(["2026-10-01", "2026-10-03"]);
  });

  it("duplicates, reorders and drops webhooks per plan", async () => {
    const fake = new FakeProvider({
      seed: 7,
      rules: [
        { op: "webhook.deliver", times: 1, fault: "duplicate_webhook" },
        { op: "webhook.deliver", times: 1, fault: "drop_webhook" },
      ],
    });
    const seen: string[] = [];
    fake.webhookSink = async (w) => {
      seen.push(String((w.payload as { revision_id?: string }).revision_id));
    };
    const a = fake.emitBooking({
      propertyId: "p",
      roomTypeId: "rt",
      ratePlanId: "rp",
      arrivalDate: "2026-10-01",
      departureDate: "2026-10-02",
      days: { "2026-10-01": 1 },
    });
    fake.emitBooking({
      propertyId: "p",
      roomTypeId: "rt",
      ratePlanId: "rp",
      arrivalDate: "2026-10-01",
      departureDate: "2026-10-02",
      days: { "2026-10-01": 1 },
    });
    await fake.flushWebhooks();
    expect(seen).toEqual([a.revisionId, a.revisionId]);
    expect(fake.ledger.webhooksDropped).toBe(1);
  });
});
