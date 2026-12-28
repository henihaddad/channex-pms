import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Id, localToInstant, type BookingReport } from "@pms/core";
import {
  DrizzleAnalyticsRepository,
  DrizzleChannelReportRepository,
  DrizzleReservationRepository,
  rawRows,
  sql,
} from "@pms/db";
import type { BookingSpec } from "@pms/connectivity";
import { askChannel, talkAbout, tellChannel } from "./channel-reports.js";
import { markNoShow, takeBackNoShow, wayBackOf } from "./no-show.js";
import { SampleProvider } from "./sample/provider.js";
import { Bench, type Listing } from "./testing/bench.js";

/**
 * Spec 05 BK-13 through the whole worker: Booking.com is told that a guest never came or that their
 * card does not work, whatever it answers and however long it takes.
 */
let b: Bench;
let at: Listing;
const ZONE = "Europe/Lisbon";
const MIA = Id.next();
const night = (n: number) => b.night(n);
/** So many days from today at this time on the property's clock. */
const go = (days: number, time: string) =>
  b.clock.set(new Date(localToInstant(night(days), time, ZONE)).toISOString());
const told = () => b.fake.ledger.bookingReports.map((r) => r.report);
const calls = () =>
  b.fake.ledger.calls.filter((c) => /^bookings\.(no_|inv|canc)/.test(c.op)).length;
const news = async () => {
  await b.fake.flushWebhooks();
  await b.work();
};

interface Stay {
  id: string;
  ref: string;
  room: string;
}
/** A guest of Booking.com who pays here, with a card, from night `from` to `to` counted from today. */
async function book(from: number, to: number, over: Partial<BookingSpec> = {}): Promise<Stay> {
  const days: Record<string, number> = {};
  for (let n = from; n < to; n++) days[night(n)] = 10_000;
  const { bookingId: ref } = b.fake.emitBooking({
    ...{ propertyId: at.remote.property, roomTypeId: at.remote.room, ratePlanId: at.remote.plan },
    ...{ arrivalDate: night(from), departureDate: night(to), days, paymentCollect: "property" },
    guarantee: card("4111"),
    ...over,
  });
  await news();
  const [row] = await b.inOrg((tx) =>
    rawRows<{ id: string; room: string }>(
      tx,
      sql`select b.id, br.id as room from booking b join booking_room br on br.booking_id = b.id where b.channex_booking_id = ${ref}`,
    ),
  );
  return { ...row!, ref };
}
const card = (last4: string, expiry = "10/2030") => ({
  ...{ cardType: "visa", maskedNumber: `**** ${last4}`, expiry, cardholder: "", isVirtual: false },
});

const never = (s: Stay) =>
  b.inOrg(async (tx) => {
    const r = await markNoShow(b.worker, tx, b.orgId, {
      ...{ bookingId: s.id, bookingRoomId: s.room, feeMinor: 0, by: { type: "user", id: MIA } },
    });
    if (!r.ok) throw new Error(r.problem);
  });
const came = (s: Stay) =>
  b.inOrg((tx) =>
    takeBackNoShow(b.worker, tx, b.orgId, {
      ...{ bookingId: s.id, bookingRoomId: s.room, by: { type: "user", id: MIA } },
    }),
  );
const NO_SHOW: BookingReport = { kind: "no_show", waivedFees: true };
const BAD_CARD: BookingReport = { kind: "invalid_card" };
const END: BookingReport = { kind: "cancel_invalid_card" };

const ask = (s: Stay, report: BookingReport) =>
  b.inOrg((tx) => askChannel(b.worker, tx, b.orgId, { bookingId: s.id, report, by: MIA }));
/** What a press of the button does: written down, then said. */
async function tell(s: Stay, report: BookingReport): Promise<string> {
  const asked = await ask(s, report);
  if (!asked.ok) return asked.why;
  return (await tellChannel(b.worker, b.orgId, asked.id, (fn) => b.inOrg(fn)))!.state;
}
const said = (s: Stay) =>
  b.inOrg((tx) => new DrizzleChannelReportRepository(tx, b.orgId).of([s.id]));
