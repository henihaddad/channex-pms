import { describe, expect, it } from "vitest";
import type { AutoAnswer } from "./alone.js";
import { askedFor, verdictOn, type ConversationSoFar, type GuestTurn } from "./turn.js";

/** Spec 09 §9.2b: whether an answer goes out by itself and when, or what leaves it to a person. */
const at = (iso: string): number => Date.parse(iso);
const NOW = at("2026-10-12T14:00:30Z");
const set: Pick<AutoAnswer, "minutes" | "hours" | "keep"> = { minutes: 5, hours: null, keep: [] };
const quiet: ConversationSoFar = { byHand: false, given: [] };
const parking: GuestTurn = {
  needed: true,
  wroteMs: at("2026-10-12T14:00:00Z"),
  asks: [{ kind: "parking" }],
  reasons: [],
};
const verdict = (
  turn: Partial<GuestTurn> = {},
  how: Partial<typeof set> = {},
  c: Partial<ConversationSoFar> = {},
) =>
  verdictOn({ ...parking, ...turn }, { ...set, ...how }, { ...quiet, ...c }, "Europe/Lisbon", NOW);

describe("one time a guest waited", () => {
  it("is answered after the minutes the host chose, when nothing speaks against it", () => {
    expect(verdict()).toEqual({ state: "waiting", dueMs: at("2026-10-12T14:05:00Z") });
    expect(verdict({ needed: false })).toEqual({ state: "closed" });
  });

  it("is left to a person, with every reason and the heaviest first", () => {
    expect(
      verdict(
        { asks: [{ kind: "parking" }, { kind: "pets" }], reasons: [{ why: "unsure" }] },
        { keep: ["rules"], hours: { from: "09:00", to: "14:00" } },
        { given: [{ atMs: at("2026-10-12T09:00:00Z"), asks: [{ kind: "parking" }] }] },
      ),
    ).toEqual({
      state: "left",
      reasons: [
        { why: "unsure" },
        { why: "not_chosen", asks: ["pets"] },
        { why: "again", asks: ["parking"] },
        { why: "hours" },
      ],
    });
  });

  it("asks nothing else where people answer", () => {
    expect(verdict({ reasons: [{ why: "problem" }] }, {}, { byHand: true })).toEqual({
      state: "left",
      reasons: [{ why: "by_hand" }],
    });
    // "thanks" is nobody's work there either
    expect(verdict({ needed: false }, {}, { byHand: true })).toEqual({ state: "closed" });
  });

  it("ends the talking after six answers in a day, and not because of yesterday's", () => {
    const given = (hour: string) =>
      Array.from({ length: 6 }, () => ({ atMs: at(hour), asks: [{ kind: "wifi" as const }] }));
    expect(verdict({}, {}, { given: given("2026-10-12T08:00:00Z") })).toEqual({
      state: "left",
      reasons: [{ why: "enough" }],
    });
    expect(verdict({}, {}, { given: given("2026-10-11T08:00:00Z") }).state).toBe("waiting");
  });

  it("is written down without the guest's words", () => {
    expect(
      askedFor([
        { kind: "amenities", quote: "Is there an iron?", things: ["iron"], exists: true },
        { kind: "arrival_time", quote: "We come at 6", time: "18:00" },
      ]),
    ).toEqual([
      { kind: "amenities", things: ["iron"], exists: true },
      { kind: "arrival_time", time: "18:00" },
    ]);
  });
});
