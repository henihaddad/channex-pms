import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Id, type AutoAnswer } from "@pms/core";
import {
  DrizzleAccessRepository,
  DrizzleAnswersProofRepository,
  DrizzleAutoAnswerRepository,
  rawRows,
  schema,
  sql,
  type LoggedState,
} from "@pms/db";
import {
  lookBack,
  tryAnswer,
  type AskerKind,
  type Looking,
  type Rehearsed,
} from "./answer-rehearsal.js";
import { runInbox } from "./auto-answers.js";
import { inboxBench, PARKING, WIFI } from "./testing/inbox.js";

/**
 * Spec 09 §9.2c: what a place would have answered last month, before anybody lets it, and what
 * became of the questions since it may.
 */
const bench = inboxBench({ slug: "o-proof", seed: 21, at: "2026-10-01T09:00:00Z" });
const { clock, crypto, fake, house, orgId, staff, inOrg, repo, now, deps, reply, guide } = bench;

const own: Looking = { reader: null, covered: false };
const back = (look: Partial<Looking> = {}, only: Partial<Rehearsed> = {}) =>
  inOrg((tx) => lookBack({ tx, orgId, crypto, clock }, { ...own, ...look }, only));
const tried = (text: string, asker: AskerKind = "there", look: Partial<Looking> = {}) =>
  inOrg((tx) =>
    tryAnswer(
      { tx, orgId, crypto, clock },
      { propertyId: house.id, text, asker, name: "Ana", language: "en" },
      { ...own, ...look },
    ),
  );
const proof = <T>(fn: (r: DrizzleAnswersProofRepository) => Promise<T>) =>
  inOrg((tx) => fn(new DrizzleAnswersProofRepository(tx, orgId, crypto)));
const log = (state?: LoggedState) =>
  proof((r) => r.log({ limit: 50, ...(state ? { state } : {}) }));
const set = (over: Partial<AutoAnswer> = {}) =>
  repo((r) =>
    r.setAutoAnswer(house.id, { on: true, minutes: 5, hours: null, keep: [], ...over }, now()),
  );
const minutes = (n: number) => clock.advance({ minutes: n });

let days = 0;
/** A guest of their own, who comes in so many days and stays for two nights. */
async function guest(inDays = 20 + 3 * days++) {
  const from = Date.parse(now().slice(0, 10)) + inDays * 86_400_000;
  const date = (plus: number) => new Date(from + plus * 86_400_000).toISOString().slice(0, 10);
  const booking = await bench.sell(date(0), date(2));
  return (body: string) => bench.guestWrites(booking, body);
}

beforeAll(bench.open);
afterAll(bench.close);
beforeEach(() => minutes(30));

