import { describe, expect, it } from "vitest";
import { acknowledgement, type WritingGuest } from "./acknowledge.js";
import type { AutomationRule, AutomationTrigger } from "./types.js";

const rule = (
  id: string,
  trigger: AutomationTrigger,
  more: Partial<AutomationRule> = {},
): AutomationRule => ({
  id,
  name: id,
  version: 1,
  trigger,
  texts: { en: "Hi" },
  mainLocale: "en",
  enabled: true,
  ...more,
});
const night = rule("night", "message_outside_hours", {
  quietHours: { from: "22:00", to: "08:00" },
});
const thanks = rule("thanks", "inquiry_received");

/** Lisbon in January keeps the time of the ISO strings. */
const guest = (wrote: string, more: Partial<WritingGuest> = {}): WritingGuest => ({
  threadId: "t",
  propertyId: "p",
  provider: "airbnb",
  timezone: "Europe/Lisbon",
  kind: "booking",
  lastInboundAt: wrote,
  lastOutboundAt: null,
  autoAnswerMinutes: null,
  ...more,
});
const said = (rules: AutomationRule[], g: WritingGuest, now: string): string | null =>
  acknowledgement(rules, g, Date.parse(now))?.key ?? null;

describe("what somebody who writes is told at once (spec 09 §9.5)", () => {
  it("at night: that everybody is asleep, once a night, while they are", () => {
    const g = guest("2026-01-10T23:30:00Z");
    expect(said([night], g, "2026-01-10T23:31:00Z")).toBe(
      "night:t:message_outside_hours:2026-01-10",
    );
    // three in the morning belongs to the same night, the next evening does not
    expect(said([night], guest("2026-01-11T03:00:00Z"), "2026-01-11T03:01:00Z")).toBe(
      "night:t:message_outside_hours:2026-01-10",
    );
    expect(said([night], guest("2026-01-11T22:00:00Z"), "2026-01-11T22:01:00Z")).toBe(
      "night:t:message_outside_hours:2026-01-11",
    );
    expect(said([night], guest("2026-01-10T21:59:00Z"), "2026-01-10T22:01:00Z")).toBeNull();
    // written at seven, looked at after eight: a person reads it now
    expect(said([night], guest("2026-01-11T07:50:00Z"), "2026-01-11T08:01:00Z")).toBeNull();
    expect(said([night], g, "2026-01-11T03:00:00Z")).toBeNull();
    // a lunch break is a day's own
    const noon = { ...night, quietHours: { from: "12:00", to: "14:00" } };
    expect(said([noon], guest("2026-01-10T12:10:00Z"), "2026-01-10T12:11:00Z")).toBe(
      "night:t:message_outside_hours:2026-01-10",
    );
    expect(said([rule("no-hours", "message_outside_hours")], g, "2026-01-10T23:31:00Z")).toBeNull();
  });

  it("not while the host is talking to them", () => {
    const g = guest("2026-01-10T22:20:00Z", { lastOutboundAt: "2026-01-10T22:10:00Z" });
    expect(said([night], g, "2026-01-10T22:21:00Z")).toBeNull();
    expect(said([night], g, "2026-01-10T22:40:00Z")).not.toBeNull();
  });

  it("only when no answer is about to come by itself", () => {
    const g = guest("2026-01-10T23:30:00Z", { autoAnswerMinutes: 5 });
    expect(said([night], g, "2026-01-10T23:35:00Z")).toBeNull();
    expect(said([night], g, "2026-01-10T23:36:00Z")).not.toBeNull();
  });

  it("thanks for asking, once and only by day, to somebody who has not booked", () => {
    const asks = (at: string, more: Partial<WritingGuest> = {}) =>
      guest(at, { kind: "inquiry", ...more });
    expect(said([night, thanks], asks("2026-01-10T10:00:00Z"), "2026-01-10T10:01:00Z")).toBe(
      "thanks:t:inquiry_received",
    );
    expect(said([thanks], guest("2026-01-10T10:00:00Z"), "2026-01-10T10:01:00Z")).toBeNull();
    // at night the other note says it all, in the morning too
    expect(said([thanks, night], asks("2026-01-10T23:00:00Z"), "2026-01-10T23:01:00Z")).toBe(
      "night:t:message_outside_hours:2026-01-10",
    );
    expect(said([thanks, night], asks("2026-01-11T07:55:00Z"), "2026-01-11T08:01:00Z")).toBeNull();
    // answered once, they are in a conversation
    expect(
      said(
        [thanks],
        asks("2026-01-10T12:00:00Z", { lastOutboundAt: "2026-01-10T11:00:00Z" }),
        "2026-01-10T12:01:00Z",
      ),
    ).toBeNull();
  });

  it("only for the places and channels it was written for, and from when it was switched on", () => {
    const g = guest("2026-01-10T23:30:00Z");
    const only = (more: Partial<AutomationRule>) =>
      said([{ ...night, ...more }], g, "2026-01-10T23:31:00Z") !== null;
    expect(only({ conditions: { providers: ["airbnb"], propertyIds: ["p"] } })).toBe(true);
    expect(only({ conditions: { providers: ["vrbo"] } })).toBe(false);
    expect(only({ conditions: { propertyIds: ["other"] } })).toBe(false);
    expect(only({ since: "2026-01-10T23:29:00Z" })).toBe(true);
    expect(only({ since: "2026-01-10T23:31:00Z" })).toBe(false);
  });
});
