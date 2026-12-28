import { describe, expect, it } from "vitest";
import { parseUnitChoice } from "./checklist";

describe("parseUnitChoice", () => {
  it("splits the picker's value and pads what is missing", () => {
    expect(parseUnitChoice("p1:rt1:u1", 3)).toEqual(["p1", "rt1", "u1"]);
    expect(parseUnitChoice("p1:u1", 2)).toEqual(["p1", "u1"]);
    expect(parseUnitChoice("", 3)).toEqual(["", "", ""]);
  });
});
