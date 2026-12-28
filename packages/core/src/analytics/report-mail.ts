import type { DateRange } from "../shared/date-range.js";
import { escapeMarkup } from "../shared/markup.js";
import { reportWords, type ReportLanguage } from "./report-words/index.js";
import { cellText, columnName, isFigure, periodText, totalCells } from "./report-text.js";
import {
  columnKind,
  REPORT_FACTS,
  REPORTS,
  type Cadence,
  type ReportRow,
  type ReportTable,
} from "./reports.js";

/** What fits in a mail that somebody reads standing up; the attached file has every row. */
const SHOWN = 20;

export interface ReportMail {
  subject: string;
  text: string;
  html: string;
}

const STYLE = {
  body: "margin:0;padding:0;background:#f4f6f5",
  page: "max-width:760px;margin:0 auto;padding:28px 16px;color:#1d2725;font:15px/1.5 -apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif",
  title: "margin:0;font-size:22px;line-height:1.3",
  muted: "margin:4px 0 0;color:#4b5553;font-size:14px",
  small: "margin:24px 0 0;color:#4b5553;font-size:13px",
  table: "width:100%;margin:20px 0 0;border-collapse:collapse;background:#ffffff;font-size:14px",
  button:
    "display:inline-block;margin:20px 0 0;padding:10px 18px;border-radius:10px;background:#0f766e;color:#ffffff;font-weight:600;text-decoration:none",
} as const;

/**
 * The letter around a report that somebody asked for every morning, week or month (spec 11 §11.3):
 * the columns that say most and the first rows, so that who arrives today is read without opening
 * anything. Written in the language of whoever set it up.
 */
export function reportMail(
  table: ReportTable,
  language: ReportLanguage,
  about: {
    period: DateRange;
    property: string | null;
    organization: string;
    cadence: Cadence;
    url: string;
  },
): ReportMail {
  const say = reportWords(language);
  const { name } = say.reports[table.key];
  const period = periodText(about.period, language);
  const place = about.property ?? say.allProperties;
  const columns = table.columns.filter(
    (c) => c === "currency" || REPORTS[table.key].brief.includes(c),
  );
  const read = (row: ReportRow): string[] =>
    columns.map((c) =>
      cellText(columnKind(c), row.cells[table.columns.indexOf(c)] ?? null, row.currency, language),
    );
  const names = columns.map((c) => columnName(c, language));
  const rows = table.rows.slice(0, SHOWN).map(read);
  const totals = table.totals.map((row) => read(row).map((text) => text || null));
  const facts = table.facts
    .filter((f) => f.value !== null)
    .map(
      (f) => [say.facts[f.key], cellText(REPORT_FACTS[f.key], f.value, null, language)] as const,
    );
  const more =
    table.rows.length > SHOWN
      ? say.mail.firstRows
          .replace("{shown}", cellText("count", SHOWN, null, language))
          .replace("{all}", cellText("count", table.rows.length, null, language))
      : null;
  const why = say.mail.why
    .replace("{organization}", about.organization)
    .replace("{cadence}", say.mail.cadence[about.cadence]);

  const text = [
    name,
    `${period} · ${place}`,
    "",
    ...facts.map(([label, value]) => `${label} · ${value}`),
    ...(facts.length > 0 ? [""] : []),
    ...(rows.length > 0
      ? [names.join(" · "), ...rows.map((r) => r.map((c) => c || "–").join(" · "))]
      : [say.mail.nothing]),
    ...(rows.length > 0 ? totals : []).map((r) =>
      // an amount says its currency itself
      [
        say.total,
        ...r.flatMap((c, i) =>
          c === null || columns[i] === "currency" ? [] : [`${names[i]!} ${c}`],
        ),
      ].join(" · "),
    ),
    ...(more ? ["", more] : []),
    "",
    say.mail.open,
    about.url,
    "",
    why,
  ].join("\n");

  const rtl = language === "ar";
  const side = (i: number) => (isFigure(columnKind(columns[i]!)) !== rtl ? "right" : "left");
  const cell = (tag: "td" | "th", i: number, content: string, extra = "") =>
    `<${tag}${tag === "th" ? ' scope="col"' : ""} style="padding:8px 10px;border-bottom:1px solid #e3e6e4;text-align:${side(i)};vertical-align:top;${extra}">${escapeMarkup(content)}</${tag}>`;
  const line = (cells: readonly string[], extra = "") =>
    `<tr>${cells.map((c, i) => cell("td", i, c, extra)).join("")}</tr>`;
  const list =
    rows.length > 0
      ? `<table style="${STYLE.table}"><thead><tr>${names.map((n, i) => cell("th", i, n, "color:#4b5553;font-size:13px;")).join("")}</tr></thead>` +
        `<tbody>${rows.map((r) => line(r)).join("")}${totals
          .map((r) =>
            line(
              totalCells(r, say.total).map((c) => c ?? ""),
              "font-weight:700;",
            ),
          )
          .join("")}</tbody></table>`
      : `<p style="${STYLE.muted};margin-top:20px">${escapeMarkup(say.mail.nothing)}</p>`;
  const html =
    `<!doctype html><html lang="${language}" dir="${rtl ? "rtl" : "ltr"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeMarkup(name)}</title></head>` +
    `<body style="${STYLE.body}"><div dir="${rtl ? "rtl" : "ltr"}" style="${STYLE.page};text-align:${rtl ? "right" : "left"}">` +
    `<h1 style="${STYLE.title}">${escapeMarkup(name)}</h1><p style="${STYLE.muted}">${escapeMarkup(`${period} · ${place}`)}</p>` +
    facts
      .map(
        ([label, value]) =>
          `<p style="${STYLE.muted}">${escapeMarkup(label)} <strong>${escapeMarkup(value)}</strong></p>`,
      )
      .join("") +
    list +
    (more ? `<p style="${STYLE.muted};margin-top:12px">${escapeMarkup(more)}</p>` : "") +
    `<a href="${escapeMarkup(about.url)}" style="${STYLE.button}">${escapeMarkup(say.mail.open)}</a>` +
    `<p style="${STYLE.small}">${escapeMarkup(why)}</p></div></body></html>`;

  return {
    subject: `${name} · ${period}${about.property ? ` · ${about.property}` : ""}`,
    text,
    html,
  };
}
