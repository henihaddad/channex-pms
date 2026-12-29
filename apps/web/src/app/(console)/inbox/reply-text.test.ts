import { describe, expect, it } from "vitest";
import type { ThreadAnswers } from "@pms/jobs";
import { doubts, type Made } from "./assistant-note";
import {
  composed,
  inserted,
  meant,
  promises,
  recommended,
  swapParagraph,
  wasWritten,
  willWrite,
} from "./reply-text";

const answers = {
  greeting: "Hi Ana,",
  closing: "Let me know.",
  stay: { checkIn: "15:00", checkOut: "11:00" },
  cards: [
    {
      ask: { kind: "early_checkin", quote: "" },
      fact: "room_free_before",
      options: [
        { key: "yes", recommended: true, text: "Yes, from 12:00.", agree: { checkIn: "12:00" } },
        { key: "no", recommended: false, text: "Sorry, not that day." },
      ],
    },
    {
      ask: { kind: "pets", quote: "" },
      fact: "house_unknown",
      options: [
        {
          key: "yes",
          recommended: false,
          text: "Pets welcome.",
          remember: { ask: "pets", answer: "yes" },
        },
        {
          key: "no",
          recommended: false,
          text: "No pets.",
          remember: { ask: "pets", answer: "no" },
        },
      ],
    },
  ],
} as unknown as ThreadAnswers;

