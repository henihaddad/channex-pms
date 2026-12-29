import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeAssistant, writeDraft } from "@pms/core";
import { sql } from "@pms/db";
import { refreshInboxReading } from "./answers.js";
import { draftMaterial } from "./assistant.js";
import { runInbox } from "./auto-answers.js";
import { deliverOutbound } from "./messaging.js";
import { inboxBench } from "./testing/inbox.js";

/**
 * Spec 09 §9.2a: answers come from the calendar, the booking, the guide and what the house said
 * once; the ones without a decision may go out alone, inside their limits; replies can wait for a
 * time and are held back when the guest writes first.
 */
const bench = inboxBench({ slug: "o-ans", seed: 11, at: "2026-10-01T09:00:00Z" });
const { clock, crypto, orgId: ORG, inOrg, repo, now, deps, detail, answers, reply } = bench;
const { sell, guestWrites } = bench;
const STAFF = bench.staff.id;
const states = async (threadId: string) =>
  (await detail(threadId)).messages.map((m) => [m.direction, m.deliveryState]);

beforeAll(bench.open);
afterAll(bench.close);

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
    await inOrg((tx) =>
      tx.execute(
        sql`update booking set agreed_checkout = '09:00' where property_id = ${bench.house.id} and departure_date = '2026-10-12'`,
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
    await inOrg((tx) =>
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
    const read = await answers(t, "en");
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
    inOrg(async (tx) =>
      draftMaterial({ tx, orgId: ORG, crypto, clock }, await detail(threadId), decided),
    );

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
