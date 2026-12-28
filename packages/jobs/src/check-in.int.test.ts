import {
  byCharacter,
  DEFAULT_AUTOPILOT,
  DEFAULT_CHECK_IN,
  EMPTY_ESTABLISHMENT,
  Id,
  parsePerson,
  type CheckInSettings,
  type Establishment,
  type StayPerson,
} from "@pms/core";
import {
  DrizzleCheckInRepository,
  DrizzleOperationsRepository,
  DrizzleReservationRepository,
  sql,
} from "@pms/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runAutopilot } from "./autopilot.js";
import { guestPortal } from "./booking-engine.js";
import { askForCheckIn } from "./check-in-ask.js";
import {
  CheckInError,
  checkInFor,
  checkInLink,
  followCheckInSettings,
  forgetAnswers,
  letIn,
  markSent,
  registrationFile,
  registrations,
  removePerson,
  rulesFor,
  rulesSample,
  saveArrival,
  saveNames,
  saveParty,
  savePerson,
  signRules,
  townChoices,
  unmarkSent,
} from "./check-in.js";
import { openTestHouse, type TestHouse } from "./house.fixtures.js";
import { renderTemplate, runAutomation } from "./messaging.js";

/**
 * Spec 10 §10.6a: a guest answers what the listing and the law of its country ask, and nothing
 * else; the door code, the messages and the autopilot follow; the authority gets its file once,
 * and the answers go when the law says so.
 */
let house: TestHouse;
const LISBON = { street: "Rua Garrett 12", postcode: "1200-203", city: "Lisboa", country: "PT" };

const repo = <T>(fn: (r: DrizzleCheckInRepository) => Promise<T>) =>
  house.run((tx) => fn(new DrizzleCheckInRepository(tx, house.ORG, house.crypto)));
const settings = (s: Partial<CheckInSettings> = {}) =>
  repo((r) => r.saveSettings(null, { ...DEFAULT_CHECK_IN, ...s }, house.MANAGER));
const RULES = {
  ask: true,
  draw: true,
  texts: { en: "No parties after {{property.check_out_time}}." },
};

const checkIn = async (id: string) =>
  (await house.run((tx) => checkInFor(house.deps(), tx, house.ORG, id)))!;
const arrive = (id: string, time: string | null) =>
  house.run((tx) => saveArrival(house.deps(), tx, house.ORG, id, { time }));
const answer = (id: string, person: StayPerson) =>
  house.run((tx) => savePerson(house.deps(), tx, house.ORG, id, person));
const names = (id: string, ...full: string[]) =>
  house.run((tx) =>
    saveNames(
      house.deps(),
      tx,
      house.ORG,
      id,
      full.map((n) => {
        const [firstName = "", surname = ""] = n.split(" ");
        return { id: Id.next(), firstName, surname };
      }),
    ),
  );
const sign = async (id: string, hash?: string) => {
  const c = await checkIn(id);
  const rules = await house.run((tx) => rulesFor(house.deps(), tx, c, "en"));
  return house.run((tx) =>
    signRules(house.deps(), tx, house.ORG, id, {
      language: "en",
      signer: "Marta Reis",
      signature: "M10 20L30 40L50 20",
      hash: hash ?? rules!.hash,
      ip: "203.0.113.9",
      userAgent: "test",
    }),
  );
};
const portal = async (id: string) =>
  (await house.run((tx) => guestPortal(house.deps(), tx, house.ORG, id)))!;
const units = () => house.run((tx) => registrations(house.deps(), tx, house.ORG));
const file = (key: string) => house.run((tx) => registrationFile(house.deps(), tx, house.ORG, key));
const sent = (stays: Array<{ bookingId: string; fingerprint?: string }>, number: number | null) =>
  house.run((tx) =>
    markSent(house.deps(), tx, house.ORG, { stays, number, userId: house.MANAGER }),
  );
const night = () =>
  forgetAnswers({ db: house.handle.db, clock: house.clock, crypto: house.crypto, log: house.log });

const refused = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof CheckInError) return e.code;
    throw e;
  }
  return "went through";
};

/** A German with a passport, as Portugal's form asks. */
const german = (over: Record<string, unknown> = {}): StayPerson =>
  parsePerson(Id.next(), {
    nationality: "DE",
    firstName: "Hugo",
    surname: "Müller",
    birthDate: "1984-03-09",
    documentType: "passport",
    documentNumber: "C01X0006H",
    documentCountry: "DE",
    residenceCountry: "DE",
    ...over,
  });
