import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CORPUS, UNSEEN } from "./corpus.fixtures.js";
import { decide } from "./decide.js";
import { before, during, guide, GUIDES, phrasesFor, SENDING } from "./guest.fixtures.js";
import { knows } from "./answer.js";
import {
  askedIn,
  factsAt,
  replay,
  type AutopilotMessage,
  type AutopilotProperty,
  type AutopilotThread,
} from "./facts.js";
import { issueIn, readMessages } from "./read.js";
import {
  AUTOPILOT_LANGUAGES,
  AUTOPILOT_TOPICS,
  DEFAULT_AUTOPILOT,
  type AutopilotDecision,
  type AutopilotFacts,
  type AutopilotOffers,
  type AutopilotSettings,
  type HoldReason,
  type Reading,
} from "./types.js";
import type { StayOffer } from "../upsells/types.js";

const show = (r: Reading): string => {
  switch (r.kind) {
    case "ask": {
      const wants = r.wants === "open" || (r.wants === "exists" && r.subject) ? "" : `=${r.wants}`;
      return `a:${r.topic}${r.subject ? `/${r.subject}` : ""}${wants}${r.time ? `@${r.time}` : ""}${r.rest.length ? `+${r.rest.join(",")}` : ""}`;
    }
    case "person":
      return `p:${r.topic}`;
    case "talk":
      return r.left ? "left" : "talk";
    case "unclear":
      return "?";
  }
};

describe("what a guest's message is taken for", () => {
  for (const [language, cases] of Object.entries(CORPUS)) {
    describe(language, () => {
      it.each(cases)("%s", (message, expected) => {
        expect(
          readMessages([{ text: message }], language)
            .readings.map(show)
            .join(" "),
        ).toBe(expected);
      });
    });
  }
});

const run = (facts: AutopilotFacts, settings: Partial<AutopilotSettings> = {}): AutopilotDecision =>
  decide(facts, { ...SENDING, ...settings }, phrasesFor);
const kinds = (d: AutopilotDecision) => d.reasons.map((r) => r.kind);

const reason = (r: HoldReason): string => {
  switch (r.kind) {
    case "person":
      return `a person: ${r.topic}`;
    case "unclear":
      return r.words.length > 0 ? `unknown words: ${r.words.join(", ")}` : `unclear: ${r.text}`;
    case "not_written":
      return `not written: ${r.topic}${r.subject ? `/${r.subject}` : ""}`;
    case "guide_language":
      return `guide not in ${r.language}`;
    default:
      return r.kind;
  }
};

