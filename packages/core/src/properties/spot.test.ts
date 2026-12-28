import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { parseSpot, spotText } from "./spot.js";

const alfama = { lat: "38.7126", lng: "-9.1293" };

describe("a point on the map", () => {
  it.each([
    "38.7126, -9.1293",
    "38.7126,-9.1293",
    "(38.71260, -9.12930)",
    "38.7126 -9.1293",
    "38.7126°, -9.1293°",
    "https://www.google.com/maps/@38.7126,-9.1293,17z",
    "https://www.google.com/maps/place/Alfama/@38.70,-9.10,15z/data=!3m1!4b1!4m6!3m5!1s0x0!8m2!3d38.7126!4d-9.1293",
    "https://maps.google.com/?q=38.7126,-9.1293",
    "https://www.google.com/maps/search/?api=1&query=38.7126%2C-9.1293",
    "https://www.openstreetmap.org/?mlat=38.7126&mlon=-9.1293#map=17/38.70/-9.10",
    "https://www.openstreetmap.org/#map=17/38.7126/-9.1293",
  ])("is read from %s", (text) => {
    expect(parseSpot(text)).toEqual(alfama);
  });

  it("is none when nothing is typed, and refused when it is nowhere", () => {
    expect(parseSpot("  ")).toBeNull();
    for (const text of [
      "Rua dos Remédios 41",
      "38.7126",
      "91, 10",
      "10, 181",
      "https://maps.app.goo.gl/abc",
    ])
      expect(parseSpot(text)).toBeUndefined();
  });

  it("reads back what it shows", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -900_000, max: 900_000 }),
        fc.integer({ min: -1_800_000, max: 1_800_000 }),
        (a, b) => {
          const spot = { lat: String(a / 10_000), lng: String(b / 10_000) };
          expect(parseSpot(spotText(spot))).toEqual(spot);
        },
      ),
    );
  });
});
