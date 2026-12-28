import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LocalDate } from "../shared/local-date.js";
import {
  anotherCardCame,
  channelTalk,
  nextTryAt,
  noShowCertainUntil,
  otherCardBy,
  overtaken,
  readRefusal,
  remindersOf,
  reportWindow,
  whyNotTell,
  type EarlierReport,
  type ReportKind,
  type SoldStay,
} from "./channel-reports.js";

const HOUR = 3_600_000;
const at = (iso: string): number => Date.parse(iso);
const KINDS: readonly ReportKind[] = ["no_show", "invalid_card", "cancel_invalid_card"];

const stay = (over: Partial<SoldStay> = {}): SoldStay => ({
  otaName: "Booking.com",
  status: "new",
  arrivalDate: "2026-11-14",
  departureDate: "2026-11-17",
  timezone: "Europe/Lisbon",
  nobodyCame: false,
  cardGivenAt: at("2026-10-01T10:00:00Z"),
  ...over,
});
const report = (kind: ReportKind, over: Partial<EarlierReport> = {}): EarlierReport => ({
  kind,
  state: "told",
  toldAt: at("2026-11-10T09:00:00Z"),
  otherCardBy: null,
  ...over,
});

// midnight is skipped in Cairo and Santiago on the day their clocks change; Lord Howe moves by 30 minutes
const zone = fc.constantFrom(
  ...["Europe/Lisbon", "Africa/Cairo", "America/Santiago", "Australia/Lord_Howe"],
  ...["America/New_York", "Asia/Tokyo", "Pacific/Kiritimati", "Pacific/Pago_Pago", "UTC"],
);
const CHANGES = ["2026-03-29", "2026-10-25", "2026-04-24", "2026-10-30", "2026-04-05"];
const arrival = fc.oneof(
  fc.constantFrom(...CHANGES, "2026-09-06", "2026-10-04"),
  fc.integer({ min: 0, max: 800 }).map((n) => LocalDate.of(2026, 1, 1).plusDays(n).toString()),
);
const dates = fc
  .record({ arrivalDate: arrival, nights: fc.integer({ min: 1, max: 40 }), timezone: zone })
  .map(({ arrivalDate, nights, timezone }) => ({
    ...{ arrivalDate, timezone },
    departureDate: LocalDate.parse(arrivalDate).plusDays(nights).toString(),
  }));
const dayAt = (ms: number, timezone: string): string =>
  LocalDate.at(new Date(ms).toISOString(), timezone).toString();

describe("when Booking.com can be told", () => {
  it("a no-show: from midnight of the day of arrival until 48 hours after the day of departure", () => {
    expect(reportWindow("no_show", stay())).toEqual({
      opens: at("2026-11-14T00:00:00Z"),
      closes: at("2026-11-19T00:00:00Z"),
    });
    expect(noShowCertainUntil(stay())).toBe(at("2026-11-16T00:00:00Z"));
    // on the property's clock, not on ours
    expect(reportWindow("no_show", stay({ timezone: "Asia/Tokyo" })).opens).toBe(
      at("2026-11-13T15:00:00Z"),
    );
  });

  it("the day of arrival begins where the property is, also on the day its clocks change", () => {
    fc.assert(
      fc.property(dates, (s) => {
        const { opens, closes } = reportWindow("no_show", s);
        expect(dayAt(opens!, s.timezone)).toBe(s.arrivalDate);
        expect(dayAt(opens! - 1, s.timezone) < s.arrivalDate).toBe(true);
        expect(dayAt(closes - 48 * HOUR, s.timezone)).toBe(s.departureDate);
        expect(noShowCertainUntil(s)).toBeLessThan(closes);
        // a card is reported until the moment from which a no-show is
        expect(reportWindow("invalid_card", s)).toEqual({ opens: null, closes: opens });
        expect(reportWindow("cancel_invalid_card", s).closes).toBeGreaterThan(opens!);
      }),
    );
  });
});