describe("what it does with a message", () => {
  /**
   * Every message of the corpus with the answer it would send or the reason it would not.
   * A word added to a list can change what goes out to a guest: when this file changes, read
   * every changed line before updating it.
   */
  it("answers exactly what was reviewed", async () => {
    const out: string[] = [];
    for (const language of AUTOPILOT_LANGUAGES) {
      const all = [...CORPUS[language]!.map(([m]) => m), ...UNSEEN[language]!];
      for (const message of all) {
        const d = run(during(message));
        const did = !d.send
          ? `held   ${d.reasons.map(reason).join(" · ")}`
          : d.action === "close"
            ? "closed"
            : `sent   ${d.parts.map((p) => p.text.replaceAll("\n", " / ")).join(" ¶ ")}`;
        out.push(`${message}\n    ${did}`);
      }
    }
    await expect(`${out.join("\n")}\n`).toMatchFileSnapshot("./answers.reviewed.txt");
  });

  it("answers with the host's own words once the guest page shows them", () => {
    const d = run(during("What's the wifi password?"));
    expect(d).toMatchObject({ action: "answer", send: true, reasons: [], partial: false });
    expect(d.draft).toBe(
      "[en] Hi Marta,\n\nNetwork: CasaAtlantico\nPassword: bem-vindos-2026\nThe router is in the hall cupboard. Unplug it for ten seconds if the signal drops.",
    );
  });

  it("keeps the password and the door code back until then", () => {
    for (const message of ["What's the wifi password?", "What is the door code?"]) {
      const d = run(before(message));
      expect(d.send).toBe(false);
      expect(kinds(d)).toEqual(["too_early"]);
      expect(JSON.stringify(d)).not.toMatch(/bem-vindos|4821/u);
    }
  });

  it("sends them to the online check-in while the code waits for it", () => {
    const access = { open: false, code: "4821", checkIn: "https://x.test/check-in" };
    for (const message of ["What's the wifi password?", "What is the door code?"])
      for (const facts of [before(message, { access }), during(message, { access })]) {
        const d = run(facts);
        expect(d).toMatchObject({ action: "answer", send: true, reasons: [] });
        expect(d.draft).toContain("First the online check-in: https://x.test/check-in");
        expect(d.parts[0]).toMatchObject({ source: "check_in" });
        expect(JSON.stringify(d)).not.toMatch(/bem-vindos|4821/u);
      }
    // nothing to link to: a person answers, as before
    expect(kinds(run(during("Door code?", { access: { ...access, checkIn: null } })))).toEqual([
      "too_early",
    ]);
  });

  it("gives an address, a code or a password to nobody without a stay", () => {
    const stays = [
      { stay: null },
      { stay: { ...during("").stay!, cancelled: true } },
      { stay: { ...during("").stay!, arrivalDate: "2026-07-01", departureDate: "2026-07-05" } },
    ];
    for (const more of stays) {
      for (const message of ["What's the address?", "What's the wifi password?", "Door code?"]) {
        const d = run(during(message, more));
        expect(d.send).toBe(false);
        expect(kinds(d)).toEqual(["no_stay"]);
      }
    }
    expect(run(during("Is there wifi?", { stay: null })).draft).toContain("Yes, there is Wi-Fi.");
  });

  it("writes down what it can when something is broken, and sends none of it as an answer", () => {
    const d = run(during("The shower is leaking. What time is check-out?"));
    expect(d.action).toBe("hold");
    expect(d.reasons).toEqual([{ kind: "person", topic: "broken" }]);
    expect(d.partial).toBe(true);
    expect(d.draft).toContain("Check-out by 11:00.");
    expect(d.issue).toMatchObject({ category: "plumbing", text: "The shower is leaking" });
    expect(d.acknowledgement).toBe("[en] Hi Marta,\n\nWe have passed this on.");
  });

  it("gives the number to ring when the guest stands outside", () => {
    const d = run(during("We are locked out!"));
    expect(d.reasons).toEqual([{ kind: "person", topic: "locked_out" }]);
    expect(d.acknowledgement).toContain("call +351 210 000 000");
  });

  it("acknowledges once, only while they are there, and not over a colleague", () => {
    const leak = "The shower is leaking";
    expect(run(during(leak, { acknowledged: true })).acknowledgement).toBeNull();
    expect(run(during(leak, { paused: true })).acknowledgement).toBeNull();
    expect(run(during(leak, { teamWroteAt: "2026-07-14T10:30:00Z" })).acknowledgement).toBeNull();
    expect(run(before(leak)).acknowledgement).toBeNull();
    expect(run(before(leak)).issue).toBeNull();
    expect(run(during(leak), { acknowledge: false }).acknowledgement).toBeNull();
    expect(run(during(leak), { openIssues: false }).issue).toBeNull();
    expect(run(during(leak), { mode: "draft" }).acknowledgement).toBeNull();
  });

  it("holds the whole message when half of it is for a person", () => {
    const d = run(during("What's the wifi password? And can we get a refund for last night?"));
    expect(d.send).toBe(false);
    expect(d.partial).toBe(true);
    expect(d.draft).toContain("bem-vindos-2026");
    expect(d.reasons[0]).toEqual({ kind: "person", topic: "refund" });
  });

  it("says which words it does not know", () => {
    const d = run(during("Is there parking for a caravan?"));
    expect(d.reasons).toEqual([
      { kind: "unclear", text: "Is there parking for a caravan?", words: ["caravan"] },
    ]);
  });

  it("lists what the guide does not say", () => {
    const d = run(during("Is there a pool? And do you have a cot?"));
    expect(d.missing).toEqual([
      { topic: "amenities", subject: "pool" },
      { topic: "amenities", subject: "crib" },
    ]);
  });

  it("asks for a price when the question is about money", () => {
    const facts = during("How much is the parking?", {
      guides: [guide("en", [{ kind: "parking", body: "There is a car park next door." }])],
    });
    expect(kinds(run(facts))).toEqual(["not_written"]);
    expect(run(during("How much is the parking?")).draft).toContain("€14 a day");
  });

  it("does not say yes to a question about how or where", () => {
    expect(run(during("Do you have air conditioning?")).draft).toContain(
      "Yes, there is air conditioning.",
    );
    expect(run(during("How does the air conditioning work?")).send).toBe(false);
    expect(run(during("Where is the hairdryer?")).send).toBe(false);
  });

  it("does not take a bus for the beach or the garage for the front door", () => {
    expect(run(during("Which bus goes to the beach?")).send).toBe(false);
    expect(run(during("How do we get there from the airport?")).send).toBe(false);
    expect(run(during("What is the code for the garage?")).send).toBe(false);
    expect(run(during("Where is the lockbox?")).send).toBe(false);
  });

  it("answers in the guest's language, or says that the guide is not written in it", () => {
    const password = "Quel est le mot de passe du wifi ?";
    expect(run(during(password)).answerLanguage).toBe("fr");
    const heating = "Comment fonctionne le chauffage ?";
    const held = run(during(heating));
    expect(held.reasons).toEqual([{ kind: "guide_language", language: "fr" }]);
    expect(held.draft).toContain("The heating is the white remote");
    const sent = run(during(heating), { otherLanguage: true });
    expect(sent.send).toBe(true);
    expect(sent.answerLanguage).toBe("en");
  });

  it("leaves a language it does not read to a person", () => {
    const d = run(during("Guten Tag, wie ist das Passwort für das WLAN?"));
    expect(d.reasons).toEqual([{ kind: "language", language: "de" }]);
    expect(run(during("Добрый день, какой пароль?")).reasons[0]).toEqual({
      kind: "language",
      language: null,
    });
  });

  it("closes a thank-you, and welcomes somebody who writes for the first time", () => {
    expect(run(during("Thanks a lot!"))).toMatchObject({
      action: "close",
      send: true,
      draft: null,
    });
    const hello = "Hi! We are really looking forward to our stay.";
    expect(run(before(hello, { answeredBefore: false })).draft).toContain("See you on 2026-08-01.");
    expect(run(before(hello)).action).toBe("close");
  });

  it("takes the later of two times, and asks a person when they come before check-in", () => {
    const late = run(during("We land at 18:35. We'll be at the flat around 20:00."));
    expect(late.arrivalTime).toBe("20:00");
    expect(late.draft).toContain("Noted, you arrive around 20:00.");
    expect(late.draft).not.toContain("18:35");
    const early = run(during("We arrive at 10:30"));
    expect(early.reasons).toEqual([{ kind: "person", topic: "early_check_in" }]);
    expect(early.arrivalTime).toBe("10:30");
    expect(early.draft).toContain("Check-in from 15:00.");
  });

  it("says when the guests have gone", () => {
    const last = { nowIso: "2026-07-17T09:30:00Z" };
    expect(run(during("We just left, thank you for everything!", last)).left).toBe(true);
    expect(run(during("We just left, thank you for everything!")).left).toBe(false);
  });

  it("looks at a photo no more than it can", () => {
    const d = run(during("", { messages: [{ text: "What time is check-out?", hasFiles: true }] }));
    expect(kinds(d)).toEqual(["has_files"]);
    expect(d.draft).toContain("Check-out by 11:00.");
  });

  it("reads the messages since the last answer together", () => {
    const d = run(
      during("", { messages: [{ text: "Hi! Is there parking?" }, { text: "And is it free?" }] }),
    );
    expect(d.send).toBe(true);
    expect(d.parts).toHaveLength(1);
  });
});

