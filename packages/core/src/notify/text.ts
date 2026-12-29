import { filler, linkLanguage, monthName, plainDay, stayDates } from "../mail/fill.js";
import type { LinkLanguage } from "../mail/types.js";
import { channelTitle } from "../channels/names.js";
import { writtenLocale } from "../shared/amount-text.js";
import { Money } from "../shared/money.js";
import { plainDate } from "../shared/typography.js";
import { NOTICE_WORDS, type Plural } from "./words.js";
import {
  topicOf,
  type CleanOfDay,
  type CleanTime,
  type Notice,
  type NoticeNames,
  type NoticeTopic,
} from "./types.js";
import { LocalDate } from "../shared/local-date.js";
import { localTime } from "../shared/zone-time.js";

/** What a notice says (spec 09 §9.11): one title and one short line, the same on every screen. */
export interface NoticeText {
  title: string;
  body: string;
}

/** The longest piece of somebody's own words a notice shows: what a phone has room for. */
const WORDS_MAX = 160;

/**
 * A guest on a screen others may see: "Camille L.". Where a script has no capitals an initial
 * says nothing, so the name stays whole.
 */
export function shortName(full: string): string {
  const parts = full
    .trim()
    .split(/\s+/)
    .filter((x) => x !== "");
  const last = parts.at(-1);
  if (parts.length < 2 || !last) return parts.join(" ");
  const initial = [...last][0]!;
  return initial.toLowerCase() === initial.toUpperCase()
    ? parts.join(" ")
    : `${parts[0]!} ${initial.toUpperCase()}.`;
}

/** Somebody's words on one line, cut between two words. */
export function firstWords(text: string, max = WORDS_MAX): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max + 1);
  const at = cut.lastIndexOf(" ");
  return `${cut.slice(0, at > max / 2 ? at : max).replace(/[\s,.;:،]+$/, "")}…`;
}

/** "€1,214", and "€1,214.50" where there are cents. */
function amount(minor: number, currency: string, language: LinkLanguage): string {
  return new Intl.NumberFormat(writtenLocale(language), {
    style: "currency",
    currency,
    minimumFractionDigits: Money.exponent(currency),
    trailingZeroDisplay: "stripIfInteger",
  }).format(Money.of(minor, currency).toDecimalString() as `${number}`);
}

/** "Fri 1 Jan", "ven. 1er janv."; in a letter or a chat "Friday 1 January". */
const weekday = (iso: string, language: LinkLanguage, how: "short" | "long" = "short"): string =>
  plainDate(
    new Intl.DateTimeFormat(writtenLocale(language), {
      weekday: how,
      day: "numeric",
      month: how,
      timeZone: "UTC",
    }),
    new Date(`${iso}T00:00:00Z`),
  );
/** The hours of a clean; only the first one where nothing presses that day. */
const cleanHours = (c: CleanTime, language: LinkLanguage): string =>
  c.to === "23:59"
    ? filler(language)(NOTICE_WORDS[language].cleanFrom, { time: c.from })
    : `${c.from}–${c.to}`;

/** "11:00–15:30 Alfama Loft": one clean of a day that has several. */
const inTheDay = (c: CleanOfDay, language: LinkLanguage): string =>
  filler(language)("{hours} {place}", { hours: cleanHours(c.clean, language), place: c.place });

const nightsBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

const pick = (p: Plural, n: number, language: LinkLanguage): string =>
  p[new Intl.PluralRules(language).select(n)] ?? p.other;

/** Five stars from a rating out of ten: the same in every language. */
const stars = (rating: number): string => {
  const n = Math.min(5, Math.max(0, Math.round(rating / 2)));
  return "★".repeat(n) + "☆".repeat(5 - n);
};

