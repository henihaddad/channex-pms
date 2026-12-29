import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { byText } from "../shared/order.js";
import { isWithin, localTime } from "../shared/zone-time.js";
import {
  dueMoment,
  isNeeded,
  messageStep,
  readReason,
  ruleApplies,
  runKey,
  writeReason,
  type JourneyTalk,
  type Step,
} from "./journey.js";
import { daysOf, momentOf, MOMENTS, plannedFor, reachOf, type JourneyStay } from "./moments.js";
import { READY_MADE } from "./ready-made.js";
import { fieldsOf, interpolate, isTemplateField, textWarnings } from "./templates.js";
import {
  AUTOMATION_TRIGGERS,
  type AutomationRule,
  type AutomationTrigger,
  type TemplateContext,
} from "./types.js";

const ms = (iso: string) => Date.parse(iso);
const HOUR = 3_600_000;
/** What goes out late never does between these. */
const NIGHTS = { from: "21:00", to: "08:00" };

const rule = (trigger: AutomationTrigger, more: Partial<AutomationRule> = {}): AutomationRule => ({
  id: `rule-${trigger}`,
  name: trigger,
  version: 1,
  trigger,
  texts: { en: "Hi" },
  mainLocale: "en",
  enabled: true,
  ...more,
});

/** Four nights in Lisbon (UTC+1 in October), booked a month before. */
const stay = (more: Partial<JourneyStay> = {}): JourneyStay => ({
  bookingId: "b",
  propertyId: "p",
  provider: "airbnb",
  status: "new",
  noShow: false,
  arrivalDate: "2026-10-10",
  departureDate: "2026-10-14",
  timezone: "Europe/Lisbon",
  checkInTime: "15:00",
  checkOutTime: "11:00",
  bookedAt: "2026-09-10T12:00:00Z",
  changedAt: "2026-09-10T12:00:00Z",
  checkedInAt: null,
  wayIn: "no_way_in",
  readyAt: null,
  imported: false,
  ...more,
});

const calm: JourneyTalk = {
  questionOpen: false,
  friendlyToday: 0,
  friendlyInStay: 0,
  hadProblem: false,
};

const step = (
  r: AutomationRule,
  s: JourneyStay,
  now: string,
  more: { talk?: Partial<JourneyTalk>; missing?: string[]; stopped?: boolean } = {},
): Step =>
  messageStep({
    rule: r,
    stay: s,
    nowMs: ms(now),
    talk: { ...calm, ...more.talk },
    stopped: more.stopped ?? false,
    missing: more.missing ?? [],
  });

const at = (r: AutomationRule, s: JourneyStay): string => {
  const m = momentOf(r, s);
  return typeof m === "string" ? m : new Date(m.atMs).toISOString();
};

