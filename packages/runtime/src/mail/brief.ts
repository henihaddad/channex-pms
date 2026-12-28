import {
  channelKey,
  channelTitle,
  firstOfMonth,
  LocalDate,
  type Brief,
  type BriefNeed,
  type BriefStay,
} from "@pms/core";
import { BRIEF, type BriefCopy } from "./brief-copy.js";
import type { MailContent, MailRow, MailSection } from "./layout.js";

type Lang = keyof typeof BRIEF;

/** What fits on a phone without scrolling past the end of it; the rest is one press away. */
const ROWS = 8;

const localeOf = (lang: Lang): string => (lang === "en" ? "en-GB" : lang);

/** A name, an hour or an amount keeps its own direction, whatever the line it stands in. */
const apart = (text: string): string => (text === "" ? "" : `\u2068${text}\u2069`);
const line = (parts: readonly (string | null | undefined | false)[]): string =>
  parts
    .filter((p): p is string => typeof p === "string" && p !== "")
    .map(apart)
    .join(" · ");
const upper = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

export function briefAmount(minor: number, currency: string, lang: Lang): string {
  const digits =
    new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
      .maximumFractionDigits ?? 2;
  const amount = minor / 10 ** digits;
  return new Intl.NumberFormat(localeOf(lang), {
    style: "currency",
    currency,
    minimumFractionDigits: Number.isInteger(amount) ? 0 : digits,
  }).format(amount);
}

const format = (iso: string, lang: Lang, how: Intl.DateTimeFormatOptions): string =>
  firstOfMonth(
    new Intl.DateTimeFormat(localeOf(lang), { ...how, timeZone: "UTC" }).format(
      new Date(`${iso}T00:00:00Z`),
    ),
    lang,
  );

/** "4 – 9 January", or both months where a stay goes over into the next. */
export const briefStay = (from: string, to: string, lang: Lang): string =>
  firstOfMonth(
    new Intl.DateTimeFormat(localeOf(lang), {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    }).formatRange(new Date(`${from}T00:00:00Z`), new Date(`${to}T00:00:00Z`)),
    lang,
  );

/**
 * The morning brief as a mail (spec 11 §11.2a): what needs somebody first, then the day as it
 * will go, then what is new and what was done without them.
 */