describe("last month, played again", () => {
  it("has nothing to tell where nobody wrote", async () => {
    expect(await back()).toMatchObject({ talks: 0, more: false, waited: 0, nowhere: [] });
  });

  it("says what would have gone out by itself, and how long people took", async () => {
    clock.set("2026-10-02T21:30:00Z");
    const write = await guest();
    const t = await write("Hello, is there parking at the apartment?");
    minutes(150);
    await reply(t, "Yes, under the house.");
    minutes(10);
    await write("Thank you!");
    const seen = await back();
    expect(seen).toMatchObject({
      ...{ talks: 1, more: false, waited: 1, quicker: 0, left: { n: 0, why: [], some: [] } },
      // half past ten in the evening there
      byItself: { n: 1, atNight: 1, took: 150, never: 0 },
      places: [{ title: "Alfama Loft", waited: 1, byItself: 1 }],
      nowhere: [],
    });
    expect(seen.byItself.some).toMatchObject([
      {
        ...{ threadId: t, guestName: "Ana Guest", propertyTitle: "Alfama Loft", took: 150 },
        ...{ said: "Hello, is there parking at the apartment?", asks: ["parking"], reasons: [] },
        at: "2026-10-02T21:30:00.000Z",
      },
    ]);
    expect(seen.byItself.some[0]!.answer).toContain("Garage under the house, space 4.");
    // nothing went out, and nothing was written down
    expect(fake.ledger.messagesSent).toEqual([]);
    expect(await log()).toEqual([]);
  });

  it("names what is written nowhere, until somebody writes it", async () => {
    for (const body of ["Is there an iron?", "Hi, do you have an iron there?"]) {
      const t = await (await guest())(body);
      minutes(20);
      await reply(t, "Yes.");
    }
    const before = await back();
    expect(before.left).toMatchObject({ n: 2, why: [{ why: "not_written", n: 2 }] });
    expect(before.nowhere).toEqual([
      {
        gap: { at: "guide", section: "amenities", thing: "iron", want: null },
        n: 2,
        places: [{ id: house.id, title: "Alfama Loft", n: 2 }],
        quote: "Hi, do you have an iron there?",
      },
    ]);
    const iron = { kind: "amenities", body: "The iron is in the hall.", fields: {} } as const;
    await guide([PARKING, WIFI, { ...iron, sensitive: false }]);
    const after = await back();
    expect(after).toMatchObject({ nowhere: [], left: { n: 0 }, byItself: { n: 3 } });
    await guide([PARKING, WIFI]);
  });

  it("names the guide in their language, where it is what they asked about", async () => {
    const heating = {
      kind: "heating",
      body: "Press the button on the boiler.",
      fields: {},
    } as const;
    await guide([PARKING, WIFI, { ...heating, sensitive: false }]);
    for (const body of ["Bonjour, où est le parking ?", "Le chauffage ne marche pas."]) {
      const t = await (await guest())(body);
      minutes(20);
      await reply(t, "Un instant.");
    }
    const inFrench = (await back()).nowhere.filter((x) => x.gap.at === "translation");
    expect(inFrench).toEqual([
      {
        gap: { at: "translation", language: "fr" },
        n: 1,
        places: [{ id: house.id, title: "Alfama Loft", n: 1 }],
        quote: "Bonjour, où est le parking ?",
      },
    ]);
    await guide([PARKING, WIFI], "fr");
    expect((await back()).nowhere.filter((x) => x.gap.at === "translation")).toEqual([]);
    await inOrg((tx) =>
      tx.execute(sql`update property_guide set published = false where locale = 'fr'`),
    );
    await guide([PARKING, WIFI]);
  });

  it("counts whoever was quicker, and whoever never got an answer", async () => {
    const t = await (await guest())("Is there parking?");
    minutes(3);
    await reply(t, "Yes!");
    await (
      await guest()
    )("Where can we park?");
    minutes(60 * 25);
    expect(await back()).toMatchObject({ quicker: 1, byItself: { never: 1 } });
  });

  it("takes the guest as they were that day: a password is told when it is time", async () => {
    const early = await (await guest(9))("What is the wifi password?");
    minutes(60);
    await reply(early, "It comes before you do.");
    const there = await (await guest(0))("What is the wifi password?");
    clock.set(now().slice(0, 10) + "T18:00:00Z");
    await reply(there, "saudade");
    const texts = (await back()).byItself.some.filter((q) => q.asks.includes("wifi"));
    expect(texts.map((q) => q.answer.includes("saudade"))).toEqual([true, false]);
    expect((await tried("What is the wifi password?", "there"))?.answer).toContain("saudade");
    expect((await tried("What is the wifi password?", "coming"))?.answer).toContain(
      "shortly before you arrive",
    );
  });

  it("leaves out what is older than a month, and what the record knows", async () => {
    clock.set("2026-11-20T10:00:00Z");
    expect(await back()).toMatchObject({ talks: 0, waited: 0 });
    await set();
    const t = await (await guest())("Is there parking?");
    minutes(6);
    expect((await runInbox(deps(), orgId)).answered).toBe(1);
    const iron = await (await guest())("Is there an iron?");
    minutes(1);
    await runInbox(deps(), orgId);
    const seen = await back();
    // the record has them; what is written nowhere is named all the same
    expect(seen).toMatchObject({ talks: 2, waited: 0, places: [], byItself: { n: 0 } });
    expect(seen.nowhere).toMatchObject([{ n: 1, gap: { thing: "iron" } }]);
    expect((await log()).map((l) => [l.threadId, l.state])).toEqual([
      [iron, "left"],
      [t, "sent"],
    ]);
    await reply(iron, "In the hall.");
  });

  it("plays it by rules a place does not have yet, at that place alone", async () => {
    const { autoAnswer, houseAnswers } = await repo((r) => r.inboxSettings(house.id));
    const by = (over: Partial<AutoAnswer>, house1: Partial<typeof houseAnswers> = {}) =>
      back(
        {},
        {
          propertyId: house.id,
          asIf: {
            autoAnswer: { ...autoAnswer, ...over },
            houseAnswers: { ...houseAnswers, ...house1 },
          },
        },
      );
    // the parking was answered by itself and the iron was not: by the same rules, once more
    expect(await by({})).toMatchObject({
      ...{ talks: 2, waited: 2, quicker: 0, byItself: { n: 1, took: null } },
      left: { n: 1, why: [{ why: "not_written", n: 1 }] },
    });
    // both came in the morning, and nothing may leave before eleven at night
    expect(await by({ hours: { from: "23:00", to: "08:00" } })).toMatchObject({
      byItself: { n: 0 },
      left: { n: 2, why: [{ n: 1 }, { n: 1 }] },
    });
    expect((await by({ keep: ["parking"] })).left.some[1]).toMatchObject({
      said: "Is there parking?",
      reasons: [{ why: "not_chosen", asks: ["parking"] }],
    });

    const t = await (await guest())("Are pets welcome?");
    minutes(20);
    await reply(t, "One moment.");
    expect(await by({})).toMatchObject({ waited: 3, byItself: { n: 1 } });
    const pets = await by({}, { pets: "yes" });
    expect(pets).toMatchObject({ byItself: { n: 2, took: 20 }, nowhere: [{ n: 1 }] });
    // nothing of it was saved, and no other place is looked at
    expect(await repo((r) => r.inboxSettings(house.id))).toEqual({ autoAnswer, houseAnswers });
    const other = await bench.place("Baixa Loft");
    expect(await back({}, { propertyId: other.id })).toMatchObject({ talks: 0, waited: 0 });
    expect(await back({}, { propertyId: house.id })).toMatchObject({ talks: 3, waited: 1 });
  });
});