describe("the moments of a stay (spec 09 §9.5)", () => {
  it("are on the clock of the place, counted from the arrival or the departure", () => {
    const s = stay();
    expect(at(rule("booking_confirmed"), s)).toBe("2026-09-10T12:00:00.000Z");
    expect(at(rule("before_arrival"), s)).toBe("2026-10-07T09:00:00.000Z");
    expect(at(rule("before_arrival", { offsetDays: 1, atLocalTime: "17:00" }), s)).toBe(
      "2026-10-09T16:00:00.000Z",
    );
    expect(at(rule("after_arrival"), s)).toBe("2026-10-11T09:00:00.000Z");
    expect(at(rule("mid_stay"), s)).toBe("2026-10-12T09:00:00.000Z");
    expect(at(rule("checkout_day"), s)).toBe("2026-10-13T17:00:00.000Z");
    expect(at(rule("checkout_day", { offsetDays: 0, atLocalTime: "08:00" }), s)).toBe(
      "2026-10-14T07:00:00.000Z",
    );
    expect(at(rule("after_departure"), s)).toBe("2026-10-15T10:00:00.000Z");
    // an old rule counted the days before an arrival backwards
    expect(daysOf(rule("before_arrival", { offsetDays: -2 }))).toBe(2);
    // the clocks go back on 25 October: ten in the morning stays ten in the morning
    const autumn = stay({ arrivalDate: "2026-10-26", departureDate: "2026-10-28" });
    expect(at(rule("before_arrival", { offsetDays: 1 }), autumn)).toBe("2026-10-25T10:00:00.000Z");
  });

  it("come later for a guest who books later, and in the same order", () => {
    // booked at 22:00 the evening before: both of these had their moment days ago
    const late = stay({ bookedAt: "2026-10-09T21:00:00Z" });
    const weekBefore = rule("before_arrival", { offsetDays: 7 });
    const dayBefore = rule("before_arrival", { offsetDays: 1 });
    expect(at(weekBefore, late)).toBe("2026-10-09T21:02:00.000Z");
    expect(at(dayBefore, late)).toBe("2026-10-09T21:02:00.000Z");
    const [first, second] = [momentOf(weekBefore, late), momentOf(dayBefore, late)];
    if (typeof first === "string" || typeof second === "string") throw new Error("no moment");
    expect(first.plannedMs).toBeLessThan(second.plannedMs);
    // unless the host leaves those guests out, for "want to arrive earlier?"
    expect(at(rule("before_arrival", { conditions: { skipLate: true } }), late)).toBe(
      "booked_late",
    );
    expect(at(rule("before_arrival", { conditions: { skipLate: true } }), stay())).not.toBe(
      "booked_late",
    );
  });

  it("of the way in follow the code: a day before it opens, and again when there is a new one", () => {
    const wayIn = { id: "c1", validFrom: "2026-10-10T13:00:00Z", since: "2026-09-10T12:01:00Z" };
    const r = rule("access_window");
    for (const why of ["no_way_in", "no_room", "code_not_set"] as const) {
      expect(at(r, stay({ wayIn: why }))).toBe(why);
      expect(step(r, stay({ wayIn: why }), "2026-10-10T13:00:00Z")).toEqual({ do: "expect", why });
    }
    expect(at(r, stay({ wayIn }))).toBe("2026-10-09T13:00:00.000Z");
    expect(at({ ...r, offsetDays: 0, atLocalTime: "09:00" }, stay({ wayIn }))).toBe(
      "2026-10-10T08:00:00.000Z",
    );
    // changed while the guest is there: at once, and the key is another one
    const changed = { ...wayIn, id: "c2", since: "2026-10-12T21:30:00Z" };
    expect(at(r, stay({ wayIn: changed }))).toBe("2026-10-12T21:30:00.000Z");
    expect(runKey(r, stay({ wayIn }))).not.toBe(runKey(r, stay({ wayIn: changed })));
    expect(step(r, stay({ wayIn: changed }), "2026-10-12T21:31:00Z")).toEqual({ do: "send" });
    // the same code on other days: they were told the old ones
    const later = stay({ wayIn, arrivalDate: "2026-10-12", departureDate: "2026-10-16" });
    expect(runKey(r, stay({ wayIn }))).not.toBe(runKey(r, later));
  });

  it("know when a stay is too short, or something has not happened", () => {
    const oneNight = stay({ departureDate: "2026-10-11" });
    expect(at(rule("after_arrival"), oneNight)).toBe("too_short");
    expect(at(rule("mid_stay"), stay({ departureDate: "2026-10-12" }))).toBe("too_short");
    expect(at(rule("checkout_day", { offsetDays: 3 }), oneNight)).toBe("too_short");
    // they arrive that afternoon: "tomorrow you leave" waits until the evening
    expect(at(rule("checkout_day", { atLocalTime: "16:00" }), oneNight)).toBe(
      "2026-10-10T19:00:00.000Z",
    );
    expect(at(rule("checked_in"), stay())).toBe("not_checked_in");
    expect(at(rule("checked_in"), stay({ checkedInAt: "2026-10-10T18:00:00Z" }))).toBe(
      "2026-10-10T18:00:00.000Z",
    );
    expect(at(rule("booking_confirmed"), stay({ imported: true }))).toBe("imported");
    expect(at(rule("after_departure"), stay({ noShow: true }))).toBe("no_show");
  });

  it("of a place that is ready early end at the check-in hour", () => {
    const r = rule("place_ready");
    expect(at(r, stay())).toBe("not_ready");
    // cleaned the day before: nobody needs to know at midnight
    expect(at(r, stay({ readyAt: "2026-10-09T16:00:00Z" }))).toBe("2026-10-10T07:00:00.000Z");
    expect(at(r, stay({ readyAt: "2026-10-10T11:20:00Z" }))).toBe("2026-10-10T11:20:00.000Z");
    expect(at(r, stay({ readyAt: "2026-10-10T14:30:00Z" }))).toBe("not_early");
  });

  it("have their place in the journey before anything has happened, and when they never come", () => {
    const placed = (trigger: AutomationTrigger, s = stay()) =>
      new Date(plannedFor(rule(trigger), s)).toISOString();
    expect(placed("access_window")).toBe("2026-10-09T14:00:00.000Z");
    expect(placed("place_ready")).toBe("2026-10-10T07:00:00.000Z");
    expect(placed("checked_in")).toBe("2026-10-10T14:00:00.000Z");
    expect(placed("mid_stay", stay({ departureDate: "2026-10-12" }))).toBe(
      "2026-10-11T09:00:00.000Z",
    );
    for (const trigger of AUTOMATION_TRIGGERS) {
      const m = momentOf(rule(trigger), stay());
      if (typeof m !== "string") expect(m.plannedMs).toBe(plannedFor(rule(trigger), stay()));
    }
  });

  it("belong to the dates: a stay that moves gets the message for its new ones", () => {
    const moved = stay({ arrivalDate: "2026-10-12", departureDate: "2026-10-16" });
    for (const trigger of ["before_arrival", "checkout_day"] as const)
      expect(runKey(rule(trigger), stay())).not.toBe(runKey(rule(trigger), moved));
    for (const trigger of ["booking_confirmed", "after_departure"] as const)
      expect(runKey(rule(trigger), stay())).toBe(runKey(rule(trigger), moved));
  });
});