describe("coming earlier and leaving later", () => {
  const price = (minor: number) => ({ minor, vatMinor: 0, cityTaxMinor: 0 });
  const early: StayOffer = {
    kind: "early_check_in",
    state: "open",
    ask: false,
    day: "2026-08-01",
    standard: "15:00",
    options: [
      { time: "14:00", closesNight: false, ...price(1400) },
      { time: "13:00", closesNight: false, ...price(2800) },
    ],
  };
  const offers = (list: StayOffer[], more: Partial<AutopilotOffers> = {}): AutopilotOffers => ({
    list,
    currency: "EUR",
    times: { checkIn: "15:00", checkOut: "11:00" },
    page: "https://stay.example/guest",
    paidOn: null,
    ...more,
  });
  const ask = "Hi! Is an early check-in possible?";

  it("answers from the calendar when the host offers it", () => {
    const d = run(before(ask, { offers: offers([early]) }));
    expect(d).toMatchObject({ action: "answer", send: true, reasons: [] });
    expect(d.parts.map((p) => [p.topic, p.source])).toEqual([["early_check_in", "offers"]]);
    expect(d.draft).toContain("14:00 for 1400, 13:00 for 2800. https://stay.example/guest");
  });

  it("says why not when other guests are still there", () => {
    const why = { kind: "guests_leave", at: "11:00", ready: "13:00" } as const;
    const taken = offers([{ kind: "early_check_in", state: "closed", why }]);
    const d = run(before(ask, { offers: taken }));
    expect(d.send).toBe(true);
    expect(d.draft).toContain("Not possible (guests_leave). From 15:00.");
  });

  it("leaves it to a person where nothing is offered, or the reason is the host's own", () => {
    const person = [{ kind: "person", topic: "early_check_in" }];
    expect(run(before(ask)).reasons).toEqual(person);
    for (const why of [{ kind: "off" }, { kind: "no_price" }, { kind: "currency" }] as const) {
      const d = run(
        before(ask, { offers: offers([{ kind: "early_check_in", state: "closed", why }]) }),
      );
      expect(d.reasons).toEqual(person);
      expect(d.send).toBe(false);
    }
  });

  it("only drafts a price where the channel wants to do the asking", () => {
    const on = { page: null, paidOn: "Airbnb" };
    const paid = run(before(ask, { offers: offers([early], on) }));
    expect(paid.reasons).toEqual([
      { kind: "paid_there", topic: "early_check_in", channel: "Airbnb" },
    ]);
    expect(paid.draft).toContain("Tell us which.");
    const free = { ...early, options: [{ time: "14:00", closesNight: false, ...price(0) }] };
    expect(run(before(ask, { offers: offers([free], on) })).send).toBe(true);
  });

  it("can be switched off like every other topic", () => {
    const topics = AUTOPILOT_TOPICS.filter((t) => t !== "early_check_in");
    const d = run(before(ask, { offers: offers([early]) }), { topics });
    expect(d.reasons).toEqual([{ kind: "topic_off", topic: "early_check_in" }]);
  });

  it("knows the answer beforehand only where the host offers it", () => {
    const { property } = during("");
    const has = { early_check_in: true, late_check_out: false };
    expect(knows("early_check_in", { property, guides: GUIDES })).toBe(false);
    expect(
      knows("early_check_in", { property: { ...property, offers: has }, guides: GUIDES }),
    ).toBe(true);
    expect(
      knows("late_check_out", { property: { ...property, offers: has }, guides: GUIDES }),
    ).toBe(false);
  });
});

