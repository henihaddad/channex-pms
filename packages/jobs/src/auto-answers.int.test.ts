import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AutoAnswer, Doubt } from "@pms/core";
import { DrizzleAutoAnswerRepository, rawRows, sql } from "@pms/db";
import { answersFor } from "./answers.js";
import { autoAnswerNow, orgsWithInboxWork, runInbox } from "./auto-answers.js";
import { inboxBench, PARKING, WIFI } from "./testing/inbox.js";

/**
 * Spec 09 §9.2b: every message of a guest gets a line that says what became of it. An answer goes
 * out by itself at a time everybody could see, or it is left to a person and says why.
 */
const bench = inboxBench({ slug: "o-auto", seed: 12, at: "2026-10-01T09:00:00Z" });
const { clock, crypto, fake, house, orgId, staff, inOrg, repo, now, deps, detail } = bench;
const { reply, answers, guide } = bench;

const run = async () => (await runInbox(deps(), orgId)).answered;
const record = <T>(fn: (r: DrizzleAutoAnswerRepository) => Promise<T>) =>
  inOrg((tx) => fn(new DrizzleAutoAnswerRepository(tx, orgId, crypto)));
const set = (over: Partial<AutoAnswer> = {}) =>
  repo((r) =>
    r.setAutoAnswer(house.id, { on: true, minutes: 5, hours: null, keep: [], ...over }, now()),
  );
const lines = (threadId: string) =>
  inOrg((tx) =>
    rawRows<{ state: string; why: string[]; due: string | null; by: string | null }>(
      tx,
      sql`select state, jsonb_path_query_array(reasons, '$[*].why') as why, to_char(due_at at time zone 'UTC', 'HH24:MI') as due, settled_by as by
          from auto_answer where thread_id = ${threadId} order by created_at, id`,
    ),
  );
/** What the conversation says about it to somebody who has it open. */
const says = (threadId: string, covered = false) =>
  inOrg(async (tx) => {
    const ctx = { tx, orgId, crypto, clock };
    const d = await detail(threadId);
    return autoAnswerNow(ctx, d, await answersFor(ctx, d, null, { covered }), { covered });
  });
const lastSent = () => fake.ledger.messagesSent.at(-1)!.body;

let days = 0;
/** A guest of their own for every question. */
async function guest(): Promise<(body: string, files?: number) => Promise<string>> {
  const from = new Date(Date.parse("2026-10-20") + 3 * days++ * 86_400_000);
  const date = (plus: number) =>
    new Date(from.getTime() + plus * 86_400_000).toISOString().slice(0, 10);
  const booking = await bench.sell(date(0), date(2));
  const photo = { filename: "van.jpg", contentType: "image/jpeg", bytes: new Uint8Array(20) };
  return (body, files = 0) =>
    bench.guestWrites(
      ...([booking, body, "Ana Guest", Array.from({ length: files }, () => photo)] as const),
    );
}

beforeAll(bench.open);
afterAll(bench.close);
beforeEach(() => {
  clock.advance({ minutes: 60 });
});

describe("a place that does not answer by itself", () => {
  it("is silent until somebody switches it on, and leaves what came before to people", async () => {
    const t = await (await guest())("Hello, is there parking at the apartment?");
    expect(await orgsWithInboxWork(bench.db(), now())).toEqual([]);
    expect([await run(), await says(t)]).toEqual([0, null]);
    clock.advance({ minutes: 1 });
    await set();
    expect(await orgsWithInboxWork(bench.db(), now())).toEqual([orgId]);
    clock.advance({ minutes: 10 });
    expect([await run(), await lines(t), await says(t)]).toEqual([0, [], null]);
    // saved again with other minutes, it was switched on when it was
    const { since } = (await repo((r) => r.inboxSettings(house.id))).autoAnswer;
    await set({ minutes: 7 });
    expect((await repo((r) => r.inboxSettings(house.id))).autoAnswer).toEqual({
      ...{ on: true, minutes: 7, hours: null, keep: [], since },
    });
  });
});