describe("what happens to a message now", () => {
  const arrival = rule("before_arrival", { quietHours: { from: "22:00", to: "08:00" } });
  const hello = rule("after_arrival");

  it("waits for its moment, leaves, and is of no use after it", () => {
    expect(step(arrival, stay(), "2026-10-07T08:59:00Z")).toEqual({
      do: "wait",
      atMs: ms("2026-10-07T09:00:00Z"),
    });
    expect(step(arrival, stay(), "2026-10-07T09:00:00Z")).toEqual({ do: "send" });
    expect(step(arrival, stay(), "2026-10-11T09:00:00Z")).toEqual({ do: "never", why: "too_late" });
    expect(dueMoment(arrival, stay(), ms("2026-10-07T08:59:00Z"))).toBeNull();
    expect(dueMoment(arrival, stay(), ms("2026-10-07T09:00:00Z"))).not.toBeNull();
    expect(step(rule("access_window"), stay(), "2026-10-09T13:00:00Z")).toEqual({
      do: "expect",
      why: "no_way_in",
    });
  });

  it("leaves alone what lies before it was switched on", () => {
    const on = { ...arrival, since: "2026-10-08T12:00:00Z" };
    expect(step(on, stay(), "2026-10-08T12:01:00Z")).toEqual({ do: "never", why: "before_on" });
    expect(dueMoment(on, stay(), ms("2026-10-08T12:01:00Z"))).toBeNull();
    expect(step({ ...on, since: null }, stay(), "2026-10-08T12:01:00Z")).toEqual({ do: "send" });
  });

  it("wakes nobody at night, except a guest who needs it to get in", () => {
    // booked at two in the morning, for next week: the arrival message can wait until eight
    const byNight = stay({ bookedAt: "2026-10-08T01:00:00Z" });
    expect(step(arrival, byNight, "2026-10-08T01:05:00Z")).toEqual({
      do: "wait",
      atMs: ms("2026-10-08T07:00:00Z"),
    });
    // booked at midnight for tonight: they are at the door
    const tonight = stay({ bookedAt: "2026-10-10T22:30:00Z" });
    expect(step(arrival, tonight, "2026-10-10T22:33:00Z")).toEqual({ do: "send" });
    // held back for hours, a friendly one does not go out at 23:00 either
    expect(step(hello, stay(), "2026-10-11T22:00:00Z")).toEqual({
      do: "wait",
      atMs: ms("2026-10-12T07:00:00Z"),
    });
  });

  it("property: whenever it is looked at, a friendly one leaves outside its quiet hours", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 24 * 60 }),
        fc.integer({ min: 0, max: 23 }),
        fc.integer({ min: 0, max: 23 }),
        (minutes, qf, qt) => {
          const quietHours = {
            from: `${String(qf).padStart(2, "0")}:00`,
            to: `${String(qt).padStart(2, "0")}:00`,
          };
          const nowMs = ms("2026-10-11T09:00:00Z") + minutes * 60_000;
          const s = messageStep({
            rule: { ...hello, quietHours },
            stay: stay(),
            nowMs,
            talk: calm,
            stopped: false,
            missing: [],
          });
          if (s.do !== "send" && s.do !== "wait") throw new Error(s.do);
          const leaves = s.do === "send" ? nowMs : s.atMs;
          if (s.do === "wait") expect(leaves).toBeGreaterThan(nowMs);
          const asleep = (h: number, hours: typeof quietHours) =>
            isWithin(ms("2026-10-11T00:00:00Z") + h * HOUR, hours, "Europe/Lisbon");
          if (qf !== qt) expect(isWithin(leaves, quietHours, "Europe/Lisbon")).toBe(false);
          const anyHour = [...Array(24).keys()].some(
            (h) => !asleep(h, NIGHTS) && (qf === qt || !asleep(h, quietHours)),
          );
          if (anyHour && s.do === "wait")
            expect(isWithin(leaves, NIGHTS, "Europe/Lisbon")).toBe(false);
        },
      ),
      { numRuns: 60 },
    );
  });

  it("never drops what a guest needs, and holds back what is only friendly", () => {
    const busy = { questionOpen: true, friendlyToday: 1, friendlyInStay: 4, hadProblem: true };
    const wayIn = { id: "c", validFrom: "2026-10-10T13:00:00Z", since: "2026-09-10T12:01:00Z" };
    const door = rule("access_window");
    expect(step(door, stay({ wayIn }), "2026-10-09T13:00:00Z", { talk: busy })).toEqual({
      do: "send",
    });
    const now = "2026-10-11T09:00:00Z";
    expect(step(hello, stay(), now)).toEqual({ do: "send" });
    expect(step(hello, stay(), now, { talk: { questionOpen: true } })).toMatchObject({
      do: "hold",
      why: "question",
    });
    expect(step(hello, stay(), now, { talk: { friendlyToday: 1 } })).toMatchObject({
      do: "hold",
      why: "one_a_day",
    });
    expect(step(hello, stay(), now, { talk: { friendlyInStay: 4 } })).toEqual({
      do: "never",
      why: "enough",
    });
    // "did you sleep well?" to somebody who reported a broken heating is worse than nothing
    expect(step(hello, stay(), now, { talk: { hadProblem: true } })).toEqual({
      do: "never",
      why: "had_problem",
    });
  });

  it("waits for a value somebody still has to fill in, and says which", () => {
    const now = "2026-10-07T09:00:00Z";
    expect(step(arrival, stay(), now, { missing: ["guide.parking"] })).toEqual({
      do: "hold",
      why: "missing",
      fields: ["guide.parking"],
    });
    // a reminder of a balance that is paid is no fault
    expect(step(arrival, stay(), now, { missing: ["booking.balance"] })).toEqual({
      do: "never",
      why: "nothing_to_pay",
    });
    expect(step(arrival, stay(), now, { stopped: true })).toMatchObject({ why: "stopped" });
    expect(readReason(writeReason("missing", ["guide.parking", "access.code"], true))).toEqual({
      why: "missing",
      late: true,
      fields: ["guide.parking", "access.code"],
    });
    expect(readReason(writeReason("question"))).toEqual({
      why: "question",
      late: false,
      fields: [],
    });
    expect(readReason(null)).toBeNull();
  });

  it("offers another night only while there is one", () => {
    const r = rule("before_arrival", { conditions: { freeBefore: true } });
    const ask = (before: boolean): Step =>
      messageStep({
        rule: r,
        stay: stay(),
        nowMs: ms("2026-10-07T09:00:00Z"),
        talk: calm,
        stopped: false,
        missing: [],
        free: { before, after: false },
      });
    expect(ask(true)).toEqual({ do: "send" });
    expect(ask(false)).toEqual({ do: "never", why: "not_free" });
  });

  it("goes to the stays it was meant for", () => {
    const s = stay();
    const only = (conditions: AutomationRule["conditions"], more: Partial<JourneyStay> = {}) =>
      ruleApplies(rule("before_arrival", { conditions: conditions! }), { ...s, ...more });
    expect(only({ providers: ["booking_com"] })).toBe(false);
    expect(only({ providers: ["airbnb"], propertyIds: ["p"] })).toBe(true);
    expect(only({ propertyIds: ["other"] })).toBe(false);
    expect(only({ minNights: 5 })).toBe(false);
    expect(only({ maxNights: 4, minNights: 4 })).toBe(true);
    expect(only({}, { status: "cancelled" })).toBe(false);
    expect(ruleApplies(rule("booking_cancelled"), s)).toBe(false);
    expect(ruleApplies(rule("booking_cancelled"), { ...s, status: "cancelled" })).toBe(true);
    // a channel that hands over bookings and no conversations: its guests are written to by mail
    expect(
      step(rule("before_arrival"), stay({ provider: "agoda" }), "2026-10-07T10:00:00Z"),
    ).toEqual({ do: "send" });
  });

  it("offers a choice of days and hours that its moment understands", () => {
    for (const trigger of AUTOMATION_TRIGGERS) {
      const { days } = MOMENTS[trigger];
      if (!days) continue;
      expect(days.usual).toBeGreaterThanOrEqual(days.min);
      expect(days.usual).toBeLessThanOrEqual(days.max);
    }
  });
});