const states = async (s: Stay) => (await said(s)).map((r) => [r.kind, r.state]);
const read = async (s: Stay) =>
  (await b.inOrg((tx) => new DrizzleReservationRepository(tx, b.orgId, b.crypto).detail(s.id)))!;
const status = async (s: Stay) => {
  const d = await read(s);
  return [d.status, d.rooms[0]!.stayState];
};
const talk = async (s: Stay) => (await b.inOrg((tx) => talkAbout(b.worker, tx, b.orgId, s.id)))!;
/** What the timeline says about it, the oldest first. */
const timeline = async (s: Stay) =>
  (await read(s)).events
    .filter((e) => /^(told_(no|bad|card)|card_came|no_show)/.test(e.kind))
    .sort((x, y) => Date.parse(x.at) - Date.parse(y.at))
    .map((e) => [e.kind, e.byStaff]);
const again = () => b.runOnTime("channel_reports.send");
const alerts = async () => {
  const rows = await b.inOrg((tx) => new DrizzleAnalyticsRepository(tx, b.orgId).alerts("open"));
  return rows.filter((a) => a.propertyId === at.propertyId);
};
const alertTypes = async () => (await alerts()).map((a) => a.type);

beforeAll(async () => {
  b = await Bench.open("channel-reports", 95_000);
});
afterAll(() => b.close());
beforeEach(async () => {
  await b.startAgain();
  b.fake.plan.rules.length = 0;
  b.fake.refusesReports.length = 0;
  b.fake.ledger.bookingReports.length = 0;
  b.fake.ledger.calls.length = 0;
  at = await b.listing(`Loft ${Id.next()}`);
  go(1, "10:00");
});