describe("a place that answers by itself (§9.2b)", () => {
  beforeAll(() => set());

  it("says when the answer goes out, and sends it then", async () => {
    clock.set("2026-10-02T14:00:20Z");
    const t = await (await guest())("Hello, is there parking at the apartment?");
    // before the worker has looked at it, too
    expect(await says(t)).toEqual({
      state: "goes",
      at: "2026-10-02T14:05:20.000Z",
      writing: false,
    });
    clock.set("2026-10-02T14:01:00Z");
    expect(await run()).toBe(0);
    expect(await lines(t)).toMatchObject([{ state: "waiting", why: [], due: "14:05" }]);
    const waiting = await detail(t);
    expect(waiting).toMatchObject({ autoAnswerAt: "2026-10-02T14:05:20.000Z", byHand: false });
    // nobody has answered yet
    expect(waiting.sla.needsReply).toBe(true);

    clock.set("2026-10-02T14:06:00Z");
    expect(await run()).toBe(1);
    const d = await detail(t);
    expect(d.messages.at(-1)).toMatchObject({
      ...{ authorType: "automation", deliveryState: "sent" },
      assist: { by: "guide", asks: ["parking"], automatic: true },
    });
    expect(lastSent()).toContain("Garage under the house, space 4.");
    expect(lastSent()).toContain("sent automatically");
    expect(d.sla.needsReply).toBe(false);
    expect(await lines(t)).toMatchObject([{ state: "sent", due: null, by: null }]);
    expect([await run(), await says(t)]).toEqual([0, null]);
  });

  it("answers once when two workers look at the same moment", async () => {
    const t = await (await guest())("Is there parking?");
    clock.advance({ minutes: 6 });
    const both = await Promise.all([run(), run()]);
    expect(both.reduce((a, b) => a + b)).toBe(1);
    expect((await detail(t)).messages).toHaveLength(2);
  });

  it("waits while a colleague writes, and is out of the way when they answer", async () => {
    const write = await guest();
    const t = await write("Is there parking?");
    clock.advance({ minutes: 1 });
    await run();
    clock.advance({ minutes: 5 });
    await repo((r) => r.saveDraft(t, staff.id, "Yes, there"));
    await inOrg((tx) => tx.execute(sql`update message_draft set updated_at = ${now()}`));
    expect([await run(), await says(t)]).toMatchObject([0, { state: "goes", writing: true }]);
    await repo((r) => r.saveDraft(t, staff.id, ""));
    await reply(t, "Yes, in the garage.");
    clock.advance({ minutes: 1 });
    expect(await run()).toBe(0);
    expect(await lines(t)).toMatchObject([{ state: "passed", due: null, by: staff.id }]);

    // half a sentence that nobody finished holds it up for a quarter of an hour, no longer
    clock.advance({ minutes: 1 });
    await write("And how do I get the Wi-Fi password?");
    await repo((r) => r.saveDraft(t, staff.id, "You will"));
    await inOrg((tx) => tx.execute(sql`update message_draft set updated_at = ${now()}`));
    clock.advance({ minutes: 14 });
    expect(await run()).toBe(0);
    clock.advance({ minutes: 2 });
    expect(await run()).toBe(1);
    await repo((r) => r.saveDraft(t, staff.id, ""));
  });

  it("goes along with what the guest writes before anybody answered", async () => {
    clock.set("2026-10-05T10:00:00Z");
    const write = await guest();
    const t = await write("Is there parking?");
    clock.advance({ minutes: 1 });
    await run();
    clock.advance({ minutes: 3 });
    await write("And could we check in at noon?");
    clock.advance({ minutes: 1 });
    expect(await run()).toBe(0);
    expect(await lines(t)).toMatchObject([{ state: "left", why: ["decision"], due: null }]);
    await reply(t, "Noon is fine, and there is a garage.");
    clock.advance({ minutes: 2 });
    await write("Thank you so much!");
    await run();
    expect((await lines(t)).map((l) => l.state)).toEqual(["left", "closed"]);
  });

  it("looks once more before it sends: what is no longer true does not go out", async () => {
    const t = await (await guest())("Is there parking?");
    await run();
    expect(await lines(t)).toMatchObject([{ state: "waiting" }]);
    await guide([WIFI]);
    clock.advance({ minutes: 6 });
    expect(await run()).toBe(0);
    expect(await lines(t)).toMatchObject([{ state: "left", why: ["not_written"] }]);
    // written down now, it is still the person's who was asked, and the draft says it
    await guide([PARKING, WIFI]);
    expect([await run(), await says(t)]).toEqual([0, null]);
    expect((await answers(t)).draft).toContain("space 4");
    await reply(t, "In the garage.");
  });

  it("keeps to its hours, and to the questions the host gave it", async () => {
    clock.set("2026-10-06T20:40:00Z");
    // ten in the evening in Lisbon is nine in UTC
    await set({ hours: { from: "22:00", to: "08:00" }, keep: ["parking"] });
    const night = await (await guest())("What is the wifi password?");
    expect(await says(night)).toMatchObject({ state: "goes", at: "2026-10-06T21:00:00.000Z" });
    const kept = await (await guest())("Is there parking?");
    expect(await run()).toBe(0);
    expect(await lines(kept)).toMatchObject([{ state: "left", why: ["not_chosen"] }]);
    clock.set("2026-10-06T21:00:30Z");
    expect(await run()).toBe(1);
    clock.set("2026-10-07T07:10:00Z");
    const day = await (await guest())("What is the wifi password?");
    clock.advance({ minutes: 6 });
    expect(await run()).toBe(0);
    expect(await lines(day)).toMatchObject([{ state: "left", why: ["hours"] }]);

    // an hour that changes counts for what waits already
    await set({ minutes: 30 });
    const t = await (await guest())("Is there parking?");
    await run();
    await set({ minutes: 5 });
    clock.advance({ minutes: 6 });
    expect(await run()).toBe(1);
    expect(await lines(t)).toMatchObject([{ state: "sent" }]);
  });

  it("puts the hour the guest named on the booking, and not that of their plane (BK-12)", async () => {
    const hour = async (t: string) => (await detail(t)).booking!.arrivalHour;
    const write = await guest();
    const t = await write("Hi! Our flight lands at 17:40.");
    clock.advance({ minutes: 6 });
    expect(await run()).toBe(1);
    expect(await hour(t)).toBeNull();
    clock.advance({ minutes: 60 });
    await write("We will be at the door around 19:15.");
    clock.advance({ minutes: 6 });
    // the hour once more after an automatic answer: a person takes it, and their answer notes it
    expect(await run()).toBe(0);
    expect((await answers(t)).cards[0]!.options[0]).toMatchObject({
      ...{ key: "reply", expect: "19:15" },
    });
    await reply(t, "See you then!");
    const other = await (await guest())("Good morning, we will arrive around 18:30.");
    clock.advance({ minutes: 6 });
    expect(await run()).toBe(1);
    expect(await hour(other)).toBe("18:30");
  });

  it("stops where somebody pulls the brake, and stays stopped", async () => {
    const t = await (await guest())("Is there parking?");
    await run();
    await repo((r) => r.setKillSwitch(house.id, true));
    clock.advance({ minutes: 6 });
    expect(await run()).toBe(0);
    expect(await lines(t)).toMatchObject([{ state: "stopped", by: null }]);
    await repo((r) => r.setKillSwitch(house.id, false));
    expect(await run()).toBe(0);
    await reply(t, "Yes.");
  });
});