describe("the stays whoever sends them has to look at", () => {
  it("property: hold every one that has a message due", () => {
    const DAY = 24 * HOUR;
    const base = ms("2026-10-24T00:00:00Z");
    const day = (at: number) => new Date(at).toISOString().slice(0, 10);
    fc.assert(
      fc.property(
        fc.constantFrom(...AUTOMATION_TRIGGERS),
        fc.integer({ min: 0, max: 90 }),
        fc.constantFrom("00:00", "10:00", "23:30"),
        fc.constantFrom("Pacific/Auckland", "America/Los_Angeles", "Europe/Lisbon"),
        fc.integer({ min: -100, max: 100 }),
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 0, max: 200 * 24 }),
        fc.boolean(),
        (trigger, offsetDays, atLocalTime, timezone, from, nights, hoursAgo, changed) => {
          const now = base + 13 * HOUR;
          const arrival = base + from * DAY;
          const booked = Math.min(now - hoursAgo * HOUR, arrival + 20 * HOUR);
          const wayIn = {
            id: "c",
            validFrom: new Date(arrival + 14 * HOUR).toISOString(),
            since: new Date(booked).toISOString(),
          };
          const s = stay({
            timezone,
            status: trigger === "booking_cancelled" ? "cancelled" : "new",
            arrivalDate: day(arrival),
            departureDate: day(arrival + nights * DAY),
            bookedAt: new Date(booked).toISOString(),
            changedAt: new Date(changed ? now - HOUR : booked).toISOString(),
            checkedInAt: new Date(arrival + 15 * HOUR).toISOString(),
            readyAt: new Date(arrival + 11 * HOUR).toISOString(),
            wayIn,
          });
          const max = MOMENTS[trigger].days?.max ?? 0;
          for (const more of [{}, { offsetDays: Math.min(offsetDays, max), atLocalTime }]) {
            const r = rule(trigger, more);
            if (!dueMoment(r, s, now)) continue;
            const { ahead, behind } = reachOf([r]);
            const near = arrival <= base + (ahead + 1) * DAY;
            const justNow = now - Math.max(booked, ms(s.changedAt)) < 49 * HOUR;
            expect(arrival + nights * DAY >= base - (behind + 1) * DAY && (near || justNow)).toBe(
              true,
            );
          }
        },
      ),
    );
  });
});