describe("what stops an answer it could give", () => {
  const wifi = "What's the wifi password?";
  it.each<[string, Partial<AutopilotFacts>, Partial<AutopilotSettings>, HoldReason]>([
    ["the host only wants drafts", {}, { mode: "draft" }, { kind: "drafts_only" }],
    [
      "the topic is switched off",
      {},
      { topics: AUTOPILOT_TOPICS.filter((t) => t !== "wifi") },
      { kind: "topic_off", topic: "wifi" },
    ],
    [
      "the team answers at this hour",
      {},
      { hours: { from: "20:00", to: "08:00" } },
      { kind: "team_hours" },
    ],
    ["the conversation is paused", { paused: true }, {}, { kind: "paused" }],
    [
      "a colleague is writing with them",
      { teamWroteAt: "2026-07-14T10:15:00Z" },
      {},
      { kind: "team_is_talking" },
    ],
    [
      "the same question comes back",
      { answered: ["wifi"] },
      {},
      { kind: "asked_again", topic: "wifi" },
    ],
    ["it already said a lot today", { sentToday: 6 }, {}, { kind: "too_many" }],
  ])("%s", (_name, facts, settings, expected) => {
    const d = run(during(wifi, facts), settings);
    expect(d.action).toBe("answer");
    expect(d.send).toBe(false);
    expect(d.reasons).toEqual([expected]);
    // the draft is there for the person either way
    expect(d.draft).toContain("bem-vindos-2026");
  });

  it("answers at night when only the night is its own", () => {
    const night = { nowIso: "2026-07-14T22:30:00Z" };
    expect(run(during(wifi, night), { hours: { from: "20:00", to: "08:00" } }).send).toBe(true);
  });

  it("is off until the host turns it on", () => {
    expect(decide(during(wifi), DEFAULT_AUTOPILOT, phrasesFor).send).toBe(false);
  });

  it("signs what it sends, and leaves the draft for the person to sign", () => {
    const signature = "Ana's assistant answered this one.";
    expect(run(during(wifi), { signature }).draft).toMatch(/answered this one\.$/u);
    expect(run(during(wifi), { signature, mode: "draft" }).draft).not.toContain("assistant");
  });
});