describe("what is left to a person, and why", () => {
  beforeAll(() => set());

  it("is a decision, a problem, an upset guest, a photo, and what nobody wrote down", async () => {
    for (const [body, why, files] of [
      ["Is there parking? And could we check in at noon?", "decision"],
      ["There is no hot water and where can we park?", "problem"],
      ["This is unacceptable, nobody answers. Is there parking?", "upset"],
      ["Is there parking?", "file", 1],
      ["Do you accept pets?", "not_written"],
      ["Is there an iron?", "not_written"],
      ["Is there parking for our seaplane?", "unsure"],
    ] as const) {
      const t = await (await guest())(body, files);
      clock.advance({ minutes: 6 });
      expect(await run(), body).toBe(0);
      expect((await lines(t))[0], body).toMatchObject({ state: "left", why: [why] });
      const told = await says(t);
      expect(told).toMatchObject({ state: "left", reasons: [{ why }] });
      // a colleague who may not see door codes reads what was written down
      expect(await says(t, true)).toEqual(told);
      await reply(t, "ok");
    }
    const [iron] = await inOrg((tx) =>
      rawRows<{ asks: unknown; reasons: unknown; unsure: string | null }>(
        tx,
        sql`select asks, reasons, unsure_enc as unsure from auto_answer where asks @> '[{"things": ["iron"]}]'`,
      ),
    );
    expect(iron).toEqual({
      asks: [{ kind: "amenities", things: ["iron"], exists: true }],
      reasons: [{ why: "not_written", asks: ["amenities"], things: ["iron"] }],
      unsure: null,
    });
    const doubts = await inOrg((tx) =>
      rawRows<{ unsure: string }>(
        tx,
        sql`select unsure_enc as unsure from auto_answer where unsure_enc like '%seaplane%'`,
      ),
    );
    // the guest's words are sealed here as they are everywhere
    expect(doubts.map((d) => JSON.parse(d.unsure.slice(2)) as Doubt[])).toEqual([
      [{ quote: "Is there parking for our seaplane?", words: ["seaplane"] }],
    ]);
  });

  it("is the same question again: that answer did not help", async () => {
    const write = await guest();
    const t = await write("Is there parking?");
    clock.advance({ minutes: 6 });
    expect(await run()).toBe(1);
    clock.advance({ minutes: 60 });
    await write("Where is the parking exactly?");
    clock.advance({ minutes: 6 });
    expect(await run()).toBe(0);
    expect(await lines(t)).toMatchObject([{ state: "sent" }, { state: "left", why: ["again"] }]);
    await reply(t, "I will call you.");
    // something else is another question
    clock.advance({ minutes: 5 });
    await write("What is the wifi password?");
    clock.advance({ minutes: 6 });
    expect(await run()).toBe(1);
  });

  it("is a fact from then on, once the house has said it", async () => {
    await repo((r) => r.setHouseAnswer(house.id, "pets", "no"));
    expect((await repo((r) => r.inboxSettings(house.id))).houseAnswers).toEqual({ pets: "no" });
    await (
      await guest()
    )("Do you accept pets?");
    clock.advance({ minutes: 6 });
    expect(await run()).toBe(1);
    expect(lastSent()).toContain("we cannot take pets");
    await repo((r) => r.setHouseAnswer(house.id, "pets", null));
    expect((await repo((r) => r.inboxSettings(house.id))).houseAnswers).toEqual({});
  });

  it("is never the Wi-Fi password before its time: the guest hears that it comes (GUIDE-2)", async () => {
    await (
      await guest()
    )("What is the wifi password?");
    clock.advance({ minutes: 6 });
    expect(await run()).toBe(1);
    expect(lastSent()).toContain("You get the name and the password shortly before you arrive.");
    expect(lastSent()).not.toContain("saudade");
  });
});