const UNIT: Establishment = {
  ...EMPTY_ESTABLISHMENT,
  nif: "123456789",
  unit: "4",
  name: "Chiado Loft",
  address: "Rua Garrett 12",
  locality: "Lisboa",
  postalCode: "1200-203",
  phone: "213456789",
  contact: "Ana Costa",
  email: "ana@example.com",
};

beforeAll(async () => {
  house = await openTestHouse("o-chk");
});
afterAll(() => house.close());
beforeEach(async () => {
  house.clock.set("2026-10-01T09:00:00Z");
  await house.newListing({ address: LISBON });
  await settings();
});

describe("what a guest answers", () => {
  it("is done once the hour and everybody's name are there, and says since when", async () => {
    const stay = await house.direct("2026-10-10", "2026-10-13");
    expect((await checkIn(stay)).view.progress).toMatchObject({
      done: false,
      next: "arrival",
      guestsLeft: 1, // whoever booked is known
    });
    expect((await arrive(stay, "18:30")).view.progress.next).toBe("guests");
    house.clock.set("2026-10-02T10:00:00Z");
    const done = await names(stay, "Marta Reis", "Rui Reis");
    expect(done.view.progress).toMatchObject({ done: true, guestsLeft: 0 });
    expect(done.row).toMatchObject({
      completedAt: "2026-10-02T10:00:00Z",
      stay: { arrivalTime: "18:30" },
    });
    // the names are sealed, and none is left in the log
    const [row] = await house.query<{ guests: unknown[] }>(
      sql`select guests from pre_checkin where booking_id = ${stay}`,
    );
    expect(row!.guests).toEqual([]);
    const log = await house.query<{ action: string; after: unknown }>(
      sql`select action, after from audit_log where subject->>'id' = ${stay} and action like 'checkin.%' order by seq`,
    );
    expect(log).toEqual([
      { action: "checkin.completed", after: { steps: ["arrival", "guests"], guests: 2 } },
    ]);
    // somebody drops out again: it is open until the number is right
    const { people } = (await checkIn(stay)).row.stay;
    await house.run((tx) => removePerson(house.deps(), tx, house.ORG, stay, people[1]!.id));
    expect((await checkIn(stay)).view).toMatchObject({ coming: 1, progress: { done: true } });
  });

  it("takes 'I don't know yet' for an answer, and a later word over an earlier one", async () => {
    const stay = await house.direct("2026-10-10", "2026-10-13", { adults: 1 });
    expect((await arrive(stay, null)).view.progress.done).toBe(true);
    expect((await arrive(stay, "21:00")).row.stay).toMatchObject({
      arrivalTime: "21:00",
      arrivalUnknown: false,
    });
  });

  it("the same form sent twice is one guest, and tells the host when more come than booked", async () => {
    const stay = await house.direct("2026-10-10", "2026-10-13");
    await house.work();
    const id = Id.next();
    const one = parsePerson(id, { firstName: "Marta", surname: "Reis" });
    await answer(stay, one);
    await answer(stay, { ...one, firstName: "Martha" });
    expect((await checkIn(stay)).row.stay.people).toMatchObject([{ id, firstName: "Martha" }]);

    const party = (coming: number) =>
      house.run((tx) => saveParty(house.deps(), tx, house.ORG, stay, { coming }));
    expect((await party(4)).view.coming).toBe(4);
    await party(4);
    const events = await house.work();
    expect(house.notices(events)).toMatchObject([
      { kind: "more_guests", params: { booked: "2", coming: "4", arrival: "2026-10-10" } },
    ]);
    expect(JSON.stringify(events)).not.toContain("Reis");
    // never fewer than have a name, and never more than a check-in is for
    expect((await party(0)).view.coming).toBe(1);
    expect((await party(500)).view.coming).toBe(30);
  });

  it("belongs to one stay: another one's guest cannot be written over", async () => {
    const mine = await house.direct("2026-10-10", "2026-10-13");
    const other = await house.direct("2026-10-14", "2026-10-15");
    const guest = parsePerson(Id.next(), { firstName: "Marta", surname: "Reis" });
    await answer(mine, guest);
    expect(await refused(answer(other, { ...guest, firstName: "Eve" }))).toBe("not_found");
    expect((await checkIn(mine)).row.stay.people[0]!.firstName).toBe("Marta");
  });

  it("asks nothing for a stay that is off, and nothing the host switched off", async () => {
    const stay = await house.direct("2026-10-10", "2026-10-13");
    await house.change(stay, {
      status: "cancelled",
      arrivalDate: "2026-10-10",
      departureDate: "2026-10-13",
    });
    expect(await refused(arrive(stay, "18:00"))).toBe("not_asked");
    const other = await house.direct("2026-10-14", "2026-10-15");
    await settings({ names: false });
    expect(await refused(names(other, "Eve Dahl"))).toBe("not_asked");
    expect(await refused(sign(other, "x"))).toBe("not_asked");
  });
});

