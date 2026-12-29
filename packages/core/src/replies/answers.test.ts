import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { triage } from "../triage/index.js";
import type { PropertyGuide } from "../guides/types.js";
import { mayAnswerAlone } from "./alone.js";
import { answerAsks, composeAnswers, type StayFacts, type WayInFact } from "./answers.js";

const stay: StayFacts = {
  arrivalDate: "2027-01-04",
  departureDate: "2027-01-07",
  checkIn: "15:00",
  checkOut: "11:00",
  house: { checkIn: "15:00", checkOut: "11:00" },
  before: { state: "free" },
  after: { state: "free" },
  extraNight: { free: true, priceMinor: 8500 },
  guests: 2,
  sleeps: 4,
  phase: "ahead",
  channel: "Booking.com",
};
const guide: PropertyGuide = {
  propertyId: "p",
  locale: "en",
  published: true,
  updatedAt: null,
  sections: [
    { kind: "parking", body: "Space 4, under the block.", fields: {} },
    { kind: "wifi", body: "", fields: { name: "Loft", password: "azulejo" } },
  ],
};
const ask = (
  text: string,
  facts: Partial<StayFacts> = {},
  more: {
    open?: boolean;
    way?: WayInFact;
    arrival?: { body: string; sensitive: boolean };
    address?: string | null;
  } = {},
) => {
  const t = triage([text]);
  const cards = answerAsks({
    asks: t.asks,
    stay: { ...stay, ...facts },
    guide: more.arrival
      ? {
          ...guide,
          sections: [...guide.sections, { kind: "arrival", fields: {}, ...more.arrival }],
        }
      : guide,
    accessOpen: more.open ?? false,
    wayIn: more.way ?? null,
    address: more.address === undefined ? "Rua dos Remédios 41, 1100-442 Lisbon" : more.address,
    house: { pets: "no" },
    phrases: { greeting: "", closing: "", fieldLabels: { wifi_name: "Network" } },
  });
  return { t, cards, alone: mayAnswerAlone(cards, t) };
};
const chosen = (r: ReturnType<typeof ask>) => r.cards[0]!.options.find((o) => o.recommended);

