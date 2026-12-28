import { AMENITIES, amenityKey } from "@pms/core";
import { expect, it } from "vitest";
import en from "../messages/en.json";

it("reads back every amenity from the English name it is stored under", () => {
  for (const key of AMENITIES) expect(amenityKey(en.amenities[key]), key).toBe(key);
});