describe("the rules a guest signs", () => {
  it("are the host's words with the stay filled in, kept as they were read", async () => {
    await settings({ arrival: false, names: false, rules: RULES });
    const stay = await house.direct("2026-10-10", "2026-10-13");
    const signed = await sign(stay);
    expect(signed.view.progress).toMatchObject({ done: true, next: null });
    const copy = (await repo((r) => r.agreement(stay)))!;
    expect(copy).toMatchObject({
      text: "No parties after 11:00.",
      signer: "Marta Reis",
      signature: "M10 20L30 40L50 20",
      ip: "203.0.113.9",
      arrivalDate: "2026-10-10",
    });
    expect(copy.hash).toBe(house.crypto.sha256Hex(copy.text));
  });

  it("cannot be signed unread: they were changed in between, or nobody is named", async () => {
    await settings({ rules: RULES });
    const stay = await house.direct("2026-10-10", "2026-10-13");
    const before = await house.run(async (tx) =>
      rulesFor(house.deps(), tx, (await checkInFor(house.deps(), tx, house.ORG, stay))!, "en"),
    );
    await settings({ rules: { ...RULES, texts: { en: "No parties at all." } } });
    expect(await refused(sign(stay, before!.hash))).toBe("rules_changed");
  });

  it("are signed for the dates of the stay: other dates need another signature", async () => {
    await settings({ arrival: false, names: false, rules: RULES, holdCode: true });
    const stay = await house.direct("2026-10-10", "2026-10-13");
    await sign(stay);
    expect((await checkIn(stay)).view.held).toBe(false);
    await house.change(stay, {
      status: "modified",
      arrivalDate: "2026-10-11",
      departureDate: "2026-10-14",
    });
    await house.work();
    const c = await checkIn(stay);
    expect(c.view).toMatchObject({ signedBefore: true, held: true, progress: { done: false } });
    expect(c.row).toMatchObject({ completedAt: null, codeFreeAt: null });
  });
});

