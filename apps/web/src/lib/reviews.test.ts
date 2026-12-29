import { describe, expect, it } from "vitest";
import { repliesOf } from "./reviews";

const all = (...states: string[]) => states.map((responseState) => ({ responseState }));

describe("the reply rate", () => {
  it("counts an answer wherever it was given, and one that is on its way", () => {
    expect(repliesOf(all("responded", "queued", "pending"))).toEqual({ of: 3, answered: 2 });
  });
  it("does not count one the channel refused, or that nobody gave in time", () => {
    expect(repliesOf(all("failed", "expired"))).toEqual({ of: 2, answered: 0 });
  });
  it("leaves out what cannot be answered", () => {
    expect(repliesOf(all("not_supported", "responded"))).toEqual({ of: 1, answered: 1 });
    expect(repliesOf([])).toEqual({ of: 0, answered: 0 });
  });
});