/**
 * The promise of the whole thing: whenever somebody books and whatever they write in between, each
 * message they need reaches them once, inside its time, and nothing friendly wakes them.
 */
describe("any stay, looked at every hour", () => {
  it("gets what it needs exactly once", () => {
    const rules = [
      rule("booking_confirmed"),
      rule("before_arrival", { offsetDays: 3, quietHours: { from: "22:00", to: "08:00" } }),
      rule("before_arrival", { id: "day-before", offsetDays: 1, atLocalTime: "16:00" }),
      rule("access_window"),
      rule("after_arrival"),
      rule("checkout_day"),
      rule("after_departure"),
    ];
    const zones = ["Europe/Lisbon", "Asia/Tokyo", "America/New_York"] as const;
    const arrivalMs = ms("2026-10-24T00:00:00Z");
    fc.assert(
      fc.property(
        fc.constantFrom(...zones),
        fc.integer({ min: 1, max: 6 }),
        fc.integer({ min: 2, max: 8 * 24 }),
        fc.boolean(),
        (timezone, nights, hoursBefore, chatty) => {
          const bookedMs = arrivalMs + 15 * HOUR - hoursBefore * HOUR;
          const day = (n: number) => new Date(arrivalMs + n * 24 * HOUR).toISOString().slice(0, 10);
          const s = stay({
            timezone,
            arrivalDate: day(0),
            departureDate: day(nights),
            bookedAt: new Date(bookedMs).toISOString(),
            wayIn: {
              id: "c",
              validFrom: new Date(arrivalMs + 14 * HOUR).toISOString(),
              since: new Date(bookedMs).toISOString(),
            },
          });
          const sent = new Map<string, number>();
          let friendly: string[] = [];
          for (let now = bookedMs; now < arrivalMs + (nights + 5) * 24 * HOUR; now += HOUR) {
            const today = localTime(now, timezone);
            for (const r of rules) {
              const key = runKey(r, s);
              if (sent.has(key) || !dueMoment(r, s, now)) continue;
              const { do: what } = messageStep({
                rule: r,
                stay: s,
                nowMs: now,
                talk: {
                  ...calm,
                  questionOpen: chatty,
                  friendlyToday: friendly.filter((d) => d === today.date).length,
                  friendlyInStay: friendly.length,
                },
                stopped: false,
                missing: [],
              });
              if (what !== "send") continue;
              sent.set(key, now);
              if (isNeeded(r)) continue;
              friendly = [...friendly, today.date];
              expect(today.time >= "08:00" && today.time < "21:59").toBe(true);
            }
          }
          for (const r of rules) {
            const m = momentOf(r, s);
            const when = sent.get(runKey(r, s));
            if (!isNeeded(r)) {
              if (chatty) expect(when).toBeUndefined();
              continue;
            }
            if (typeof m === "string") throw new Error(`${r.id}: ${m}`);
            expect(when, r.id).toBeGreaterThanOrEqual(m.atMs);
            expect(when, r.id).toBeLessThanOrEqual(m.untilMs);
          }
        },
      ),
      { numRuns: 25 },
    );
  });
});