describe("a door code that waits for the check-in", () => {
  const CODE = "Your door code is {{access.code}}.";

  it("is not on the page, in no message and in no answer until the check-in is done", async () => {
    await settings({ holdCode: true });
    await house.rule({ trigger: "access_window", body: CODE });
    await house.rule({
      trigger: "before_arrival",
      atLocalTime: "10:00",
      body: "Tomorrow! {{stay.check_in}}",
    });
    const stay = await house.direct("2026-10-10", "2026-10-13");
    // the window has been open since yesterday afternoon
    house.clock.set("2026-10-09T15:00:00Z");
    expect(await runAutomation(house.messagingDeps(), house.ORG)).toEqual({
      sent: 1,
      skipped: 0,
      failed: 0,
    });
    const [link] = (await house.messages(stay)).map((m) => m.body);
    expect(link).toMatch(/^Tomorrow! https:\/\/pms\.example\/guest\/check-in\?token=\w+$/u);
    expect((await portal(stay)).access).toMatchObject({ state: "held" });

    // done at eight in the evening, long after the message was due: it goes out now
    house.clock.set("2026-10-10T19:00:00Z");
    expect(await runAutomation(house.messagingDeps(), house.ORG)).toMatchObject({ sent: 0 });
    await arrive(stay, "21:00");
    await names(stay, "Marta Reis", "Rui Reis");
    expect((await portal(stay)).access).toMatchObject({ state: "revealed" });
    expect(await runAutomation(house.messagingDeps(), house.ORG)).toMatchObject({ sent: 1 });
    expect((await house.messages(stay)).at(-1)!.body).toMatch(/^Your door code is \d{6}\.$/u);
    expect(await runAutomation(house.messagingDeps(), house.ORG)).toMatchObject({ sent: 0 });
  });

  it("goes out whatever else was written, and the host can let them in anyway", async () => {
    await settings({ holdCode: true });
    await house.rule({ trigger: "access_window", body: CODE });
    for (const n of ["one", "two", "three"])
      await house.rule({ trigger: "booking_confirmed", body: `Message ${n}` });
    house.clock.set("2026-10-10T08:00:00Z");
    const stay = await house.direct("2026-10-10", "2026-10-13");
    // two a day are enough of the others
    expect(await runAutomation(house.messagingDeps(), house.ORG)).toMatchObject({
      sent: 2,
      skipped: 1,
    });
    house.clock.advance("PT1H");
    const c = await house.run((tx) =>
      letIn(house.deps(), tx, house.ORG, stay, true, house.MANAGER),
    );
    expect(c.view).toMatchObject({ held: false, progress: { done: false } });
    expect(await runAutomation(house.messagingDeps(), house.ORG)).toMatchObject({ sent: 1 });
    expect((await house.messages(stay)).at(-1)!.body).toMatch(/door code/u);
    await house.run((tx) => letIn(house.deps(), tx, house.ORG, stay, false, house.MANAGER));
    expect((await checkIn(stay)).view.held).toBe(true);
    // checked in at the door is in
    await house.run((tx) =>
      tx.execute(
        sql`insert into stay_state (org_id, booking_room_id, booking_id, state) select org_id, id, booking_id, 'checked_in' from booking_room where booking_id = ${stay}
            on conflict (booking_room_id) do update set state = 'checked_in'`,
      ),
    );
    expect((await checkIn(stay)).view.held).toBe(false);
  });

  it("the autopilot sends whoever asks for it to the form, and notes the hour it is told", async () => {
    await settings({ holdCode: true });
    await house.autopilot((r) =>
      r.saveSettings(null, { ...DEFAULT_AUTOPILOT, mode: "send", waitMinutes: 0 }, house.MANAGER),
    );
    const stay = await house.channel("2026-10-10", "2026-10-13", "BookingCom");
    await house.work();
    house.clock.set("2026-10-10T08:00:00Z");
    const threadId = await house.writes(stay.remote, "What is the door code?", "booking_com");
    await runAutopilot(house.messagingDeps(), house.ORG);
    const [d] = await house.autopilot((r) => r.forThread(threadId));
    expect(d!.draft).toMatch(
      /The door code and the arrival details come once your online check-in is done\. You can do it here: https:\/\/pms\.example\/guest\/check-in\?token=\w+/u,
    );
    house.clock.advance("PT30M");
    await house.writes(stay.remote, "We will arrive at 22:15.", "booking_com");
    await runAutopilot(house.messagingDeps(), house.ORG);
    expect((await checkIn(stay.id)).row.stay.arrivalTime).toBe("22:15");
    await house.autopilot((r) => r.saveSettings(null, DEFAULT_AUTOPILOT, house.MANAGER));
  });

  it("is left out of a template the team picks, which says that it waits", async () => {
    await settings({ holdCode: true });
    const stay = await house.direct("2026-10-10", "2026-10-13");
    const templateId = await house.inbox((r) =>
      r.saveTemplate({
        name: "Code",
        category: "arrival",
        locale: "en",
        channelScope: null,
        body: CODE,
        warnings: [],
        createdBy: house.MANAGER,
      }),
    );
    const text = () =>
      house.run((tx) => renderTemplate(house.deps(), tx, house.ORG, templateId, stay));
    expect(await text()).toMatchObject({ missing: [], held: true });
    await settings();
    expect(await text()).toMatchObject({ missing: [], held: false });
  });

  it("follows the settings: what is no longer asked no longer keeps anybody out", async () => {
    await settings({ holdCode: true, rules: RULES });
    const stay = await house.direct("2026-10-10", "2026-10-13", { adults: 1 });
    await arrive(stay, "18:00");
    expect((await checkIn(stay)).row).toMatchObject({ completedAt: null, codeFreeAt: null });
    house.clock.set("2026-10-03T09:00:00Z");
    await settings({ holdCode: true });
    await house.run((tx) => followCheckInSettings(house.deps(), tx, house.ORG));
    expect((await checkIn(stay)).row).toMatchObject({
      completedAt: "2026-10-03T09:00:00Z",
      codeFreeAt: "2026-10-03T09:00:00Z",
    });
  });
});

