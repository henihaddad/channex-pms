import { describe, expect, it } from "vitest";
import { addressWith, searchOf } from "./search-params";

describe("what a guest looks for, read from the address", () => {
  it("takes dates and guests as they are", () => {
    expect(
      searchOf({ arrival: "2027-03-01", departure: "2027-03-05", adults: "4", children: "2" }),
    ).toEqual({ arrival: "2027-03-01", departure: "2027-03-05", adults: 4, children: 2 });
  });

  it("counts whatever is cut off or mistyped as not given", () => {
    const nobody = { arrival: null, departure: null, adults: 2, children: 0 };
    expect(searchOf({})).toEqual(nobody);
    expect(
      searchOf({ arrival: "2027-02-30", departure: "2027-03-0", adults: "x", children: "-1" }),
    ).toEqual(nobody);
    expect(searchOf({ arrival: "", departure: "2027-03-05", adults: "0" })).toEqual(nobody);
  });

  it("keeps the arrival when the departure is not behind it, so that only that is asked again", () => {
    for (const departure of ["2027-03-01", "2027-02-20", "9999-01-01"])
      expect(searchOf({ arrival: "2027-03-01", departure })).toMatchObject({
        arrival: "2027-03-01",
        departure: null,
      });
  });

  it("changes one part of an address and keeps the rest", () => {
    const sp = { arrival: "2027-03-01", attributes: ["pool", "lift"], promo: undefined };
    expect(addressWith(sp, { departure: "2027-03-05" })).toBe(
      "?arrival=2027-03-01&attributes=pool&attributes=lift&departure=2027-03-05",
    );
    expect(addressWith(sp, { arrival: null })).toBe("?attributes=pool&attributes=lift");
  });
});
