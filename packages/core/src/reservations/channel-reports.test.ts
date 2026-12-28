import { describe, expect, it } from "vitest";
import { Temporal } from "temporal-polyfill";
import { openReports, type ReportedStay } from "./channel-reports.js";

const stay: ReportedStay = {
  otaName: "BookingCom",
  cancelled: false,
  arrivalDate: "2026-12-27",
  timezone: "Europe/Lisbon",
  bookedAt: "2026-11-02T10:00:00Z",
  roomNights: 3,
  hasGuestCard: true,
  reports: [],
};
const at = (iso: string) => Temporal.Instant.from(iso);
const open = (iso: string, change: Partial<ReportedStay> = {}) =>
  openReports({ ...stay, ...change }, at(iso));

describe("what Booking.com can be told about a booking (spec 08 §8.4)", () => {
  it("takes a no-show from midnight of the arrival, for 48 hours, by the property's clock", () => {
    expect(open("2026-12-26T23:59:00Z").noShow).toBe(false);
    expect(open("2026-12-27T00:00:00Z").noShow).toBe(true);
    expect(open("2026-12-28T23:59:00Z").noShow).toBe(true);
    expect(open("2026-12-29T00:00:00Z").noShow).toBe(false);
    // in Honolulu the day starts ten hours later
    expect(open("2026-12-27T05:00:00Z", { timezone: "Pacific/Honolulu" }).noShow).toBe(false);
  });

  it("hears about a card until the arrival day is over, and only when the guest gave one", () => {
    expect(open("2026-12-01T09:00:00Z").invalidCard).toBe(true);
    expect(open("2026-12-27T23:00:00Z").invalidCard).toBe(true);
    expect(open("2026-12-28T00:00:00Z").invalidCard).toBe(false);
    expect(open("2026-12-01T09:00:00Z", { hasGuestCard: false }).invalidCard).toBe(false);
  });

  it("is told each thing once, unless it refused", () => {
    const report = (state: "sending" | "accepted" | "refused") => ({
      reports: [{ kind: "no_show" as const, state, at: "2026-12-27T01:00:00Z" }],
    });
    expect(open("2026-12-27T09:00:00Z", report("sending")).noShow).toBe(false);
    expect(open("2026-12-27T09:00:00Z", report("accepted")).noShow).toBe(false);
    expect(open("2026-12-27T09:00:00Z", report("refused")).noShow).toBe(true);
  });

  it("gives the guest 24 hours to bring another card, less for a last-minute booking", () => {
    const card = (reportedAt: string, change: Partial<ReportedStay> = {}) =>
      open("2026-12-27T13:00:00Z", {
        reports: [{ kind: "invalid_card", state: "accepted", at: reportedAt }],
        ...change,
      }).cancelForCard;
    expect(card("2026-12-26T14:00:00Z")).toEqual({ from: "2026-12-27T14:00:00Z", open: false });
    expect(card("2026-12-26T12:00:00Z")).toEqual({ from: "2026-12-27T12:00:00Z", open: true });
    const late = { bookedAt: "2026-12-26T08:00:00Z" };
    // twelve hours, or 15:00 on the day when that is sooner
    expect(card("2026-12-26T09:00:00Z", late)?.from).toBe("2026-12-26T21:00:00Z");
    expect(card("2026-12-27T08:00:00Z", late)?.from).toBe("2026-12-27T15:00:00Z");
    // and two hours at least
    expect(card("2026-12-27T14:30:00Z", late)?.from).toBe("2026-12-27T16:30:00Z");
    expect(card("2026-12-26T09:00:00Z", { ...late, roomNights: 12 })?.from).toBe(
      "2026-12-26T11:00:00Z",
    );
  });

  it("says nothing to the other channels, or about a booking that is cancelled", () => {
    const nothing = { noShow: false, invalidCard: false, cancelForCard: null };
    expect(open("2026-12-27T09:00:00Z", { otaName: "AirBNB" })).toEqual(nothing);
    expect(open("2026-12-27T09:00:00Z", { otaName: "direct" })).toEqual(nothing);
    expect(open("2026-12-27T09:00:00Z", { cancelled: true })).toEqual(nothing);
  });
});