describe("a reminder", () => {
  it("goes only to guests who still have something to do, also when they booked late", async () => {
    await house.rule({
      trigger: "before_arrival",
      offsetDays: -3,
      atLocalTime: "10:00",
      conditions: { checkIn: "open" },
      body: "Please check in online: {{stay.check_in}}",
    });
    const done = await house.direct("2026-10-10", "2026-10-11", { adults: 1 });
    await arrive(done, "18:00");
    const open = await house.direct("2026-10-10", "2026-10-13");
    house.clock.set("2026-10-07T09:30:00Z");
    expect(await runAutomation(house.messagingDeps(), house.ORG)).toEqual({
      sent: 1,
      skipped: 0,
      failed: 0,
    });
    expect(await house.messages(done)).toEqual([]);
    expect(await house.messages(open)).toHaveLength(1);
    // booked the day before arriving: three days before is long gone, so it goes at once
    house.clock.set("2026-10-13T15:00:00Z");
    const late = await house.direct("2026-10-14", "2026-10-15");
    expect(await runAutomation(house.messagingDeps(), house.ORG)).toMatchObject({ sent: 1 });
    expect(await house.messages(late)).toHaveLength(1);
  });

  it("does not ask twice in a day, also when two of them are due at once", async () => {
    for (const offsetDays of [-7, -1])
      await house.rule({
        trigger: "before_arrival",
        offsetDays,
        atLocalTime: "10:00",
        conditions: { checkIn: "open" },
        body: "Please check in online: {{stay.check_in}}",
      });
    house.clock.set("2026-10-20T15:00:00Z");
    const late = await house.direct("2026-10-21", "2026-10-22");
    await runAutomation(house.messagingDeps(), house.ORG);
    expect(await house.messages(late)).toHaveLength(1);
    house.clock.set("2026-10-20T20:00:00Z");
    await runAutomation(house.messagingDeps(), house.ORG);
    expect(await house.messages(late)).toHaveLength(1);
    // still open on the morning they arrive
    house.clock.set("2026-10-21T11:30:00Z");
    await runAutomation(house.messagingDeps(), house.ORG);
    expect(await house.messages(late)).toHaveLength(2);
  });
});

describe("what Airbnb allows", () => {
  it("asks for no names and sends nobody to a form, unless the law wants them", async () => {
    await settings({ holdCode: true, rules: RULES });
    const stay = await house.channel("2026-10-10", "2026-10-13");
    const link = async () =>
      house.run(async (tx) =>
        checkInLink(
          house.deps(),
          tx,
          house.ORG,
          (await checkInFor(house.deps(), tx, house.ORG, stay.id))!,
        ),
      );
    const c = await checkIn(stay.id);
    expect(c.view.progress.steps.map((s) => s.step)).toEqual(["arrival"]);
    expect(c.view).toMatchObject({
      held: false,
      mayLink: false,
      leftOut: ["names", "rules", "hold"],
    });
    expect(await link()).toBeNull();
    expect(await refused(names(stay.id, "Eve Dahl"))).toBe("not_asked");

    await settings({ holdCode: true, rules: RULES, register: true });
    const byLaw = await checkIn(stay.id);
    expect(byLaw.view.progress.steps.map((s) => s.step)).toEqual(["arrival", "guests"]);
    expect(byLaw.view).toMatchObject({ held: true, leftOut: ["rules"], authority: "siba" });
    expect(await link()).toMatch(/\/guest\/check-in\?token=/u);
  });
});

