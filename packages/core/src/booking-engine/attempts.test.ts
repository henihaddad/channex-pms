import { describe, expect, it } from "vitest";
import {
  ANSWER_MINUTES,
  giveUpMinutes,
  NEVER_ARRIVED,
  timeToLook,
  UNREACHABLE,
} from "./attempts.js";
import { cardRefusal } from "./payment-port.js";

describe("when a try to pay is looked up again (spec 10 §10.4d)", () => {
  /** The minutes after a try in which the sweep asks for it, one run a minute. */
  const looks = (from: number, to: number, startedAt = 7): number[] =>
    Array.from({ length: to - from }, (_, i) => from + i).filter((age) =>
      timeToLook(age, (startedAt + age) % 60),
    );

  it("leaves the first answer its time, then asks every minute", () => {
    expect(looks(0, 15)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
    expect(looks(0, 3)[0]).toBe(ANSWER_MINUTES);
  });

  it("asks less and less often, and never stops before it is given up", () => {
    expect(looks(15, 180)).toHaveLength(16);
    expect(looks(180, 24 * 60)).toHaveLength(21);
    // whichever minute it began in, an hour never goes by without a look
    for (let startedAt = 0; startedAt < 60; startedAt++)
      expect(looks(600, 660, startedAt)).toHaveLength(1);
  });

  it("waits longer for a page of the processor's own than for a check by the bank", () => {
    expect(giveUpMinutes(false)).toBe(2 * 24 * 60);
    expect(giveUpMinutes(true)).toBe(7 * 24 * 60);
  });

  it("says itself what a guest should do when nothing arrived: try again", () => {
    for (const reason of [NEVER_ARRIVED, UNREACHABLE]) expect(cardRefusal(reason)).toBe("later");
  });
});
