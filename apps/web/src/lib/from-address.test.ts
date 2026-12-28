import { describe, expect, it } from "vitest";
import { isDay, isId } from "./from-address";

describe("parts of an address", () => {
  it("knows an id from half of one", () => {
    expect(isId("01a2b73a-be5d-74e2-a5b0-fe2a0ee32b89")).toBe(true);
    for (const no of ["01a2b73a-be5d-74e2-a5b0-fe2a0ee32b8", "abc", "", undefined, null, 7])
      expect(isId(no)).toBe(false);
  });

  it("knows a day that is on the calendar", () => {
    expect(isDay("2028-02-29")).toBe(true);
    for (const no of ["2027-02-29", "2027-13-01", "27-01-01", "2027-1-1", "abc", undefined])
      expect(isDay(no)).toBe(false);
  });
});