describe("what a person says about it", () => {
  beforeAll(() => set());

  it("stops an answer until they have given one, whatever the guest writes meanwhile", async () => {
    const write = await guest();
    const t = await write("Is there parking?");
    // before the worker has looked at it
    expect(await record((r) => r.stop(t, staff.id, now()))).toBe(true);
    expect(await says(t)).toEqual({ state: "stopped", by: "Sam Staff" });
    clock.advance({ minutes: 6 });
    expect(await run()).toBe(0);
    await write("Hello? Is there parking?");
    clock.advance({ minutes: 6 });
    expect(await run()).toBe(0);
    expect(await lines(t)).toMatchObject([{ state: "stopped", by: staff.id }]);

    expect(await record((r) => r.resume(t, now()))).toBe(true);
    expect(await run()).toBe(1);
    expect(await lines(t)).toMatchObject([{ state: "sent", by: null }]);
    // nothing waits any more
    expect(await record((r) => r.stop(t, staff.id, now()))).toBe(false);
    expect(await record((r) => r.resume(t, now()))).toBe(false);
  });

  it("keeps a conversation for people, from the answer that was wrong on", async () => {
    const write = await guest();
    const t = await write("Is there parking?");
    clock.advance({ minutes: 6 });
    await run();
    const answer = (await detail(t)).messages.at(-1)!;
    const wrong = (on: boolean, messageId = answer.id) =>
      record((r) => r.setWrong({ threadId: t, messageId }, on, staff.id, now()));
    expect(await wrong(true)).toBe(true);
    expect(await record((r) => r.answersIn(t))).toEqual([{ messageId: answer.id, wrong: true }]);
    clock.advance({ minutes: 1 });
    await write("What is the wifi password?");
    clock.advance({ minutes: 6 });
    expect(await run()).toBe(0);
    expect(await lines(t)).toMatchObject([{ state: "sent" }, { state: "left", why: ["by_hand"] }]);
    expect((await detail(t)).byHand).toBe(true);

    await reply(t, "It comes the day before.");
    await wrong(false);
    expect((await detail(t)).byHand).toBe(false);
    // a message that is no automatic answer has nothing to be wrong about
    const own = (await detail(t)).messages.at(-1)!;
    expect(await wrong(true, own.id)).toBe(false);
    expect(await record((r) => r.answersIn(t))).toEqual([{ messageId: answer.id, wrong: false }]);

    clock.advance({ minutes: 1 });
    await write("What time is check-in?");
    await run();
    await record((r) => r.setByHand(t, true, staff.id, now()));
    clock.advance({ minutes: 6 });
    expect(await run()).toBe(0);
    expect((await lines(t)).at(-1)).toMatchObject({ state: "stopped", by: staff.id });
  });
});