/** What a notice says to one reader, in their language. `nowMs` decides whether an hour needs its day. */
export function noticeText(
  n: Notice,
  names: NoticeNames,
  locale: string,
  nowMs: number,
): NoticeText {
  const language = linkLanguage(locale);
  const w = NOTICE_WORDS[language];
  const fill = filler(language);
  const f = n.facts;
  const guest = names.guest ?? w.someone;
  const channel = f.channel === undefined ? "" : (channelTitle(f.channel) ?? w.direct);
  const dates = f.from && f.to ? stayDates(f.from, f.to, language) : "";
  const was = f.wasFrom && f.wasTo ? stayDates(f.wasFrom, f.wasTo, language) : "";
  const money = (minor: number | undefined): string =>
    minor === undefined || !f.currency ? "" : amount(minor, f.currency, language);
  const day = (iso: string | undefined): string => (iso ? weekday(iso, language) : "");
  /** An instant on the clock of the place: the hour alone on the day itself. */
  const moment = (iso: string | undefined): string => {
    if (!iso) return "";
    const at = localTime(Date.parse(iso), names.zone);
    const today = localTime(nowMs, names.zone).date;
    return at.date === today ? at.time : `${weekday(at.date, language)}, ${at.time}`;
  };
  const clean = (c: CleanTime | undefined): string =>
    c ? `${day(c.date)}, ${cleanHours(c, language)}` : "";
  const say = (sentence: string, more: Record<string, string> = {}): string =>
    fill(sentence, {
      place: names.place,
      guest,
      who: names.who ?? w.someone,
      channel,
      dates,
      was,
      amount: money(f.minor),
      time: f.time ?? "",
      words: names.words ? firstWords(names.words) : "",
      ...more,
    });
  /** Facts side by side; each keeps its own direction in an Arabic line. */
  const facts = (...parts: string[]): string =>
    parts
      .filter((p) => p !== "")
      .map((p) => fill("{p}", { p }))
      .join(" · ");
  const stay = facts(guest, dates);
  const nights =
    f.from && f.to
      ? fill(pick(w.nights, nightsBetween(f.from, f.to), language), {
          n: String(nightsBetween(f.from, f.to)),
        })
      : "";
  /** Somebody's own words, in whatever language they wrote them. */
  const quoted = (text: string | null | undefined): string =>
    text ? fill("{text}", { text: firstWords(text) }) : "";
  /** Who said it, and what; the person alone where the words are kept from others. */
  const said = (who: string): string => (names.words ? say(w.problem.said, { who }) : facts(who));
  /** Facts, then what follows from them: a full stop only where something follows. */
  const sentence = (...lines: string[]): string => {
    const said = lines.filter((x) => x !== "");
    return said.length < 2
      ? said.join("")
      : said.map((x) => (/[.!?…؟]$/.test(x) ? x : `${x}.`)).join(" ");
  };

  switch (n.kind) {
    case "booking_new":
      return {
        title: say(w.bookingNew),
        body: [stay, nights, facts(money(f.minor), channel)].filter((x) => x !== "").join(" · "),
      };
    case "bookings_new": {
      const count = f.count ?? 0;
      return {
        title: fill(pick(w.bookingsNew, count, language), { n: String(count) }),
        body: (f.each ?? [])
          .map(([ch, k]) => facts(`${channelTitle(ch) ?? w.direct} ${String(k)}`))
          .join(" · "),
      };
    }
    case "booking_changed": {
      const total =
        f.wasMinor !== undefined && f.wasMinor !== f.minor
          ? say(w.bookingChanged.amount, { was: money(f.wasMinor) })
          : "";
      return {
        title: say(w.bookingChanged.title),
        body: [facts(guest), was ? say(w.bookingChanged.dates) : facts(dates), total]
          .filter((x) => x !== "")
          .join(" · "),
      };
    }
    case "booking_cancelled":
      return {
        title: say(w.bookingCancelled.title),
        body: sentence(facts(guest, dates, channel), w.bookingCancelled.free),
      };
    case "booking_unplaced":
      return {
        title: say(w.bookingUnplaced.title),
        body: sentence(facts(guest, dates, channel), w.bookingUnplaced.act),
      };
    case "booking_unread": {
      const words = w.bookingUnread;
      const act =
        f.why === "cancelled"
          ? words.cancelledAct
          : f.why === "modified" || dates === ""
            ? words.look
            : words.act;
      return {
        title: say(
          f.why === "cancelled"
            ? words.cancelled
            : f.why === "modified"
              ? words.changed
              : words.title,
        ),
        body: sentence(facts(dates, channel), act, words.again),
      };
    }
    case "double_booked":
      return f.why === "closed"
        ? {
            title: say(w.doubleBooked.closed),
            body: sentence(facts(guest, dates), w.doubleBooked.closedAct),
          }
        : {
            title: say(w.doubleBooked.title),
            body: sentence(
              facts(dates),
              !f.linkId
                ? w.doubleBooked.act
                : f.bookingId
                  ? say(w.doubleBooked.elsewhere)
                  : w.doubleBooked.bothElsewhere,
            ),
          };
    case "barred_guest": {
      const words = w.barredGuest;
      const maybe = f.why === "name";
      return {
        title: say(maybe ? words.maybe : words.title),
        body: sentence(facts(dates), maybe ? words.compare : words.act),
      };
    }
    case "request_new": {
      const title =
        f.why === "inquiry"
          ? w.requestNew.inquiry
          : f.why === "alteration_request"
            ? w.requestNew.change
            : w.requestNew.request;
      return {
        title: say(title),
        body: sentence(stay, f.at ? say(w.requestNew.until, { until: moment(f.at) }) : ""),
      };
    }
    case "request_ending":
      return {
        title: say(w.requestEnding.title, { time: moment(f.at) }),
        body: say(w.requestEnding.body),
      };
    case "message_new": {
      // never more than half a day ahead, so the hour alone says which one
      const goes = f.goes
        ? fill(w.message.goes, { time: localTime(Date.parse(f.goes), names.zone).time })
        : "";
      const wrote = quoted(names.words);
      return {
        title: say(w.message.title),
        // what the guest wrote stands apart from what we say about it
        body: wrote
          ? [wrote, goes].filter((x) => x !== "").join(" · ")
          : sentence(names.covered ? w.message.covered : w.message.file, goes),
      };
    }
    case "message_waiting":
      return {
        title: say(w.waiting.title),
        body: say(w.waiting.since, { time: moment(f.at) }),
      };
    case "review_new":
      return f.why === "hidden"
        ? { title: say(w.review.hidden), body: w.review.hiddenBody }
        : {
            title: `${stars(f.rating ?? 0)} ${fill("{place}", { place: names.place })}`,
            body: [facts(guest, channel), quoted(names.words)].filter((x) => x !== "").join(" · "),
          };
    case "payment_in":
      return { title: say(w.paymentIn), body: facts(guest, names.place, dates) };
    case "card_refused":
      return {
        title: say(w.cardRefused.title),
        body: sentence(
          facts(guest, names.place, dates),
          f.why === "last" || f.why === "link" || f.why === "deposit"
            ? w.cardRefused[f.why]
            : w.cardRefused.again,
        ),
      };
    case "payment_returned":
      return {
        title: say(f.byHand ? w.paymentReturned.byHand : w.paymentReturned.title),
        body: sentence(
          facts(guest, names.place, dates),
          f.why === "twice" ? w.paymentReturned.twice : w.paymentReturned.gone,
          f.byHand ? w.paymentReturned.refused : "",
        ),
      };
    case "refund_refused":
      return {
        title: say(
          f.why === "silent" || f.why === "deposit"
            ? w.refundRefused[f.why]
            : w.refundRefused.title,
        ),
        body: sentence(
          facts(guest, names.place, dates),
          f.why === "silent" ? w.refundRefused.look : w.refundRefused.act,
        ),
      };
    case "payout_failed": {
      const why = names.words ?? "";
      return {
        title: say(w.payoutFailed.title),
        // a code nobody has words for says nothing here: the statement's page names it
        body: [
          facts(money(f.minor)),
          /\s/.test(why) ? quoted(why) : fill(w.payoutFailed.why[why] ?? ""),
        ]
          .filter((x) => x !== "")
          .join(" · "),
      };
    }
    case "channel_stopped": {
      const why =
        f.why === "listing"
          ? w.channelStopped.listing
          : f.why === "refused"
            ? w.channelStopped.refused
            : f.why === "gone"
              ? w.channelStopped.gone
              : w.channelStopped.off;
      return { title: say(w.channelStopped.title), body: say(why) };
    }
    case "channel_ending": {
      const on = { day: plainDay(f.at, language) };
      return f.why === "place"
        ? { title: say(w.channelEnding.place, on), body: w.channelEnding.placeBody }
        : { title: say(w.channelEnding.channel, on), body: w.channelEnding.channelBody };
    }
    case "sync_refused":
      return {
        title: say(w.syncRefused.title),
        body: say(w.syncRefused.body, { n: String(f.count ?? 0) }),
      };
    case "calendar_unreadable":
      return { title: say(w.calendarUnreadable.title), body: say(w.calendarUnreadable.body) };
    case "changeover_open":
      return {
        title: say(w.changeoverOpen.title),
        body: say(w.changeoverOpen.body, { day: day(f.clean?.date) }),
      };
    case "clean_declined":
      return {
        title: say(w.cleanDeclined.title),
        body: sentence(
          [clean(f.clean), quoted(names.words)].filter((x) => x !== "").join(" · "),
          f.sameDay ? w.cleanGiven.sameDay : "",
          w.cleanDeclined.nobody,
        ),
      };
    case "place_ready":
      return {
        title: say(w.placeReady.title),
        body: [
          names.who ? say(w.placeReady.done, { time: moment(f.at) }) : "",
          f.next ? say(w.placeReady.next, { day: day(f.next.date), time: f.next.time }) : "",
        ]
          .filter((x) => x !== "")
          .join(" · "),
      };
    case "problem_reported":
      return {
        title: say(w.problem.title),
        body: said(f.why === "guest" ? guest : (names.who ?? w.someone)),
      };
    case "repair_done":
      return {
        title: say(w.repairDone),
        body: facts(said(names.who ?? w.someone), money(f.minor)),
      };
    case "owner_blocked":
      return { title: say(w.ownerBlocked.title), body: say(w.ownerBlocked.body) };
    case "owner_dispute":
      return { title: say(w.ownerDispute), body: facts(names.place, monthName(f.from, language)) };
    case "clean_given":
      return {
        title: say(w.cleanGiven.title),
        body: f.sameDay ? sentence(clean(f.clean), w.cleanGiven.sameDay) : clean(f.clean),
      };
    case "cleans_given":
    case "cleans_gone": {
      const count = f.count ?? 0;
      const words = n.kind === "cleans_given" ? w.cleansGiven : w.cleansGone;
      return {
        title: fill(pick(words, count, language), { n: String(count) }),
        body: say(w.cleansFirst, { when: clean(f.clean) }),
      };
    }
    case "clean_changed":
      return {
        title: say(w.cleanChanged.title),
        body: say(w.cleanChanged.body, { now: clean(f.clean), was: clean(f.wasClean) }),
      };
    case "clean_gone":
      return {
        title: say(w.cleanGone.title),
        // taken back with nobody in their place yet: there is nothing more to say than which
        body:
          f.why === "taken"
            ? clean(f.clean)
            : say(f.why === "other" ? w.cleanGone.other : w.cleanGone.unneeded, {
                when: clean(f.clean),
              }),
      };
    case "cleans_tomorrow": {
      const words = w.dayAhead;
      const all = names.cleans ?? [];
      const [only] = all.length === 1 ? all : [];
      const count = pick(w.dayCleans, all.length, language);
      const today = LocalDate.parse(localTime(nowMs, names.zone).date);
      const date = f.clean?.date ?? "";
      const when =
        date === today.plusDays(1).toString()
          ? words.tomorrow
          : date === today.toString()
            ? words.today
            : words.on;
      const open = all.filter((c) => c.open).length;
      return {
        title: say(when, {
          day: day(date),
          what: only ? only.place : fill(count, { n: String(all.length) }),
        }),
        body: only
          ? sentence(
              cleanHours(only.clean, language),
              only.sameDay ? w.cleanGiven.sameDay : "",
              only.open ? words.answer : "",
            )
          : sentence(
              all.map((c) => inTheDay(c, language)).join(language === "ar" ? "، " : ", "),
              open > 0 ? fill(pick(w.dayAnswers, open, language), { n: String(open) }) : "",
            ),
      };
    }
    case "repair_given":
      return { title: say(w.repairGiven), body: quoted(names.words) };
  }
}