export function briefContent(b: Brief, lang: Lang, url: (path: string) => string): MailContent {
  const c: BriefCopy = BRIEF[lang];
  const plural = new Intl.PluralRules(localeOf(lang));
  const n = (forms: BriefCopy["count"][keyof BriefCopy["count"]], count: number): string =>
    (forms[plural.select(count)] ?? forms.other).replace("{n}", String(count));
  const say = (text: string, values: Record<string, string>): string =>
    text.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "");
  const tomorrow = LocalDate.parse(b.day).plusDays(1).toString();
  const day = (iso: string): string =>
    iso === b.day
      ? c.today
      : iso === tomorrow
        ? c.tomorrow
        : format(iso, lang, { weekday: "short", day: "numeric", month: "short" });
  const channel = (raw: string | null): string =>
    channelKey(raw ?? "") === "direct" ? c.direct : channelTitle(raw);

  const section = (title: string, rows: readonly MailRow[], all?: string): MailSection[] =>
    rows.length === 0
      ? []
      : [
          {
            title,
            rows: rows.slice(0, ROWS),
            ...(rows.length > ROWS
              ? { more: { label: n(c.count.more, rows.length - ROWS), url: url(all ?? "/") } }
              : {}),
          },
        ];

  const need = (x: BriefNeed): MailRow => {
    const w = c.need[x.kind];
    const values = { home: apart(x.home ?? ""), site: apart(x.site ? channel(x.site) : "") };
    // a row about one home whose title already names it does not name it twice
    const named = x.n === 1 && w.title.one?.includes("{home}");
    return {
      what: say(n(w.title, x.n), values),
      more: line([
        !named && x.home,
        x.day && x.kind !== "quote" ? day(x.day) : null,
        x.at && say(c.answerBy, { at: x.at }),
        x.late ? n(c.count.late, x.late) : null,
        w.tail,
      ]),
      url: url(x.path),
    };
  };

  const moving = (s: BriefStay, arriving: boolean): MailRow => ({
    what: apart(s.home),
    more: line([
      arriving && s.guests !== null && s.guests > 0 ? n(c.count.guests, s.guests) : null,
      arriving ? n(c.count.nights, s.nights) : null,
      arriving ? channel(s.channel) : null,
      s.at && say(arriving ? c.comes : c.leaves, { at: s.at }),
      s.formOpen && c.form,
      s.dueMinor > 0 && say(c.owes, { amount: briefAmount(s.dueMinor, s.currency, lang) }),
    ]),
    url: url(s.path),
  });

  const since =
    b.since >= LocalDate.parse(b.day).minusDays(1).toString()
      ? c.sinceYesterday
      : say(c.since, { day: format(b.since, lang, { weekday: "long" }) });
  const booked = b.booked.filter((x) => !x.cancelled);
  const cancelled = b.booked.filter((x) => x.cancelled);
  const done: MailRow[] = [
    ...(["answers", "messages", "nights"] as const)
      .filter((k) => b.done[k] > 0)
      .map((k) => ({ what: n(c.done[k], b.done[k]), quiet: true })),
    ...b.done.paid.map((p) => ({
      what: say(c.done.paid, { amount: briefAmount(p.amountMinor, p.currency, lang) }),
      quiet: true,
    })),
  ];

  const counts = [
    b.arrivals.length > 0 && n(c.count.arrivals, b.arrivals.length),
    b.departures.length > 0 && n(c.count.departures, b.departures.length),
    b.cleans.length > 0 && n(c.count.cleans, b.cleans.length),
  ].filter((x): x is string => x !== false);
  const news = [
    booked.length > 0 && n(c.count.booked, booked.length),
    cancelled.length > 0 && n(c.count.cancelled, cancelled.length),
  ].filter((x): x is string => x !== false);
  const waits = b.needs.length > 0 ? n(c.count.needs, b.needs.length) : null;
  // the subject is all that many people read: what is to be done, then the day, then the news
  const subject = [waits, ...counts, ...(waits || counts.length > 0 ? [] : news)].filter(
    (x): x is string => x !== null,
  );
  const lead = [...counts, ...news].join(c.comma);

  return {
    subject: say(c.subject, { what: subject.join(c.comma) }),
    heading: upper(format(b.day, lang, { weekday: "long", day: "numeric", month: "long" })),
    paragraphs: [`${waits ? `${waits}.` : c.nothing}${lead ? ` ${lead}.` : ""}`],
    facts: [],
    sections: [
      ...section(c.title.needs, b.needs.map(need)),
      ...section(
        c.title.arrivals,
        b.arrivals.map((s) => moving(s, true)),
        "/reservations?view=arrivals_today",
      ),
      ...section(
        c.title.departures,
        b.departures.map((s) => moving(s, false)),
        "/reservations?view=departures_today",
      ),
      ...section(
        c.title.cleans,
        b.cleans.map((x) => ({
          what: apart(x.home),
          more: line([
            // figures have no direction of their own: in Arabic the first hour stands on the right
            x.to
              ? `${lang === "ar" ? "\u200f" : ""}${x.from} – ${x.to}`
              : say(c.fromHour, { from: x.from }),
            x.by ?? (x.asked ? c.nobody : null),
          ]),
          url: url(x.path),
        })),
        "/operations",
      ),
      ...section(
        `${c.title.booked} ${since}`,
        [...booked, ...cancelled].map((x) => ({
          what: apart(x.home),
          more: line([
            x.cancelled && c.cancelled,
            briefStay(x.arrival, x.departure, lang),
            channel(x.channel),
            x.totalMinor !== null && !x.cancelled && briefAmount(x.totalMinor, x.currency, lang),
          ]),
          url: url(x.path),
        })),
        "/reservations",
      ),
      ...section(`${c.title.done} ${since}`, done),
    ],
    button: { label: c.button, url: url("/") },
    notes: [c.why],
    small: { label: c.change, url: url("/brief") },
  };
}