describe("whatever guests write", () => {
  const lines = AUTOPILOT_LANGUAGES.flatMap((l) =>
    CORPUS[l]!.map(([text, taken]) => ({ text, taken })),
  );
  const own = GUIDES.flatMap((g) =>
    g.sections.flatMap((s) => [s.body, ...Object.values(s.fields ?? {})]),
  )
    .join("\n")
    .split(/(?<=[.!?])\s+|\n+/u);
  const FIXED =
    /^(?:Network: |Password: |Call: |Check-in from |Check-out by |Address: |Door code: |Yes, there is |Yes, pets|Confirmed: |Noted, you arrive|See you on|Thank you for writing)/u;

  // "How much is it?" alone is for a person; after "Is there parking?" it is about the parking
  const alone = lines.filter(
    (l) => !(l.taken === "p:price" && !/\d|\b(?:week|nuit)\b/u.test(l.text)),
  );

  it("never sends when any sentence is for a person", () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom(...alone), { minLength: 1, maxLength: 4 }),
        fc.constantFrom("\n", " ", "\n\n"),
        fc.boolean(),
        (picked, glue, apart) => {
          const texts = picked.map((p) => (/[.!?؟]$/u.test(p.text) ? p.text : `${p.text}.`));
          const messages = apart ? texts.map((text) => ({ text })) : [{ text: texts.join(glue) }];
          const d = run(during("", { messages }));
          const forAPerson = picked.some((p) => / p:|^p:/u.test(p.taken));
          if (forAPerson) expect(d.send).toBe(false);
          if (!d.send) return;
          for (const p of d.parts) {
            for (const s of p.text.split(/(?<=[.!?])\s+|\n+/u)) {
              expect(own.includes(s) || FIXED.test(s)).toBe(true);
            }
          }
        },
      ),
      { numRuns: 400 },
    );
  });

  it("reads a complaint in a second language as one, wherever the line stands", () => {
    // found by the property above: the Portuguese line passed for a signature
    for (const second of ["O apartamento está sujo", "L'appartement est sale", "الشقة وسخة"])
      for (const text of [
        `¿Cuál es la dirección exacta?\n${second}`,
        `Where can we park?\n${second}`,
      ])
        expect(run(during(text)).send).toBe(false);
  });

  it("never sends when there is a line it cannot read, not even the last one", () => {
    const word = fc.stringMatching(/^[bcdfgklmnprstvz]{2}[aeiou][bcdfgklmnprstvz]{3}$/u);
    const questions = lines.filter((l) => /^a:/u.test(l.taken) && l.text.endsWith("?"));
    const shapes = [
      (w: string) => w,
      (w: string) => w.toUpperCase(),
      (w: string) => w[0]!.toUpperCase() + w.slice(1),
      (w: string) => `the flat ${w}`,
      (w: string) => `The flat is ${w}.`,
    ];
    fc.assert(
      fc.property(fc.constantFrom(...questions), word, fc.constantFrom(...shapes), (q, w, as) => {
        expect(run(during(`${q.text}\n${as(w)}`)).send).toBe(false);
      }),
      { numRuns: 300 },
    );
  });

  it("never sends a sentence with a word it does not know", () => {
    const word = fc.stringMatching(
      /^[bcdfgklmnprstvz]{2}[aeiou][bcdfgklmnprstvz]{3}[aeiou]{2}[bcdfg]$/u,
    );
    const questions = lines.filter((l) => /^a:/u.test(l.taken) && l.text.endsWith("?"));
    fc.assert(
      fc.property(fc.constantFrom(...questions), word, (q, w) => {
        const d = run(during(`${q.text.slice(0, -1)} ${w}?`));
        expect(d.send).toBe(false);
      }),
      { numRuns: 300 },
    );
  });

  it("does not fall over on anything", () => {
    fc.assert(
      fc.property(fc.string({ unit: "grapheme", maxLength: 400 }), (text) => {
        const d = run(during(text));
        if (d.action === "answer") expect(d.draft).not.toBeNull();
      }),
      { numRuns: 300 },
    );
  });
});