describe("a question somebody types", () => {
  it("gets the answer a guest would get, and goes out when theirs would", async () => {
    clock.set("2026-11-21T10:00:00Z");
    expect(await tried("Hello, is there parking?")).toMatchObject({
      ...{ asks: ["parking"], language: "en", closed: false, reasons: [], unsure: [] },
      ...{ goesAt: "2026-11-21T10:05:00.000Z", meaning: null },
      answer: expect.stringMatching(/^Hi Ana,\n\nGarage under the house, space 4\./) as string,
    });
    expect(await tried("Thank you, see you soon!")).toMatchObject({ closed: true, goesAt: null });
    expect(await log()).toHaveLength(2);
  });

  it("says why it waits, and what the reply box would hold", async () => {
    expect(await tried("Is there parking for our seaplane?")).toMatchObject({
      ...{ goesAt: null, reasons: [{ why: "unsure" }], unsure: [{ words: ["seaplane"] }] },
      answer: expect.stringContaining("space 4") as string,
    });
    expect(await tried("Could we stay one more night?")).toMatchObject({
      reasons: [{ why: "decision", asks: ["extra_night"] }],
    });
    // whoever has not booked is told nothing of the way in
    expect(await tried("How do we get in?", "asking")).toMatchObject({ goesAt: null });
    await set({ keep: ["parking"] });
    expect(await tried("Is there parking?")).toMatchObject({ reasons: [{ why: "not_chosen" }] });
    await set();
  });

  it("is told to its reader in their own language, where the words are ours", async () => {
    const t = await tried("Haben Sie Haustiere erlaubt?", "coming", { reader: "en" });
    expect(t).toMatchObject({
      ...{ language: "de", reasons: [{ why: "not_written" }] },
      nowhere: [{ at: "house", ask: "pets" }],
    });
    await repo((r) => r.setHouseAnswer(house.id, "pets", "no"));
    const said = await tried("Sind Haustiere erlaubt?", "coming", { reader: "en" });
    expect(said).toMatchObject({ language: "de", reasons: [], nowhere: [] });
    expect(said!.meaning).toContain("pets");
    await repo((r) => r.setHouseAnswer(house.id, "pets", null));
  });

  it("covers the codes, and the host's words for whoever may not read them", async () => {
    await inOrg((tx) =>
      new DrizzleAccessRepository(tx, orgId, crypto).saveWays(
        house.id,
        [
          {
            ...{ unitId: null, way: "fixed", opens: "door", code: "47118822" },
            ...{ digits: 6, setter: "office", mainLocale: "en", staffNote: null },
            notes: { en: "Press 7 first." },
          },
        ],
        now(),
      ),
    );
    const told = (await tried("What is the door code?"))!;
    expect(told).toMatchObject({ reasons: [] });
    expect(told.answer).toContain("••••••22");
    expect(told.answer).toContain("Press 7 first.");
    const hidden = (await tried("What is the door code?", "there", { covered: true }))!;
    expect(hidden).toMatchObject({ reasons: [], goesAt: told.goesAt });
    expect(hidden.answer).not.toContain("Press 7");
    // too early for it: a person says so
    expect(await tried("What is the door code?", "coming")).toMatchObject({
      reasons: [{ why: "not_yet" }],
    });
  });

  it("is nothing where there is no such place", async () => {
    const at = (propertyId: string) =>
      inOrg((tx) =>
        tryAnswer(
          { tx, orgId, crypto, clock },
          { propertyId, text: "Hi", asker: "asking", name: "Ana", language: "en" },
          own,
        ),
      );
    expect(await at(orgId)).toBeNull();
  });
});

