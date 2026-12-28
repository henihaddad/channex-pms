import type { BookingReport } from "../connectivity/port.js";
import { localToInstant } from "../operations/routing.js";
import { channelKey } from "../pricing/defaults.js";
import { LocalDate } from "../shared/local-date.js";

/**
 * What the channel that sold a stay can be told about it, and when (spec 05 BK-13): that the guest
 * never came, that their card does not work, and that the booking ends because no other card came.
 * Booking.com is the only one that listens. Moments are epoch milliseconds; a day begins where the
 * property is.
 */

export type ReportKind = BookingReport["kind"];

/**
 * `waiting`: on its way, tried until the channel answers. `told`: it knows. `refused`: it said no.
 * `late`: it never answered in time. `dropped`: nobody needs to know any more.
 */
export type ReportState = "waiting" | "told" | "refused" | "late" | "dropped";

/** A stay as its channel knows it, and what became of it here. */
export interface SoldStay {
  otaName: string | null;
  status: string;
  arrivalDate: string;
  departureDate: string;
  timezone: string;
  /** Nobody came for any of its rooms (spec 08 §8.4c). */
  nobodyCame: boolean;
  /** When the guest gave the card on file; null without one that the property may charge. */
  cardGivenAt: number | null;
}

/** What was said before. */
export interface EarlierReport {
  kind: ReportKind;
  state: ReportState;
  toldAt: number | null;
  /** Until when the guest has time to give another card. */
  otherCardBy: number | null;
}

/** Why the channel cannot be told now. */
export type WhyNotTell =
  /** This channel does not listen. */
  | "deaf"
  /** The booking is cancelled already. */
  | "over"
  /** Somebody of the booking is here, or still expected. */
  | "expected"
  /** No card came with the booking that the property could charge. */
  | "no_card"
  | "early"
  | "late"
  /** On its way already. */
  | "asked"
  /** It knows. */
  | "told"
  /** It has not asked the guest for another card yet. */
  | "not_reported"
  /** The guest still has time to give another card. */
  | "guests_turn";

const HOUR = 3_600_000;
const midnight = (date: string, timezone: string): number =>
  localToInstant(date, "00:00", timezone);

export const channelListens = (otaName: string | null): boolean =>
  channelKey(otaName) === "booking_com";

/**
 * From when until when. A card that does not work is said before the day of arrival, a guest who
 * did not come from that day on, until two days after they would have left. Until when a booking can
 * be ended because of its card is not written anywhere: we stop trying when the day of arrival is over.
 */
export function reportWindow(
  kind: ReportKind,
  s: Pick<SoldStay, "arrivalDate" | "departureDate" | "timezone">,
): { opens: number | null; closes: number } {
  const arrival = midnight(s.arrivalDate, s.timezone);
  if (kind === "no_show")
    return { opens: arrival, closes: midnight(s.departureDate, s.timezone) + 48 * HOUR };
  return { opens: null, closes: kind === "invalid_card" ? arrival : arrivalDayEnds(s) };
}

/** The first midnight after they were to arrive. */
export const arrivalDayEnds = (s: Pick<SoldStay, "arrivalDate" | "timezone">): number =>
  midnight(LocalDate.parse(s.arrivalDate).plusDays(1).toString(), s.timezone);

/**
 * Until when Booking.com takes a no-show for certain. Its own page counts the 48 hours from the day
 * of departure, Channex's from the day of arrival: after this it may say no.
 */
export const noShowCertainUntil = (s: Pick<SoldStay, "arrivalDate" | "timezone">): number =>
  midnight(s.arrivalDate, s.timezone) + 48 * HOUR;

/**
 * Until when the guest has time to give another card, once the channel has asked them: a day. Who
 * booked less than two days before arriving has twelve hours, or until three in the afternoon of
 * that day if that is sooner, but never less than two; two is all for ten room nights and more.
 */
export function otherCardBy(i: {
  toldAt: number;
  bookedAt: number;
  arrivalDate: string;
  timezone: string;
  /** Nights times rooms. */
  roomNights: number;
}): number {
  const three = localToInstant(i.arrivalDate, "15:00", i.timezone);
  if (i.bookedAt < three - 48 * HOUR) return i.toldAt + 24 * HOUR;
  const least = i.toldAt + 2 * HOUR;
  return i.roomNights >= 10 ? least : Math.max(least, Math.min(i.toldAt + 12 * HOUR, three));
}