describe("how long the guest has to give another card", () => {
  const until = (toldAt: string, bookedAt: string, roomNights = 3) =>
    new Date(
      otherCardBy({
        ...{ toldAt: at(toldAt), bookedAt: at(bookedAt), roomNights },
        ...{ arrivalDate: "2026-11-14", timezone: "Europe/Lisbon" },
      }),
    ).toISOString();

  it("a day, when they booked early", () => {
    expect(until("2026-11-10T09:00:00Z", "2026-10-01T10:00:00Z")).toBe("2026-11-11T09:00:00.000Z");
    expect(until("2026-11-10T09:00:00Z", "2026-10-01T10:00:00Z", 12)).toBe(
      "2026-11-11T09:00:00.000Z",
    );
  });

  it("booked in the last two days: twelve hours, or three in the afternoon if that is sooner", () => {
    expect(until("2026-11-13T09:00:00Z", "2026-11-13T08:00:00Z")).toBe("2026-11-13T21:00:00.000Z");
    expect(until("2026-11-13T23:00:00Z", "2026-11-13T08:00:00Z")).toBe("2026-11-14T11:00:00.000Z");
    expect(until("2026-11-14T06:00:00Z", "2026-11-13T08:00:00Z")).toBe("2026-11-14T15:00:00.000Z");
    // never less than two hours
    expect(until("2026-11-14T14:30:00Z", "2026-11-14T14:00:00Z")).toBe("2026-11-14T16:30:00.000Z");
  });

  it("booked in the last two days, ten room nights or more: two hours", () => {
    expect(until("2026-11-13T09:00:00Z", "2026-11-13T08:00:00Z", 10)).toBe(
      "2026-11-13T11:00:00.000Z",
    );
  });

  it("is never less than two hours and never more than a day, and asking later never ends sooner", () => {
    let short = 0;
    fc.assert(
      fc.property(
        dates,
        fc.integer({ min: 0, max: 96 * 60 }),
        fc.integer({ min: 0, max: 72 * 60 }),
        fc.integer({ min: 0, max: 600 }),
        fc.integer({ min: 1, max: 20 }),
        (s, before, waited, more, roomNights) => {
          const bookedAt = reportWindow("no_show", s).opens! + 15 * HOUR - before * 60_000;
          const toldAt = bookedAt + waited * 60_000;
          const by = otherCardBy({ ...s, toldAt, bookedAt, roomNights });
          expect(by).toBeGreaterThanOrEqual(toldAt + 2 * HOUR);
          expect(by).toBeLessThanOrEqual(toldAt + 24 * HOUR);
          const later = { ...s, toldAt: toldAt + more * 60_000, bookedAt, roomNights };
          expect(otherCardBy(later)).toBeGreaterThanOrEqual(by);
          if (by < toldAt + 24 * HOUR) short++;
        },
      ),
      { numRuns: 300 },
    );
    expect(short).toBeGreaterThan(60);
  });
});