/** Several at once on a phone: how many, and of what. */
export function manyText(topics: readonly NoticeTopic[], locale: string): NoticeText {
  const language = linkLanguage(locale);
  const w = NOTICE_WORDS[language];
  const each = new Map<NoticeTopic, number>();
  for (const t of topics) each.set(t, (each.get(t) ?? 0) + 1);
  return {
    title: filler(language)(pick(w.many, topics.length, language), { n: String(topics.length) }),
    body: [...each].map(([t, n]) => `${w.topics[t]} ${String(n)}`).join(" · "),
  };
}

/** What the "send a test" button shows. */
export const testText = (locale: string): NoticeText => NOTICE_WORDS[linkLanguage(locale)].test;

/** "New booking: Alfama Loft, and 3 more". */
export function moreText(first: string, others: number, locale: string): string {
  const language = linkLanguage(locale);
  if (others <= 0) return first;
  // the first one is a sentence of its own already: only the number is set in
  return pick(NOTICE_WORDS[language].more, others, language)
    .replace("{first}", first)
    .replace("{n}", String(others));
}

/**
 * Where a notice leads: the page its next step is on, among those the reader can open. Somebody
 * who only does their own cleans goes to their day. `can` is their right for the whole organization.
 */
export function noticePath(
  n: Notice,
  propertyId: string | null,
  can: (right: string) => boolean,
): string {
  const f = n.facts;
  const booking = `/reservations/${f.bookingId ?? n.subjectId}`;
  const thread = f.threadId && can("message:read") ? `/inbox?thread=${f.threadId}` : null;
  const calendar = f.linkId && can("channel:read") ? `/channels/calendars/${f.linkId}` : null;
  /** The nights it is about, on the calendar of the place. */
  const nights = `/calendar?${new URLSearchParams({
    ...(propertyId ? { propertyId } : {}),
    ...(f.from ? { from: f.from } : {}),
  }).toString()}`;
  switch (n.kind) {
    case "bookings_new":
      return "/reservations";
    case "booking_new":
    case "booking_changed":
    case "booking_cancelled":
    case "barred_guest":
    case "payment_in":
    case "card_refused":
    case "refund_refused":
      return booking;
    case "booking_unplaced":
      return "/reservations/unmapped";
    // where the nights can be closed until it is in
    case "booking_unread":
      return can("ari:read") ? nights : "/reservations";
    // the stay that is paid for, or the nights somebody else has now
    case "payment_returned":
      return f.bookingId ? booking : can("ari:read") ? nights : "/reservations";
    // straight to the way out: who is on their way, and where one of them could go
    case "double_booked":
      return f.bookingId ? `${booking}/move` : (calendar ?? "/reservations");
    case "request_new":
    case "request_ending":
      return thread ?? "/reservations/requests";
    case "message_new":
    case "message_waiting":
      return thread ?? "/inbox";
    case "review_new":
      return "/reviews";
    case "payout_failed":
      return f.statementId ? `/owners/statements/${f.statementId}` : "/owners/payouts";
    case "channel_stopped":
      return `/channels/${n.subjectId}`;
    case "channel_ending":
      return f.why === "place" ? "/channels" : `/channels/${n.subjectId}`;
    case "sync_refused":
      return "/sync-health";
    case "calendar_unreadable":
      return calendar ?? "/channels";
    // everybody who could take it is on the board, beside the others that wait
    case "changeover_open":
      return `/operations${f.clean ? `?date=${f.clean.date}` : ""}`;
    // who said no and why, and what was ticked and photographed
    case "clean_declined":
    case "place_ready":
      return `/operations/cleans/${n.subjectId}`;
    case "problem_reported":
      return thread ?? `/maintenance?issue=${n.subjectId}`;
    case "repair_done":
      return `/maintenance?issue=${n.subjectId}`;
    case "repair_given":
      return can("maintenance:read") ? `/maintenance?issue=${n.subjectId}` : "/cleaner";
    case "clean_given":
    case "cleans_given":
    case "clean_changed":
    case "clean_gone":
    case "cleans_gone":
    case "cleans_tomorrow": {
      const date = f.clean ? `?date=${f.clean.date}` : "";
      return can("turnover:read") ? `/operations${date}` : `/cleaner${date}`;
    }
    case "owner_blocked":
      return can("ari:read") ? nights : "/operations/blocks";
    case "owner_dispute":
      return `/owners/statements/${n.subjectId}`;
  }
}

