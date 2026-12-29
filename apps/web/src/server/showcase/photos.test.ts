import { describe, expect, it } from "vitest";
import { PICTURES } from "./clean-photos";
import { LISTINGS } from "./data";
import { showcasePhoto } from "./photos";

describe("the drawings of the sample", () => {
  it("has every photo a listing shows", () => {
    for (const name of LISTINGS.flatMap((l) => l.photos))
      expect(showcasePhoto(`${name}.svg`), name).toMatch(/^<svg [^\n]*<\/svg>$/);
  });
  it("has nothing else", () => {
    for (const name of ["", "nowhere.svg", "constructor", "__proto__.svg"])
      expect(showcasePhoto(name)).toBeNull();
  });
  it("sends what a phone would: a JPEG that is whole", () => {
    for (const { jpeg } of PICTURES) {
      const bytes = Buffer.from(jpeg, "base64");
      expect(bytes.subarray(0, 2).toString("hex")).toBe("ffd8");
      expect(bytes.subarray(-2).toString("hex")).toBe("ffd9");
    }
  });
});