describe("the reply box and the answers above it (spec 09 §9.2a)", () => {
  it("starts from the recommended answers and follows the choices", () => {
    expect(recommended(answers)).toEqual(["yes", null]);
    expect(composed(answers, ["yes", null])).toBe("Hi Ana,\n\nYes, from 12:00.\n\nLet me know.");
    expect(composed(answers, ["no", "no"])).toBe(
      "Hi Ana,\n\nSorry, not that day.\n\nNo pets.\n\nLet me know.",
    );
    expect(composed(answers, [null, null])).toBe("");
  });

  it("changes one paragraph and leaves the person's own words alone", () => {
    const mine = "Hi Ana,\n\nYes, from 12:00. My sister will meet you.\n\nLet me know.";
    expect(swapParagraph(mine, "Yes, from 12:00.", "Sorry, not that day.", "Let me know.")).toBe(
      "Hi Ana,\n\nSorry, not that day. My sister will meet you.\n\nLet me know.",
    );
    expect(swapParagraph(mine, "", "No pets.", "Let me know.")).toBe(
      "Hi Ana,\n\nYes, from 12:00. My sister will meet you.\n\nNo pets.\n\nLet me know.",
    );
    // the paragraph was rewritten by hand: it stays, the new one is added
    expect(swapParagraph("Come at noon!", "Yes, from 12:00.", "No pets.", "Let me know.")).toBe(
      "Come at noon!\n\nNo pets.",
    );
    expect(
      swapParagraph(
        "Hi Ana,\n\nYes, from 12:00.\n\nLet me know.",
        "Yes, from 12:00.",
        "",
        "Let me know.",
      ),
    ).toBe("Hi Ana,\n\nLet me know.");
    expect(swapParagraph("", "", "No pets.", "")).toBe("No pets.");
    // "$&" in a manager's text is text, not a replacement pattern
    expect(swapParagraph("a X b", "X", "$& 5$", "")).toBe("a $& 5$ b");
  });

  it("puts a passage where the cursor stands, or before the closing line", () => {
    const wifi = "Network: Casa\nPassword: 2026";
    /** The text with "|" where the cursor stands, "|…|" what is marked; none: nobody clicked. */
    const put = (marked: string, passage: string): string => {
      const parts = marked.split("|");
      const from = parts[0]!.length;
      const to = parts.length > 2 ? from + parts[1]!.length : from;
      const r = inserted(
        parts.join(""),
        passage,
        "Let me know.",
        parts.length > 1 ? { from, to } : null,
      );
      return `${r.text.slice(0, r.end)}|${r.text.slice(r.end)}`;
    };
    // a ready-made reply nobody has clicked into: never in front of the greeting
    expect(put("Hi Ana,\n\nYes, from 12:00.\n\nLet me know.", wifi)).toBe(
      `Hi Ana,\n\nYes, from 12:00.\n\n${wifi}|\n\nLet me know.`,
    );
    expect(put("", wifi)).toBe(`${wifi}|`);
    // it says so already: the cursor goes there
    expect(put(`Hi Ana,\n\n${wifi}\n\nLet me know.`, wifi)).toBe(
      `Hi Ana,\n\n${wifi}|\n\nLet me know.`,
    );
    expect(put("|", "No pets.")).toBe("No pets.|");
    expect(put("The code is |", "4711")).toBe("The code is 4711|");
    expect(put("The code is |.", "4711")).toBe("The code is 4711|.");
    expect(put("The code is|", "4711")).toBe("The code is 4711|");
    expect(put("The code is |1234|, see you!", "4711")).toBe("The code is 4711|, see you!");
    expect(put("Come at noon.| My sister waits.", "No pets.")).toBe(
      "Come at noon. No pets.| My sister waits.",
    );
    expect(put("Come at noon.|", "No pets.")).toBe("Come at noon.\n\nNo pets.|");
    expect(put("It is|", wifi)).toBe(`It is\n\n${wifi}|`);
    expect(put("|Hi Ana,", "No pets.")).toBe("No pets.|\n\nHi Ana,");
    expect(put("Hi Ana,\n|\nBye", "No pets.")).toBe("Hi Ana,\nNo pets.|\nBye");
  });

  it("writes down only what is new", () => {
    expect(promises(answers, ["yes", "no"], {})).toEqual({
      checkIn: "12:00",
      house: [{ ask: "pets", answer: "no" }],
    });
    expect(promises(answers, ["no", "no"], { pets: "no" })).toEqual({ house: [] });
  });

  it("says beforehand and afterwards what else a reply writes down", () => {
    const say = (key: string, values: Record<string, string> = {}) =>
      `${key}(${Object.values(values).join(", ")})`;
    const both = promises(answers, ["yes", "no"], {});
    expect(willWrite(both, "Loft", say)).toBe(
      "willAgreeIn(12:00) willRemember(asks.pets(), no, Loft)",
    );
    expect(wasWritten(both, say)).toBe("agreedIn(12:00) remembered()");
    // an hour that is agreed says already when they come
    expect(willWrite({ ...both, expect: "12:00", house: [] }, "Loft", say)).toBe(
      "willAgreeIn(12:00)",
    );
    expect(willWrite({ expect: "00:30", house: [] }, "Loft", say)).toBe("willExpect(00:30, yes)");
    expect(wasWritten({ expect: "18:30", house: [] }, say)).toBe("expects(18:30, no)");
    expect(willWrite({ house: [] }, "Loft", say)).toBe("");
  });

  it("says what a reply in the guest's language means, and nothing when the reader reads it", () => {
    expect(meant(answers, ["yes", "no"])).toBeNull();
    const french = {
      ...answers,
      cards: [
        {
          ...answers.cards[0]!,
          options: [
            { key: "yes", recommended: true, text: "Oui, dès 12:00.", meaning: "Yes, from 12:00." },
          ],
        },
        // quoted from the guide as it stands: there is no second version of it
        {
          ...answers.cards[1]!,
          options: [{ key: "yes", recommended: true, text: "Chiens : oui" }],
        },
      ],
    } as unknown as ThreadAnswers;
    expect(meant(french, ["yes", "yes"])).toBe("Yes, from 12:00.\nChiens : oui");
    expect(meant(french, [null, "yes"])).toBeNull();
  });
});

describe("what to look at in words a model wrote (spec 09 §9.3a)", () => {
  const made: Made = {
    how: "shorter",
    by: "model",
    was: "Space 4, 18 euros a night.",
    wasTouched: true,
    open: [],
    check: ["18", "20"],
    original: null,
    to: null,
  };
  it("lists a number that came from nowhere, and one that went missing", () => {
    expect(doubts(made, "Space 4, 20 euros a night.")).toEqual({ stray: ["20"], lost: ["18"] });
  });
  it("stops listing it once somebody has put it right", () => {
    expect(doubts(made, "Space 4, 18 euros a night.")).toEqual({ stray: [], lost: [] });
  });
  it("sees a price that lost a digit", () => {
    expect(doubts({ ...made, was: "It is 180 euros.", check: ["18", "180"] }, "18 euros.")).toEqual(
      { stray: ["18"], lost: ["180"] },
    );
  });
});