describe("the ready-made messages (AUTO-12)", () => {
  const ctx: TemplateContext = {
    timezone: "Europe/Lisbon",
    guest: { first_name: "Ana" },
    booking: {
      arrival: "2026-10-10",
      departure: "2026-10-14",
      nights: 4,
      total: { minor: 48_000, currency: "EUR" },
      reference: "HM1",
    },
    property: {
      name: "Alfama Loft",
      address: { address: "Rua da Saudade 12", city: "Lisboa" },
      check_in_time: "15:00",
      check_out_time: "11:00",
    },
    access: { codes: [{ code: "4821", opens: "door", room: null }] },
    host: { name: "Maya" },
  };

  it("see a guest through from the booking to the goodbye, one kind for every moment", () => {
    expect(READY_MADE.filter((m) => m.usual).map((m) => m.key)).toEqual([
      "thanks",
      "directions",
      "code",
      "all_right",
      "leaving",
      "goodbye",
    ]);
    expect(new Set(READY_MADE.map((m) => m.trigger))).toEqual(new Set(AUTOMATION_TRIGGERS));
    expect(new Set(READY_MADE.map((m) => m.key)).size).toBe(READY_MADE.length);
  });

  it("need nothing but the booking, and say nothing a channel holds against the host", () => {
    for (const m of READY_MADE)
      for (const [locale, body] of Object.entries(m.texts)) {
        const where = `${m.key} ${locale}`;
        const { text, missing } = interpolate(body, ctx, locale);
        expect(missing, where).toEqual([]);
        expect(text, where).not.toMatch(/[{}]|\n\n\n/);
        // the parts nobody filled in are gone, and no "Parking:" is left standing alone
        const open = (t: string) => t.split("\n").filter((l) => l.endsWith(":")).length;
        expect(open(text), where).toBe(open(body));
        expect(text, where).toContain("Ana");
        expect(text.endsWith("Maya"), where).toBe(true);
        expect(textWarnings(body), where).toEqual([]);
        for (const f of fieldsOf(body)) expect(isTemplateField(f.name), f.name).toBe(true);
      }
  });

  it("tell somebody who passes two doors which code is whose, and nobody a code who is let in", () => {
    const way = READY_MADE.find((m) => m.key === "code")!.texts;
    const codes = [
      { code: "4821", opens: "door", room: null },
      { code: "3095", opens: "door", room: "Room 3" },
    ] as const;
    const both = interpolate(way.en, { ...ctx, access: { codes } }, "en");
    expect(both.text).toContain("Your code: 4821 (front door) and 3095 (Room 3)\n");
    expect(interpolate(way.fr, { ...ctx, access: { codes } }, "fr").text).toContain(
      "4821 (entrée) et 3095 (Room 3)",
    );
    const met = {
      ...ctx,
      access: {},
      unneeded: ["access.code"],
      unit: { access_instructions: "Ring Rui on the ground floor." },
    };
    for (const [locale, body] of Object.entries(way)) {
      const { text, missing } = interpolate(body, met, locale);
      expect(missing, locale).toEqual([]);
      expect(text.split("\n").length, locale).toBeLessThan(body.split("\n").length);
      expect(text, locale).toContain("15:00");
      expect(text, locale).toContain("Ring Rui");
    }
    // without anybody to let them in, a missing code is missing
    expect(interpolate(way.en, { ...ctx, access: {} }, "en").missing).toEqual(["access.code"]);
  });

  it("say the same in every language", () => {
    for (const m of READY_MADE) {
      const asked = (body: string) => fieldsOf(body).map((f) => f.name + (f.optional ? "?" : ""));
      const en = asked(m.texts.en).sort(byText);
      for (const [locale, body] of Object.entries(m.texts))
        expect(asked(body).sort(byText), `${m.key} ${locale}`).toEqual(en);
    }
  });
});