describe("what stands against telling it", () => {
  const during = at("2026-11-15T09:00:00Z");
  const before = at("2026-11-11T09:00:00Z");
  const gone = stay({ nobodyCame: true });

  it("a no-show can be told while its time runs, once", () => {
    expect(whyNotTell("no_show", gone, [], during)).toBeNull();
    expect(whyNotTell("no_show", stay(), [], during)).toBe("expected");
    expect(whyNotTell("no_show", gone, [], before)).toBe("early");
    expect(whyNotTell("no_show", gone, [], at("2026-11-19T00:00:00Z"))).toBe("late");
    expect(whyNotTell("no_show", gone, [report("no_show")], during)).toBe("told");
    const waiting = report("no_show", { state: "waiting", toldAt: null });
    expect(whyNotTell("no_show", gone, [waiting], during)).toBe("asked");
    for (const state of ["refused", "late", "dropped"] as const)
      expect(whyNotTell("no_show", gone, [report("no_show", { state })], during)).toBeNull();
  });

  it("only Booking.com listens, and to nothing about a cancelled booking", () => {
    for (const otaName of ["Airbnb", "Expedia", "Vrbo", "Direct", null])
      expect(whyNotTell("no_show", { ...gone, otaName }, [], during)).toBe("deaf");
    expect(whyNotTell("no_show", { ...gone, otaName: "BookingCom" }, [], during)).toBeNull();
    expect(whyNotTell("no_show", { ...gone, status: "cancelled" }, [], during)).toBe("over");
  });

  it("a card: first the guest is asked, then it is their turn, then the booking can end", () => {
    const now = at("2026-11-10T20:00:00Z");
    expect(whyNotTell("invalid_card", stay(), [], now)).toBeNull();
    expect(whyNotTell("cancel_invalid_card", stay(), [], now)).toBe("not_reported");
    expect(whyNotTell("invalid_card", stay({ cardGivenAt: null }), [], now)).toBe("no_card");
    const asked = [report("invalid_card", { otherCardBy: at("2026-11-11T09:00:00Z") })];
    expect(whyNotTell("invalid_card", stay(), asked, now)).toBe("told");
    expect(whyNotTell("cancel_invalid_card", stay(), asked, now)).toBe("guests_turn");
    expect(whyNotTell("cancel_invalid_card", stay(), asked, at("2026-11-11T09:00:00Z"))).toBeNull();
    expect(whyNotTell("invalid_card", stay(), [], during)).toBe("late");
  });

  it("another card that does not work either: ask again, or end it at once", () => {
    const now = at("2026-11-10T20:00:00Z");
    const asked = [report("invalid_card", { otherCardBy: at("2026-11-11T09:00:00Z") })];
    const other = stay({ cardGivenAt: at("2026-11-10T18:00:00Z") });
    expect(anotherCardCame(stay(), asked)).toBe(false);
    expect(anotherCardCame(other, asked)).toBe(true);
    expect(anotherCardCame(other, [])).toBe(false);
    expect(whyNotTell("invalid_card", other, asked, now)).toBeNull();
    expect(whyNotTell("cancel_invalid_card", other, asked, now)).toBeNull();
    const ends = [report("cancel_invalid_card", { state: "waiting", toldAt: null }), ...asked];
    expect(whyNotTell("invalid_card", other, ends, now)).toBe("asked");
    expect(whyNotTell("cancel_invalid_card", other, ends, now)).toBe("asked");
  });

  it("nothing is said outside its time, about a booking that is over or while an answer is due", () => {
    const seen = new Map<string, number>();
    const said = fc.record({
      kind: fc.constantFrom(...KINDS),
      state: fc.constantFrom("waiting" as const, "told" as const, "refused" as const),
    });
    fc.assert(
      fc.property(
        dates,
        fc.record({
          otaName: fc.constantFrom("Booking.com", "Booking.com", "Booking.com", "Airbnb"),
          status: fc.constantFrom("new", "modified", "new", "cancelled"),
          nobodyCame: fc.boolean(),
        }),
        fc.option(fc.integer({ min: -20, max: 60 }), { freq: 5 }),
        fc.array(said, { maxLength: 3 }),
        fc.integer({ min: -90, max: 200 }),
        (s, more, cardHours, earlier, hours) => {
          const opens = reportWindow("no_show", s).opens!;
          const now = opens + hours * HOUR;
          const cardGivenAt = cardHours === null ? null : opens - cardHours * HOUR;
          const sold: SoldStay = { ...s, ...more, cardGivenAt };
          const reports = earlier.map((r, i) =>
            report(r.kind, {
              state: r.state,
              toldAt: r.state === "told" ? opens - (i + 1) * 10 * HOUR : null,
              otherCardBy: r.state === "told" ? opens - (i + 1) * 10 * HOUR + 24 * HOUR : null,
            }),
          );
          for (const kind of KINDS) {
            const why = whyNotTell(kind, sold, reports, now);
            seen.set(why ?? "go", (seen.get(why ?? "go") ?? 0) + 1);
            if (why !== null) continue;
            const { opens: from, closes } = reportWindow(kind, sold);
            expect(from === null || now >= from).toBe(true);
            expect(now).toBeLessThan(closes);
            expect([sold.otaName, sold.status === "cancelled"]).toEqual(["Booking.com", false]);
            expect(reports.find((r) => r.kind === kind)?.state).not.toBe("waiting");
          }
        },
      ),
      { numRuns: 500 },
    );
    for (const why of ["go", "deaf", "over", "expected", "no_card", "early", "late", "asked"])
      expect(seen.get(why) ?? 0, why).toBeGreaterThan(10);
    for (const why of ["told", "not_reported"]) expect(seen.get(why) ?? 0, why).toBeGreaterThan(10);
  });
});