describe("what the host can check beforehand", () => {
  it("knows which questions the guide can answer", () => {
    const { property } = during("");
    expect(knows("wifi", { property, guides: GUIDES })).toBe(true);
    expect(knows("wifi", { property, guides: [] })).toBe(false);
    expect(knows("check_in_time", { property, guides: [] })).toBe(true);
    expect(knows("address", { property: { ...property, address: null }, guides: [] })).toBe(false);
  });

  it("puts a problem in the right drawer", () => {
    const issue = (text: string) => issueIn(readMessages([{ text }], "en").readings);
    expect(issue("The toilet is blocked")).toMatchObject({ category: "plumbing" });
    expect(issue("There is no hot water")).toMatchObject({
      category: "heating",
      severity: "high",
    });
    expect(issue("The wifi doesn't work")).toMatchObject({ category: "internet" });
    expect(issue("I can smell gas in the kitchen")).toMatchObject({ severity: "urgent" });
    expect(issue("We have a family emergency at home")).toBeNull();
    expect(issue("What time is check-in?")).toBeNull();
  });
});

describe("a conversation as it was at a moment", () => {
  const property: AutopilotProperty = {
    ...during("").property,
    timezone: "Europe/Lisbon",
    guides: GUIDES,
    revealHours: 24,
  };
  const at = (day: string, time: string) => `2026-07-${day}T${time}:00.000Z`;
  const say = (
    from: AutopilotMessage["from"],
    sentAt: string,
    text: string,
    more: Partial<AutopilotMessage> = {},
  ): AutopilotMessage => ({
    id: `${from}-${sentAt}`,
    from,
    sentAt,
    text,
    hasFiles: false,
    holding: false,
    ...more,
  });
  const thread = (
    messages: AutopilotMessage[],
    more: Partial<AutopilotThread> = {},
  ): AutopilotThread => ({
    id: "t1",
    propertyId: "p1",
    guestName: "Marta Silva",
    guestLanguage: "en",
    pausedUntil: null,
    stay: { arrivalDate: "2026-07-13", departureDate: "2026-07-17", guests: 2, cancelled: false },
    access: null,
    messages,
    sent: [],
    ...more,
  });

  it("reads what the guest wrote since somebody last answered", () => {
    const t = thread([
      say("guest", at("10", "09:00"), "Is there parking?"),
      say("staff", at("10", "09:30"), "Yes, two streets away."),
      say("guest", at("10", "10:00"), "Great, thank you!"),
      say("guest", at("10", "10:01"), "And what time is check-in?"),
      say("guest", at("11", "10:00"), "Hello?"),
    ]);
    const then = factsAt(t, property, at("10", "10:05"))!;
    expect(then.messageId).toBe(`guest-${at("10", "10:01")}`);
    expect(then.facts.messages.map((m) => m.text)).toEqual([
      "Great, thank you!",
      "And what time is check-in?",
    ]);
    expect(then.facts).toMatchObject({
      guestFirstName: "Marta",
      answeredBefore: true,
      teamWroteAt: at("10", "09:30"),
      acknowledged: false,
    });
    expect(factsAt(t, property, at("10", "09:45"))).toBeNull();
  });

  it("goes by the times agreed for this stay", () => {
    const t = thread([say("guest", at("10", "09:00"), "What time is check-in?")], {
      times: { checkIn: "13:00", checkOut: null },
    });
    const then = factsAt(t, property, at("10", "09:05"))!;
    expect(then.facts.property).toMatchObject({ checkInTime: "13:00", checkOutTime: "11:00" });
    expect(run(then.facts).draft).toContain("Check-in from 13:00.");
  });

  it("does not take 'we have passed this on' for an answer", () => {
    const t = thread([
      say("guest", at("14", "09:00"), "The shower is leaking"),
      say("automation", at("14", "09:01"), "We have passed this on.", { holding: true }),
    ]);
    const { facts } = factsAt(t, property, at("14", "10:00"))!;
    expect(facts.messages).toHaveLength(1);
    expect(facts.answeredBefore).toBe(false);
    expect(facts.acknowledged).toBe(true);
    expect(factsAt(t, property, at("15", "10:00"))!.facts.acknowledged).toBe(false);
  });

  it("does not take what a rule sent at its hour for an answer (AUTO-3c)", () => {
    const t = thread([
      say("automation", at("01", "09:00"), "Thank you for booking!", { byRule: true }),
      say("guest", at("14", "09:00"), "Is there parking?"),
      say("automation", at("14", "09:21"), "Please check in online.", { byRule: true }),
      say("guest", at("14", "09:30"), "Hello?"),
    ]);
    const { facts } = factsAt(t, property, at("14", "09:31"))!;
    expect(facts.messages.map((m) => m.text)).toEqual(["Is there parking?", "Hello?"]);
    // but somebody has said hello already, and no person has written yet
    expect(facts).toMatchObject({ answeredBefore: true, teamWroteAt: null });
    // the look-back asks who really answered
    const said = { ...t, messages: [...t.messages, say("automation", at("14", "09:40"), "Yes.")] };
    const [first] = replay(said, property, at("13", "00:00"), SENDING, phrasesFor);
    expect(first).toMatchObject({ answer: { by: "autopilot", minutes: 40 }, waiting: false });
  });

  it("does not dig up what somebody closed without an answer", () => {
    const t = thread(
      [
        say("guest", at("02", "09:00"), "We are four adults from Madrid"),
        say("guest", at("14", "09:00"), "What's the wifi password?"),
      ],
      { closedAt: at("02", "10:00") },
    );
    const texts = (closedAt: string | null, now: string) =>
      factsAt({ ...t, closedAt }, property, now)?.facts.messages.map((m) => m.text) ?? null;
    expect(texts(at("02", "10:00"), at("14", "09:05"))).toEqual(["What's the wifi password?"]);
    // opened again by a person: it needs an answer after all
    expect(texts(null, at("14", "09:05"))).toHaveLength(2);
    // closed after the last message: nothing is waiting, and before that hour it still was
    expect(texts(at("14", "10:00"), at("14", "10:01"))).toBeNull();
    expect(texts(at("14", "10:00"), at("14", "09:30"))).toHaveLength(2);
    expect(replay(t, property, at("01", "00:00"), SENDING, phrasesFor)[0]).toMatchObject({
      answer: null,
      waiting: false,
    });
  });

  it("keeps the code back while it waits for the check-in", () => {
    const link = "https://x.test/check-in";
    const question = [say("guest", at("13", "17:00"), "What is the door code?")];
    const access = { code: "4821", validFrom: at("13", "14:00"), validTo: at("17", "10:00") };
    const held = (waits: { link: string | null } | null) =>
      factsAt(thread(question, { access, waits }), property, at("13", "18:00"))!.facts.access;
    expect(held(null)).toEqual({ open: true, code: "4821", checkIn: null });
    expect(held({ link })).toEqual({ open: false, code: "4821", checkIn: link });
  });

  it("opens the code when the guest page does", () => {
    const question = [say("guest", at("01", "09:00"), "What is the door code?")];
    const open = (nowIso: string, more: Partial<AutopilotThread> = {}) =>
      factsAt(thread(question, more), property, nowIso)!.facts.access.open;
    // no code: the stay's own days, one day ahead
    expect(open(at("11", "20:00"))).toBe(false);
    expect(open(at("12", "08:00"))).toBe(true);
    expect(open(at("17", "20:00"))).toBe(true);
    expect(open(at("18", "08:00"))).toBe(false);
    // a code: its own hours
    const access = { code: "4821", validFrom: at("13", "14:00"), validTo: at("17", "10:00") };
    expect(open(at("12", "13:59"), { access })).toBe(false);
    expect(open(at("12", "14:00"), { access })).toBe(true);
    expect(open(at("17", "10:01"), { access })).toBe(false);
  });

  it("plays a month back, one burst of messages at a time", () => {
    const t = thread([
      say("guest", at("01", "09:00"), "Is parking free?"),
      say("staff", at("10", "09:00"), "It is not."),
      say("guest", at("14", "09:00"), "Hi!"),
      say("guest", at("14", "09:02"), "What's the wifi password?"),
      say("staff", at("14", "10:32"), "It is on the fridge."),
      say("guest", at("15", "09:00"), "What's the wifi password?"),
      say("guest", at("15", "18:00"), "The shower is leaking"),
    ]);
    const played = replay(t, property, at("05", "00:00"), SENDING, phrasesFor);
    expect(played.map((r) => [r.messages.length, r.decision.send, r.answer, r.waiting])).toEqual([
      [2, true, { by: "team", minutes: 90 }, false],
      // the first answer did not help, so a person gets it, with the leak after it
      [1, false, null, true],
      [2, false, null, true],
    ]);
    expect(played[1]!.decision.reasons).toEqual([{ kind: "asked_again", topic: "wifi" }]);
    expect(askedIn(played[0]!.decision)).toEqual(["wifi"]);
  });
});
