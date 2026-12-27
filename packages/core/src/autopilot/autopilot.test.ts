import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CORPUS, UNSEEN } from "./corpus.fixtures.js";
import { decide } from "./decide.js";
import { before, during, guide, GUIDES, phrasesFor, SENDING } from "./guest.fixtures.js";
import { knows } from "./answer.js";
import { issueIn, readMessages } from "./read.js";
import {
  AUTOPILOT_LANGUAGES,
  AUTOPILOT_TOPICS,
  DEFAULT_AUTOPILOT,
  type AutopilotDecision,
  type AutopilotFacts,
  type AutopilotSettings,
  type HoldReason,
  type Reading,
} from "./types.js";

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

  it("never sends when any sentence is for a person", () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom(...lines), { minLength: 1, maxLength: 4 }),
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
    expect(issue("What time is check-in?")).toBeNull();
  });
});
