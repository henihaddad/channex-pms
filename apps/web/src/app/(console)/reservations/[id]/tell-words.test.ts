import { describe, expect, it } from "vitest";
import { channelTalk, type SoldStay } from "@pms/core";
import type { ChannelReportRow } from "@pms/db";
import { LOCALES, say } from "@/test/say";
import { cardNote, lastDay, noShowNote, type Telling } from "./tell-words";

const at = (iso: string): number => Date.parse(iso);
const stay = (over: Partial<SoldStay> = {}) => ({
  otaName: "Booking.com",
  status: "new",
  arrivalDate: "2026-11-14",
  departureDate: "2026-11-17",
  timezone: "Europe/Lisbon",
  nobodyCame: false,
  cardGivenAt: at("2026-10-01T10:00:00Z"),
  bookedAt: at("2026-10-01T10:00:00Z"),
  roomNights: 3,
  ...over,
});
const report = (over: Partial<ChannelReportRow>): ChannelReportRow => ({
  ...{ id: "r", bookingId: "b", kind: "no_show", state: "told", waivedFees: true, answer: null },
  ...{ unsure: false, attempts: 1, askedBy: "u", askedAt: at("2026-11-15T09:00:00Z") },
  ...{ tryAt: null, toldAt: null, otherCardBy: null },
  ...over,
});
const telling = (locale: string, today: string): Telling => ({
  say: say("reservations.tell", locale),
  channel: "Booking.com",
  name: "Ana",
  timezone: "Europe/Lisbon",
  today,
  locale,
});
const noShow = (said: ChannelReportRow[], now: string, locale = "en") =>
  noShowNote(
    channelTalk(stay({ nobodyCame: true }), said, at(now))!.noShow,
    telling(locale, now.slice(0, 10)),
  );
const card = (said: ChannelReportRow[], now: string, over: Partial<SoldStay> = {}, locale = "en") =>
  cardNote(channelTalk(stay(over), said, at(now))!.card!, telling(locale, now.slice(0, 10)));

describe("nobody came", () => {
  it("says until when Booking.com can be told, then that it knows", () => {
    expect(lastDay(at("2026-11-19T00:00:00Z"), { timezone: "Europe/Lisbon", locale: "en" })).toBe(
      "Wed 18 Nov",
    );
    expect(noShow([], "2026-11-15T09:00:00Z")).toEqual({
      note: {
        tone: "warning",
        text: [
          "Booking.com does not know yet that nobody came. Tell it by Wed 18 Nov, or you pay commission as if they had stayed.",
        ],
      },
      button: "button",
    });
    const told = report({ toldAt: at("2026-11-15T09:05:00Z") });
    expect(noShow([told], "2026-11-15T10:00:00Z")).toEqual({
      note: {
        tone: "success",
        text: [
          "Booking.com knows since 15 Nov 09:05 that nobody came.",
          "No fee, so no commission.",
          "It cancels the reservation, which shows here by itself.",
        ],
      },
      button: null,
    });
    const charged = noShow([{ ...told, waivedFees: false }], "2026-11-15T10:00:00Z");
    expect(charged.note?.text[1]).toBe("It takes commission on the no-show fee.");
    expect(noShow([], "2026-11-19T00:00:00Z")).toMatchObject({
      note: { tone: "default" },
      button: null,
    });
  });

  it("says when it tries again, and what Booking.com answered", () => {
    const waits = report({ state: "waiting", tryAt: at("2026-11-15T09:10:00Z") });
    expect(noShow([waits], "2026-11-15T09:05:00Z")).toEqual({
      note: { tone: "info", text: ["Booking.com has not answered yet. Next try: 09:10."] },
      button: null,
    });
    const tomorrow = { ...waits, tryAt: at("2026-11-16T00:00:00Z") };
    expect(noShow([tomorrow], "2026-11-15T09:05:00Z").note?.text[0]).toMatch(
      /Next try: 16 Nov 00:00\.$/,
    );
    const refused = report({ state: "refused", answer: "The reservation is overbooked" });
    expect(noShow([refused], "2026-11-15T10:00:00Z")).toEqual({
      note: {
        tone: "warning",
        text: [
          "Booking.com says no: “The reservation is overbooked”",
          "You can still do it in its extranet.",
        ],
      },
      button: "again",
    });
    const doubt = noShow([{ ...refused, unsure: true }], "2026-11-15T10:00:00Z");
    expect(doubt.note?.text[1]).toMatch(/^It may know all the same/);
  });
});

describe("a card that does not work", () => {
  const BEFORE = "2026-11-10T09:00:00Z";
  const complaint = report({
    ...{ kind: "invalid_card", waivedFees: null },
    ...{ toldAt: at("2026-11-10T09:00:00Z"), otherCardBy: at("2026-11-11T09:00:00Z") },
  });

  it("can be said, is then the guest's turn, and can end the reservation once their time is over", () => {
    expect(card([], BEFORE)).toEqual({ note: null, report: "card.button", end: null });
    expect(card([complaint], "2026-11-10T20:00:00Z")).toEqual({
      note: {
        tone: "info",
        text: [
          "Booking.com asked Ana for another card on 10 Nov 09:00. There is time until 11 Nov 09:00.",
        ],
      },
      ...{ report: null, end: null },
    });
    expect(card([complaint], "2026-11-11T09:00:00Z")).toEqual({
      note: {
        tone: "warning",
        text: ["The time for another card ended on 11 Nov 09:00, and none came."],
      },
      ...{ report: null, end: "card.end" },
    });
  });

  it("another card came, and may not work either", () => {
    const cardGivenAt = at("2026-11-10T15:30:00Z");
    expect(card([complaint], "2026-11-10T20:00:00Z", { cardGivenAt })).toEqual({
      note: { tone: "default", text: ["Another card came on 10 Nov 15:30."] },
      ...{ report: "card.either", end: "card.end" },
    });
    const ends = report({ kind: "cancel_invalid_card", toldAt: at("2026-11-10T16:00:00Z") });
    expect(card([ends, complaint], "2026-11-10T20:00:00Z", { cardGivenAt })).toMatchObject({
      note: { tone: "success" },
      ...{ report: null, end: null },
    });
    const refused = { ...ends, state: "refused" as const, toldAt: null, answer: "No" };
    expect(card([refused, complaint], "2026-11-10T20:00:00Z", { cardGivenAt })).toMatchObject({
      note: { tone: "warning" },
      ...{ report: "card.either", end: "again" },
    });
  });

  it("is said in every language, whatever became of it", () => {
    for (const locale of LOCALES)
      for (const kind of ["no_show", "invalid_card", "cancel_invalid_card"] as const)
        for (const state of ["waiting", "told", "refused", "late"] as const) {
          const said = report({
            ...{ kind, state, answer: "Not possible", tryAt: at("2026-11-13T10:00:00Z") },
            ...(state === "told" ? { toldAt: at("2026-11-13T09:00:00Z") } : {}),
          });
          const now = kind === "no_show" ? "2026-11-15T09:00:00Z" : "2026-11-13T09:30:00Z";
          const note =
            kind === "no_show" ? noShow([said], now, locale) : card([said], now, {}, locale);
          const text = note.note?.text.join(" ") ?? "";
          expect(text.length, `${locale} ${kind} ${state}`).toBeGreaterThan(20);
          expect(text).not.toMatch(/[{}]|undefined|null|NaN/);
        }
  });
});
