import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ISOLATE } from "../mail/html.js";
import { LINK_LANGUAGES } from "../mail/types.js";
import { channelTitle } from "../channels/names.js";
import {
  afterQuiet,
  DEFAULT_NOTICE_SETTINGS,
  askChat,
  dayChat,
  firstWords,
  groupPushes,
  inPublic,
  isQuiet,
  MAIL_AFTER_MS,
  MAIL_ALONE_AFTER_MS,
  manyText,
  MESSAGE_WAITS_MS,
  moreText,
  NOTICE_KINDS,
  NOTICE_TOPICS,
  NOTICE_WORDS,
  noticeMark,
  noticePath,
  openThread,
  noticeText,
  parseNoticeSettings,
  testText,
  whenToTell,
  ACTIVE_WAITS_MS,
  type Notice,
  type NoticeFacts,
  type NoticeKind,
  type NoticeNames,
  type NoticeWords,
} from "./index.js";
import { localTime } from "../shared/zone-time.js";

const LANGUAGES = LINK_LANGUAGES;
/** The sentences of the kinds: not the words shared by several, nor those a count chooses. */
const kindsOf = (w: NoticeWords): object =>
  Object.fromEntries(
    Object.entries(w).filter(
      ([k]) =>
        ![
          "someone",
          "topics",
          "many",
          "more",
          "mail",
          "test",
          "nights",
          "bookingsNew",
          "cleansGiven",
          "cleansGone",
          "dayCleans",
          "dayAnswers",
        ].includes(k),
    ),
  );
const NOW = Date.parse("2027-01-05T09:00:00Z");
const clean = { date: "2027-01-08", from: "11:00", to: "15:00" };
const loft = { place: "Alfama Loft", clean, sameDay: true, open: false };
const casa = {
  place: "Casa do Largo · 102",
  clean: { ...clean, to: "23:59" },
  sameDay: false,
  open: true,
};
const names = {
  place: "Alfama Loft",
  guest: "Camille L.",
  who: "Ana Marques",
  words: "The shower drips\nand the door sticks",
  zone: "Europe/Lisbon",
  cleans: [loft, casa],
} satisfies NoticeNames;
const stay = {
  bookingId: "b1",
  channel: "BookingCom",
  from: "2027-01-12",
  to: "2027-01-15",
  minor: 121_400,
  currency: "EUR",
} satisfies NoticeFacts;
/** The cleans of a day, two of them. */
const dayOf = (date: string): NoticeFacts => ({ clean: { ...clean, date }, cleans: ["c1", "c2"] });