describe("telling Portugal", () => {
  const setUp = async (over: Partial<Establishment> = {}) => {
    await settings({ register: true });
    await repo((r) =>
      r.saveEstablishment(house.at.propertyId, { ...UNIT, ...over }, house.MANAGER),
    );
  };
  const mine = async () =>
    (await units()).find((u) => u.listings.some((l) => l.id === house.at.propertyId));

  it("asks a foreigner for the form and a Portuguese guest for a name, and makes one file", async () => {
    await setUp({ lastFile: "41" });
    const stay = await house.direct("2026-10-10", "2026-10-13");
    house.clock.set("2026-10-10T18:00:00Z");
    expect(await mine()).toMatchObject({ key: "siba:123456789:4", number: 42 });
    const { person } = await answer(stay, german({ documentNumber: null }));
    expect(person.problems).toEqual([{ field: "documentNumber", problem: "missing" }]);
    const first = (await checkIn(stay)).row.stay.people[0]!;
    await answer(stay, { ...first, documentNumber: "C01X0006H" });
    // what is not asked of a Portuguese guest is not kept
    await answer(
      stay,
      german({ nationality: "PT", firstName: "Rui", surname: "Reis", documentNumber: "123" }),
    );
    const c = await checkIn(stay);
    expect(c.row.stay.people[1]).toMatchObject({ firstName: "Rui", documentNumber: null });
    expect(c.view.filing).toMatchObject({ state: "open", people: 1, complete: true });

    const { file: made, bookingIds, unit } = await file("siba:123456789:4");
    expect(bookingIds).toEqual([stay]);
    expect(made.people).toBe(1);
    expect(made.body).toContain("|MULLER|HUGO|");
    expect(made.body).toMatch(/\|00042\|$/u);
    expect(made.body).not.toContain("REIS");
    // downloading changes nothing; saying that it was sent does
    expect((await mine())!.number).toBe(42);
    await sent([{ bookingId: stay, fingerprint: unit.stays[0]!.filing.fingerprint }], unit.number);
    expect((await checkIn(stay)).view.filing!.state).toBe("filed");
    expect((await mine())!.number).toBe(43);
    expect(await refused(file("siba:123456789:4"))).toBe("nothing_to_send");
  });

  it("says when something changed after it was sent, and takes 'not sent after all'", async () => {
    await setUp({ unit: "5" });
    const stay = await house.direct("2026-10-10", "2026-10-13", { adults: 1 });
    house.clock.set("2026-10-10T18:00:00Z");
    await answer(stay, german());
    await sent([{ bookingId: stay }], 1);
    await house.change(stay, {
      status: "modified",
      arrivalDate: "2026-10-10",
      departureDate: "2026-10-12",
    });
    await house.work();
    expect((await checkIn(stay)).view.filing!.state).toBe("changed");
    expect((await file("siba:123456789:5")).bookingIds).toEqual([stay]);
    await house.run((tx) => unmarkSent(house.deps(), tx, house.ORG, stay));
    expect((await checkIn(stay)).view.filing!.state).toBe("open");
    expect((await mine())!.number).toBe(1);
  });

  it("one unit with two listings is one file and one count", async () => {
    await setUp({ unit: "7" });
    const stay = await house.direct("2026-10-10", "2026-10-11", { adults: 1 });
    const first = house.at.propertyId;
    house.clock.set("2026-10-10T18:00:00Z");
    await answer(stay, german());
    await sent([{ bookingId: stay }], 5);
    await house.newListing({ address: LISBON });
    await setUp({ unit: "07" });
    house.clock.set("2026-10-09T09:00:00Z");
    const other = await house.direct("2026-10-10", "2026-10-13", { adults: 1 });
    house.clock.set("2026-10-10T18:30:00Z");
    await answer(other, german({ surname: "Dahl" }));
    const unit = (await units()).find((u) => u.key === "siba:123456789:7")!;
    expect(unit.listings.map((l) => l.id).sort(byCharacter)).toEqual(
      [first, house.at.propertyId].sort(byCharacter),
    );
    expect(unit.number).toBe(6);
    expect((await file("siba:123456789:7")).bookingIds).toEqual([other]);
  });

  it("makes no file for listings without their number: they are one list to complete", async () => {
    await settings({ register: true });
    const places: string[] = [];
    const stays: string[] = [];
    for (let i = 0; i < 2; i++) {
      if (i > 0) await house.newListing({ address: LISBON });
      house.clock.set("2026-10-09T09:00:00Z");
      const stay = await house.direct("2026-10-10", "2026-10-13", { adults: 1 });
      house.clock.set("2026-10-10T18:00:00Z");
      await answer(stay, german());
      places.push(house.at.propertyId);
      stays.push(stay);
    }
    const without = (await units()).filter((u) => u.key === null);
    expect(without).toHaveLength(1);
    expect(without[0]).toMatchObject({ authority: "siba", establishment: null, number: null });
    expect(without[0]!.listings.map((l) => l.id)).toEqual(expect.arrayContaining(places));
    const ours = without[0]!.stays.filter((s) => stays.includes(s.checkIn.row.bookingId));
    expect(ours.map((s) => [s.inFile, s.filing.state])).toEqual([
      [false, "open"],
      [false, "open"],
    ]);
  });

  it("counts from the day the host begins with it: whoever came before is not late", async () => {
    await setUp({ unit: "8" });
    const before = await house.direct("2026-10-04", "2026-10-12", { adults: 1 });
    const after = await house.direct("2026-10-14", "2026-10-16", { adults: 1 });
    house.clock.set("2026-10-10T09:00:00Z");
    const listed = async () => (await mine())!.stays.map((s) => s.checkIn.row.bookingId);
    expect(await listed()).toEqual([before, after]);
    await settings({ register: true, registerFrom: "2026-10-10" });
    expect(await listed()).toEqual([after]);
    // and they are asked what everybody was asked before
    const c = await checkIn(before);
    expect(c.view).toMatchObject({ authority: null, filing: null });
    expect(c.view.progress.steps.map((s) => s.step)).toEqual(["arrival", "guests"]);
  });

  it("keeps the answers a year, and those of a cancelled stay not a day", async () => {
    await setUp();
    const stay = await house.direct("2026-10-10", "2026-10-13", { adults: 1 });
    const off = await house.direct("2026-10-15", "2026-10-17", { adults: 1 });
    await answer(stay, german());
    await answer(off, german());
    await house.change(off, {
      status: "cancelled",
      arrivalDate: "2026-10-15",
      departureDate: "2026-10-17",
    });
    const kept = async (id: string) =>
      (await house.query<{ id: string }>(sql`select id from stay_person where booking_id = ${id}`))
        .length;
    await night();
    expect([await kept(stay), await kept(off)]).toEqual([1, 0]);
    house.clock.set("2027-10-14T09:00:00Z"); // the last of the 365 days
    await night();
    expect(await kept(stay)).toBe(1);
    house.clock.set("2027-10-15T09:00:00Z");
    await night();
    expect(await kept(stay)).toBe(0);
    expect((await checkIn(stay)).view).toMatchObject({ forgotten: true, people: [] });
    expect(await refused(answer(stay, german()))).toBe("forgotten");
    // nothing is left to do the night after
    expect(await night()).toEqual({ stays: 0 });
  });
});