describe("the settings of one place, given to the others (§9.2b)", () => {
  it("begin there at that moment, or go on where they had begun", async () => {
    const { id: other } = await bench.place("Graça Studio");
    const of = (id: string) => repo(async (r) => (await r.inboxSettings(id)).autoAnswer);
    await set({ minutes: 12, hours: { from: "20:00", to: "08:00" }, keep: ["rules"] });
    await repo((r) => r.copyAnswerSettings(house.id, now()));
    const from = now();
    expect(await of(other)).toEqual({
      ...{ on: true, minutes: 12, hours: { from: "20:00", to: "08:00" }, keep: ["rules"] },
      since: from,
    });
    // this one had begun before, and keeps its beginning
    expect((await of(house.id)).since).not.toBe(from);
    clock.advance({ minutes: 1 });
    await set({ minutes: 15 });
    await repo((r) => r.copyAnswerSettings(house.id, now()));
    expect(await of(other)).toEqual({
      ...{ on: true, minutes: 15, hours: null, keep: [], since: from },
    });
    await set({ on: false });
    await repo((r) => r.copyAnswerSettings(house.id, now()));
    expect(await of(other)).toMatchObject({ on: false, since: null });
  });
});

describe("when something goes wrong", () => {
  beforeAll(() => set());

  it("one conversation that cannot be read holds up no other", async () => {
    const broken = await (await guest())("Is there parking? Unreadable.");
    const fine = await (await guest())("Is there parking?");
    clock.advance({ minutes: 6 });
    const open = async (sealed: string) => {
      if (sealed.includes("Unreadable")) throw new Error("not our key");
      return crypto.open(sealed);
    };
    const r = await runInbox({ ...deps(), crypto: { ...crypto, open } }, orgId);
    expect(r.answered).toBe(1);
    expect(await lines(fine)).toMatchObject([{ state: "sent" }]);
    expect(await lines(broken)).toEqual([]);
  });
});