/** One of every kind, with everything it can say, and every way it can happen. */
const EVERY: Record<NoticeKind, NoticeFacts[]> = {
  booking_new: [stay, { ...stay, channel: null }],
  bookings_new: [
    {
      count: 7,
      each: [
        ["AirBNB", 5],
        [null, 2],
      ],
    },
  ],
  booking_changed: [
    { ...stay, wasFrom: "2027-01-12", wasTo: "2027-01-14", wasMinor: 80_000 },
    { ...stay, wasMinor: 80_000 },
  ],
  booking_cancelled: [stay],
  booking_unplaced: [stay],
  booking_unread: [
    { channel: "BookingCom", from: "2027-01-12", to: "2027-01-15" },
    { channel: "BookingCom", from: "2027-01-12", to: "2027-01-15", why: "modified" },
    { channel: "BookingCom", from: "2027-01-12", to: "2027-01-15", why: "cancelled" },
    {},
  ],
  double_booked: [
    { bookingId: "b2", from: "2027-01-12", to: "2027-01-14" },
    { bookingId: "b2", from: "2027-01-12", to: "2027-01-14", why: "closed" },
    { bookingId: "b2", linkId: "l1", from: "2027-01-12", to: "2027-01-14" },
    { bookingId: null, linkId: "l1", from: "2027-01-12", to: "2027-01-14" },
  ],
  barred_guest: [
    { bookingId: "b1", from: "2027-01-12", to: "2027-01-15" },
    { bookingId: "b1", from: "2027-01-12", to: "2027-01-15", why: "name" },
  ],
  request_new: [
    { ...stay, why: "inquiry", at: "2027-01-06T10:00:00Z" },
    { ...stay, why: "reservation_request", at: "2027-01-06T10:00:00Z" },
    { ...stay, why: "alteration_request" },
  ],
  request_ending: [{ ...stay, at: "2027-01-05T12:00:00Z", threadId: "t1" }],
  message_new: [
    { threadId: "t1", channel: "AirBNB" },
    { threadId: "t1", channel: "AirBNB", goes: "2027-01-05T10:30:00Z" },
  ],
  message_waiting: [{ threadId: "t1", at: "2027-01-05T07:30:00Z" }],
  review_new: [
    { rating: 9.6, channel: "BookingCom" },
    { why: "hidden", channel: "AirBNB" },
  ],
  payment_in: [stay],
  card_refused: [
    { ...stay, why: "again" },
    { ...stay, why: "link" },
    { ...stay, why: "last" },
    { ...stay, why: "deposit" },
  ],
  payment_returned: [
    { ...stay, bookingId: null, why: "gone" },
    { ...stay, why: "twice" },
    { ...stay, bookingId: null, why: "gone", byHand: true },
  ],
  refund_refused: [
    { ...stay, why: "refund" },
    { ...stay, why: "deposit" },
    { ...stay, why: "silent" },
  ],
  payout_failed: [{ minor: 98_050, currency: "EUR", statementId: "s1" }],
  channel_stopped: [
    { channel: "AirBNB", why: "off" },
    { channel: "AirBNB", why: "listing" },
    { channel: "AirBNB", why: "refused" },
    { channel: "AirBNB", why: "gone" },
  ],
  channel_ending: [
    { channel: "BookingCom", why: "channel", at: "2027-01-20" },
    { why: "place", at: "2027-01-20" },
  ],
  sync_refused: [{ count: 3 }],
  calendar_unreadable: [{ linkId: "l1" }],
  changeover_open: [{ clean, time: "15:00" }],
  clean_declined: [
    { clean, by: "u1", sameDay: true },
    { clean, by: "u1" },
  ],
  place_ready: [{ clean, at: "2027-01-05T08:40:00Z", next: { date: "2027-01-05", time: "15:00" } }],
  problem_reported: [{ why: "cleaner" }, { why: "guest", threadId: "t1" }],
  repair_done: [{}, { minor: 4500, currency: "EUR" }],
  owner_blocked: [{ from: "2027-02-01", to: "2027-02-08" }],
  owner_dispute: [{ from: "2026-12-01" }],
  clean_given: [{ clean, sameDay: true }, { clean }],
  cleans_given: [
    { clean, count: 5 },
    { clean: { ...clean, to: "23:59" }, count: 2 },
  ],
  clean_changed: [{ clean, wasClean: { date: "2027-01-09", from: "11:00", to: "16:00" } }],
  clean_gone: [
    { clean, why: "unneeded" },
    { clean, why: "other" },
    { clean, why: "taken" },
  ],
  cleans_gone: [{ clean, count: 4 }],
  cleans_tomorrow: [dayOf("2027-01-06"), dayOf("2027-01-05"), dayOf("2027-01-08")],
  repair_given: [{}],
};
const every = (Object.keys(EVERY) as NoticeKind[]).flatMap((kind) =>
  EVERY[kind].map((facts): Notice => ({ kind, facts, subjectId: "s1" })),
);
/** Without the marks around values, and with the spaces French holds together as plain ones. */
const plain = (s: string): string =>
  s.replaceAll(ISOLATE.open, "").replaceAll(ISOLATE.close, "").replaceAll("\u00a0", " ");
/** Why a payout failed, where the reason is a code. */
const CODES = Object.keys(NOTICE_WORDS.en.payoutFailed.why);
const en = (n: Notice, who: Partial<NoticeNames> = {}) =>
  noticeText(n, { ...names, ...who }, "en", NOW);
const rosas = {
  name: "Rosa",
  date: clean.date,
  url: "https://app.example.com/cleaner/abc?date=2027-01-08",
};