/** Whether another card came after the channel asked for one. */
export function anotherCardCame(
  s: Pick<SoldStay, "cardGivenAt">,
  /** The newest first. */
  said: readonly EarlierReport[],
): boolean {
  const asked = said.find((r) => r.kind === "invalid_card" && r.toldAt !== null)?.toldAt;
  return typeof asked === "number" && s.cardGivenAt !== null && s.cardGivenAt > asked;
}

/** What stands against telling the channel this now; null when nothing does. */
export function whyNotTell(
  kind: ReportKind,
  s: SoldStay,
  /** The newest first. */
  said: readonly EarlierReport[],
  now: number,
): WhyNotTell | null {
  if (!channelListens(s.otaName)) return "deaf";
  if (s.status === "cancelled") return "over";
  const known = kind === "no_show" ? knownNoShow(s, said) : knownCard(kind, s, said, now);
  if (known) return known;
  const { opens, closes } = reportWindow(kind, s);
  if (opens !== null && now < opens) return "early";
  return now >= closes ? "late" : null;
}

const lastOf = (said: readonly EarlierReport[], kind: ReportKind): ReportState | undefined =>
  said.find((r) => r.kind === kind)?.state;

function knownNoShow(s: SoldStay, said: readonly EarlierReport[]): WhyNotTell | null {
  if (!s.nobodyCame) return "expected";
  const last = lastOf(said, "no_show");
  return last === "waiting" ? "asked" : last === "told" ? "told" : null;
}

function knownCard(
  kind: "invalid_card" | "cancel_invalid_card",
  s: SoldStay,
  said: readonly EarlierReport[],
  now: number,
): WhyNotTell | null {
  if (s.cardGivenAt === null) return "no_card";
  const ends = lastOf(said, "cancel_invalid_card");
  if (ends === "waiting") return "asked";
  if (ends === "told") return "told";
  if (lastOf(said, "invalid_card") === "waiting") return "asked";
  const report = said.find((r) => r.kind === "invalid_card" && r.state === "told");
  const another = anotherCardCame(s, said);
  if (kind === "invalid_card") return report && !another ? "told" : null;
  if (!report) return "not_reported";
  return !another && now < (report.otherCardBy ?? 0) ? "guests_turn" : null;
}

/** What whoever looks at a stay reads about the channel that sold it: what it knows, and what it can be told. */
export interface ChannelTalk<R extends EarlierReport = EarlierReport> {
  noShow: {
    /** The newest report that somebody still wants. */
    last: R | null;
    /** What stands against telling it now. */
    why: WhyNotTell | null;
    /** The same once the last room that somebody is still waited for in is given up on. */
    whyOnceMissed: WhyNotTell | null;
    /** Until when it can be told, and whether it may say no by now (`noShowCertainUntil`). */
    until: number;
    doubtful: boolean;
  };
  /** Null without a card of the guest's that the property may charge. */
  card: {
    /** The newest report of a card that does not work. */
    last: R | null;
    /** The newest wish to end the booking because of it. */
    end: R | null;
    /** When the guest gave the card on file, and whether that was after the channel had asked for another. */
    givenAt: number;
    anotherCame: boolean;
    whyNotReport: WhyNotTell | null;
    whyNotEnd: WhyNotTell | null;
    /** Until when the guest would have time if the channel asked them now. */
    timeUntil: number;
  } | null;
}

/** Null for a channel that does not listen. */
export function channelTalk<R extends EarlierReport>(
  s: SoldStay & { bookedAt: number; roomNights: number },
  /** The newest first. */
  said: readonly R[],
  now: number,
): ChannelTalk<R> | null {
  if (!channelListens(s.otaName)) return null;
  const last = (kind: ReportKind) =>
    said.find((r) => r.kind === kind && r.state !== "dropped") ?? null;
  const missed = { ...s, nobodyCame: true };
  return {
    noShow: {
      last: last("no_show"),
      why: whyNotTell("no_show", s, said, now),
      whyOnceMissed: whyNotTell("no_show", missed, said, now),
      until: reportWindow("no_show", s).closes,
      doubtful: now >= noShowCertainUntil(s),
    },
    card:
      s.cardGivenAt === null
        ? null
        : {
            last: last("invalid_card"),
            end: last("cancel_invalid_card"),
            givenAt: s.cardGivenAt,
            anotherCame: anotherCardCame(s, said),
            whyNotReport: whyNotTell("invalid_card", s, said, now),
            whyNotEnd: whyNotTell("cancel_invalid_card", s, said, now),
            timeUntil: otherCardBy({ ...s, toldAt: now }),
          },
  };
}