/**
 * The conversation somebody has in front of them, by the address of the page they are on: its
 * messages are no news to them. Null on every other page.
 */
export function openThread(at: string): string | null {
  const [path, query] = at.split("?");
  return path === "/inbox" ? new URLSearchParams(query).get("thread") : null;
}

/** Two notices with the same mark are one on a phone: the later one takes the place of the first. */
export const noticeMark = (n: Notice): string =>
  topicOf(n.kind) === "messages"
    ? `thread:${n.subjectId}`
    : // the list of a day stays when one of its cleans changes
      n.kind === "cleans_tomorrow"
      ? `day:${n.facts.clean?.date ?? n.subjectId}`
      : `${topicOf(n.kind)}:${n.subjectId}`;

/**
 * "Can you clean …?" for a chat (spec 08 OPS-20), in the language of whoever is asked. Somebody of
 * the office sends it themselves, and the address stands alone, so that every chat makes a link of it.
 */
export function askChat(
  language: LinkLanguage,
  { url, clean, ...who }: { name: string; place: string; clean: CleanTime; url: string },
): string {
  const asked = filler(language)(NOTICE_WORDS[language].cleanAsk, {
    ...who,
    day: weekday(clean.date, language, "long"),
    hours: cleanHours(clean, language),
  });
  return `${asked}\n${url}`;
}

/**
 * All the cleans somebody has on a day, for a chat: the office sends it itself, to people whose
 * phone shows no notices (CLN-3). Each clean has a line, in the order of the day.
 */
export function dayChat(
  language: LinkLanguage,
  {
    name,
    date,
    url,
    cleans,
  }: { name: string; date: string; url: string; cleans: readonly CleanOfDay[] },
): string {
  const words = NOTICE_WORDS[language].cleanDay;
  const fill = filler(language);
  return [
    fill(words.hello, { name, day: weekday(date, language, "long") }),
    ...cleans.map((c) => inTheDay(c, language)),
    fill(cleans.some((c) => c.open) ? words.answer : words.more),
    url,
  ].join("\n");
}
