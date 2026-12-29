import { describe, expect, it } from "vitest";
import fc from "fast-check";
import type { AutoAnswer } from "./alone.js";
import { playAgain, type ReadThen, type SaidThen } from "./play-again.js";

/** Spec 09 §9.2c: a conversation of last month, as it would have gone. */
const DAY = "2026-10-12T";
const at = (time: string): number => Date.parse(`${DAY}${time}:00Z`);
const time = (ms: number | null | undefined): string | null =>
  ms == null ? null : new Date(ms).toISOString().slice(11, 16);
const set: Pick<AutoAnswer, "minutes" | "hours" | "keep"> = { minutes: 5, hours: null, keep: [] };

let n = 0;
const said = (by: SaidThen["by"], when: string, text = "…"): SaidThen => ({
  ...{ id: `m${++n}`, by, atMs: at(when), text, files: false },
});
const guest = (when: string, text = "parking") => said("guest", when, text);
const people = (when: string, text?: string) => said("people", when, text);

/** Reads the one word a message is about: what stands nowhere, thanks, or a question. */
const read = (all: readonly SaidThen[]): ReadThen => {
  const words = all.map((m) => m.text);
  return {
    needed: words.some((w) => w !== "thanks"),
    asks: words.includes("iron")
      ? [{ kind: "amenities", things: ["iron"] }]
      : [{ kind: "parking" }],
    reasons: words.includes("iron") ? [{ why: "not_written", things: ["iron"] }] : [],
  };
};
const play = (messages: SaidThen[], now = "23:00", how: Partial<typeof set> = {}) =>
  playAgain(messages, { ...set, ...how }, "Europe/Lisbon", at(now), read).map((t) => ({
    outcome: t.outcome,
    said: t.said.map((m) => time(m.atMs)),
    due: time(t.dueMs),
    ...(t.reasons.length > 0 ? { why: t.reasons.map((r) => r.why) } : {}),
    answered: time(t.answered?.atMs),
  }));

describe("a conversation played again", () => {
  it("says when the answer would have gone out, and when it did", () => {
    expect(play([guest("14:00"), people("16:20")])).toEqual([
      { outcome: "sent", said: ["14:00"], due: "14:05", answered: "16:20" },
    ]);
    expect(play([guest("14:00")])).toEqual([
      { outcome: "sent", said: ["14:00"], due: "14:05", answered: null },
    ]);
  });

  it("knows when people were quicker", () => {
    expect(play([guest("14:00"), people("14:03")])).toEqual([
      { outcome: "passed", said: ["14:00"], due: "14:05", answered: "14:03" },
    ]);
  });

  it("takes together what was written in one go", () => {
    expect(play([guest("14:00"), guest("14:04"), people("15:00")])).toEqual([
      { outcome: "sent", said: ["14:00", "14:04"], due: "14:09", answered: "15:00" },
    ]);
    // the second question came after the first had its answer, and the third with a thank-you
    expect(
      play([guest("14:00"), guest("14:30", "iron"), guest("14:40", "thanks"), people("15:00")]),
    ).toEqual([
      { outcome: "sent", said: ["14:00"], due: "14:05", answered: "15:00" },
      {
        ...{ outcome: "left", said: ["14:30", "14:40"], due: null, why: ["not_written"] },
        answered: "15:00",
      },
    ]);
  });

  it("does not ask twice for an answer that did not help", () => {
    expect(play([guest("14:00"), guest("18:00"), people("18:30")])).toMatchObject([
      { outcome: "sent", said: ["14:00"], answered: "18:30" },
      { outcome: "left", said: ["18:00"], why: ["again"] },
    ]);
    // one that really went out by itself counts like one that would have
    expect(
      play([guest("14:00"), said("itself", "14:01"), guest("18:00"), people("18:30")]),
    ).toMatchObject([
      { outcome: "passed", answered: "14:01" },
      { outcome: "left", why: ["again"] },
    ]);
  });

  it("answers no thank-you", () => {
    expect(play([guest("14:00", "thanks")])).toEqual([
      { outcome: "closed", said: ["14:00"], due: null, answered: null },
    ]);
  });

  it("keeps to the hours and the questions of the place", () => {
    const hours = { from: "22:00", to: "08:00" };
    expect(play([guest("14:00"), people("23:30")], "23:59", { hours })).toMatchObject([
      // the clock there is an hour ahead of ours
      { outcome: "sent", due: "21:00", answered: "23:30" },
    ]);
    expect(play([guest("14:00")], "23:00", { keep: ["parking"] })).toMatchObject([
      { outcome: "left", why: ["not_chosen"] },
    ]);
  });

  it("does not call an answer sent whose time has not come", () => {
    expect(play([guest("14:00")], "14:02")).toEqual([
      { outcome: "waiting", said: ["14:00"], due: "14:05", answered: null },
    ]);
  });

  it("tells what we had said before to whoever reads", () => {
    const heard: Array<string | null> = [];
    playAgain(
      [guest("14:00"), people("14:01", "Do you need a cot?"), guest("14:02", "thanks")],
      set,
      "Europe/Lisbon",
      at("15:00"),
      (all, ours) => {
        heard.push(ours);
        return read(all);
      },
    );
    expect(heard).toEqual([null, "Do you need a cot?"]);
  });

  it("puts every message of a guest in exactly one turn, and never answers too soon", () => {
    const message = fc.record({
      by: fc.constantFrom("guest", "people", "itself"),
      after: fc.integer({ min: 0, max: 900 }),
      text: fc.constantFrom("parking", "iron", "thanks"),
    });
    fc.assert(
      fc.property(
        fc.array(message, { maxLength: 25 }),
        fc.integer({ min: 1, max: 60 }),
        (written, minutes) => {
          let atMs = at("00:00");
          const all = written.map((m, i): SaidThen => {
            atMs += m.after * 60_000;
            return { id: String(i), by: m.by, atMs, text: m.text, files: false };
          });
          const now = atMs + 30 * 60_000;
          const turns = playAgain(all, { ...set, minutes }, "Asia/Kathmandu", now, read);
          const theirs = all.filter((m) => m.by === "guest");
          expect(turns.flatMap((t) => t.said).map((m) => m.id)).toEqual(theirs.map((m) => m.id));
          for (const t of turns) {
            const last = t.said.at(-1)!.atMs;
            if (t.outcome === "sent") {
              expect(t.dueMs).toBe(last + minutes * 60_000);
              expect(t.answered?.atMs ?? now).toBeGreaterThanOrEqual(t.dueMs!);
            }
            if (t.outcome === "passed") expect(t.answered!.atMs).toBeLessThan(t.dueMs!);
            if (t.outcome === "waiting") expect(t.dueMs).toBeGreaterThan(now);
            expect(t.outcome === "left").toBe(t.reasons.length > 0);
            if (t.answered) expect(t.answered.atMs).toBeGreaterThanOrEqual(last);
          }
        },
      ),
    );
  });
});
