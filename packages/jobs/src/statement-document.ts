import { firstOfMonth, Money } from "@pms/core";
import { A4, fitted, legible, Paper, textWidth, wrapped } from "./pdf.js";
import { statementPaper, type PaperFormat, type PaperSource } from "./statement-paper.js";
import { statementWords } from "./statement-words.js";

export interface StatementOnPaper extends PaperSource {
  id: string;
  ownerName: string;
  propertyTitle: string;
  currency: string;
}

const LEFT = 48;
const RIGHT = A4.width - 48;
const BOTTOM = A4.height - 64;
const GREY = 0.42;
const ACCENT: [number, number, number] = [0.06, 0.46, 0.43];
const TINT: [number, number, number] = [0.93, 0.965, 0.96];

/** Amounts, days and percentages the way they are written on a paper in this language. */
export function paperFormat(locale: string, currency: string): PaperFormat {
  const tag = locale.startsWith("en") ? "en-GB" : locale;
  const digits = Money.exponent(currency);
  const amount = new Intl.NumberFormat(tag, {
    style: "currency",
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  const day = new Intl.DateTimeFormat(tag, { day: "numeric", month: "short", timeZone: "UTC" });
  const percent = new Intl.NumberFormat(tag, { style: "percent", maximumFractionDigits: 2 });
  return {
    money: (minor) => amount.format(Number(Money.of(minor, currency).toDecimalString())),
    day: (iso) => firstOfMonth(day.format(new Date(`${iso}T00:00:00Z`)), tag),
    percent: (bps) => percent.format(bps / 10_000),
  };
}

/**
 * The language of the paper: the owner's, where its fonts can write it. An Arabic statement is read, and
 * printed, on the owner's page; the file that travels with the mail is in English then.
 */
export const paperLanguage = (locale: string): "en" | "fr" =>
  locale.slice(0, 2).toLowerCase() === "fr" ? "fr" : "en";

/** What the fonts cannot write is left out, part by part, instead of printed as question marks. */
const readable = (text: string): string =>
  text
    .split(" · ")
    .filter((part) => legible(part) || !/\p{L}/u.test(part))
    .join(" · ");

/** One owner statement as a file to keep (spec 17 §17.2, STMT-6 and STMT-11). */
export function statementDocument(
  st: StatementOnPaper,
  about: { organization: string; locale: string; issued: string },
): Uint8Array {
  const locale = paperLanguage(about.locale);
  const w = statementWords(locale);
  const f = paperFormat(locale, st.currency);
  const p = statementPaper(st, locale, f);
  const digits = Money.exponent(st.currency);
  const plain = new Intl.NumberFormat(locale === "en" ? "en-GB" : locale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  const figure = (minor: number) =>
    plain.format(Number(Money.of(minor, st.currency).toDecimalString()));
  const long = (iso: string) =>
    firstOfMonth(
      new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
        dateStyle: "long",
        timeZone: "UTC",
      }).format(new Date(iso)),
      locale,
    );

  const property = legible(st.propertyTitle) ? st.propertyTitle : "";
  const running = [w.statement, p.period, property].filter(Boolean).join(" · ");
  const paper = new Paper({
    title: running,
    author: legible(about.organization) ? about.organization : "OTAbridge",
    language: locale,
  });

  let y = 60;
  const room = (needed: number, head?: () => void) => {
    if (y + needed <= BOTTOM) return;
    paper.addPage();
    y = 60;
    paper.text(LEFT, y, running, { size: 9, color: GREY });
    y += 26;
    head?.();
  };

  // who, what and when
  if (legible(about.organization))
    paper.text(LEFT, y, fitted(about.organization, 300, 11, true), {
      size: 11,
      bold: true,
      color: ACCENT,
    });
  paper.text(LEFT, y + 34, w.statement, { size: 22, bold: true });
  // a month has no capital in French, but a line does
  const month = p.period.charAt(0).toLocaleUpperCase(locale) + p.period.slice(1);
  paper.text(LEFT, y + 54, [month, property].filter(Boolean).join(" · "), { size: 12, color: 0.3 });
  const facts: Array<[string, string]> = [
    [w.paper.owner, legible(st.ownerName) ? st.ownerName : ""],
    [w.paper.number, st.id.slice(-6).toUpperCase()],
    [w.paper.issued, long(about.issued)],
  ];
  facts
    .filter(([, value]) => value !== "")
    .forEach(([label, value], i) => {
      paper.text(RIGHT - 130, y + i * 14, label, { size: 9, color: GREY, align: "right" });
      paper.text(RIGHT, y + i * 14, fitted(value, 122, 9), { size: 9, align: "right" });
    });

  // the one number everybody looks for
  y += 78;
  paper.box(LEFT, y, RIGHT - LEFT, 54, TINT);
  paper.text(LEFT + 16, y + 32, p.dueMinor > 0 ? w.paper.due : w.paper.nothingDue, {
    size: 12,
    bold: true,
  });
  paper.text(RIGHT - 16, y + 34, f.money(p.dueMinor), { size: 20, bold: true, align: "right" });
  if (p.carriedMinor !== 0)
    paper.text(LEFT + 16, y + 46, p.carriedMinor > 0 ? w.paper.carried : w.paper.carriedOwed, {
      size: 8.5,
      color: GREY,
    });
  y += 84;

  const section = (title: string) => {
    room(70);
    paper.text(LEFT, y, title, { size: 12, bold: true });
    y += 18;
  };
  type Column = { x: number; label: string; align?: "right" };
  const header = (columns: Column[]) => {
    for (const c of columns)
      paper.text(c.x, y, c.label, { size: 8, color: GREY, align: c.align ?? "left" });
    paper.rule(LEFT, RIGHT, y + 5, 0.6);
    y += 19;
  };

  // every stay on one line
  section(w.paper.stays);
  const stays: Column[] = [
    { x: LEFT, label: w.paper.guest },
    { x: 236, label: w.paper.dates },
    { x: 352, label: w.paper.nights, align: "right" },
    { x: 418, label: w.accommodation, align: "right" },
    { x: 484, label: w.paper.fee, align: "right" },
    { x: RIGHT, label: w.paper.net, align: "right" },
  ];
  header(stays);
  if (p.stays.length === 0) {
    paper.text(LEFT, y, w.paper.noStays, { size: 9.5, color: GREY });
    y += 18;
  }
  for (const s of p.stays) {
    room(18, () => {
      header(stays);
    });
    const guest = legible(s.guest) ? s.guest : w.paper.guest;
    const name = fitted(guest, 110, 9.5, true);
    paper.text(LEFT, y, name, { size: 9.5, bold: true });
    const after = LEFT + textWidth(name, 9.5, true) + 6;
    paper.text(after, y, fitted(readable(s.channel), 230 - after, 9), { size: 9, color: GREY });
    if (s.arrival && s.departure)
      paper.text(236, y, `${f.day(s.arrival)} – ${f.day(s.departure)}`, { size: 9 });
    const nights = s.count === s.of ? String(s.of) : `${String(s.count)} / ${String(s.of)}`;
    paper.text(352, y, nights, { size: 9.5, align: "right" });
    paper.text(418, y, figure(s.accommodationMinor), { size: 9.5, align: "right" });
    const fee = s.channelFeeMinor === 0 ? "–" : figure(s.channelFeeMinor);
    paper.text(484, y, s.estimated ? `${fee} *` : fee, { size: 9.5, align: "right" });
    paper.text(RIGHT, y, figure(s.netMinor), { size: 9.5, align: "right" });
    paper.rule(LEFT, RIGHT, y + 6);
    y += 18;
  }
  y += 18;

  if (p.items.length > 0) {
    section(w.paper.other);
    const items: Column[] = [
      { x: LEFT, label: w.paper.date },
      { x: LEFT + 52, label: w.paper.item },
      { x: RIGHT, label: w.paper.amount, align: "right" },
    ];
    header(items);
    for (const item of p.items) {
      const width = RIGHT - LEFT - 52 - 90;
      const what = wrapped(readable(item.what), width, 9.5);
      const detail = item.detail ? wrapped(readable(item.detail), width, 8.5) : [];
      room(what.length * 13 + detail.length * 11 + 6, () => {
        header(items);
      });
      paper.text(LEFT, y, f.day(item.date), { size: 9 });
      paper.text(RIGHT, y, figure(item.amountMinor), { size: 9.5, align: "right" });
      what.forEach((l, i) => paper.text(LEFT + 52, y + i * 13, l, { size: 9.5 }));
      y += (what.length - 1) * 13;
      detail.forEach((l, i) =>
        paper.text(LEFT + 52, y + 12 + i * 11, l, { size: 8.5, color: GREY }),
      );
      y += detail.length === 0 ? 0 : 12 + (detail.length - 1) * 11;
      paper.rule(LEFT, RIGHT, y + 6);
      y += 19;
    }
    y += 18;
  }

  // the sum, kept on one page
  room(40 + p.sum.length * 16);
  paper.text(LEFT, y, w.paper.howTitle, { size: 12, bold: true });
  paper.text(RIGHT, y, st.currency, { size: 9, color: GREY, align: "right" });
  y += 20;
  for (const s of p.sum) {
    paper.text(LEFT, y, s.label, { size: 9.5 });
    paper.text(RIGHT, y, figure(s.amountMinor), { size: 9.5, align: "right" });
    y += 16;
  }
  paper.rule(LEFT, RIGHT, y - 8, 0.2, 1);
  y += 8;
  paper.text(LEFT, y, w.paper.due, { size: 11, bold: true });
  paper.text(RIGHT, y, f.money(p.dueMinor), { size: 11, bold: true, align: "right" });
  y += 32;

  const paragraph = (title: string, lines: string[]) => {
    if (lines.length === 0) return;
    const text = lines.flatMap((l) => wrapped(readable(l), RIGHT - LEFT, 9));
    room(18 + text.length * 13);
    paper.text(LEFT, y, title, { size: 9.5, bold: true });
    y += 15;
    for (const l of text) {
      paper.text(LEFT, y, l, { size: 9, color: 0.25 });
      y += 13;
    }
    y += 10;
  };
  paragraph(w.paper.terms, p.terms);
  paragraph(
    w.paper.notes,
    // the note that the asterisks in the table refer to
    p.notes.map((n) => (n.is === "estimated" ? `* ${n.text}` : n.text)),
  );

  for (let page = 1; page <= paper.pageCount; page++) {
    paper.text(LEFT, A4.height - 36, w.paper.foot, { size: 8, color: 0.5 }, page);
    paper.text(
      RIGHT,
      A4.height - 36,
      w.paper.page(page, paper.pageCount),
      { size: 8, color: 0.5, align: "right" },
      page,
    );
  }
  return paper.bytes();
}
