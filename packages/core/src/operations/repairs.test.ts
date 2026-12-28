import { describe, expect, it } from "vitest";
import { repairAfter, repairStateWith, whoIsThere, type GuestsThere } from "./repairs.js";

const stay = (arrivalDate: string, departureDate: string): GuestsThere => ({
  arrivalDate,
  departureDate,
  checkIn: "15:00",
  checkOut: "11:00",
});

describe("a repair", () => {
  it("is open until a person or a company has it", () => {
    const nobody = { assigneeId: null, vendor: null };
    expect(repairStateWith("open", nobody)).toBe("open");
    expect(repairStateWith("open", { ...nobody, assigneeId: "tiago" })).toBe("assigned");
    expect(repairStateWith("open", { ...nobody, vendor: "Lisbon Boilers" })).toBe("assigned");
    expect(repairStateWith("assigned", { ...nobody, vendor: "  " })).toBe("open");
  });

  it("stays begun, and stays fixed, whoever has it", () => {
    const nobody = { assigneeId: null, vendor: null };
    expect(repairStateWith("in_progress", nobody)).toBe("in_progress");
    expect(repairStateWith("closed", { ...nobody, assigneeId: "tiago" })).toBe("closed");
  });

  it("moves on when its person says so, once, and never back", () => {
    expect(repairAfter("assigned", "in_progress")).toBe("in_progress");
    expect(repairAfter("assigned", "closed")).toBe("closed");
    expect(repairAfter("in_progress", "closed")).toBe("closed");
    expect(repairAfter("in_progress", "in_progress")).toBeNull();
    expect(repairAfter("closed", "in_progress")).toBeNull();
    expect(repairAfter("closed", "closed")).toBeNull();
  });
});

describe("whoIsThere", () => {
  const stays = [stay("2026-12-31", "2027-01-03"), stay("2026-12-27", "2026-12-30")];

  it("says until when the guests stay, and when the next ones come", () => {
    expect(whoIsThere(stays, { date: "2026-12-28", time: "09:00" })).toEqual({
      guestsUntil: { date: "2026-12-30", time: "11:00" },
      nextGuests: { date: "2026-12-31", time: "15:00" },
    });
  });

  it("is empty from check-out to the next check-in, to the minute", () => {
    const next = { date: "2026-12-31", time: "15:00" };
    expect(whoIsThere(stays, { date: "2026-12-30", time: "10:59" }).guestsUntil).not.toBeNull();
    expect(whoIsThere(stays, { date: "2026-12-30", time: "11:00" })).toEqual({
      guestsUntil: null,
      nextGuests: next,
    });
    expect(whoIsThere(stays, { date: "2026-12-31", time: "14:59" })).toEqual({
      guestsUntil: null,
      nextGuests: next,
    });
    expect(whoIsThere(stays, { date: "2026-12-31", time: "15:00" })).toEqual({
      guestsUntil: { date: "2027-01-03", time: "11:00" },
      nextGuests: null,
    });
  });

  it("has nothing to say about a place nobody has booked", () => {
    expect(whoIsThere([], { date: "2026-12-28", time: "09:00" })).toEqual({
      guestsUntil: null,
      nextGuests: null,
    });
  });
});
