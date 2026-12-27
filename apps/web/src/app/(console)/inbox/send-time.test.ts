import { describe, expect, it } from "vitest";
import { isNight, sendAt, sendPresets } from "./send-time";

const ZONE = "Europe/Lisbon";
const at = (iso: string) => new Date(iso);

describe("when a reply leaves (spec 09 §9.3)", () => {
  it("offers the times that still make sense at this hour in the property's zone", () => {
    // a Tuesday afternoon in Lisbon
    expect(sendPresets(at("2026-12-29T14:00:00Z"), ZONE)).toEqual([
      { preset: "evening", date: "2026-12-29", time: "18:00" },
      { preset: "tomorrow", date: "2026-12-30", time: "09:00" },
      { preset: "next_week", date: "2027-01-04", time: "09:00" },
    ]);
    // two in the morning: today's morning, not tomorrow's, comes first
    expect(sendPresets(at("2026-12-29T02:00:00Z"), ZONE).map((p) => [p.preset, p.date])).toEqual([
      ["morning", "2026-12-29"],
      ["tomorrow", "2026-12-30"],
      ["next_week", "2027-01-04"],
    ]);
    // on a Sunday, tomorrow and next Monday are the same day
    expect(sendPresets(at("2026-12-27T20:00:00Z"), ZONE).map((p) => p.preset)).toEqual([
      "tomorrow",
    ]);
  });

  it("reads presets and typed times on the property's clock", () => {
    const now = at("2026-07-14T12:00:00Z");
    expect(sendAt({ preset: "tomorrow" }, now, ZONE)).toBe("2026-07-15T08:00:00.000Z");
    expect(sendAt({ until: "2026-07-14T19:30" }, now, "Asia/Tokyo")).toBeNull(); // already past there
    expect(sendAt({ until: "2026-07-14T19:30" }, now, ZONE)).toBe("2026-07-14T18:30:00.000Z");
    expect(sendAt({}, now, ZONE)).toBeNull();
    expect(sendAt({ until: "soon" }, now, ZONE)).toBeNull();
  });

  it("knows the hours people sleep", () => {
    expect(["21:59", "22:00", "03:00", "07:59", "08:00"].map(isNight)).toEqual([
      false,
      true,
      true,
      true,
      false,
    ]);
  });
});