describe("a guest who never came (spec 05 BK-13)", () => {
  it("Booking.com is told once, cancels the booking, and the no-show stays one", async () => {
    const s = await book(0, 3);
    expect(await tell(s, NO_SHOW)).toBe("expected");
    await never(s);
    // two people press at the same moment
    expect(await Promise.all([tell(s, NO_SHOW), tell(s, NO_SHOW)])).toContain("told");
    expect(told()).toEqual([NO_SHOW]);
    // its cancellation is on the way: whoever comes now needs another booking
    const back = await b.inOrg((tx) =>
      wayBackOf(b.worker, tx, b.orgId, { bookingId: s.id, bookingRoomId: s.room }),
    );
    expect(back.problem).toBe("told");
    expect(await came(s)).toEqual({ ok: false, problem: "told" });
    await news();
    expect(await status(s)).toEqual(["cancelled", "no_show"]);
    expect(await came(s)).toEqual({ ok: false, problem: "cancelled" });
    expect(await tell(s, NO_SHOW)).toBe("over");
    expect(await states(s)).toEqual([["no_show", "told"]]);
    expect(await said(s)).toMatchObject([{ askedBy: MIA, waivedFees: true, attempts: 1 }]);
  });

  it("busy: it is tried again until it answers, and not again after that", async () => {
    const s = await book(0, 3);
    await never(s);
    b.fake.plan.rules.push({ op: "bookings.no_show", fault: "429", times: 1 });
    b.fake.plan.rules.push({ op: "bookings.no_show", fault: "outage", times: 1 });
    expect(await tell(s, NO_SHOW)).toBe("waiting");
    expect(await said(s)).toMatchObject([{ unsure: false, attempts: 1 }]);
    // not before its time
    await again();
    expect(calls()).toBe(1);
    b.clock.advance({ minutes: 5 });
    await again();
    expect(await said(s)).toMatchObject([{ state: "waiting", unsure: true, attempts: 2 }]);
    b.clock.advance({ minutes: 9 });
    await again();
    expect(calls()).toBe(2);
    b.clock.advance({ minutes: 1 });
    await again();
    expect(told()).toEqual([NO_SHOW]);
    b.clock.advance({ hours: 5 });
    await again();
    expect(calls()).toBe(3);
    expect(await states(s)).toEqual([["no_show", "told"]]);
  });

  it("an answer that got lost: its cancellation says that it was heard", async () => {
    const s = await book(0, 3);
    await never(s);
    b.fake.plan.rules.push({ op: "bookings.no_show", fault: "lost_answer", times: 1 });
    expect(await tell(s, NO_SHOW)).toBe("waiting");
    await news();
    expect(await states(s)).toEqual([["no_show", "told"]]);
    b.clock.advance({ hours: 1 });
    await again();
    expect(calls()).toBe(1);
  });

  it("an answer that got lost, and a second try before the cancellation is in", async () => {
    const s = await book(0, 3);
    await never(s);
    b.fake.plan.rules.push({ op: "bookings.no_show", fault: "lost_answer", times: 1 });
    await tell(s, NO_SHOW);
    b.clock.advance({ minutes: 5 });
    await again();
    expect(await said(s)).toMatchObject([
      { state: "refused", unsure: true, answer: "Not able to cancel unmodifiable booking." },
    ]);
    expect(await alertTypes()).toEqual(["channel_not_told"]);
    await news();
    expect(await said(s)).toMatchObject([{ state: "told", unsure: false, answer: null }]);
    expect(await alertTypes()).toEqual([]);
  });

  it("too early for Booking.com: it is said after midnight, on the property's clock", async () => {
    const s = await book(0, 3);
    await never(s);
    const early = "Not able to cancel booking earlier than 1 day after the check in.";
    b.fake.refusesReports.push(early);
    expect(await tell(s, NO_SHOW)).toBe("waiting");
    go(0, "23:59");
    await again();
    expect(told()).toEqual([]);
    go(1, "00:00");
    await again();
    expect(told()).toEqual([NO_SHOW]);
  });

  it("no answer until it was too late: the host is told, and has the last word", async () => {
    const s = await book(0, 2);
    await never(s);
    b.fake.plan.rules.push({ op: "bookings.no_show", fault: "5xx" });
    await tell(s, NO_SHOW);
    go(3, "23:30");
    await again();
    expect(await states(s)).toEqual([["no_show", "waiting"]]);
    go(1, "00:30");
    await again();
    expect(await states(s)).toEqual([["no_show", "late"]]);
    const [a] = await alerts();
    expect(a).toMatchObject({
      type: "channel_not_told",
      facts: { why: "late", report: "no_show" },
    });
    // somebody has seen to it: the same is not raised again tomorrow
    await b.inOrg((tx) =>
      new DrizzleAnalyticsRepository(tx, b.orgId).setAlertState(a!.id, "actioned", MIA),
    );
    go(1, "09:00");
    await b.runOnTime("alerts.compute");
    expect(await alertTypes()).not.toContain("channel_not_told");
  });

  it("a no that is final is said at once, with its words, and can be tried again by hand", async () => {
    const s = await book(0, 3);
    await never(s);
    b.fake.refusesReports.push("Not able to cancel overbooked.");
    expect(await tell(s, NO_SHOW)).toBe("refused");
    expect(await said(s)).toMatchObject([
      { state: "refused", answer: "Not able to cancel overbooked." },
    ]);
    // whoever pressed has read it
    expect(await alertTypes()).toEqual([]);
    expect(await tell(s, NO_SHOW)).toBe("told");
    expect(await states(s)).toEqual([
      ["no_show", "told"],
      ["no_show", "refused"],
    ]);
  });

  it("marked while they could still come: somebody is reminded the next morning, once", async () => {
    const [s, other] = [await book(0, 3), await book(4, 6)];
    await never(s);
    await b.runOnTime("alerts.compute");
    expect(await alertTypes()).toEqual([]);
    go(1, "08:00");
    await b.runOnTime("alerts.compute");
    expect(await alerts()).toMatchObject([
      { type: "no_show_not_told", link: `/reservations/${s.id}`, facts: { last: night(3) } },
    ]);
    expect(await tell(s, NO_SHOW)).toBe("told");
    expect(await alertTypes()).toEqual([]);
    expect(await states(other)).toEqual([]);
  });

  it("they come after all while Booking.com is busy: it is never told", async () => {
    const s = await book(0, 3);
    await never(s);
    b.fake.plan.rules.push({ op: "bookings.no_show", fault: "429", times: 1 });
    await tell(s, NO_SHOW);
    expect(await came(s)).toEqual({ ok: true, taken: [] });
    b.clock.advance({ hours: 1 });
    await again();
    expect(told()).toEqual([]);
    expect(await states(s)).toEqual([["no_show", "dropped"]]);
    expect(await status(s)).toEqual(["new", "expected"]);
    // the same when the guest changes the stay with Booking.com
    await never(s);
    b.fake.plan.rules.push({ op: "bookings.no_show", fault: "429", times: 1 });
    await tell(s, NO_SHOW);
    b.fake.modifyBooking(s.ref, { arrivalDate: night(1), departureDate: night(4) });
    await news();
    b.clock.advance({ hours: 1 });
    await again();
    expect(told()).toEqual([]);
    expect((await states(s))[0]).toEqual(["no_show", "dropped"]);
  });

  it("the page of the stay says what Booking.com knows, and until when it can be told", async () => {
    const s = await book(0, 3);
    expect((await talk(s)).noShow).toMatchObject({
      ...{ last: null, why: "expected", whyOnceMissed: null, doubtful: false },
    });
    await never(s);
    expect((await talk(s)).noShow).toMatchObject({
      ...{ last: null, why: null, until: localToInstant(night(5), "00:00", ZONE) },
    });
    // two days after the arrival it may say no, by its own page not before the fifth
    go(2, "00:00");
    expect((await talk(s)).noShow).toMatchObject({ why: null, doubtful: true });
    b.clock.advance({ minutes: 1 });
    await tell(s, NO_SHOW);
    expect((await talk(s)).noShow).toMatchObject({ why: "told", last: { state: "told" } });
    expect(await timeline(s)).toEqual([
      ["no_show", true],
      ["told_no_show", true],
    ]);
  });

  it("other channels do not listen", async () => {
    const s = await book(0, 3, { otaName: "Airbnb" });
    await never(s);
    expect(await tell(s, NO_SHOW)).toBe("deaf");
    go(1, "08:00");
    await b.runOnTime("alerts.compute");
    expect(await alertTypes()).toEqual([]);
  });

  it("a sample portfolio tells nobody, and says it has", async () => {
    const s = await book(0, 3);
    await never(s);
    const asked = await ask(s, NO_SHOW);
    if (!asked.ok) throw new Error(asked.why);
    const deps = { ...b.worker, provider: new SampleProvider() };
    expect(await tellChannel(deps, b.orgId, asked.id, (fn) => b.inOrg(fn))).toEqual({
      ...{ state: "told", answer: null },
    });
    expect(calls()).toBe(0);
  });
});