describe("what somebody reads who looks at the stay", () => {
  const booked = { bookedAt: at("2026-10-01T10:00:00Z"), roomNights: 3 };
  const talk = (over: Partial<SoldStay>, said: EarlierReport[], now: string) =>
    channelTalk({ ...stay(over), ...booked }, said, at(now));

  it("on the day they do not come: it can be told once nobody is waited for any more", () => {
    const { noShow } = talk({}, [], "2026-11-14T20:00:00Z")!;
    expect(noShow).toMatchObject({ last: null, why: "expected", whyOnceMissed: null });
    expect([noShow.until, noShow.doubtful]).toEqual([at("2026-11-19T00:00:00Z"), false]);
    expect(talk({}, [], "2026-11-16T00:00:00Z")!.noShow.doubtful).toBe(true);
    expect(talk({ nobodyCame: true }, [], "2026-11-14T20:00:00Z")!.noShow.why).toBeNull();
    expect(talk({}, [], "2026-11-13T20:00:00Z")!.noShow.whyOnceMissed).toBe("early");
    expect(talk({ otaName: "Airbnb" }, [], "2026-11-14T20:00:00Z")).toBeNull();
  });

  it("a card: what was said last that somebody still wants, and how long the guest would have", () => {
    const { card } = talk({}, [], "2026-11-10T09:00:00Z")!;
    expect(card).toMatchObject({ last: null, end: null, whyNotReport: null, anotherCame: false });
    expect(card!.timeUntil).toBe(at("2026-11-11T09:00:00Z"));
    const refused = report("invalid_card", { state: "refused", toldAt: null });
    const dropped = report("invalid_card", { state: "dropped", toldAt: null });
    const said = talk({}, [dropped, refused], "2026-11-10T09:00:00Z")!.card!;
    expect([said.last, said.whyNotReport, said.whyNotEnd]).toEqual([refused, null, "not_reported"]);
    expect(talk({ cardGivenAt: null }, [], "2026-11-10T09:00:00Z")!.card).toBeNull();
  });
});

describe("a report that waits", () => {
  const now = at("2026-11-11T09:00:00Z");
  const asked = { askedAt: at("2026-11-11T08:00:00Z"), unsure: false };

  it("goes out while what it says is true and there is time", () => {
    expect(overtaken({ kind: "invalid_card", ...asked }, stay(), now)).toBeNull();
    expect(overtaken({ kind: "cancel_invalid_card", ...asked }, stay(), now)).toBeNull();
    expect(overtaken({ kind: "no_show", ...asked }, stay({ nobodyCame: true }), now)).toBeNull();
    expect(overtaken({ kind: "invalid_card", ...asked }, stay(), at("2026-11-14T00:00:00Z"))).toBe(
      "late",
    );
  });

  it("is no use when the guest came after all, or gave another card meanwhile", () => {
    expect(overtaken({ kind: "no_show", ...asked }, stay(), now)).toBe("dropped");
    const other = stay({ cardGivenAt: at("2026-11-11T08:30:00Z") });
    for (const kind of ["invalid_card", "cancel_invalid_card"] as const) {
      expect(overtaken({ kind, ...asked }, other, now)).toBe("dropped");
      expect(overtaken({ kind, ...asked }, stay({ cardGivenAt: null }), now)).toBe("dropped");
    }
  });

  it("the booking is cancelled: it was heard if it may have been, and nobody needs it otherwise", () => {
    const over = stay({ status: "cancelled", nobodyCame: true });
    for (const kind of KINDS) {
      expect(overtaken({ kind, ...asked }, over, now)).toBe("dropped");
      expect(overtaken({ kind, ...asked, unsure: true }, over, now)).toBe("told");
    }
  });
});