describe("telling Italy", () => {
  it("takes today's and yesterday's arrivals, and deletes the answers once they are sent", async () => {
    await house.newListing({
      address: { street: "Via Roma 1", postcode: "50123", city: "Firenze", country: "IT" },
      timezone: "Europe/Rome",
    });
    await settings({ register: true });
    const stay = await house.direct("2026-10-10", "2026-10-13");
    house.clock.set("2026-10-10T18:00:00Z");
    const italian = (over: Record<string, unknown>) =>
      parsePerson(Id.next(), {
        nationality: "IT",
        sex: "female",
        firstName: "Giulia",
        surname: "Rossi",
        birthDate: "1990-05-01",
        birthCountry: "IT",
        birthPlace: { name: "Samone" },
        documentType: "id_card",
        documentNumber: "CA00000AA",
        documentCountry: "IT",
        documentPlace: { name: "Firenze" },
        ...over,
      });
    // there are two towns of that name: the guest says which
    const { person } = await answer(stay, italian({}));
    expect(person.problems).toEqual([{ field: "birthPlace", problem: "town" }]);
    const towns = await townChoices(person.person, "birthPlace");
    expect(towns.map((x) => x.province ?? "").sort(byCharacter)).toEqual(["TN", "TO"]);
    await answer(stay, { ...person.person, birthPlace: towns[0]! });
    await answer(stay, italian({ firstName: "Luca", sex: "male", birthPlace: { name: "Roma" } }));
    const key = `alloggiati:${house.at.propertyId}`;
    const { file: made } = await file(key);
    expect(made.people).toBe(2);
    expect(
      made.body
        .split("\r\n")
        .filter(Boolean)
        .every((l) => l.length === 168),
    ).toBe(true);
    await sent([{ bookingId: stay }], null);
    house.clock.set("2026-10-10T21:59:00Z");
    expect(await night()).toEqual({ stays: 0 });
    house.clock.set("2026-10-11T04:40:00Z");
    expect(await night()).toEqual({ stays: 1 });
    const c = await checkIn(stay);
    expect(c.view).toMatchObject({ forgotten: true, filing: { state: "filed" }, held: false });
    expect(await refused(house.run((tx) => unmarkSent(house.deps(), tx, house.ORG, stay)))).toBe(
      "forgotten",
    );

    const late = await house.direct("2026-10-14", "2026-10-16", { adults: 1 });
    house.clock.set("2026-10-16T09:00:00Z");
    await answer(late, italian({ birthPlace: { name: "Roma" } }));
    const unit = (await units()).find((u) => u.key === key)!;
    expect(unit.stays.find((s) => s.checkIn.row.bookingId === late)).toMatchObject({
      byHand: true,
      inFile: false,
      filing: { state: "late" },
    });
  });
});