describe("what a notice says", () => {
  it("has a title and a line for every kind, in every language, with nothing left open", () => {
    for (const locale of LANGUAGES)
      for (const n of every) {
        const text = noticeText(n, names, locale, NOW);
        const label = `${locale} ${n.kind} ${n.facts.why ?? ""}`;
        for (const line of [text.title, text.body]) {
          expect(line, label).not.toMatch(/[{}]|undefined|null|NaN|\bInvalid\b/);
          expect(line, label).toBe(line.trim());
          expect(plain(line), label).not.toMatch(/ {2}|\.\.|, ,|· ·|·$|^·|: *$/);
        }
        expect(text.title.length, label).toBeGreaterThan(3);
        expect(text.body.length, label).toBeGreaterThan(3);
        // the place is named, unless many places are meant or an owner's money
        if (!["bookings_new", "payout_failed"].includes(n.kind))
          expect(plain(`${text.title} ${text.body}`), label).toContain("Alfama Loft");
      }
  });

  it("still reads well when nobody knows the guest, the amount or the words", () => {
    const nobody: NoticeNames = { ...names, guest: null, who: null, words: null };
    for (const locale of LANGUAGES)
      for (const n of every) {
        const { minor: _m, currency: _c, wasMinor: _w, ...rest } = n.facts;
        const text = noticeText({ ...n, facts: rest }, nobody, locale, NOW);
        const label = `${locale} ${n.kind}`;
        expect(text.title.length, label).toBeGreaterThan(3);
        for (const line of [text.title, text.body])
          expect(plain(line), label).not.toMatch(/[{}]|undefined|null| {2}|· ·|·$|^·/);
      }
  });

  it("keeps names and words to itself on a screen that others can see", () => {
    for (const locale of LANGUAGES)
      for (const n of every) {
        const { title, body } = noticeText(n, inPublic(names), locale, NOW);
        const label = `${locale} ${n.kind}`;
        expect(plain(`${title} ${body}`), label).not.toMatch(/Camille|shower|door sticks/);
        expect(plain(title), label).not.toMatch(/: *$/);
        expect(plain(body), label).not.toMatch(/: *$|· ·|·$|^·/);
      }
    const say = (kind: NoticeKind, i = 0) =>
      noticeText({ kind, facts: EVERY[kind][i]!, subjectId: "s1" }, inPublic(names), "en", NOW);
    expect(say("message_new")).toEqual({
      title: "A guest · Alfama Loft",
      body: "Wrote a message.",
    });
    expect(plain(say("booking_new").body)).toMatch(/^A guest · 12–15 January/);
    // who it was may be said: a colleague, or whoever owns the place
    expect(plain(say("problem_reported").body)).toBe("Ana Marques");
  });

  it("uses every sentence there is", () => {
    const flat = (o: object): string[] =>
      Object.values(o).flatMap((v: unknown) =>
        typeof v === "string" ? [v] : flat(v as Record<string, unknown>),
      );
    for (const locale of LANGUAGES) {
      const w = NOTICE_WORDS[locale];
      const said = every
        .flatMap((n) =>
          [
            names,
            { ...names, words: null },
            inPublic(names),
            { ...names, cleans: [casa] },
            ...CODES.map((words) => ({ ...names, words })),
          ].map((x) => noticeText(n, x, locale, NOW)),
        )
        .flatMap((x) => [x.title, x.body])
        .concat(askChat(locale, { name: "Rosa", place: "Alfama Loft", clean, url: "https://x.y" }))
        .concat([loft, casa].map((c) => dayChat(locale, { ...rosas, cleans: [c] })))
        .map(plain)
        .join("\n");
      const ones = kindsOf(w);
      for (const sentence of flat(ones)) {
        // what stands before, between and after the values must appear as written
        for (const piece of sentence.split(/\{\w+\}/).map((x) => x.trim()))
          if (piece.length > 3) expect(said, `${locale}: ${sentence}`).toContain(piece);
      }
      // the same values in every language
      const values = (s: string): string[] =>
        [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();
      const english = flat(kindsOf(NOTICE_WORDS.en));
      flat(ones).forEach((s, i) =>
        expect(values(s), `${locale}: ${s}`).toEqual(values(english[i]!)),
      );
    }
  });

  it("says it like a person would", () => {
    const say = (kind: NoticeKind, i = 0) => en({ kind, facts: EVERY[kind][i]!, subjectId: "s1" });
    expect(say("booking_new")).toEqual({
      title: "New booking: Alfama Loft",
      body: "Camille L. · 12–15 January · 3 nights · €1,214 · Booking.com",
    });
    expect(say("booking_new", 1).body).toMatch(/€1,214 · direct$/);
    expect(say("bookings_new")).toEqual({
      title: "7 new bookings",
      body: "Airbnb 5 · direct 2",
    });
    expect(say("booking_changed").body).toBe(
      "Camille L. · 12–15 January instead of 12–14 January · €1,214 instead of €800",
    );
    expect(say("booking_changed", 1).body).toBe(
      "Camille L. · 12–15 January · €1,214 instead of €800",
    );
    expect(say("booking_cancelled").body).toBe(
      "Camille L. · 12–15 January · Booking.com. These nights are free again.",
    );
    expect(say("double_booked")).toEqual({
      title: "Booked twice: Alfama Loft",
      body: "12–14 January. Move one of the stays before the guests arrive.",
    });
    expect(say("double_booked", 1).body).toBe(
      "Camille L. · 12–14 January. The guest is still coming. Move the stay, or open the nights again.",
    );
    const site = (kind: NoticeKind, i = 0) =>
      en({ kind, facts: EVERY[kind][i]!, subjectId: "s1" }, { guest: null, who: "Vrbo" });
    expect(site("double_booked", 2).body).toBe(
      "12–14 January. One of the guests booked on Vrbo. Move the other one, or cancel the stay there.",
    );
    expect(site("double_booked", 3).body).toBe(
      "12–14 January. Two other sites sold the same nights. Cancel one of the stays there.",
    );
    expect(site("calendar_unreadable").title).toBe("The Vrbo calendar cannot be read: Alfama Loft");
    // whoever may see the name reads it on the reservation, not on a phone that lies on a table
    expect(say("barred_guest")).toEqual({
      title: "Booked by a guest you do not want back: Alfama Loft",
      body: "12–15 January. The reservation says why, and what you can do now.",
    });
    expect(say("barred_guest", 1)).toEqual({
      title: "Booked under the name of a guest you do not want back: Alfama Loft",
      body: "12–15 January. It may be somebody else. Compare the two on the reservation.",
    });
    expect(say("request_new")).toEqual({
      title: "Question before booking: Alfama Loft",
      body: "Camille L. · 12–15 January. Answer by Wed 6 Jan, 10:00.",
    });
    expect(say("request_ending").title).toBe("Answer by 12:00: Alfama Loft");
    expect(say("message_new")).toEqual({
      title: "Camille L. · Alfama Loft",
      body: "The shower drips and the door sticks",
    });
    expect(say("message_new", 1).body).toBe(
      "The shower drips and the door sticks · The answer goes out by itself at 10:30.",
    );
    expect(
      en({ kind: "message_new", facts: EVERY.message_new[1]!, subjectId: "s1" }, { words: null })
        .body,
    ).toBe("Sent a picture or a file. The answer goes out by itself at 10:30.");
    expect(say("message_waiting").body).toBe("Alfama Loft, since 07:30");
    expect(say("review_new").title).toBe("★★★★★ Alfama Loft");
    expect(say("review_new", 1).title).toBe("Camille L. reviewed Alfama Loft");
    expect(say("card_refused").body).toBe(
      "Camille L. · Alfama Loft · 12–15 January. We try again tomorrow.",
    );
    expect(say("payment_returned")).toEqual({
      title: "Payment sent back: €1,214",
      body: "Camille L. · Alfama Loft · 12–15 January. It came when the room had gone to somebody else, so nothing is booked.",
    });
    expect(say("payment_returned", 1).body).toMatch(/paid for twice\. The booking stands\.$/);
    expect(say("payment_returned", 2).title).toBe("Payment to send back: €1,214");
    expect(say("payment_returned", 2).body).toMatch(/would not return it/);
    expect(say("refund_refused")).toEqual({
      title: "Refund did not go through: €1,214",
      body: "Camille L. · Alfama Loft · 12–15 January. The guest still has it to come. Try again, or give it back another way.",
    });
    expect(say("refund_refused", 1).title).toBe("Deposit did not go back: €1,214");
    expect(say("refund_refused", 2)).toMatchObject({
      title: "Refund to check: €1,214",
      body: expect.stringMatching(/never said whether it went back/) as string,
    });
    const payout = (words: string) =>
      en({ kind: "payout_failed", facts: EVERY.payout_failed[0]!, subjectId: "s1" }, { words });
    expect(payout("account_closed")).toEqual({
      title: "The payout to Ana Marques failed",
      body: "€980.50 · The owner's bank account is closed.",
    });
    expect(payout("No such account").body).toBe("€980.50 · No such account");
    expect(payout("err_4711").body).toBe("€980.50");
    expect(say("changeover_open").body).toBe(
      "Fri 8 Jan: one guest leaves, the next comes at 15:00.",
    );
    const no = (words: string | null, i = 0) =>
      en({ kind: "clean_declined", facts: EVERY.clean_declined[i]!, subjectId: "s1" }, { words });
    expect(no("My child is ill")).toEqual({
      title: "Ana Marques cannot clean Alfama Loft",
      body: "Fri 8 Jan, 11:00–15:00 · My child is ill. The next guest comes the same day. Nobody has it now.",
    });
    expect(no(null, 1).body).toBe("Fri 8 Jan, 11:00–15:00. Nobody has it now.");
    expect(say("place_ready").body).toBe(
      "Ana Marques finished at 08:40 · next guest Tue 5 Jan, 15:00",
    );
    expect(say("problem_reported", 1).body).toBe(
      "Camille L.: The shower drips and the door sticks",
    );
    expect(say("clean_given").body).toBe(
      "Fri 8 Jan, 11:00–15:00. The next guest comes the same day.",
    );
    // nobody comes that day
    expect(say("cleans_given", 1).body).toBe("First: Alfama Loft, Fri 8 Jan, from 11:00");
    expect(say("cleans_gone")).toMatchObject({
      title: "4 cleans are no longer yours",
      body: "First: Alfama Loft, Fri 8 Jan, 11:00–15:00",
    });
    expect(say("clean_changed").body).toBe(
      "Now Fri 8 Jan, 11:00–15:00. It was Sat 9 Jan, 11:00–16:00.",
    );
  });

  it("reads an hour on the clock of the place, and names the day when it is not today", () => {
    const at = (iso: string, zone: string) =>
      en({ kind: "message_waiting", facts: { at: iso }, subjectId: "t" }, { zone }).body;
    expect(at("2027-01-05T08:30:00Z", "Africa/Tunis")).toBe("Alfama Loft, since 09:30");
    expect(at("2027-01-04T23:30:00Z", "Europe/Lisbon")).toBe("Alfama Loft, since Mon 4 Jan, 23:30");
    expect(at("2027-01-04T23:30:00Z", "Africa/Tunis")).toBe("Alfama Loft, since 00:30");
  });

  it("counts in Arabic the six ways it needs", () => {
    const n = (count: number) =>
      plain(
        noticeText({ kind: "bookings_new", facts: { count }, subjectId: "x" }, names, "ar", NOW)
          .title,
      );
    expect([1, 2, 5, 11, 100].map(n)).toEqual([
      "حجز جديد",
      "حجزان جديدان",
      "5 حجوزات جديدة",
      "11 حجزًا جديدًا",
      "100 حجز جديد",
    ]);
  });

  it("shortens somebody's words between two words, on one line", () => {
    expect(firstWords("Hello\n\nthere")).toBe("Hello there");
    const long = "We would love to stay a little longer, ".repeat(8);
    const cut = firstWords(long);
    expect(cut.length).toBeLessThanOrEqual(161);
    expect(cut).toMatch(/[a-z]…$/);
    expect(firstWords("x".repeat(400))).toHaveLength(161);
  });

  it("sums up several on a phone, and in a subject", () => {
    expect(manyText(["bookings", "messages", "bookings"], "en")).toEqual({
      title: "3 new things",
      body: "Bookings 2 · Messages 1",
    });
    expect(plain(manyText(["bookings", "messages"], "ar").title)).toBe("شيئان جديدان");
    expect(moreText("New booking: Alfama Loft", 0, "en")).toBe("New booking: Alfama Loft");
    expect(moreText("New booking: Alfama Loft", 3, "en")).toBe(
      "New booking: Alfama Loft, and 3 more",
    );
    expect(moreText("Nouvelle réservation : Alfama Loft", 1, "fr")).toBe(
      "Nouvelle réservation : Alfama Loft, et 1 autre",
    );
    for (const locale of LANGUAGES) expect(testText(locale).title).not.toBe("");
  });

  it("left nothing in English for whoever reads another language", () => {
    const lines = (o: unknown): string[] =>
      typeof o === "string" ? [o] : Object.values(o as object).flatMap(lines);
    const words = (x: string) => x.replace(/\{\w+\}/g, "").match(/\p{L}+/gu)?.length ?? 0;
    const english = new Set(lines(NOTICE_WORDS.en).filter((x) => words(x) > 1));
    for (const locale of LANGUAGES)
      if (locale !== "en")
        expect(lines(NOTICE_WORDS[locale]).filter((x) => english.has(x))).toEqual([]);
  });
});

describe("the evening before (CLN-3)", () => {
  const tomorrow: Notice = {
    kind: "cleans_tomorrow",
    facts: dayOf("2027-01-06"),
    subjectId: "c1",
  };
  const only = (over: Partial<(typeof names.cleans)[number]>) =>
    en(tomorrow, { cleans: [{ ...loft, ...over }] });

  it("names everything of the day in order, and what still has no answer", () => {
    expect(en(tomorrow)).toEqual({
      title: "Tomorrow: 2 cleans",
      body: "11:00–15:00 Alfama Loft, from 11:00 Casa do Largo · 102. 1 still needs your yes or no.",
    });
    expect(only({})).toEqual({
      title: "Tomorrow: Alfama Loft",
      body: "11:00–15:00. The next guest comes the same day.",
    });
    expect(only({ sameDay: false, open: true }).body).toBe("11:00–15:00. Please say yes or no.");
    expect(only({ sameDay: false }).body).toBe("11:00–15:00");
  });

  it("is right whenever somebody looks: on the day itself, and after it", () => {
    const at = (hours: number) => noticeText(tomorrow, names, "en", NOW + hours * 3_600_000).title;
    expect([at(14), at(24), at(48)]).toEqual([
      "Tomorrow: 2 cleans",
      "Today: 2 cleans",
      "Wed 6 Jan: 2 cleans",
    ]);
  });

  it("says it with the right form of the number, in Arabic too", () => {
    const cleans = (n: number, locale: string) =>
      plain(
        noticeText(
          tomorrow,
          { ...names, cleans: Array.from({ length: n }, () => loft) },
          locale,
          NOW,
        ).title,
      );
    expect([2, 3, 11].map((n) => cleans(n, "ar"))).toEqual([
      "غدًا: مهمتا تنظيف",
      "غدًا: 3 مهام تنظيف",
      "غدًا: 11 مهمة تنظيف",
    ]);
    expect(cleans(2, "fr")).toBe("Demain : 2 ménages");
    expect(cleans(2, "pt")).toBe("Amanhã: 2 limpezas");
  });

  it("is one message on a phone, beside those about a single clean", () => {
    const given: Notice = { kind: "clean_given", facts: { clean }, subjectId: "c1" };
    expect(noticeMark(tomorrow)).toBe("day:2027-01-06");
    expect(noticeMark(tomorrow)).not.toBe(noticeMark(given));
    expect(noticePath(tomorrow, "p1", () => false)).toBe("/cleaner?date=2027-01-06");
  });

  it("is written for a chat too, a line for each clean and the address alone on its own", () => {
    expect(dayChat("en", { ...rosas, cleans: [loft, casa] })).toBe(
      [
        "Hello Rosa, your cleans on Friday 8 January:",
        "11:00–15:00 Alfama Loft",
        "from 11:00 Casa do Largo · 102",
        "Please say yes or no here:",
        rosas.url,
      ].join("\n"),
    );
    for (const locale of LANGUAGES) {
      const lines = plain(dayChat(locale, { ...rosas, cleans: [loft] })).split("\n");
      expect(lines).toHaveLength(4);
      expect(lines[0]).toMatch(/Rosa.*8.*:$/);
      expect(lines[1]).toBe("11:00–15:00 Alfama Loft");
      expect(lines[3]).toBe(rosas.url);
      expect(lines.join(" ")).not.toMatch(/[{}]/);
    }
  });
});

describe("a question for a chat (OPS-20)", () => {
  const url = "https://app.example.com/cleaner/abc?date=2027-01-08";
  const asked = (locale: (typeof LANGUAGES)[number], to = "15:00") =>
    askChat(locale, { name: "Rosa", place: "Alfama Loft", clean: { ...clean, to }, url });

  it("names the place, the day and the hours, and leaves the address alone on its line", () => {
    expect(asked("en")).toBe(
      `Hello Rosa, can you clean Alfama Loft on Friday 8 January, 11:00–15:00? Please say yes or no here:\n${url}`,
    );
    expect(asked("es")).toBe(
      `Hola, Rosa: ¿puede limpiar Alfama Loft el viernes, 8 de enero, 11:00–15:00? Responda sí o no aquí:\n${url}`,
    );
    expect(asked("fr", "23:59").replaceAll("\u00a0", " ")).toBe(
      `Bonjour Rosa, pouvez-vous faire ce ménage : Alfama Loft, le vendredi 8 janvier, à partir de 11:00 ? Répondez oui ou non ici :\n${url}`,
    );
    for (const locale of LANGUAGES) {
      const [question, address, ...rest] = asked(locale).split("\n");
      expect(question).toMatch(/Rosa.*Alfama Loft.*8.*11:00–15:00/);
      expect(question).not.toMatch(/[{}]/);
      expect([address, rest]).toEqual([url, []]);
    }
  });
});

describe("where a notice leads", () => {
  it("opens a page of the console for every kind", () => {
    for (const n of every)
      for (const may of [true, false])
        expect(
          noticePath(n, "p1", () => may),
          n.kind,
        ).toMatch(/^\/[a-z-]+/);
  });

  it("opens the thing itself", () => {
    const path = (kind: NoticeKind, facts: NoticeFacts, may = true) =>
      noticePath({ kind, facts, subjectId: "s1" }, "p1", () => may);
    expect(path("booking_new", stay)).toBe("/reservations/b1");
    expect(path("message_new", { threadId: "t1" })).toBe("/inbox?thread=t1");
    expect(path("owner_blocked", { from: "2027-02-01" })).toBe(
      "/calendar?propertyId=p1&from=2027-02-01",
    );
    // who said no and why, and what was photographed, is on the page of the clean itself
    expect(path("clean_declined", { clean })).toBe("/operations/cleans/s1");
    expect(path("place_ready", { clean })).toBe("/operations/cleans/s1");
    expect(path("changeover_open", { clean })).toBe("/operations?date=2027-01-08");
    expect(path("clean_given", { clean })).toBe("/operations?date=2027-01-08");
    expect(path("clean_given", { clean }, false)).toBe("/cleaner?date=2027-01-08");
  });

  it("goes round the pages that are closed to its reader", () => {
    const without = (closed: string) => (right: string) => right !== closed;
    const said = { threadId: "t1" };
    const problem = { kind: "problem_reported", facts: said, subjectId: "s1" } as const;
    expect(noticePath(problem, "p1", () => true)).toBe("/inbox?thread=t1");
    // whoever coordinates the cleaning has no inbox, and no calendar
    expect(noticePath(problem, "p1", without("message:read"))).toBe("/maintenance?issue=s1");
    const blocked = { kind: "owner_blocked", facts: {}, subjectId: "s1" } as const;
    expect(noticePath(blocked, "p1", without("ari:read"))).toBe("/operations/blocks");
  });

  it("opens the calendar of the site when nobody here can be moved", () => {
    const clash = (facts: NoticeFacts, can: (right: string) => boolean = () => true) =>
      noticePath({ kind: "double_booked", facts, subjectId: "a1" }, "p1", can);
    expect(clash({ bookingId: "b2", linkId: "l1" })).toBe("/reservations/b2/move");
    expect(clash({ bookingId: null, linkId: "l1" })).toBe("/channels/calendars/l1");
    expect(clash({ bookingId: null, linkId: "l1" }, () => false)).toBe("/reservations");
    const unread = {
      kind: "calendar_unreadable",
      facts: { linkId: "l1" },
      subjectId: "a1",
    } as const;
    expect(noticePath(unread, "p1", () => true)).toBe("/channels/calendars/l1");
  });

  it("knows which conversation its reader has open", () => {
    expect(openThread("/inbox?view=mine&thread=t1")).toBe("t1");
    expect(openThread("/inbox")).toBeNull();
    expect(openThread("/inbox/templates?thread=t1")).toBeNull();
    expect(openThread("/reservations/b1?thread=t1")).toBeNull();
  });

  it("lets a later notice take the place of an earlier one about the same thing", () => {
    const mark = (kind: NoticeKind, subjectId = "s1") => noticeMark({ kind, facts: {}, subjectId });
    expect(mark("message_new")).toBe(mark("message_waiting"));
    expect(mark("booking_new")).toBe(mark("booking_cancelled"));
    expect(mark("booking_new")).not.toBe(mark("booking_new", "s2"));
    expect(mark("booking_new")).not.toBe(mark("card_refused"));
  });
});

describe("when a notice is told", () => {
  const quiet = { on: true, from: "22:00", to: "07:00" };
  const s = DEFAULT_NOTICE_SETTINGS;
  const person = { devices: true, mail: true, active: false, zone: "Europe/Lisbon" };
  const at = Date.parse("2027-01-05T09:00:00Z");

  it("rings at once, and mails what nobody looked at", () => {
    expect(whenToTell({ kind: "booking_new", urgent: false, atMs: at }, s, person)).toEqual({
      pushAt: at,
      mailAt: at + MAIL_AFTER_MS,
    });
    // a guest writes three lines: the phone waits for the last one, unless it cannot wait
    expect(whenToTell({ kind: "message_new", urgent: false, atMs: at }, s, person).pushAt).toBe(
      at + MESSAGE_WAITS_MS,
    );
    expect(whenToTell({ kind: "message_new", urgent: true, atMs: at }, s, person).pushAt).toBe(at);
    // what was looked at first has waited already
    const looked = (wroteMs: number) =>
      whenToTell({ kind: "message_new", urgent: false, atMs: at, wroteMs }, s, person).pushAt;
    expect(looked(at - 30_000)).toBe(at + MESSAGE_WAITS_MS - 30_000);
    expect(looked(at - MESSAGE_WAITS_MS)).toBe(at);
    expect(looked(at - 3_600_000)).toBe(at);
    // the channel's clock is ahead of ours
    expect(looked(at + 5_000)).toBe(at + MESSAGE_WAITS_MS);
    // at work in the app they see it there: the phone gives them a moment, unless it cannot wait
    const busy = { ...person, active: true };
    expect(whenToTell({ kind: "booking_new", urgent: false, atMs: at }, s, busy).pushAt).toBe(
      at + ACTIVE_WAITS_MS,
    );
    expect(whenToTell({ kind: "booking_new", urgent: true, atMs: at }, s, busy).pushAt).toBe(at);
  });

  it("mails sooner where there is no phone, and never what is switched off", () => {
    expect(
      whenToTell({ kind: "booking_new", urgent: false, atMs: at }, s, {
        ...person,
        devices: false,
      }),
    ).toEqual({ pushAt: null, mailAt: at + MAIL_ALONE_AFTER_MS });
    const off = parseNoticeSettings({ topics: { bookings: { push: false, mail: false } } });
    expect(whenToTell({ kind: "booking_new", urgent: false, atMs: at }, off, person)).toEqual({
      pushAt: null,
      mailAt: null,
    });
    // somebody with a link of their own, and nobody knows an address of theirs
    const noAddress = { ...person, mail: false };
    expect(whenToTell({ kind: "clean_given", urgent: false, atMs: at }, s, noAddress)).toEqual({
      pushAt: at,
      mailAt: null,
    });
  });

  it("waits for the morning, except for what cannot", () => {
    const night = Date.parse("2027-01-05T23:30:00Z");
    const asleep = { ...s, quiet };
    const morning = Date.parse("2027-01-06T07:00:00Z");
    expect(whenToTell({ kind: "booking_new", urgent: false, atMs: night }, asleep, person)).toEqual(
      {
        pushAt: morning,
        mailAt: morning + MAIL_AFTER_MS,
      },
    );
    expect(
      whenToTell({ kind: "booking_new", urgent: true, atMs: night }, asleep, person).pushAt,
    ).toBe(night);
    // the person's own clock, not the portfolio's
    const inTokyo = { ...asleep, zone: "Asia/Tokyo" };
    expect(
      whenToTell({ kind: "booking_new", urgent: false, atMs: night }, inTokyo, person).pushAt,
    ).toBe(night);
  });

  it("never rings inside the quiet hours, never before the news, and always within a day", () => {
    const clock = fc
      .tuple(fc.integer({ min: 0, max: 23 }), fc.integer({ min: 0, max: 59 }))
      .map(([h, m]) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`);
    fc.assert(
      fc.property(
        // through both nights the clocks change
        fc.integer({
          min: Date.parse("2027-01-01T00:00:00Z"),
          max: Date.parse("2028-01-01T00:00:00Z"),
        }),
        clock,
        clock,
        fc.constantFrom("Europe/Lisbon", "Africa/Tunis", "America/New_York", "Asia/Kolkata", "UTC"),
        (ms, from, to, zone) => {
          const q = { on: true, from, to };
          const then = afterQuiet(ms, q, zone);
          expect(then).toBeGreaterThanOrEqual(ms);
          expect(then - ms).toBeLessThanOrEqual(26 * 3_600_000);
          expect(isQuiet(then, q, zone)).toBe(false);
          if (!isQuiet(ms, q, zone)) expect(then).toBe(ms);
        },
      ),
      { numRuns: 400 },
    );
  });

  it("knows the hours before and after midnight, and hours by day", () => {
    const t = (iso: string) => Date.parse(iso);
    expect(isQuiet(t("2027-01-05T22:00:00Z"), quiet, "UTC")).toBe(true);
    expect(isQuiet(t("2027-01-05T06:59:00Z"), quiet, "UTC")).toBe(true);
    expect(isQuiet(t("2027-01-05T07:00:00Z"), quiet, "UTC")).toBe(false);
    const nap = { on: true, from: "13:00", to: "15:00" };
    expect(afterQuiet(t("2027-01-05T13:30:00Z"), nap, "UTC")).toBe(t("2027-01-05T15:00:00Z"));
    expect(isQuiet(t("2027-01-05T13:30:00Z"), { ...nap, to: "13:00" }, "UTC")).toBe(false);
    expect(localTime(t("2027-01-05T23:30:00Z"), "Africa/Tunis")).toEqual({
      date: "2027-01-06",
      time: "00:30",
    });
  });

  it("shows two one by one, and more as one line; what is urgent stays on its own", () => {
    const n = (urgent: boolean) => ({ urgent });
    expect(groupPushes([n(false), n(false)])).toMatchObject({ each: [{}, {}], together: [] });
    const five = [n(false), n(true), n(false), n(false), n(false)];
    const g = groupPushes(five);
    expect(g.each).toEqual([five[1]]);
    expect(g.together).toHaveLength(4);
    fc.assert(
      fc.property(fc.array(fc.record({ urgent: fc.boolean(), id: fc.nat() })), (due) => {
        const { each, together } = groupPushes(due);
        expect([...each, ...together]).toHaveLength(due.length);
        expect(new Set([...each, ...together]).size).toBe(new Set(due).size);
        expect(together.length).not.toBe(1);
      }),
    );
  });
});

describe("what somebody chose", () => {
  it("fills in what was never chosen, and ignores what makes no sense", () => {
    expect(parseNoticeSettings(null)).toEqual(DEFAULT_NOTICE_SETTINGS);
    expect(parseNoticeSettings("x")).toEqual(DEFAULT_NOTICE_SETTINGS);
    const s = parseNoticeSettings({
      topics: { reviews: { push: false }, nonsense: { push: true } },
      quiet: { on: true, from: "25:00", to: "06:30" },
      zone: "Mars/Olympus",
    });
    expect(s.topics.reviews).toEqual({ push: false, mail: true });
    expect(Object.keys(s.topics)).toEqual([...NOTICE_TOPICS]);
    expect(s.quiet).toEqual({ on: true, from: "22:00", to: "06:30" });
    // more notices, and fewer words in them: only for whoever asked for it
    expect([s.everyMessage, s.discreet]).toEqual([false, false]);
    expect(parseNoticeSettings({ everyMessage: true, discreet: "yes" })).toMatchObject({
      everyMessage: true,
      discreet: false,
    });
    expect(s.zone).toBeNull();
  });

  it("keeps a cleaner's evenings quiet until they say otherwise", () => {
    expect(parseNoticeSettings({}, { quiet: true }).quiet.on).toBe(true);
    expect(parseNoticeSettings({ quiet: { on: false } }, { quiet: true }).quiet.on).toBe(false);
  });

  it("gives every kind a topic people can switch", () => {
    for (const topic of NOTICE_TOPICS) expect(Object.values(NOTICE_KINDS)).toContain(topic);
    for (const topic of Object.values(NOTICE_KINDS)) expect(NOTICE_TOPICS).toContain(topic);
  });
});

describe("the name of a channel", () => {
  it("is the same whatever spelling a booking or an adapter carries", () => {
    expect(["AirBNB", "airbnb", "ABB"].map(channelTitle)).toEqual(["Airbnb", "Airbnb", "ABB"]);
    expect(channelTitle("BookingCom")).toBe("Booking.com");
    expect(channelTitle("Booking.com")).toBe("Booking.com");
    expect(channelTitle("VRBO")).toBe("Vrbo");
    expect(channelTitle("Agoda")).toBe("Agoda");
    // a code is written as a name
    expect(channelTitle("hopper_homes")).toBe("Hopper Homes");
    expect(channelTitle(null)).toBeNull();
    expect(channelTitle("direct")).toBeNull();
  });
});