describe("a card that does not work (spec 05 BK-13)", () => {
  it("the guest gives another one in time", async () => {
    const s = await book(10, 13);
    expect(await tell(s, END)).toBe("not_reported");
    expect(await tell(s, BAD_CARD)).toBe("told");
    const [r] = await said(s);
    expect(r!.otherCardBy! - r!.toldAt!).toBe(24 * 3_600_000);
    expect(await tell(s, BAD_CARD)).toBe("told");
    expect(await tell(s, END)).toBe("guests_turn");
    b.clock.advance({ hours: 3 });
    // the same card once more, with something else changed, is no other card
    b.fake.modifyBooking(s.ref, { told: { wishes: ["A quiet room"] } });
    await news();
    expect(await tell(s, END)).toBe("guests_turn");
    b.fake.modifyBooking(s.ref, { guarantee: card("4242") });
    await news();
    b.clock.advance({ hours: 48 });
    await b.runOnTime("alerts.compute");
    expect(await alertTypes()).toEqual([]);
    // the newest card stands first, and the one that was refused says so
    expect((await read(s)).instruments.map((c) => [c.maskedNumber, c.refused])).toEqual([
      ["**** 4242", false],
      ["**** 4111", true],
    ]);
    expect((await talk(s)).card).toMatchObject({ anotherCame: true, whyNotReport: null });
    // it does not work either: they are asked for a third, or the booking ends
    expect(await tell(s, BAD_CARD)).toBe("told");
    expect(told()).toEqual([BAD_CARD, BAD_CARD]);
    expect((await read(s)).instruments.map((c) => c.refused)).toEqual([true, true]);
    expect((await talk(s)).card).toMatchObject({ anotherCame: false, whyNotEnd: "guests_turn" });
    b.clock.advance({ hours: 25 });
    expect(await tell(s, END)).toBe("told");
    expect(await timeline(s)).toEqual([
      ["told_bad_card", true],
      ["card_came", false],
      ["told_bad_card", true],
      ["told_card_ends_it", true],
    ]);
  });

  it("the same card with another expiry is another card", async () => {
    const s = await book(10, 13);
    await tell(s, BAD_CARD);
    b.clock.advance({ hours: 1 });
    b.fake.modifyBooking(s.ref, { guarantee: card("4111", "12/2032") });
    await news();
    expect(await tell(s, END)).toBe("told");
    await news();
    expect(await status(s)).toEqual(["cancelled", "expected"]);
  });

  it("no other card: the host is reminded when the time is over, and can end the booking", async () => {
    const s = await book(10, 13);
    await tell(s, BAD_CARD);
    b.clock.advance({ hours: 23 });
    await b.runOnTime("alerts.compute");
    expect(await alertTypes()).toEqual([]);
    b.clock.advance({ hours: 1 });
    await b.runOnTime("alerts.compute");
    expect(await alerts()).toMatchObject([
      { type: "card_not_replaced", link: `/reservations/${s.id}`, facts: { arrival: night(9) } },
    ]);
    expect(await tell(s, END)).toBe("told");
    expect(await alertTypes()).toEqual([]);
    await news();
    expect(await status(s)).toEqual(["cancelled", "expected"]);
    expect(await states(s)).toEqual([
      ["cancel_invalid_card", "told"],
      ["invalid_card", "told"],
    ]);
  });

  it("another card comes before Booking.com has heard: the complaint about the old one is dropped", async () => {
    const s = await book(10, 13);
    b.fake.plan.rules.push({ op: "bookings.invalid_card", fault: "429", times: 1 });
    expect(await tell(s, BAD_CARD)).toBe("waiting");
    b.clock.advance({ minutes: 1 });
    b.fake.modifyBooking(s.ref, { guarantee: card("4242") });
    await news();
    b.clock.advance({ hours: 1 });
    await again();
    expect(told()).toEqual([]);
    expect(await states(s)).toEqual([["invalid_card", "dropped"]]);
  });

  it("Booking.com knows already: that is as good as told", async () => {
    const s = await book(10, 13);
    b.fake.refusesReports.push("Card is already marked as invalid");
    expect(await tell(s, BAD_CARD)).toBe("told");
    expect((await said(s))[0]!.otherCardBy).not.toBeNull();
  });

  it("booked today for tonight: too late to report; and never a virtual card or one the channel keeps", async () => {
    expect(await tell(await book(0, 1), BAD_CARD)).toBe("late");
    const virtual = { ...card("5555"), isVirtual: true };
    expect(await tell(await book(5, 6, { guarantee: virtual }), BAD_CARD)).toBe("no_card");
    const collected = await book(7, 8, { paymentCollect: "ota" });
    expect(await tell(collected, BAD_CARD)).toBe("no_card");
  });
});