describe("what somebody has to be reminded of", () => {
  const gone = (over: Partial<SoldStay> = {}, noShowAt = "2026-11-14T22:00:00Z") => ({
    ...stay({ nobodyCame: true, ...over }),
    ...{ bookingId: "b", noShowAt: at(noShowAt) },
  });
  const card = (over: Partial<SoldStay> = {}) => ({
    ...{ ...stay(over), bookingId: "b", noShowAt: null },
  });
  const saidOf = (kind: ReportKind, over: Partial<ReturnType<typeof entry>> = {}) => ({
    ...entry(kind),
    ...over,
  });
  const entry = (kind: ReportKind) => ({
    ...report(kind),
    ...{ id: kind, askedAt: at("2026-11-10T08:59:00Z"), unsure: false, attempts: 1 },
    answer: null as string | null,
  });
  const morning = at("2026-11-15T08:00:00Z");

  it("a no-show marked on the day itself, from the next day on, until it is too late", () => {
    expect(remindersOf(gone(), [], morning)).toEqual([
      { kind: "no_show_not_told", key: "b", last: "2026-11-18" },
    ]);
    expect(remindersOf(gone(), [], at("2026-11-14T23:59:00Z"))).toEqual([]);
    expect(remindersOf(gone(), [], at("2026-11-18T23:59:00Z"))).toHaveLength(1);
    expect(remindersOf(gone(), [], at("2026-11-19T00:00:00Z"))).toEqual([]);
    // who marked it later saw the box ticked, and took the tick away
    expect(remindersOf(gone({}, "2026-11-15T07:00:00Z"), [], morning)).toEqual([]);
    // the day is the property's: ten at night in Lisbon is the next morning in Tokyo
    const tokyo = gone({ timezone: "Asia/Tokyo", arrivalDate: "2026-11-15" });
    expect(remindersOf(tokyo, [], at("2026-11-15T15:00:00Z"))).toHaveLength(1);
  });

  it("not when it was said, is on its way, or need not be", () => {
    for (const state of ["told", "waiting"] as const)
      expect(remindersOf(gone(), [saidOf("no_show", { state })], morning)).toEqual([]);
    for (const over of [
      { otaName: "Airbnb" },
      { status: "cancelled" },
      { nobodyCame: false },
    ] satisfies Array<Partial<SoldStay>>)
      expect(remindersOf(gone(over), [], morning)).toEqual([]);
    // taken back that evening and marked again: nobody has told the channel
    expect(remindersOf(gone(), [saidOf("no_show", { state: "dropped" })], morning)).toHaveLength(1);
  });

  it("what the channel did not take in when nobody was looking", () => {
    const no = { state: "refused" as const, attempts: 2, answer: "Not able to cancel." };
    expect(remindersOf(gone(), [saidOf("no_show", no)], morning)).toEqual([
      {
        ...{ kind: "channel_not_told", key: "no_show", report: "no_show" },
        ...{ why: "refused", answer: "Not able to cancel." },
      },
    ]);
    // the first answer stood on the screen
    expect(remindersOf(gone(), [saidOf("no_show", { ...no, attempts: 1 })], morning)).toEqual([]);
    const late = saidOf("no_show", { state: "late", attempts: 9 });
    expect(remindersOf(gone(), [late], at("2026-11-25T23:00:00Z"))).toMatchObject([
      { kind: "channel_not_told", why: "late", answer: "" },
    ]);
    expect(remindersOf(gone(), [late], at("2026-11-26T00:00:00Z"))).toEqual([]);
    // the guest gave another card since: the complaint about the old one is nobody's business
    const about = [saidOf("invalid_card", no)];
    const now = at("2026-11-10T20:00:00Z");
    expect(remindersOf(card(), about, now)).toHaveLength(1);
    const other = card({ cardGivenAt: at("2026-11-10T19:00:00Z") });
    expect(remindersOf(other, about, now)).toEqual([]);
  });

  it("a guest whose time for another card is over, until somebody ends it or they give one", () => {
    const asked = saidOf("invalid_card", { otherCardBy: at("2026-11-11T09:00:00Z") });
    const over = at("2026-11-11T09:00:00Z");
    expect(remindersOf(card(), [asked], over - 1)).toEqual([]);
    expect(remindersOf(card(), [asked], over)).toEqual([
      { kind: "card_not_replaced", key: "invalid_card" },
    ]);
    const other = card({ cardGivenAt: at("2026-11-10T18:00:00Z") });
    expect(remindersOf(other, [asked], over)).toEqual([]);
    for (const state of ["waiting", "told", "refused"] as const) {
      const ends = saidOf("cancel_invalid_card", { state });
      expect(remindersOf(card(), [ends, asked], over)).toEqual([]);
    }
    // the day of arrival is over
    expect(remindersOf(card(), [asked], at("2026-11-15T00:00:00Z"))).toEqual([]);
  });
});

describe("trying again", () => {
  it("waits longer each time, and never more than an hour", () => {
    const waits = [1, 2, 3, 4, 5, 6, 40].map((n) => nextTryAt(n, 0) / 60_000);
    expect(waits).toEqual([5, 10, 20, 40, 60, 60, 60]);
  });

  it("reads Booking.com's own words for a no that is not final", () => {
    const early = "Not able to cancel booking earlier than 1 day after the check in.";
    expect(readRefusal("no_show", early)).toBe("tomorrow");
    const busy = "You cannot mark credit card as invalid. Please try again later";
    expect(readRefusal("invalid_card", busy)).toBe("again");
    const said = "Card is already marked as invalid";
    expect(readRefusal("invalid_card", said)).toBe("known");
    for (const no of [
      "Method Not Supported",
      "Resource Not Found",
      "Not able to cancel booking later than 2 days after the check in.",
      "Not able to cancel unmodifiable booking.",
      "You cannot mark credit card as invalid since it is not required",
    ])
      for (const kind of KINDS) expect(readRefusal(kind, no), no).toBe("final");
  });
});
