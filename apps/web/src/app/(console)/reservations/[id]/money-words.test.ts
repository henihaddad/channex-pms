import { describe, expect, it } from "vitest";
import type { StaffMoneyView } from "@pms/jobs";
import { LOCALES, say } from "@/test/say";
import { headline, leftToGiveBack, whatNext } from "./money-words";

/** A stay of 300.00 in June, 90.00 paid when it was booked, the rest due on 11 May. */
const view = (over: Partial<StaffMoneyView> = {}): StaffMoneyView => ({
  bookingId: "b",
  stay: {
    place: "Loft",
    reference: "R1",
    arrival: "2026-06-10",
    departure: "2026-06-13",
    off: false,
  },
  currency: "EUR",
  today: "2026-04-01",
  balance: { kind: "due", dueMinor: 21_000 },
  billMinor: 30_000,
  unusedMinor: 0,
  paidMinor: 9_000,
  owed: {
    nowMinor: 0,
    since: null,
    laterMinor: 21_000,
    nextOn: "2026-05-11",
    onArrivalMinor: 0,
    lines: [],
  },
  askedEarly: null,
  moves: [],
  card: null,
  deposit: null,
  online: { checkout: "fields", canKeep: true },
  howToPay: null,
  next: { amountMinor: 21_000, chargeOn: null, noticeOn: null, askOn: "2026-05-11" },
  history: {
    asks: 0,
    lastAskOn: null,
    lastNoticeOn: null,
    refusals: 0,
    lastTryOn: null,
    lastFailure: null,
  },
  back: { cardMinor: 0, handMinor: 9_000, from: [] },
  agreed: true,
  plan: null,
  canAsk: true,
  quiet: null,
  underWay: false,
  ...over,
});
const owes = (nowMinor: number, since: string | null): Partial<StaffMoneyView> => ({
  owed: { nowMinor, since, laterMinor: 0, nextOn: null, onArrivalMinor: 0, lines: [] },
});
const CARD = { label: "visa •••• 4242", expiry: "12/28", refused: null, charge: null };
const who = { name: "Ana", channel: "Booking.com" };
const words = (v: StaffMoneyView, locale = "en") =>
  whatNext(v, who, say("reservations.money", locale), locale);
const chip = (v: StaffMoneyView, locale = "en") =>
  headline(v, who.channel, say("reservations.money", locale), locale);