describe("what became of the questions (ANS-1)", () => {
  it("is added up, and told line by line with what the guest wrote", async () => {
    clock.set("2026-12-10T23:10:00Z");
    const write = await guest();
    const t = await write("Hello!");
    await write("Is there parking?");
    minutes(6);
    await runInbox(deps(), orgId);
    const wrong = (await log("sent"))[0]!;
    expect(wrong).toMatchObject({
      ...{ threadId: t, guestName: "Ana Guest", propertyTitle: "Alfama Loft", state: "sent" },
      ...{ said: "Hello!\nIs there parking?", files: false, wrong: false, by: null },
      ...{ reasons: [], unsure: [], dueAt: null, at: "2026-12-10T23:10:00.000Z" },
      answer: expect.stringContaining("space 4") as string,
    });
    const other = await (await guest())("Is there parking for our seaplane?");
    minutes(6);
    await runInbox(deps(), orgId);
    expect((await log("left"))[0]).toMatchObject({
      ...{ threadId: other, answer: null, reasons: [{ why: "unsure" }] },
      unsure: [{ words: ["seaplane"] }],
    });
    const third = await (await guest())("Is there parking?");
    minutes(1);
    await runInbox(deps(), orgId);
    expect((await log("waiting"))[0]).toMatchObject({
      dueAt: "2026-12-10T23:27:00.000Z",
    });
    await reply(third, "Yes.");
    minutes(1);
    await runInbox(deps(), orgId);
    expect((await log("passed"))[0]).toMatchObject({ threadId: third, by: staff.name });
    // an assistant has a name as well, where it held an answer back and where it wrote one
    const claude = { id: Id.next(), orgId, name: "Claude", permissions: [] };
    await inOrg((tx) => tx.insert(schema.serviceAccount).values(claude));
    const fourth = await (await guest())("Is there parking?");
    await inOrg(async (tx) => {
      const record = new DrizzleAutoAnswerRepository(tx, orgId, crypto);
      expect(await record.stop(fourth, claude.id, now())).toBe(true);
      expect((await record.turn(fourth, now()))?.decided?.by?.name).toBe("Claude");
    });
    expect((await log("stopped"))[0]).toMatchObject({ threadId: fourth, by: "Claude" });
    await repo((r) =>
      r.queueGuestMessage(fourth, {
        ...{ authorType: "staff", authorId: claude.id, body: "Yes.", sentAt: now() },
      }),
    );
    expect((await bench.detail(fourth)).messages.at(-1)).toMatchObject({ authorName: "Claude" });
    await inOrg((tx) =>
      tx.execute(
        sql`update auto_answer set wrong_at = ${now()}, wrong_by = ${staff.id} where id = ${wrong.id}`,
      ),
    );
    expect(await proof((r) => r.figures("2026-12-01T00:00:00Z"))).toEqual({
      ...{ waited: 4, sent: 1, atNight: 1, wrong: 1, passed: 1, stopped: 1 },
      left: [{ why: "unsure", n: 1 }],
    });
    const elsewhere = await proof((r) => r.figures("2026-12-01T00:00:00Z", orgId));
    expect(elsewhere).toMatchObject({ waited: 0, left: [] });
    expect(await proof((r) => r.log({ limit: 5, propertyId: orgId }))).toEqual([]);
    const [n] = await inOrg((tx) =>
      rawRows<{ n: number }>(tx, sql`select count(*)::int as n from auto_answer`),
    );
    expect(n!.n).toBe(6);
  });
});
