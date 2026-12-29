import { describe, expect, it } from "vitest";
import {
  keptForPeople,
  pickGuide,
  TOPIC_KEYS,
  triage,
  type Reason,
  type StayFacts,
  type Triage,
} from "@pms/core";
import { GUIDES, LETTERS } from "./letters.fixtures.js";
import {
  answeredIn,
  writeAnswers,
  type HouseFacts,
  type Writer,
  type WrittenAnswer,
} from "./written-answers.js";

/** Marta arrives today and leaves on Friday; nobody is in the room before or after her. */
const stay: StayFacts = {
  arrivalDate: "2026-07-13",
  departureDate: "2026-07-17",
  checkIn: "15:00",
  checkOut: "11:00",
  house: { checkIn: "15:00", checkOut: "11:00" },
  expected: null,
  before: { state: "free" },
  after: { state: "free" },
  extraNight: { free: true, priceMinor: 9000 },
  guests: 2,
  sleeps: 4,
  phase: "today",
  channel: null,
};
const CODE = "4821";
const facts = (language: string, more: Partial<HouseFacts> = {}): HouseFacts => ({
  stay,
  guide: pickGuide(GUIDES, language),
  guideOpen: true,
  wayIn: { state: "open", codes: [{ code: CODE, opens: "door", room: null }], note: null },
  foreignNote: false,
  address: "Rua Garrett 12, 1200-203 Lisboa",
  house: {},
  amenities: [
    "Hair dryer",
    "Iron",
    "Air conditioning",
    "Wifi",
    "Kitchen",
    "Washing machine",
    "Crib",
    "Elevator",
    "Pool",
    "TV",
    "Dedicated workspace",
    "Essentials",
  ],
  names: ["Casa Atlântico", "Lisboa"],
  ...more,
});

interface Got extends WrittenAnswer {
  read: Triage;
}
function write(
  said: string | readonly string[],
  o: { from?: string | null; asked?: boolean; facts?: Partial<HouseFacts> } = {},
): Got {
  const messages = typeof said === "string" ? [said] : said;
  const { from = "en", asked = false } = o;
  const read = triage(messages, { before: from, asked });
  const who: Writer = {
    name: "Marta Silva",
    ...answeredIn(read.language, from),
    currency: "EUR",
    asked,
  };
  return { read, ...writeAnswers(messages, read, who, facts(who.language, o.facts)) };
}

/** The answer without the greeting and the goodbye, or why it waits, on one line. */
function gets(a: Got): string {
  if (!a.read.answerNeeded) return "closed";
  if (a.alone)
    return `sent   ${a.draft
      .split("\n\n")
      .filter((p) => p !== a.greeting && p !== a.closing)
      .join("\n\n")
      .replace(/\n\n/g, " ¶ ")
      .replace(/\n/g, " / ")}`;
  const words = a.unsure.flatMap((d) => d.words);
  return `left   ${a.reasons.map((r) => told(r, words)).join(" · ")}`;
}
function told(r: Reason, words: readonly string[]): string {
  const about = [...(r.things ?? r.asks ?? []), ...(r.wants ?? [])];
  const what = r.why === "unsure" ? words : about;
  return what.length > 0 ? `${r.why} (${what.join(", ")})` : r.why;
}

/** Every letter with what it gets, worked out once for all the tests below. */
const ANSWERED = Object.entries(LETTERS).map(
  ([from, letters]) => [from, letters.map((l) => [l, write(l, { from })] as const)] as const,
);
const EACH = ANSWERED.flatMap(([, letters]) => letters);
/** Nearly a thousand letters twice over take a few seconds on a machine with other things to do. */
const TIME = 60_000;

describe("the answers guests get (spec 09 §9.2b)", () => {
  it("are the ones that were read one by one", async () => {
    const lines = ANSWERED.flatMap(([from, letters]) => [
      `== ${from}`,
      ...letters.flatMap(([l, a]) => [l, `    ${gets(a)}`]),
    ]);
    await expect(`${lines.join("\n")}\n`).toMatchFileSnapshot("./letters.reviewed.txt");
  });

  it(
    "never hold a code or a password before its time, or for somebody without a stay",
    () => {
      const early: Partial<HouseFacts> = { guideOpen: false, wayIn: { state: "early" } };
      const nobody: Partial<HouseFacts> = { guideOpen: false, wayIn: null, stay: null };
      for (const [from, letters] of Object.entries(LETTERS))
        for (const l of letters)
          for (const f of [early, nobody]) {
            const { alone, draft } = write(l, { from, facts: f });
            if (alone) expect(draft, l).not.toMatch(new RegExp(`${CODE}|bemvindos`));
          }
    },
    TIME,
  );

  it("say why, whenever a person has to answer", () => {
    for (const [l, a] of EACH)
      if (a.read.answerNeeded) expect(a.alone || a.reasons.length > 0, l).toBe(true);
  });

  it("are about something a host can keep for themselves", () => {
    for (const [l, a] of EACH) {
      const kinds = a.cards.map((c) => c.ask.kind);
      if (a.alone) expect(keptForPeople(kinds, TOPIC_KEYS), l).toEqual(kinds);
    }
  });

  it("are one answer to everything written since the last one", () => {
    const burst = write(["Hi Ana!", "Is there parking?", "And what's the wifi password? Thanks!"]);
    expect(burst.alone).toBe(true);
    expect(burst.draft).toContain("bemvindos");
    expect(burst.cards.map((c) => c.ask.kind)).toEqual(["parking", "wifi"]);
    // one doubt in any of them, and a person reads them all
    const doubt = write(["Is there parking?", "It is for a caravan."]);
    expect(doubt.alone).toBe(false);
    expect(doubt.unsure).toEqual([{ quote: "It is for a caravan.", words: ["caravan"] }]);
  });

  it("are not a thank-you taken for one, when we had asked something", () => {
    expect(gets(write("Yes, thank you!"))).toBe("closed");
    const agreed = write("Yes, thank you!", { asked: true });
    expect(agreed.read.answerNeeded).toBe(true);
    expect(agreed.reasons.map((r) => r.why)).toEqual(["unsure"]);
  });

  it("are in the language of the guest, also when the message is only a word", () => {
    expect(write("Wifi?", { from: "de" }).greeting).toBe("Hallo Marta,");
    expect(write("Wifi?", { from: "fr" }).closing).toBe(
      "Dites-moi si vous avez besoin d'autre chose.",
    );
    // Polish has no sentences here: the answer is written in English, and nobody sends it alone
    const pl = write("Dzień dobry, czy jest parking?", { from: "pl" });
    expect(pl.greeting).toBe("Hi Marta,");
    expect(pl.reasons.map((r) => r.why)).toContain("language");
  });
});
