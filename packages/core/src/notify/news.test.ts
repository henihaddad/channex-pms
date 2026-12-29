import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  barredNews,
  bookingNews,
  channelNews,
  declinedNews,
  doneRepairNews,
  doubleNews,
  eveningNews,
  messageNews,
  NOTICE_KINDS,
  openCleanNews,
  ownCleanNews,
  ownerBlockNews,
  paymentNews,
  problemNews,
  readyNews,
  refusedCardNews,
  repairNews,
  requestNews,
  returnedNews,
  reviewNews,
  rightFor,
  stuckRefundNews,
  syncNews,
  tellings,
  topicsFor,
  unreadableNews,
  unreadNews,
  type BarredBooking,
  type CleanAhead,
  type GivenClean,
  type News,
  type NoticeKind,
  type NoticePerson,
  type Told,
  type UnreadBooking,
  type WaitingThread,
  type AnsweredAlone,
  type WrittenBooking,
} from "./index.js";
import type { AnswerOutcome } from "../replies/index.js";

const NOW = Date.parse("2027-01-05T09:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const kinds = (news: readonly News[]): NoticeKind[] => news.map((n) => n.kind);

const booking = (over: Partial<WrittenBooking> = {}): WrittenBooking => ({
  revisionId: "r1",
  bookingId: "b1",
  type: "new",
  atMs: NOW - MIN,
  propertyId: "p1",
  zone: "Europe/Lisbon",
  channel: "BookingCom",
  from: "2027-02-12",
  to: "2027-02-15",
  minor: 121_400,
  currency: "EUR",
  placed: true,
  was: null,
  ...over,
});

describe("bookings", () => {
  it("tells a new one, and says at once when the guest comes today or tomorrow", () => {
    const [n] = bookingNews([booking()], NOW);
    expect(n).toMatchObject({
      kind: "booking_new",
      subjectId: "b1",
      urgent: false,
      facts: { channel: "BookingCom", from: "2027-02-12", minor: 121_400 },
    });
    const urgent = (from: string) => bookingNews([booking({ from })], NOW)[0]!.urgent;
    expect(urgent("2027-01-05")).toBe(true);
    expect(urgent("2027-01-06")).toBe(true);
    expect(urgent("2027-01-07")).toBe(false);
  });

  it("calls a booking of our own website direct, whatever it is stored as", () => {
    expect(bookingNews([booking({ channel: "direct" })], NOW)[0]!.facts.channel).toBeNull();
    expect(bookingNews([booking({ channel: null })], NOW)[0]!.facts.channel).toBeNull();
  });

  it("tells of a change only when the dates or the price changed", () => {
    const changed = (was: WrittenBooking["was"]) =>
      bookingNews([booking({ type: "modified", was })], NOW);
    expect(changed({ from: "2027-02-12", to: "2027-02-15", minor: 121_400 })).toEqual([]);
    expect(changed(null)).toEqual([]);
    expect(
      changed({ from: "2027-02-12", to: "2027-02-14", minor: 80_000 })[0]!.facts,
    ).toMatchObject({
      wasFrom: "2027-02-12",
      wasTo: "2027-02-14",
      wasMinor: 80_000,
    });
    const priced = changed({ from: "2027-02-12", to: "2027-02-15", minor: 80_000 })[0]!.facts;
    expect(priced.wasMinor).toBe(80_000);
    expect(priced.wasFrom).toBeUndefined();
    // moved away from tomorrow: somebody may already be preparing the room
    expect(changed({ from: "2027-01-06", to: "2027-01-08", minor: 1 })[0]!.urgent).toBe(true);
  });

  it("says nothing of a booking that was made and cancelled between two looks", () => {
    const gone = [booking(), booking({ revisionId: "r2", type: "cancelled" })];
    expect(bookingNews(gone, NOW)).toEqual([]);
    expect(kinds(bookingNews([gone[1]!], NOW))).toEqual(["booking_cancelled"]);
  });

  it("tells one thing about a booking that was changed again and again", () => {
    const was = { from: "2027-02-12", to: "2027-02-14", minor: 80_000 };
    const second = booking({ revisionId: "r2", type: "modified", was });
    const third = booking({
      revisionId: "r3",
      type: "modified",
      was: { from: "2027-02-12", to: "2027-02-16", minor: 150_000 },
    });
    // nobody has heard of it yet: it is a new booking, as it is now
    expect(kinds(bookingNews([booking(), second, third], NOW))).toEqual(["booking_new"]);
    const [n] = bookingNews([second, third], NOW);
    expect(n).toMatchObject({
      kind: "booking_changed",
      key: "booking_changed:r3",
      facts: { wasTo: "2027-02-14", wasMinor: 80_000, to: "2027-02-15", minor: 121_400 },
    });
    // there and back again
    const back = { ...third, was: { from: "2027-02-12", to: "2027-02-15", minor: 121_400 } };
    expect(bookingNews([back, { ...third, revisionId: "r4" }], NOW)).toEqual([]);
  });

  it("asks for a room instead of celebrating a booking that has none", () => {
    const [first] = bookingNews([booking({ placed: false })], NOW);
    expect(first).toMatchObject({ kind: "booking_unplaced", urgent: true });
    const [later] = bookingNews(
      [booking({ revisionId: "r2", type: "modified", placed: false, was: null })],
      NOW,
    );
    // the same key, so it is one notice
    expect(later!.key).toBe(first!.key);
  });

  it("leaves stays alone that are over", () => {
    expect(bookingNews([booking({ from: "2026-12-01", to: "2026-12-04" })], NOW)).toEqual([]);
  });
});

describe("double bookings", () => {
  const double = {
    alertId: "a1",
    propertyId: "p1",
    zone: "Europe/Lisbon",
    closed: false,
    nights: ["2027-02-12", "2027-02-13"],
    bookingId: "b2" as string | null,
    linkId: null as string | null,
    atMs: NOW,
  };
  const tell = (over: Partial<typeof double> = {}) => doubleNews([{ ...double, ...over }], NOW)[0];

  it("leads to the stay that was booked last, with the nights that are short", () => {
    expect(tell()).toMatchObject({
      kind: "double_booked",
      subjectId: "a1",
      urgent: false,
      key: "double:a1",
      facts: { bookingId: "b2", from: "2027-02-12", to: "2027-02-14" },
    });
    expect(tell({ closed: true })!.facts.why).toBe("closed");
    expect(rightFor("double_booked")).toBe("booking:modify");
  });

  it("does not wait for the morning when somebody sleeps there today or tomorrow", () => {
    expect(tell({ nights: ["2027-01-06"] })!.urgent).toBe(true);
    expect(tell({ nights: ["2027-01-07"] })!.urgent).toBe(false);
  });

  it("has nothing to tell without a night", () => {
    expect(tell({ nights: [] })).toBeUndefined();
  });

  it("knows the calendar of the site that has one of the guests, or both", () => {
    expect(tell()!.facts).not.toHaveProperty("linkId");
    expect(tell({ linkId: "l1" })!.facts).toMatchObject({ bookingId: "b2", linkId: "l1" });
    expect(tell({ bookingId: null, linkId: "l1" })!.facts).toMatchObject({
      bookingId: null,
      linkId: "l1",
    });
  });
});

describe("guests who are not wanted back (GST-5)", () => {
  const barred: BarredBooking = {
    ...{ alertId: "a1", propertyId: "p1", zone: "Europe/Lisbon", bookingId: "b1" },
    ...{ from: "2027-02-12", to: "2027-02-15", maybe: false, by: null, atMs: NOW },
  };
  const tell = (over: Partial<BarredBooking> = {}) => barredNews([{ ...barred, ...over }], NOW)[0]!;

  it("are told once, to whoever can change a booking, with the nights and nothing else", () => {
    expect(tell()).toMatchObject({
      ...{ kind: "barred_guest", subjectId: "a1", urgent: false, key: "barred:a1" },
      facts: { bookingId: "b1", from: "2027-02-12", to: "2027-02-15" },
    });
    expect(Object.keys(tell().facts)).toEqual(["bookingId", "from", "to"]);
    expect(tell({ maybe: true }).facts.why).toBe("name");
    expect(rightFor("barred_guest")).toBe("booking:modify");
  });

  it("cannot wait when they are here today or tomorrow", () => {
    expect(tell({ from: "2027-01-06" }).urgent).toBe(true);
    expect(tell({ from: "2027-01-07" }).urgent).toBe(false);
  });

  it("are no news to who has just said so", () => {
    const people = ["maya", "tom"].map((id) => ({ id, can: () => true }));
    const told = (n: News) => tellings([n], people).map((t) => t.person.id);
    expect(told(tell())).toEqual(["maya", "tom"]);
    expect(told(tell({ by: "maya" }))).toEqual(["tom"]);
  });
});

describe("bookings that could not be read", () => {
  const unread: UnreadBooking = {
    ...{ alertId: "a1", propertyId: "p1", zone: "Europe/Lisbon", what: "new" },
    ...{ channel: "Booking.com", from: "2027-02-12", to: "2027-02-15", atMs: NOW },
  };
  const tell = (over: Partial<UnreadBooking> = {}) => unreadNews([{ ...unread, ...over }], NOW)[0]!;

  it("a new one is told at once: its nights look free, and other channels still sell them", () => {
    expect(tell()).toMatchObject({
      ...{ kind: "booking_unread", subjectId: "a1", urgent: true, key: "unread:a1" },
      facts: { channel: "Booking.com", from: "2027-02-12", to: "2027-02-15" },
    });
    expect(tell().facts.why).toBeUndefined();
    expect(rightFor("booking_unread")).toBe("booking:modify");
  });

  it("a change to one is, when it is for today or tomorrow", () => {
    expect(tell({ what: "cancelled" })).toMatchObject({
      urgent: false,
      facts: { why: "cancelled" },
    });
    expect(tell({ what: "modified", from: "2027-01-06" }).urgent).toBe(true);
  });

  it("says no nights when only half of them could be read", () => {
    expect(tell({ to: null }).facts).toEqual({ channel: "Booking.com" });
    expect(tell({ channel: null, from: null, to: null }).facts).toEqual({});
  });
});

describe("requests", () => {
  const request = {
    id: "q1",
    kind: "inquiry",
    propertyId: "p1",
    bookingId: null,
    threadId: "t1",
    from: "2027-02-01",
    to: "2027-02-04",
    atMs: NOW - MIN,
    untilMs: NOW + 23 * HOUR,
  };
  it("tells a new one, and once more shortly before it is lost", () => {
    const at = (since: number, now: number) => requestNews([request], since, now);
    expect(kinds(at(NOW - 2 * MIN, NOW))).toEqual(["request_new"]);
    expect(at(NOW, NOW + MIN)).toEqual([]);
    const ending = at(NOW + 20 * HOUR, NOW + 21 * HOUR);
    expect(kinds(ending)).toEqual(["request_ending"]);
    expect(ending[0]!.urgent).toBe(true);
    expect(at(NOW + 22 * HOUR, NOW + 22.5 * HOUR)[0]!.key).toBe(ending[0]!.key);
    expect(at(NOW + 23 * HOUR, NOW + 24 * HOUR)).toEqual([]);
  });
  it("is urgent from the start when little time is left", () => {
    const [n] = requestNews([{ ...request, untilMs: NOW + HOUR }], NOW - 2 * MIN, NOW);
    expect(n).toMatchObject({ kind: "request_new", urgent: true });
  });
});

describe("messages", () => {
  const thread: WaitingThread = {
    threadId: "t1",
    propertyId: "p1",
    bookingId: "b1",
    channel: "airbnb",
    message: { id: "m1", atMs: NOW - MIN, cameMs: NOW - MIN },
    alone: null,
    sinceMs: NOW - MIN,
    dueMs: NOW + 29 * MIN,
    setAside: false,
    urgent: false,
    assigneeId: null,
  };
  it("tells the person who has the conversation, and everybody once they are late", () => {
    const mine = { ...thread, assigneeId: "ana" };
    expect(messageNews([mine], NOW - 2 * MIN, NOW)[0]).toMatchObject({
      kind: "message_new",
      only: ["ana"],
    });
    expect(messageNews([thread], NOW - 2 * MIN, NOW)[0]!.only).toBeNull();
    expect(messageNews([mine], NOW, NOW + 10 * MIN)).toEqual([]);
    expect(messageNews([mine], NOW + 28 * MIN, NOW + 30 * MIN)[0]).toMatchObject({
      kind: "message_waiting",
      only: null,
      facts: { at: new Date(NOW - MIN).toISOString() },
    });
    expect(messageNews([mine], NOW + 30 * MIN, NOW + 32 * MIN)).toEqual([]);
    // put off until tomorrow: nobody is late
    const off = { ...mine, setAside: true };
    expect(messageNews([off], NOW + 28 * MIN, NOW + 30 * MIN)).toEqual([]);
    // it only came in when an answer was late already: ana has a moment before the others hear of it
    const old = { ...mine, dueMs: NOW - 5 * MIN };
    expect(messageNews([old], NOW - 2 * MIN, NOW)).toMatchObject([
      { kind: "message_new", only: ["ana"] },
    ]);
    expect(messageNews([old], NOW + 8 * MIN, NOW + 9 * MIN)).toMatchObject([
      { kind: "message_waiting", only: null },
    ]);
  });

  it("hears of a message although the clock of the database is ahead", () => {
    const ahead = { ...thread, message: { id: "m1", atMs: NOW, cameMs: NOW + 900 } };
    expect(kinds(messageNews([ahead], NOW - 2 * MIN, NOW))).toEqual(["message_new"]);
  });

  it("does not lose the late answer when nobody looked for half an hour", () => {
    const news = messageNews([thread], NOW - 2 * MIN, NOW + 40 * MIN);
    expect(kinds(news)).toEqual(["message_new", "message_waiting"]);
    // one line for whoever hears of both
    const ana: NoticePerson = { id: "ana", can: () => true };
    expect(kinds(tellings(news, [ana])[0]!.news)).toEqual(["message_waiting"]);
  });

  describe("where a place answers by itself", () => {
    const decided = (
      state: AnswerOutcome | null,
      over: Partial<AnsweredAlone> = {},
    ): WaitingThread => ({
      ...thread,
      alone: {
        ...{ state, atMs: state === null ? null : NOW, goesMs: null, byPerson: false },
        ...over,
      },
    });
    const at = (r: WaitingThread, since: number, now: number) => messageNews([r], since, now);

    it("rings for what it leaves to people, once it has", () => {
      const open = decided(null);
      expect(at(open, NOW - 2 * MIN, NOW)).toEqual([]);
      const left = decided("left");
      expect(at(left, NOW - 2 * MIN, NOW)).toMatchObject([
        { kind: "message_new", key: "message:m1", only: null },
      ]);
      expect(at({ ...left, assigneeId: "ana" }, NOW - 2 * MIN, NOW)[0]!.only).toEqual(["ana"]);
      expect(at(left, NOW, NOW + MIN)).toEqual([]);
      expect(at(left, NOW + 28 * MIN, NOW + 29 * MIN)[0]!.kind).toBe("message_waiting");
    });

    it("rings for a message nobody looked at in time", () => {
      const open = decided(null);
      expect(at(open, NOW - MIN, NOW + MIN)).toEqual([]);
      const [n] = at(open, NOW + MIN, NOW + 2 * MIN);
      expect(n).toMatchObject({ kind: "message_new", key: "message:m1" });
      expect(n!.needsNobody).toBeUndefined();
    });

    it("does not wait for what cannot wait", () => {
      const now = { ...decided(null), urgent: true };
      expect(at(now, NOW - 2 * MIN, NOW)).toMatchObject([{ key: "message:m1", urgent: true }]);
      // and does not say it twice when it is left to people a moment later
      const left = { ...decided("left"), urgent: true };
      expect(at(left, NOW - 2 * MIN, NOW)[0]!.key).toBe("message:m1");
    });

    it("is silent about an answer that goes out in time, except for whoever wants to hear", () => {
      const goes = decided("waiting", { goesMs: NOW + 4 * MIN });
      const [n] = at(goes, NOW - 2 * MIN, NOW);
      expect(n).toMatchObject({
        needsNobody: true,
        facts: { messageId: "m1", goes: new Date(NOW + 4 * MIN).toISOString() },
      });
      const all = { can: () => true };
      const people: NoticePerson[] = [
        { ...all, id: "ana" },
        { ...all, id: "bo", settings: { everyMessage: true } },
        { ...all, id: "cy", settings: { everyMessage: false } },
      ];
      expect(tellings([n!], people).map((x) => x.person.id)).toEqual(["bo"]);
      // left to them after all: news to everybody, also to whoever heard that it goes by itself
      const [left] = at(decided("left"), NOW - 2 * MIN, NOW);
      expect(tellings([left!], people).map((x) => x.person.id)).toEqual(["ana", "bo", "cy"]);
      expect(left!.key).not.toBe(n!.key);
    });

    it("tells of an answer that goes out too late to be in time, and when", () => {
      const goes = decided("waiting", { goesMs: NOW + 9 * HOUR });
      const [n] = at(goes, NOW - 2 * MIN, NOW);
      expect(n!.needsNobody).toBeUndefined();
      expect(n!.facts.goes).toBe(new Date(NOW + 9 * HOUR).toISOString());
      // they know since when and until when: no second word about it at half past nine
      expect(at(goes, NOW + 28 * MIN, NOW + 30 * MIN)).toEqual([]);
      // it should have gone out by now
      expect(at(goes, NOW + 9 * HOUR, NOW + 9 * HOUR + 2 * MIN)).toEqual([]);
      expect(at(goes, NOW + 9 * HOUR + 2 * MIN, NOW + 9 * HOUR + 3 * MIN)).toMatchObject([
        { kind: "message_waiting", only: null },
      ]);
      // let go again when an answer was late already: it is on its way
      const again = { ...decided("waiting", { goesMs: NOW + MIN }), dueMs: NOW - HOUR };
      expect(at(again, NOW - 2 * MIN, NOW)[0]!.needsNobody).toBe(true);
    });

    it("says nothing to people about what one of them has done", () => {
      const window = [NOW - 2 * MIN, NOW] as const;
      expect(at(decided("stopped", { byPerson: true }), ...window)).toEqual([]);
      // the place stopped answering by itself: what waited is theirs
      expect(at(decided("stopped"), ...window)).toMatchObject([{ key: "message:m1" }]);
      for (const state of ["sent", "closed", "passed"] as const)
        expect(at(decided(state), ...window)).toEqual([]);
    });

    it("never leaves a guest without anybody who heard of them", () => {
      fc.assert(
        fc.property(
          fc.constantFrom<AnswerOutcome | null>(null, "waiting", "left", "stopped"),
          fc.integer({ min: 0, max: 3 * 60 }),
          fc.integer({ min: 1, max: 12 * 60 }),
          fc.boolean(),
          (state, afterS, goesIn, urgent) => {
            const atMs = NOW + afterS * 1_000;
            const r: WaitingThread = {
              ...decided(state, {
                atMs: state === null ? null : atMs,
                goesMs: state === "waiting" ? atMs + goesIn * MIN : null,
              }),
              urgent,
            };
            // a look every minute until everything is over, and the answer never goes out
            const heard = Array.from({ length: 13 * 60 }, (_, i) => NOW + (i - 1) * MIN)
              .flatMap((now) => at(r, now - 3 * MIN, now))
              .filter((n) => !n.needsNobody);
            expect(heard.length).toBeGreaterThan(0);
            const first = Math.min(...heard.map((n) => n.atMs));
            // nobody is later to hear of it than half an hour, or the time it was to go out
            const latest = state === "waiting" ? atMs + goesIn * MIN + 4 * MIN : NOW + 4 * MIN;
            expect(first).toBeLessThanOrEqual(Math.max(latest, NOW + 34 * MIN));
          },
        ),
        { numRuns: 60 },
      );
    });
  });
});

describe("money, reviews and channels", () => {
  const paid = {
    id: "pay1",
    bookingId: "b1",
    propertyId: "p1",
    from: "2027-02-12",
    to: "2027-02-15",
    minor: 60_700,
    currency: "EUR",
    atMs: NOW,
  };
  it("does not say again what the new booking already said", () => {
    expect(paymentNews([{ ...paid, bookedMs: NOW - 5 * MIN }])).toEqual([]);
    expect(kinds(paymentNews([{ ...paid, bookedMs: NOW - HOUR }]))).toEqual(["payment_in"]);
    expect(paymentNews([{ ...paid, minor: -100, bookedMs: 0 }])).toEqual([]);
  });
  it("tells the first refusal and the last one", () => {
    const card = (tries: number, refusal: string, link = false) =>
      refusedCardNews([{ ...paid, tries, refusal, link, deposit: false }]).map((n) => n.facts.why);
    expect(card(1, "insufficient_funds")).toEqual(["again"]);
    expect(card(1, "insufficient_funds", true)).toEqual(["link"]);
    expect(card(2, "insufficient_funds")).toEqual([]);
    expect(card(6, "insufficient_funds")).toEqual(["last"]);
    // nobody says "tomorrow" of a card that has expired
    expect(card(1, "expired_card")).toEqual(["last"]);
    expect(card(1, "expired_card", true)).toEqual(["link"]);
    // a deposit is tried once, and it is not a payment that is missing
    const deposit = refusedCardNews([
      { ...paid, tries: 1, refusal: "insufficient_funds", link: false, deposit: true },
    ]);
    expect(deposit.map((n) => n.facts.why)).toEqual(["deposit"]);
  });
  it("tells a payment that went back, and again when the bank returns it", () => {
    const back = (byHand: boolean) => returnedNews([{ ...paid, twice: false, byHand }])[0]!;
    expect(back(false).facts).toMatchObject({ why: "gone" });
    expect(back(true).facts).toMatchObject({ why: "gone", byHand: true });
    expect(back(true).key).not.toBe(back(false).key);
  });
  it("tells once that money did not reach a guest, and what it was", () => {
    const stuck = (of: "refund" | "deposit", silent = false) =>
      stuckRefundNews([{ ...paid, id: "alert1", of, silent }])[0]!;
    expect(stuck("refund")).toMatchObject({
      kind: "refund_refused",
      subjectId: "alert1",
      facts: { bookingId: "b1", minor: 60_700, currency: "EUR", why: "refund" },
    });
    expect(stuck("deposit").facts.why).toBe("deposit");
    // whatever it was, somebody has to look before anything is sent again
    expect(stuck("deposit", true).facts.why).toBe("silent");
    expect(stuck("refund").key).toBe(stuck("refund", true).key);
    expect(rightFor("refund_refused")).toBe("folio:update");
  });
  it("ignores the old reviews an import brings", () => {
    const review = {
      id: "v1",
      propertyId: "p1",
      bookingId: null,
      channel: "AirBNB",
      rating: 10,
      hidden: false,
      atMs: NOW,
    };
    expect(reviewNews([{ ...review, writtenMs: NOW - 20 * 24 * HOUR }], NOW)).toEqual([]);
    expect(reviewNews([{ ...review, writtenMs: NOW - HOUR }], NOW)[0]!.facts.rating).toBe(10);
    const hidden = reviewNews([{ ...review, hidden: true, writtenMs: NOW }], NOW)[0]!;
    expect(hidden.facts).toMatchObject({ why: "hidden" });
    expect(hidden.facts.rating).toBeUndefined();
  });
  it("names what is wrong with a channel once a day", () => {
    const trouble = (type: string, atMs = NOW) =>
      channelNews([
        {
          id: `e${String(atMs)}`,
          type,
          connectionId: "c1",
          propertyId: "p1",
          channel: "AirBNB",
          endsOn: "2027-01-20",
          atMs,
        },
      ]);
    expect(trouble("disconnect_channel")[0]).toMatchObject({
      kind: "channel_stopped",
      facts: { why: "off" },
    });
    expect(trouble("oauth_expired", NOW + HOUR)[0]!.key).toBe(
      trouble("credentials_invalid")[0]!.key,
    );
    expect(trouble("property_removal_warning")[0]).toMatchObject({
      kind: "channel_ending",
      subjectId: "p1",
      facts: { why: "place", at: "2027-01-20" },
    });
    expect(trouble("sync_warning")).toEqual([]);
    expect(syncNews([{ alertId: "a", propertyId: "p1", failed: 0, atMs: NOW }])).toEqual([]);
  });
  it("does not wait with a calendar that cannot be read: nobody would notice", () => {
    expect(
      unreadableNews([{ alertId: "a1", propertyId: "p1", linkId: "l1", atMs: NOW }]),
    ).toMatchObject([{ kind: "calendar_unreadable", urgent: true, facts: { linkId: "l1" } }]);
    expect(rightFor("calendar_unreadable")).toBe("channel:update_settings");
  });
});

const clean: GivenClean = {
  id: "c1",
  propertyId: "p1",
  unitId: "u1",
  clean: { date: "2027-01-08", from: "11:00", to: "15:00" },
  sameDay: true,
  state: "assigned",
  assigneeId: "ana",
  assignedBy: "maya",
  byItself: false,
  told: null,
  zone: "Europe/Lisbon",
};
const told = (over: Partial<Told> = {}): Told => ({
  who: "ana",
  date: "2027-01-08",
  from: "11:00",
  to: "15:00",
  sameDay: true,
  ...over,
});

describe("somebody's own cleans", () => {
  const look = (over: Partial<GivenClean>) => ownCleanNews([{ ...clean, ...over }], NOW);

  it("tells what is theirs now, what moved, and what is not theirs any more", () => {
    expect(kinds(look({}).news)).toEqual(["clean_given"]);
    expect(look({ told: told() })).toEqual({ news: [], told: [] });
    expect(look({ told: told({ date: "2027-01-07" }) }).news[0]).toMatchObject({
      kind: "clean_changed",
      only: ["ana"],
      facts: { wasClean: { date: "2027-01-07", from: "11:00", to: "15:00" } },
    });
    const passed = look({ told: told({ who: "rui" }) }).news;
    expect(passed.map((n) => [n.kind, n.only, n.facts.why])).toEqual([
      ["clean_gone", ["rui"], "other"],
      ["clean_given", ["ana"], undefined],
    ]);
    expect(look({ state: "cancelled", told: told() }).news[0]!.facts.why).toBe("unneeded");
    expect(look({ state: "planned", assigneeId: null, told: told() }).news[0]!.facts.why).toBe(
      "taken",
    );
  });

  it("does not tell people what they did themselves, only what happened to it since", () => {
    const by = (over: Partial<GivenClean>) => look({ assignedBy: "ana", ...over }).news[0]!.by;
    expect(by({})).toBe("ana");
    expect(by({ state: "planned", assigneeId: null, told: told() })).toBe("ana");
    // the guest left a day later, or never came: nobody here decided that
    expect(by({ told: told({ date: "2027-01-07" }) })).toBeNull();
    expect(by({ state: "cancelled", told: told() })).toBeNull();
  });

  it("does not wake anybody for a clean that no longer matters", () => {
    const old = { date: "2027-01-02", from: "11:00", to: "15:00" };
    expect(look({ clean: old }).news).toEqual([]);
    expect(look({ state: "cancelled", told: told({ date: "2027-01-02" }) }).news).toEqual([]);
    // the next guest comes the same day after all: the board shows it, the hours are the same
    expect(look({ told: told({ sameDay: false }) }).news).toEqual([]);
  });

  it("says two weeks ahead what comes by itself to whoever cleans there regularly (CLN-3)", () => {
    const itself = { assignedBy: null, byItself: true };
    const at = (date: string) => ({ date, from: "11:00", to: "15:00" });
    const far = "2027-01-20";
    expect(kinds(look(itself).news)).toEqual(["clean_given"]);
    expect(kinds(look({ ...itself, clean: at("2027-01-19") }).news)).toEqual(["clean_given"]);
    // later ones stand on their page, and a move or an end among them is no news either
    const quiet = look({ ...itself, clean: at(far) });
    expect(quiet).toEqual({ news: [], told: [{ id: "c1", told: told({ date: far }) }] });
    expect(look({ ...itself, state: "cancelled", told: told({ date: far }) }).news).toEqual([]);
    expect(
      look({ ...itself, state: "planned", assigneeId: null, told: told({ date: far }) }).news,
    ).toEqual([]);
    // until it comes close, or somebody decides it
    expect(kinds(look({ ...itself, told: told({ date: far }) }).news)).toEqual(["clean_changed"]);
    expect(kinds(look({ clean: at(far) }).news)).toEqual(["clean_given"]);
    expect(kinds(look({ state: "cancelled", told: told({ date: far }) }).news)).toEqual([
      "clean_gone",
    ]);
  });

  it("does not tell whoever plans the cleans of one that came by itself: they know the booking", () => {
    const { news } = look({ assignedBy: null, byItself: true });
    const hears = (...rights: string[]) =>
      tellings(news, [{ id: "ana", can: (right: string) => rights.includes(right) }]).length;
    expect([hears(), hears("turnover:assign")]).toEqual([1, 0]);
  });

  it("cannot wait when the clean starts within hours", () => {
    const at = (date: string, from: string) =>
      look({ clean: { date, from, to: "23:00" } }).news[0]!.urgent;
    expect(at("2027-01-05", "15:00")).toBe(true);
    expect(at("2027-01-05", "20:00")).toBe(false);
    expect(at("2027-01-06", "09:00")).toBe(false);
    expect(
      ownCleanNews(
        [{ ...clean, clean: { date: "2027-01-06", from: "09:00", to: "12:00" } }],
        NOW + 14 * HOUR,
      ).news[0]!.urgent,
    ).toBe(true);
  });

  it("knows after a look what everybody was told, so the next look says nothing", () => {
    const who = fc.constantFrom("ana", "rui", null);
    const row = fc.record({
      state: fc.constantFrom("planned", "assigned", "accepted", "cancelled"),
      assigneeId: who,
      date: fc.constantFrom("2027-01-04", "2027-01-05", "2027-01-06", "2027-01-20"),
      from: fc.constantFrom("10:00", "11:00"),
      sameDay: fc.boolean(),
      byItself: fc.boolean(),
      was: fc.option(
        fc.record({
          who: fc.constantFrom("ana", "rui"),
          date: fc.constantFrom("2027-01-05", "2027-01-20"),
        }),
        { nil: null },
      ),
    });
    fc.assert(
      fc.property(row, (r) => {
        const given: GivenClean = {
          ...clean,
          state: r.state,
          assigneeId: r.assigneeId,
          clean: { date: r.date, from: r.from, to: "15:00" },
          sameDay: r.sameDay,
          byItself: r.byItself,
          told: r.was ? told({ who: r.was.who, date: r.was.date }) : null,
        };
        const first = ownCleanNews([given], NOW);
        const next = { ...given, told: first.told[0] ? first.told[0].told : given.told };
        expect(ownCleanNews([next], NOW)).toEqual({ news: [], told: [] });
        // whoever had it and has it no longer hears so, unless it is over or went by itself weeks ahead
        const lost =
          r.was &&
          !(r.byItself && r.was.date === "2027-01-20") &&
          (r.assigneeId !== r.was.who || !["assigned", "accepted"].includes(r.state));
        expect(first.news.some((n) => n.kind === "clean_gone")).toBe(!!lost);
      }),
    );
  });
});

describe("the evening before (CLN-3)", () => {
  /** A clean of tomorrow, which has to be done by an hour; without one, the whole day will do. */
  const ahead = (
    id: string,
    over: { who?: string; date?: string; to?: string } = {},
  ): CleanAhead => {
    const { who = "ana", date = "2027-01-06", to = "23:59" } = over;
    const at = { id, propertyId: `p-${id}`, unitId: `u-${id}` };
    return {
      ...at,
      ...{ who, clean: { date, from: "11:00", to }, sameDay: to !== "23:59" },
      job: {
        ...{ ...at, date, windowFrom: "11:00", windowTo: to, minutes: 90 },
        ...{ town: "Lisbon", lat: null, lng: null },
      },
    };
  };

  it("is one message for each person, with their day in the order of their page", () => {
    const news = eveningNews(
      [ahead("late"), ahead("rui", { who: "rui" }), ahead("first", { to: "13:30" })],
      NOW,
    );
    expect(news.map((n) => [n.only, n.facts.cleans])).toEqual([
      [["ana"], ["first", "late"]],
      [["rui"], ["rui"]],
    ]);
    expect(news[0]).toMatchObject({
      kind: "cleans_tomorrow",
      // the first one of the day is what it is about
      subjectId: "first",
      propertyId: "p-first",
      facts: { unitId: "u-first", clean: { date: "2027-01-06", from: "11:00", to: "13:30" } },
      urgent: false,
      key: "tomorrow:2027-01-06",
      by: null,
    });
    expect(eveningNews([], NOW)).toEqual([]);
  });

  it("says it once when a clean of tomorrow is given to them in the evening", () => {
    const everybody: NoticePerson[] = ["ana", "rui"].map((id) => ({ id, can: () => false }));
    const given = ["a", "b", "c"].map((id) => ({
      ...{ ...clean, id, clean: { date: "2027-01-06", from: "11:00", to: "15:00" } },
    }));
    const other = { ...clean, id: "d" };
    const news = [
      ...ownCleanNews([...given, other], NOW).news,
      ...eveningNews(
        given.map(({ id }) => ahead(id)),
        NOW,
      ),
    ];
    const [hers] = tellings(news, everybody);
    expect(hers!.news.map((n) => [n.kind, n.subjectId])).toEqual([
      ["clean_given", "d"],
      ["cleans_tomorrow", "a"],
    ]);
  });

  it("leaves nothing out and says nothing twice, whoever has what", () => {
    const row = fc.record({
      who: fc.constantFrom("ana", "rui", "zé"),
      date: fc.constantFrom("2027-01-06", "2027-01-07"),
      to: fc.constantFrom("13:30", "16:00", "23:59"),
    });
    fc.assert(
      fc.property(fc.array(row, { maxLength: 12 }), (rows) => {
        const all = rows.map((r, i) => ahead(`c${String(i)}`, r));
        const news = eveningNews(all, NOW);
        expect(news.flatMap((n) => n.facts.cleans ?? []).sort()).toEqual(
          all.map((r) => r.id).sort(),
        );
        const told = news.map((n) => `${n.only![0]!} ${n.key}`);
        expect(new Set(told).size).toBe(told.length);
        for (const n of news)
          for (const id of n.facts.cleans!) {
            const r = all.find((x) => x.id === id)!;
            expect([r.who, r.clean.date]).toEqual([n.only![0], n.facts.clean!.date]);
          }
      }),
    );
  });
});

describe("who hears it", () => {
  const person = (id: string, ...rights: string[]): NoticePerson => ({
    id,
    can: (right, propertyId) => rights.includes(right) && propertyId !== "elsewhere",
  });
  const maya = person(
    "maya",
    "booking:modify",
    "turnover:assign",
    "property:update",
    "booking:check_in_out",
    "maintenance:assign",
    "block:manage",
  );
  const ines = person("ines", "turnover:assign", "booking:check_in_out", "maintenance:assign");
  const ana = person("ana", "turnover:read_own");
  const people = [maya, ines, ana];
  const told = (news: News[]) =>
    tellings(news, people).map((t) => [t.person.id, kinds(t.news)] as const);

  it("offers in the settings what somebody can hear of", () => {
    expect(topicsFor(maya, [])).toEqual([
      "bookings",
      "requests",
      "cleaning",
      "ready",
      "problems",
      "owners",
      "my_work",
    ]);
    expect(topicsFor(ana, [])).toEqual(["my_work"]);
    // the refused payout of an owner is money news too, for whoever pays
    expect(topicsFor(person("f", "payout:execute"), [])).toEqual(["money", "my_work"]);
    // access to one place only is enough for its topics
    const local = {
      can: (right: string, at: string | null) => right === "booking:modify" && at === "p7",
    };
    expect(topicsFor(local, ["p7"])).toEqual(["bookings", "requests", "my_work"]);
    expect(topicsFor(local, [])).toEqual(["my_work"]);
  });

  it("tells whoever can act on it, and nobody else", () => {
    expect(told(bookingNews([booking()], NOW))).toEqual([["maya", ["booking_new"]]]);
    expect(told(bookingNews([booking({ propertyId: "elsewhere" })], NOW))).toEqual([]);
    expect(
      told(
        ownerBlockNews([
          {
            id: "x",
            propertyId: "p1",
            unitId: null,
            from: "2027-02-01",
            to: "2027-02-03",
            atMs: NOW,
            by: "o",
          },
        ]),
      ),
    ).toEqual([["maya", ["owner_blocked"]]]);
  });

  const finished = {
    zone: "Europe/Lisbon",
    doneMs: NOW,
    doneBy: "ana",
    next: { date: "2027-01-05", time: "15:00" },
  };
  it("says that a place is ready when somebody arrives there today", () => {
    const next = (date: string | null) =>
      readyNews([{ ...clean, ...finished, next: date ? { date, time: "15:00" } : null }]);
    expect(next("2027-01-05")).toHaveLength(1);
    expect(next("2027-01-06")).toEqual([]);
    expect(next(null)).toEqual([]);
  });

  it("never tells people what they did themselves", () => {
    const ready = (doneBy: string) => readyNews([{ ...clean, ...finished, doneBy }]);
    expect(told(ready("ana")).map((x) => x[0])).toEqual(["maya", "ines"]);
    expect(told(ready("ines")).map((x) => x[0])).toEqual(["maya"]);
    expect(told(ownCleanNews([{ ...clean, assignedBy: "ana" }], NOW).news)).toEqual([]);
    expect(
      told(
        problemNews([
          {
            id: "i",
            propertyId: "p1",
            unitId: null,
            via: "cleaner",
            severity: "high",
            reportedBy: "maya",
            bookingId: null,
            threadId: null,
            atMs: NOW,
          },
        ]),
      ),
    ).toEqual([["ines", ["problem_reported"]]]);
  });

  it("says that a repair is done to whoever gives them out, each time it is done", () => {
    const done = (by: string, atMs = NOW) =>
      doneRepairNews([
        { id: "i", propertyId: "p1", unitId: null, by, minor: 4500, currency: "EUR", atMs },
      ]);
    expect(told(done("ana"))).toEqual([
      ["maya", ["repair_done"]],
      ["ines", ["repair_done"]],
    ]);
    expect(told(done("ines")).map((x) => x[0])).toEqual(["maya"]);
    expect(done("ana")[0]!.key).not.toBe(done("ana", NOW + MIN)[0]!.key);
  });

  it("asks the coordinator first, then everybody, for a changeover nobody has", () => {
    const open = (level: string) => openCleanNews([{ ...clean, level, arrives: "15:00" }], NOW);
    expect(told(open("coordinator")).map((x) => x[0])).toEqual(["ines"]);
    expect(told(open("property_manager")).map((x) => x[0])).toEqual(["maya", "ines"]);
    // a host alone is their own coordinator
    expect(tellings(open("coordinator"), [maya, ana]).map((t) => t.person.id)).toEqual(["maya"]);
  });

  it("tells who gives out the cleans that somebody cannot, and everybody when it is near (CLN-5)", () => {
    const no = (over: Partial<Parameters<typeof declinedNews>[0][number]> = {}) =>
      declinedNews([{ ...clean, zone: "Europe/Lisbon", by: "ana", atMs: NOW - MIN, ...over }], NOW);
    const on = (date: string) => no({ clean: { ...clean.clean, date } });
    expect(no()[0]).toMatchObject({ urgent: false, facts: { by: "ana", clean: clean.clean } });
    expect(told(no()).map((x) => x[0])).toEqual(["ines"]);
    expect(on("2027-01-05")[0]!.urgent).toBe(true);
    expect(told(on("2027-01-05")).map((x) => x[0])).toEqual(["maya", "ines"]);
    // whoever says no themselves knows it, and a day that is over needs nobody
    expect(told(no({ by: "ines" })).map((x) => x[0])).toEqual(["maya"]);
    expect(on("2027-01-04")).toEqual([]);
  });

  it("makes one line of an import, and one of a week of cleans", () => {
    const many = Array.from({ length: 5 }, (_, i) =>
      booking({
        revisionId: `r${String(i)}`,
        bookingId: `b${String(i)}`,
        channel: i < 3 ? "AirBNB" : "direct",
        from: i === 0 ? "2027-01-05" : "2027-02-12",
      }),
    );
    const [mine] = tellings(bookingNews(many, NOW), people);
    expect(mine!.news).toHaveLength(1);
    expect(mine!.news[0]).toMatchObject({
      kind: "bookings_new",
      urgent: true,
      facts: {
        count: 5,
        each: [
          ["AirBNB", 3],
          [null, 2],
        ],
      },
    });
    // somebody who sees only one of the places hears of that one alone
    const one = tellings(
      bookingNews(
        [...many.slice(0, 1), ...many.slice(1).map((b) => ({ ...b, propertyId: "elsewhere" }))],
        NOW,
      ),
      people,
    );
    expect(kinds(one[0]!.news)).toEqual(["booking_new"]);

    const week = ["2027-01-09", "2027-01-07", "2027-01-08"].map((date, i) => ({
      ...clean,
      id: `c${String(i)}`,
      clean: { ...clean.clean, date },
    }));
    const [hers] = tellings(ownCleanNews(week, NOW).news, people);
    expect(hers!.news).toEqual([
      expect.objectContaining({
        kind: "cleans_given",
        facts: expect.objectContaining({ count: 3, clean: week[1]!.clean }) as unknown,
      }),
    ]);
    // somebody else cleans there from now on
    const gone = week.map((c) => ({
      ...{ ...c, state: "planned", assigneeId: null },
      told: { who: "ana", ...c.clean, sameDay: true },
    }));
    expect(tellings(ownCleanNews(gone, NOW).news, people)[0]!.news).toMatchObject([
      { kind: "cleans_gone", facts: { count: 3, clean: week[1]!.clean } },
    ]);
  });

  it("knows the right every kind needs", () => {
    for (const kind of Object.keys(NOTICE_KINDS) as NoticeKind[])
      expect(rightFor(kind) === null, kind).toBe(NOTICE_KINDS[kind] === "my_work");
    expect(
      told(
        repairNews(
          [
            {
              id: "i",
              propertyId: "p1",
              unitId: null,
              assigneeId: "ana",
              assignedBy: "maya",
              severity: "normal",
            },
          ],
          NOW,
        ),
      ),
    ).toEqual([["ana", ["repair_given"]]]);
  });
});
