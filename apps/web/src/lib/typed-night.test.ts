import { describe, expect, it } from "vitest";
import { typedNight } from "./typed-night";

describe("a night typed into the search box", () => {
  const typed = (text: string, now: string) => typedNight(text, new Date(now)).iso;

  it("is the next time that day comes", () => {
    expect(typed("alfama loft 24–26 dec", "2026-12-20T10:00:00Z")).toBe("2026-12-24");
    expect(typed("alfama loft jan 3", "2026-12-29T10:00:00Z")).toBe("2027-01-03");
    expect(typed("alfama loft", "2026-12-29T10:00:00Z")).toBeNull();
    expect(typedNight("alfama loft 24 dec", new Date("2026-12-20T10:00:00Z")).rest).toBe(
      "alfama loft",
    );
  });

  it("is still tonight in New York when it is tomorrow in London", () => {
    expect(typed("brooklyn 28 dec", "2026-12-29T01:30:00Z")).toBe("2026-12-28");
    expect(typed("brooklyn 31 dec", "2027-01-01T03:00:00Z")).toBe("2026-12-31");
  });
});