/**
 * What became of a report while it waited for its next try; null when it can still go out. One the
 * channel may have heard before has done its work once the booking is cancelled, and a complaint
 * about a card is no use any more when the guest has given another one since.
 */
export function overtaken(
  r: { kind: ReportKind; askedAt: number; unsure: boolean },
  s: SoldStay,
  now: number,
): "told" | "dropped" | "late" | null {
  if (s.status === "cancelled") return r.unsure ? "told" : "dropped";
  const stands =
    r.kind === "no_show" ? s.nobodyCame : s.cardGivenAt !== null && s.cardGivenAt <= r.askedAt;
  if (!stands) return "dropped";
  return now >= reportWindow(r.kind, s).closes ? "late" : null;
}

/** What a person has to be told about a stay and the channel that sold it. */
export type Reminder = { /** The same for as long as it is the same matter. */ key: string } & (
  | {
      /** Marked as a no-show on the day itself, when they could still have come. */
      kind: "no_show_not_told";
      /** The last day on which the channel can be told. */
      last: string;
    }
  | {
      /** The channel said no, or nothing, after the person who asked had left the page. */
      kind: "channel_not_told";
      report: ReportKind;
      why: "refused" | "late";
      answer: string;
    }
  /** The guest's time to give another card is over. */
  | { kind: "card_not_replaced" }
);

const DAY = 24 * HOUR;
/** For how long after it was too late somebody is still told that the channel does not know. */
const REMINDED_DAYS = 7;

export function remindersOf(
  s: SoldStay & { bookingId: string; noShowAt: number | null },
  /** The newest first. */
  said: ReadonlyArray<
    EarlierReport & {
      id: string;
      askedAt: number;
      unsure: boolean;
      attempts: number;
      answer: string | null;
    }
  >,
  now: number,
): Reminder[] {
  if (!channelListens(s.otaName) || s.status === "cancelled") return [];
  const day = (ms: number) => LocalDate.at(new Date(ms).toISOString(), s.timezone).toString();
  const last = (kind: ReportKind) => said.find((r) => r.kind === kind && r.state !== "dropped");
  const out: Reminder[] = [];

  const markedOnTheDay = s.noShowAt !== null && day(s.noShowAt) === s.arrivalDate;
  if (
    markedOnTheDay &&
    !last("no_show") &&
    day(now) > s.arrivalDate &&
    whyNotTell("no_show", s, said, now) === null
  ) {
    const { closes } = reportWindow("no_show", s);
    out.push({ kind: "no_show_not_told", key: s.bookingId, last: day(closes - 1) });
  }

  for (const kind of ["no_show", "invalid_card", "cancel_invalid_card"] as const) {
    const r = last(kind);
    // the first answer was read by whoever pressed the button
    if ((r?.state !== "refused" && r?.state !== "late") || r.attempts < 2) continue;
    if (["told", "dropped"].includes(overtaken(r, s, now) ?? "")) continue;
    if (now >= reportWindow(kind, s).closes + REMINDED_DAYS * DAY) continue;
    const { id: key, state: why, answer } = r;
    out.push({ kind: "channel_not_told", key, report: kind, why, answer: answer ?? "" });
  }

  const asked = last("invalid_card");
  if (
    asked?.state === "told" &&
    !last("cancel_invalid_card") &&
    !anotherCardCame(s, said) &&
    whyNotTell("cancel_invalid_card", s, said, now) === null
  )
    out.push({ kind: "card_not_replaced", key: asked.id });
  return out;
}

const MINUTE = 60_000;

/** When to try again after so many tries: five minutes later, then twice as long each time, up to an hour. */
export const nextTryAt = (tries: number, now: number): number =>
  now + Math.min(60, 5 * 2 ** Math.min(tries - 1, 4)) * MINUTE;

/**
 * What a refusal means, by the words Booking.com lists for this API. `known`: somebody has told it
 * already, in its extranet or with a try that got no answer. `tomorrow`: it takes a no-show only
 * once the day of arrival is over. `again`: it is busy. Everything else is final.
 */
export function readRefusal(
  kind: ReportKind,
  answer: string,
): "known" | "tomorrow" | "again" | "final" {
  if (kind === "invalid_card" && /already marked/i.test(answer)) return "known";
  if (kind === "no_show" && /earlier than/i.test(answer)) return "tomorrow";
  return /try again/i.test(answer) ? "again" : "final";
}