describe("answers to what a guest asks (spec 09 §9.2a)", () => {
  it("an earlier arrival: yes when the room is empty the night before", () => {
    const r = ask("Can we check in early, at 1pm?");
    expect(r.cards[0]).toMatchObject({ state: "choose", fact: "room_free_before" });
    expect(chosen(r)).toMatchObject({
      key: "yes",
      phrase: "early_yes",
      params: { time: "13:00" },
      agree: { checkIn: "13:00" },
    });
    expect(r.alone).toBe(false); // a promise is a person's to make
  });

  it("offers noon when no hour was named, and the first hour that works after another guest", () => {
    expect(chosen(ask("Could we check in a bit early?"))).toMatchObject({
      params: { time: "12:00" },
    });
    const tight = ask("Can we check in at 12:00?", {
      before: { state: "leaving", leavesAt: "11:00" },
    });
    expect(tight.cards[0]!.fact).toBe("leaving_that_morning");
    expect(chosen(tight)).toMatchObject({ key: "earliest", agree: { checkIn: "13:30" } });
    // clean and drive leave no time before the house hour: say no, and leave the yes to a person
    const late = ask("Can we check in at 12:00?", {
      before: { state: "leaving", leavesAt: "13:00" },
    });
    expect(chosen(late)).toMatchObject({
      key: "no",
      phrase: "early_no",
      params: { time: "15:00" },
    });
    expect(late.cards[0]!.options.map((o) => o.key)).toEqual(["no", "yes"]);
  });

  it("an arrival inside the house hours is a plain yes that may go out alone", () => {
    const r = ask("We will arrive around 18:30.");
    expect(r.cards[0]).toMatchObject({ state: "ready", fact: "within_hours", automatic: true });
    expect(r.alone).toBe(true);
  });

  it("notes the hour they come at, where that is news and really the hour at the door (BK-12)", () => {
    const noted = (text: string, facts: Partial<StayFacts> = {}) =>
      ask(text, facts).cards.map((c) => c.options.find((o) => o.recommended)?.expect);
    expect(noted("We will arrive around 18:30.")).toEqual(["18:30"]);
    expect(noted("We will arrive around 18:30.", { expected: "18:30" })).toEqual([undefined]);
    // an earlier hour is noted with the yes, not with another hour we offer or with a no
    expect(noted("Can we check in early, at 1pm?")).toEqual(["13:00"]);
    const tight = { before: { state: "leaving", leavesAt: "11:00" } } as const;
    expect(noted("Can we check in at 12:00?", tight)).toEqual([undefined]);
    expect(
      ask("Can we check in early, at 1pm?").cards[0]!.options.find((o) => o.key === "no"),
    ).not.toHaveProperty("expect");
    // a plane is not at the door yet; whoever says both means the second
    expect(noted("Our flight lands at 21:15.")).toEqual([undefined]);
    expect(noted("Our flight lands at 21:15. We should be there around 22:30.")).toEqual(["22:30"]);
  });

  it("half past midnight is late that night: never an early check-in, and a person reads it", () => {
    const r = ask("We'll arrive at 00:30, is that ok?");
    expect(r.cards[0]).toMatchObject({ fact: "within_hours", automatic: false });
    expect(chosen(r)).toMatchObject({ phrase: "arrival_ok", params: { time: "15:00" } });
    expect(chosen(r)).toMatchObject({ expect: "00:30" });
    expect(chosen(r)).not.toHaveProperty("agree");
    expect(r.alone).toBe(false);
  });

  it("a later departure depends on who arrives that day", () => {
    expect(chosen(ask("Can we do a late check out at 2pm?"))).toMatchObject({
      key: "yes",
      agree: { checkOut: "14:00" },
    });
    const next = { after: { state: "arriving", arrivesAt: "15:00" } } as const;
    expect(chosen(ask("Can we do a late check out at 2pm?", next))).toMatchObject({
      key: "no",
      phrase: "late_no_arrival",
      params: { time: "11:00" },
    });
    expect(chosen(ask("Can we do a late check out at 12:00?", next))).toMatchObject({
      key: "yes",
      agree: { checkOut: "12:00" },
    });
  });

  it("one more night: free with its price on a direct booking, on the channel for the others", () => {
    expect(chosen(ask("Can we stay one more night?", { channel: null }))).toMatchObject({
      phrase: "night_yes_direct",
      params: { date: "2027-01-07", priceMinor: 8500 },
    });
    expect(chosen(ask("Can we stay one more night?"))).toMatchObject({
      phrase: "night_yes_channel",
      params: { channel: "Booking.com" },
    });
    const taken = ask("Can we stay one more night?", {
      extraNight: { free: false, priceMinor: null, reason: "taken" },
    });
    expect(taken.cards[0]!.options.map((o) => o.key)).toEqual(["no"]);
  });

  it("a night the host keeps free between stays is theirs to give up, not ours", () => {
    const kept = ask("Can we stay one more night?", {
      channel: null,
      extraNight: { free: false, priceMinor: 9_400, reason: "preparation" },
    });
    expect(kept.cards[0]).toMatchObject({ fact: "night_preparation", state: "choose" });
    expect(kept.cards[0]!.options.map((o) => [o.key, o.recommended])).toEqual([
      ["no", true],
      ["yes", false],
    ]);
    expect(kept.cards[0]!.options[1]!.params).toMatchObject({ priceMinor: 9_400 });
  });
  it("one price is enough: the night's answer carries it", () => {
    const r = ask("How much more would that be? And can we stay one more night?");
    expect(r.t.asks.map((a) => a.kind)).toEqual(["price", "extra_night"]);
    expect(r.cards.map((c) => c.ask.kind)).toEqual(["extra_night"]);
    // no price known: the question about it stays, for a person
    const unknown = ask("How much more would that be? And can we stay one more night?", {
      extraNight: { free: true, priceMinor: null },
    });
    expect(unknown.cards.map((c) => c.ask.kind)).toEqual(["price", "extra_night"]);
  });

  it("a blocked room is no promise either way", () => {
    const early = ask("Could we check in at 12:00?", { before: { state: "blocked" } });
    expect(early.cards[0]).toMatchObject({ fact: "blocked_before" });
    expect(chosen(early)).toBeUndefined();
    const late = ask("Can we check out late, at 14:00?", { after: { state: "blocked" } });
    expect(late.cards[0]).toMatchObject({ fact: "blocked_after" });
    expect(chosen(late)).toBeUndefined();
  });

  it("one more guest: within what the room sleeps, or not", () => {
    expect(chosen(ask("Can we bring one more person?"))).toMatchObject({ key: "yes" });
    expect(chosen(ask("Can we bring one more person?", { guests: 4 }))).toMatchObject({
      key: "no",
      params: { n: 4 },
    });
  });

  it("quotes the guide, holds the Wi-Fi password back until the door code is out, and says what is missing", () => {
    const parking = ask("Is there parking nearby?");
    expect(parking.cards[0]).toMatchObject({ state: "ready", fact: "in_guide", automatic: true });
    expect(chosen(parking)).toMatchObject({ text: "Space 4, under the block." });
    expect(parking.alone).toBe(true);
    // with a photo beside the question, somebody looks first
    expect(mayAnswerAlone(parking.cards, { ...parking.t, files: true })).toBe(false);
    // too early for the password, and not too early to say when they get it
    const early = ask("What is the wifi password?");
    expect(early.cards[0]!.fact).toBe("in_guide_locked");
    expect(chosen(early)).toEqual({ key: "reply", recommended: true, phrase: "wifi_later" });
    expect(early.alone).toBe(true);
    expect(chosen(ask("What is the wifi password?", {}, { open: true }))!.text).toBe(
      "Network: Loft\npassword: azulejo",
    );
    expect(ask("Where are the towels?").cards[0]).toMatchObject({
      state: "look",
      fact: "not_in_guide",
    });
  });

  it("remembers the answers that hold for every guest", () => {
    const pets = ask("Can we bring our dog?");
    expect(pets.cards[0]).toMatchObject({ state: "ready", fact: "house_answer" });
    expect(chosen(pets)).toMatchObject({ key: "no", phrase: "pets_no" });
    expect(pets.alone).toBe(true);
    const cot = ask("Do you have a cot?");
    expect(cot.cards[0]!.state).toBe("choose");
    expect(cot.cards[0]!.options[0]!.remember).toEqual({ ask: "children", answer: "yes" });
    expect(cot.alone).toBe(false);
  });

  it("money, complaints and broken things always wait for a person", () => {
    for (const text of [
      "The heating does not work. Where can we park?",
      "I want a refund",
      "Can I cancel my booking?",
      "Would you do a discount?",
      "This is unacceptable. Is there parking?",
      "Is the area noisy at night?",
    ])
      expect(ask(text).alone, text).toBe(false);
  });

  it("a problem gets the fix the guide has, and still never goes out alone", () => {
    const boiler: PropertyGuide = {
      ...guide,
      sections: [
        ...guide.sections,
        { kind: "heating", body: "Press the reset button on the boiler.", fields: {} },
        { kind: "arrival", body: "The key box is left of the door.", fields: {}, sensitive: true },
      ],
    };
    const told = (text: string, open = false) => {
      const t = triage([text]);
      const cards = answerAsks({
        asks: t.asks,
        stay: { ...stay, phase: "in_house" },
        guide: boiler,
        accessOpen: open,
        wayIn: null,
        address: null,
        house: {},
        phrases: { greeting: "", closing: "", fieldLabels: {} },
      });
      return { card: cards[0]!, alone: mayAnswerAlone(cards, t) };
    };
    const water = told("The hot water stopped working");
    expect(water.card).toMatchObject({ state: "look", fact: "problem_guide" });
    expect(water.card.options.find((o) => o.recommended)).toMatchObject({
      phrase: "problem_try",
      text: "Press the reset button on the boiler.",
    });
    expect(water.card.options.map((o) => o.phrase)).toContain("problem_seen");
    expect(water.alone).toBe(false);

    // someone outside the door needs a person first; the way in comes second, and only once it is theirs to know
    const locked = told("We are locked out, the code does not work", true);
    expect(locked.card.options[0]).toMatchObject({ phrase: "problem_now", recommended: true });
    expect(locked.card.options.map((o) => o.phrase)).toContain("problem_try");
    expect(told("We are locked out, the code does not work").card.fact).toBe("problem");

    // nothing in the guide about it: no invented fix
    expect(told("There are cockroaches in the kitchen").card.fact).toBe("problem");
  });

  describe("the way in (spec 08 §8.4a)", () => {
    const code = { code: "739154", opens: "door" as const, room: null };
    const open: WayInFact = { state: "open", codes: [code], note: "The blue door." };
    const stairs = { body: "Second floor.", sensitive: true };

    it("the code, what the host says beside it and the guide's part, and that alone when asked at night", () => {
      const r = ask(
        "What was the door code again?",
        {},
        { open: true, way: open, arrival: stairs },
      );
      expect(r.cards[0]).toMatchObject({ state: "ready", fact: "door_code", automatic: true });
      expect(chosen(r)).toMatchObject({
        phrase: "your_code",
        params: { codes: [code] },
        text: "The blue door.\n\nSecond floor.",
        quotes: ["way_in", "guide"],
      });
      expect(r.alone).toBe(true);
      // no word beside it: the code is answer enough
      const bare = ask("What is the code?", {}, { open: true, way: { ...open, note: null } });
      expect(chosen(bare)).not.toHaveProperty("text");
    });

    it("whom somebody lets in reads what the host says, and nothing of a code", () => {
      const met: WayInFact = { state: "open", codes: [], note: "Maria is there at three." };
      const r = ask("How do we get in?", {}, { open: true, way: met });
      expect(r.cards[0]).toMatchObject({ fact: "let_in", params: {} });
      expect(chosen(r)).toMatchObject({ text: "Maria is there at three.", quotes: ["way_in"] });
      expect(chosen(r)).not.toHaveProperty("phrase");
      const silent = ask("How do we get in?", {}, { open: true, way: { ...met, note: " " } });
      expect(silent.cards[0]).toMatchObject({ state: "look", fact: "let_in" });
      expect(silent.alone).toBe(false);
    });

    it("tells no code before its hour: what the guide says openly, or that they will hear", () => {
      const early = ask("What is the door code?", {}, { way: { state: "early" } });
      expect(early.cards[0]).toMatchObject({ state: "choose", fact: "way_in_early" });
      expect(chosen(early)).toMatchObject({ phrase: "way_later" });
      expect(early.alone).toBe(false);
      const kept = ask("How do we get in?", {}, { way: { state: "early" }, arrival: stairs });
      expect(kept.cards[0]!.options.map((o) => [o.key, o.recommended])).toEqual([
        ["reply", true],
        ["guide", false],
      ]);
      const told = ask(
        "How do we get in?",
        {},
        { way: { state: "early" }, arrival: { ...stairs, sensitive: false } },
      );
      expect(told.cards[0]).toMatchObject({ state: "ready", fact: "in_guide" });
    });

    it("a code the door does not know is told to nobody, and stands first where somebody waits", () => {
      const way: WayInFact = { state: "not_set" };
      const r = ask("What is the door code?", { phase: "today" }, { open: true, way });
      expect(r.cards[0]).toMatchObject({ state: "look", fact: "code_not_set" });
      expect(JSON.stringify(r.cards)).not.toContain("739154");
      const stuck = ask("We are locked out!", { phase: "today" }, { open: true, way });
      expect(stuck.cards[0]).toMatchObject({ fact: "code_not_set" });
      expect(chosen(stuck)).toMatchObject({ phrase: "problem_now" });
    });

    it("a stay that is off opens nothing: not the guide, not a code, not by itself", () => {
      const box = { body: "The key box beside the door opens with 4711.", sensitive: false };
      const questions = [
        "How do we get in?",
        "Where can we park?",
        "What is the wifi password?",
        "Can we check in early, at 1pm?",
        "Could we check out at 2pm?",
        "Can we stay one more night?",
      ];
      for (const phase of ["cancelled", "no_show"] as const)
        for (const text of questions) {
          const r = ask(text, { phase }, { arrival: box });
          expect(r.cards[0], text).toMatchObject({ state: "look", fact: `stay_${phase}` });
          expect(chosen(r), text).toBeUndefined();
          expect(JSON.stringify(r.cards), text).not.toMatch(/4711|azulejo|Space 4/);
          expect(r.alone, text).toBe(false);
        }
      // at two in the morning somebody marked as not arrived stands at the door
      const late = ask("We are locked out!", { phase: "no_show" }, { arrival: box });
      expect(late.cards[0]).toMatchObject({ state: "look", fact: "stay_no_show" });
      expect(late.cards[0]!.options.map((o) => o.phrase)).toEqual(["problem_now"]);
      // what is said to everybody is said to them too
      expect(ask("Do you take dogs?", { phase: "cancelled" }).cards[0]).toMatchObject({
        fact: "house_answer",
      });
      expect(ask("Could we check out at 2pm?", { phase: "over" }).cards[0]).toMatchObject({
        fact: "stay_over",
      });
    });

    it("whoever may not see codes gets no answer made of them, and none of what is said beside", () => {
      const covered: WayInFact = {
        state: "open",
        covered: true,
        codes: [{ code: "•••1", opens: "door", room: null }],
        note: "The street door is 1111",
      };
      for (const text of ["What is the door code?", "The code does not work, we are locked out"]) {
        const r = ask(text, {}, { open: true, way: covered, arrival: stairs });
        expect(r.cards[0]).toMatchObject({ state: "look", fact: "door_code" });
        expect(r.alone).toBe(false);
        expect(r.cards[0]!.options.map((o) => o.key)).toEqual(["reply"]);
        expect(JSON.stringify(r.cards[0]!.options)).not.toMatch(/•|1111/);
      }
      const met = ask("How do we get in?", {}, { open: true, way: { ...covered, codes: [] } });
      expect(met.cards[0]).toMatchObject({ state: "look", fact: "let_in" });
    });

    it("a guest who is locked out hears from a person, with the code one press away", () => {
      const r = ask("The code does not work, we are locked out", {}, { open: true, way: open });
      expect(r.cards[0]).toMatchObject({ state: "look", fact: "door_code" });
      expect(r.cards[0]!.options).toMatchObject([
        { phrase: "problem_now", recommended: true },
        { phrase: "code_again", recommended: false, text: "The blue door." },
      ]);
      expect(r.alone).toBe(false);
    });
  });

  describe("the hours and the address (MSG-29)", () => {
    const code = { code: "739154", opens: "door" as const, room: null };
    const open: WayInFact = { state: "open", codes: [code], note: "The blue door." };

    it("what time is check-in: the hour, by itself, and no code beside it", () => {
      for (const text of ["What time is check-in?", "Wann können wir einchecken?"]) {
        const r = ask(text, { phase: "today" }, { open: true, way: open });
        expect(r.cards).toHaveLength(1);
        expect(r.cards[0]).toMatchObject({ state: "ready", fact: "hours_in", automatic: true });
        expect(chosen(r)).toMatchObject({ phrase: "hours_in", params: { time: "15:00" } });
        expect(JSON.stringify(r.cards)).not.toContain("739154");
        expect(r.alone).toBe(true);
      }
    });

    it("the hour that was agreed with this guest, not the one of the house", () => {
      const agreed = ask("What time is check-in?", { checkIn: "13:00" });
      expect(agreed.cards[0]!.fact).toBe("already_agreed");
      expect(chosen(agreed)).toMatchObject({ phrase: "hours_in", params: { time: "13:00" } });
      const out = ask("When do we have to leave?", { phase: "in_house", checkOut: "12:30" });
      expect(chosen(out)).toMatchObject({ phrase: "hours_out", params: { time: "12:30" } });
      expect(out.alone).toBe(true);
    });

    it("both when both are asked, and the way in as well when that is", () => {
      const both = ask("What are the check-in and check-out times?");
      expect(both.cards.map((c) => c.fact)).toEqual(["hours_in", "hours_out"]);
      const more = ask(
        "What time is check-in and how do we get in?",
        {},
        { open: true, way: open },
      );
      expect(more.cards.map((c) => c.fact)).toEqual(["hours_in", "door_code"]);
      expect(more.alone).toBe(true);
    });

    it("says nothing about an hour that is past, or of a stay that is off", () => {
      expect(ask("What time is check-in?", { phase: "in_house" }).cards[0]!.fact).toBe(
        "stay_started",
      );
      expect(ask("What time is check-out?", { phase: "over" }).cards[0]!.fact).toBe("stay_over");
      for (const text of ["What time is check-in?", "What is the address?"]) {
        const off = ask(text, { phase: "cancelled" });
        expect(off.cards[0]).toMatchObject({ state: "look", fact: "stay_cancelled" });
        expect(off.alone).toBe(false);
      }
    });

    it("the address goes out by itself, and a missing one is the host's to add", () => {
      const r = ask("What is the address?");
      expect(r.cards[0]).toMatchObject({ state: "ready", fact: "the_address", automatic: true });
      expect(chosen(r)).toMatchObject({
        phrase: "address_is",
        params: { address: "Rua dos Remédios 41, 1100-442 Lisbon" },
      });
      expect(r.alone).toBe(true);
      const none = ask("What is the address?", {}, { address: null });
      expect(none.cards[0]).toMatchObject({ state: "look", fact: "no_address" });
      expect(none.alone).toBe(false);
    });

    it("somebody without a booking hears where it is from a person", () => {
      const t = triage(["What is the address?"]);
      const cards = answerAsks({
        asks: t.asks,
        stay: null,
        guide: null,
        accessOpen: false,
        wayIn: null,
        address: "Rua dos Remédios 41, 1100-442 Lisbon",
        house: {},
        phrases: { greeting: "", closing: "" },
      });
      expect(JSON.stringify(cards)).not.toContain("Remédios");
      expect(mayAnswerAlone(cards, t)).toBe(false);
    });
  });

  it("never promises an hour that leaves no time to clean, whatever the hours are", () => {
    const hour = fc.integer({ min: 6, max: 20 }).map((h) => `${String(h).padStart(2, "0")}:00`);
    fc.assert(
      fc.property(hour, hour, hour, (wanted, leavesAt, checkIn) => {
        const facts = { ...stay, checkIn, house: { checkIn, checkOut: "11:00" } };
        const [early] = answerAsks({
          asks: [{ kind: "early_checkin", quote: "", time: wanted }],
          stay: { ...facts, before: { state: "leaving", leavesAt } },
          guide: null,
          accessOpen: false,
          wayIn: null,
          address: null,
          house: {},
          phrases: { greeting: "", closing: "" },
        });
        const yes = early!.options.find((o) => o.recommended && o.agree);
        if (yes) {
          const m = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
          expect(m(yes.agree!.checkIn!) - m(leavesAt)).toBeGreaterThanOrEqual(150);
          expect(m(yes.agree!.checkIn!)).toBeLessThan(m(checkIn));
        }
        expect(early!.options.filter((o) => o.recommended).length).toBe(1);
      }),
    );
  });
});

describe("the reply made of the chosen answers", () => {
  const glue = { greeting: "Hi Ana,", closing: "Anything else?!" };
  it("greets, says each thing once and closes", () => {
    expect(composeAnswers(["Yes.", " Space 4. ", "Yes."], { ...glue, closing: "Bye." })).toBe(
      "Hi Ana,\n\nYes.\n\nSpace 4.\n\nBye.",
    );
    expect(composeAnswers(["", " "], glue)).toBe("");
  });
  it("does not close after a question or bad news", () => {
    expect(composeAnswers(["Which dates suit you?"], glue)).toBe(
      "Hi Ana,\n\nWhich dates suit you?",
    );
    expect(composeAnswers(["ما التواريخ؟"], glue)).toBe("Hi Ana,\n\nما التواريخ؟");
    expect(composeAnswers(["I am on it."], glue, { problem: true })).toBe("Hi Ana,\n\nI am on it.");
  });
});