describe("a stay's money in one line and what happens next (spec 08 §8.9)", () => {
  it("is calm while nothing is due, and says who hears from us and when", () => {
    expect(chip(view())).toEqual({
      state: "later",
      color: "default",
      text: "€210.00 still to come",
    });
    expect(words(view())).toEqual({
      text: ["Ana gets a message with a link to pay €210.00 on Mon 11 May."],
      turn: "itself",
    });
    // somebody asked before that day: the page remembers
    const { history } = view();
    expect(words(view({ history: { ...history, asks: 1, lastAskOn: "2026-04-01" } })).text).toEqual(
      ["Asked once, on Wed 1 Apr.", "Ana gets a message with a link to pay €210.00 on Mon 11 May."],
    );
    const kept = view({
      card: CARD,
      next: { amountMinor: 21_000, chargeOn: "2026-05-11", noticeOn: "2026-05-08", askOn: null },
    });
    expect(words(kept).text).toEqual([
      "We charge €210.00 to visa •••• 4242 on Mon 11 May.",
      "Ana hears about it on Fri 8 May.",
    ]);
  });

  it("names the last trouble first, then what we do about it", () => {
    const refused = view({
      ...owes(21_000, "2026-05-11"),
      today: "2026-05-13",
      card: CARD,
      history: {
        asks: 1,
        lastAskOn: "2026-05-11",
        lastNoticeOn: "2026-05-08",
        refusals: 1,
        lastTryOn: "2026-05-11",
        lastFailure: "insufficient_funds",
      },
      next: { amountMinor: 21_000, chargeOn: "2026-05-14", noticeOn: null, askOn: "2026-05-14" },
    });
    expect(chip(refused)).toMatchObject({ state: "late", text: "€210.00 due since 11 May" });
    expect(words(refused)).toEqual({
      text: [
        "The bank refused visa •••• 4242 on Mon 11 May: not enough money, or the limit is reached.",
        "Asked once, on Mon 11 May.",
        "We try visa •••• 4242 again on Thu 14 May.",
        "We ask Ana again on Thu 14 May.",
      ],
      turn: "itself",
    });
  });

  it("says when it is a person's turn, and never promises a message that will not go out", () => {
    const over = view({
      ...owes(21_000, "2026-05-11"),
      today: "2026-05-30",
      history: {
        asks: 3,
        lastAskOn: "2026-05-18",
        lastNoticeOn: null,
        refusals: 0,
        lastTryOn: null,
        lastFailure: null,
      },
      next: { amountMinor: 21_000, chargeOn: null, noticeOn: null, askOn: null },
    });
    expect(words(over).turn).toBe("ours");
    expect(words(over).text.join(" ")).toMatch(/^Asked 3 times, last on Mon 18 May\. .*your turn/);
    for (const quiet of ["forgotten", "channel", "no_address", "no_way_to_pay", "off"] as const) {
      const v = view({ ...owes(21_000, "2026-05-11"), today: "2026-05-30", quiet, next: null });
      expect(words(v)).toMatchObject({ turn: "ours" });
      expect(words(v).text.join(" ")).not.toMatch(/gets a message|We ask|We charge/);
    }
    expect(words(view({ ...owes(30_000, "2026-06-10"), next: null })).text).toEqual([
      "This is paid at the door, so nobody asks Ana for it by themselves.",
    ]);
  });

  it("leaves the fee of a stay that does not take place to a person, in every language", () => {
    const off = view({
      ...owes(14_500, null),
      stay: { ...view().stay, off: true },
      unusedMinor: 30_000,
      billMinor: 14_500,
      next: null,
    });
    expect(chip(off)).toEqual({ state: "today", color: "warning", text: "€145.00 due now" });
    expect(words(off)).toEqual({
      text: [
        "Nobody asks Ana for this by itself. Send a link to pay, or record the money when it comes in.",
      ],
      turn: "ours",
    });
    expect(words({ ...off, card: CARD }).text).toEqual([
      "Nothing is charged by itself. Charge visa •••• 4242, send Ana a link to pay, or record the money when it comes in.",
    ]);
    for (const locale of LOCALES)
      for (const card of [null, CARD]) {
        const [line, ...more] = words({ ...off, card }, locale).text;
        expect(more).toEqual([]);
        expect(line).toContain("Ana");
        expect(line!.includes("4242")).toBe(card !== null);
      }
  });

  it("does not ask anybody to give back what is on its way already", () => {
    const back = view({
      balance: { kind: "back", backMinor: 5_000 },
      moves: [
        {
          id: "r",
          on: "2026-04-01",
          method: "card",
          amountMinor: -3_000,
          state: "sending",
          reason: null,
        },
      ],
    });
    expect(leftToGiveBack(back)).toBe(2_000);
    expect(chip(back)).toMatchObject({ state: "back", text: "€20.00 to give back" });
    expect(words(back)).toEqual({
      text: [
        "€30.00 is on its way back to the card.",
        "Ana has paid €20.00 more than the stay costs. It is theirs to have back.",
      ],
      turn: "ours",
    });
    const all = view({ ...back, balance: { kind: "back", backMinor: 3_000 } });
    expect(leftToGiveBack(all)).toBe(0);
    expect(chip(all)).toMatchObject({ state: "paid", text: "€30.00 on its way back" });
    expect(words(all).turn).toBe("itself");
  });

  it("begins every sentence like one, also about a guest nobody named", () => {
    const back = view({ balance: { kind: "back", backMinor: 5_000 } });
    for (const locale of LOCALES) {
      const guest = { ...who, name: say("guests", locale)("thisGuest") };
      for (const v of [view(), back]) {
        const { text } = whatNext(v, guest, say("reservations.money", locale), locale);
        expect(text.join(" ").toLowerCase()).toContain(guest.name);
        for (const s of text) expect(s.charAt(0)).toBe(s.charAt(0).toLocaleUpperCase(locale));
      }
    }
  });

  it("speaks French and Arabic, with every sentence there", () => {
    const states: StaffMoneyView[] = [
      view(),
      view({ balance: { kind: "ota" } }),
      view({ balance: { kind: "paid" } }),
      view({ balance: { kind: "none" } }),
      view({ balance: { kind: "back", backMinor: 100 } }),
      view({ underWay: true }),
      view({ ...owes(100, "2026-04-01") }),
      view({ ...owes(100, "2026-03-01"), next: null, quiet: "off" }),
      view({ next: null }),
    ];
    for (const locale of LOCALES)
      for (const v of states) {
        const all = [chip(v, locale).text, ...words(v, locale).text];
        for (const s of all) {
          expect(s).not.toMatch(/reservations\.money|\{|\}/);
          if (locale === "ar") expect(s).toMatch(/[\u0600-\u06ff]/);
        }
      }
  });
});