describe("asking a guest", () => {
  const ask = (id: string) =>
    house.run((tx) => askForCheckIn(house.deps(), tx, house.ORG, id, house.MANAGER));

  it("invites them in their language with their own link, and reminds them after that", async () => {
    await settings({ holdCode: true });
    const stay = await house.direct("2026-10-10", "2026-10-13", {
      language: "fr",
      email: "marta@example.com",
    });
    const { text } = await ask(stay);
    expect(text).toMatch(/^Bonjour /u);
    expect(text).toMatch(/\/guest\/check-in\?token=[\w-]+/u);
    expect(text).toContain("Le code de la porte vous est envoyé dès que c’est fait.");
    expect((await checkIn(stay)).row.linkSentAt).toBe("2026-10-01T09:00:00Z");
    expect(await house.messages(stay)).toMatchObject([{ author_type: "staff", body: text }]);
    house.clock.set("2026-10-05T09:00:00Z");
    expect((await ask(stay)).text).toContain("n’est pas encore terminé");
    // once they are in, no code waits any more
    house.clock.set("2026-10-12T09:00:00Z");
    expect((await ask(stay)).text).not.toContain("code");
  });

  it("writes to nobody who has nothing to do, or cannot be written to", async () => {
    const done = await house.direct("2026-10-10", "2026-10-11", { adults: 1 });
    await arrive(done, "18:00");
    expect(await refused(ask(done))).toBe("not_asked");
    const airbnb = await house.channel("2026-10-12", "2026-10-13");
    expect(await refused(ask(airbnb.id))).toBe("not_asked");
    const silent = await house.direct("2026-10-14", "2026-10-15", { adults: 1 });
    expect(await refused(ask(silent))).toBe("not_asked");
    const off = await house.direct("2026-10-16", "2026-10-17", { email: "marta@example.com" });
    await house.change(off, {
      status: "cancelled",
      arrivalDate: "2026-10-16",
      departureDate: "2026-10-17",
    });
    expect(await refused(ask(off))).toBe("not_asked");
    expect(await house.messages(done)).toEqual([]);
  });
});

describe("what the host sees", () => {
  it("reads the rules as the next guest of the listing will, in each language", async () => {
    const sample = () =>
      house.run((tx) =>
        rulesSample(house.deps(), tx, house.ORG, house.at.propertyId, ["en", "fr"]),
      );
    expect(await sample()).toBeNull();
    await house.direct("2026-10-20", "2026-10-22");
    await house.direct("2026-10-10", "2026-10-13");
    const values = (await sample())!;
    expect(values.en!["booking.arrival"]).toBe("Saturday, 10 October 2026");
    expect(values.fr!["booking.arrival"]).toBe("samedi 10 octobre 2026");
    expect(values.en!["booking.nights"]).toBe("3");
    house.clock.set("2026-10-11T09:00:00Z");
    expect((await sample())!.en!["booking.arrival"]).toBe("Tuesday, 20 October 2026");
  });

  it("finds the signature and the report in what happened to the booking, but no name", async () => {
    await settings({ register: true, rules: RULES });
    const stay = await house.direct("2026-10-10", "2026-10-13", { adults: 1 });
    await sign(stay);
    house.clock.set("2026-10-10T18:00:00Z");
    await answer(stay, german());
    await sent([{ bookingId: stay }], null);
    const reservations = <T>(fn: (r: DrizzleReservationRepository) => Promise<T>) =>
      house.run((tx) => fn(new DrizzleReservationRepository(tx, house.ORG, house.crypto)));
    const { events } = (await reservations((r) => r.detail(stay)))!;
    expect(events.map((e) => [e.kind, e.detail])).toEqual(
      expect.arrayContaining([
        ["rules_signed", null],
        ["reported", "siba"],
      ]),
    );
    expect(JSON.stringify(events)).not.toMatch(/Reis|Müller/u);
    const facts = (await reservations((r) => r.arrivalFacts([stay]))).get(stay)!;
    expect(facts).toMatchObject({ status: "new", currency: "EUR", paidMinor: 0 });
    expect(facts.codeMasked).not.toBeNull();
  });
});

describe("the guest's page", () => {
  it("keeps the guide's private parts closed too, code or no code", async () => {
    await settings({ holdCode: true });
    house.clock.set("2026-10-10T09:00:00Z");
    const stay = await house.direct("2026-10-10", "2026-10-13", { adults: 1, code: false });
    const p = await portal(stay);
    expect(p.access).toEqual({ state: "none" });
    expect(p.checkIn.view.held).toBe(true);
    const ops = <T>(fn: (r: DrizzleOperationsRepository) => Promise<T>) =>
      house.run((tx) => fn(new DrizzleOperationsRepository(tx, house.ORG)));
    expect(await ops((r) => r.activeCredentials(stay))).toEqual([]);
  });
});
