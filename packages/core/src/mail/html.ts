import { escapeHtml } from "../shared/markup.js";
import { inkOn, readableOnWhite } from "./colour.js";
import type {
  Letter,
  LetterDay,
  LetterFact,
  LetterItem,
  LetterNote,
  LetterTable,
} from "./types.js";

/**
 * A letter as HTML that mailboxes show the same: tables for the layout, styles on the elements,
 * no script, no web font, nothing fetched but the picture of the place. Everything that comes from
 * outside is escaped, and only http(s) addresses become links.
 */

/** Marks a value set into an Arabic sentence, so a Latin name or a figure keeps its own direction. */
export const ISOLATE = { open: "\u2068", close: "\u2069" } as const;

/** A sentence, escaped; the marked values in it get an element of their own. */
const words = (s: string): string =>
  escapeHtml(s).replaceAll(ISOLATE.open, "<bdi>").replaceAll(ISOLATE.close, "</bdi>");

/** The same sentence where there are no elements: a subject line, plain text. */
export const plainWords = (s: string): string =>
  s.replaceAll(ISOLATE.open, "").replaceAll(ISOLATE.close, "");

/** An address a letter may point to, or null: a link from outside is never followed blindly. */
export function webAddress(url: string | undefined): string | null {
  if (!url || !/^https?:\/\/\S+$/i.test(url)) return null;
  return url;
}

const INK = "#141716";
const MUTED = "#4b5553";
const LINE = "#e3e6e4";
const GROUND = "#f4f5f4";
/** The product's teal, for a sender without a colour of their own. */
export const DEFAULT_COLOUR = "#0f766e";

const FONT =
  "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,'Noto Sans Arabic',sans-serif";

/** Lines as they were typed, with the addresses in them made into links. */
function typed(body: string, link: string): string {
  return escapeHtml(body.replace(/\r\n?/g, "\n"))
    .replace(
      // after escaping, "&amp;" may sit inside an address; a trailing mark belongs to the sentence
      /https?:\/\/[^\s<]+[^\s<.,;:!?)\]]/g,
      (u) => `<a href="${u}" style="color:${link};word-break:break-all">${u}</a>`,
    )
    .replace(/\n/g, "<br>");
}

/** What somebody wrote, in a box of its own and in the direction it is written in. */
const spoken = (body: string, link: string): string =>
  `<div class="quote" style="margin:4px 0 16px;padding:14px 16px;border-radius:12px;background:${GROUND};font-size:16px;line-height:1.6;color:${INK}" dir="auto">${typed(body, link)}</div>`;

const paragraph = (html: string, size = 16, colour = INK, top = 0): string =>
  `<p class="${colour === INK ? "ink" : "muted"}" style="margin:${String(top)}px 0 12px;font-size:${String(size)}px;line-height:1.55;color:${colour}">${html}</p>`;

function dayCell(d: LetterDay, start: "left" | "right", first: boolean): string {
  const gap = first ? `padding-${start === "left" ? "right" : "left"}:8px` : "";
  return `<td class="half" width="50%" valign="top" align="${start}" style="padding-bottom:4px;${gap}">
<div class="muted" style="font-size:13px;line-height:1.4;color:${MUTED}">${escapeHtml(d.label)}</div>
<div class="ink" style="font-size:16px;line-height:1.4;font-weight:700;color:${INK}">${escapeHtml(d.day)}</div>
<div class="muted" style="font-size:14px;line-height:1.4;color:${MUTED}">${words(d.time)}</div>
</td>`;
}

function factRow(f: LetterFact, start: "left" | "right", first: boolean): string {
  const end = start === "left" ? "right" : "left";
  const line = first ? "" : `border-top:1px solid ${LINE};`;
  const value = f.ltr
    ? `<span dir="ltr" style="unicode-bidi:isolate">${escapeHtml(f.value)}</span>`
    : escapeHtml(f.value);
  const weight = f.strong ? "font-weight:700;font-size:16px" : "font-size:15px";
  return `<tr>
<td class="muted line" valign="top" align="${start}" style="${line}padding:10px 0;font-size:14px;line-height:1.45;color:${MUTED}">${words(f.label)}</td>
<td class="ink line" valign="top" align="${end}" style="${line}padding:10px 0;padding-${start}:16px;${weight};line-height:1.45;color:${INK}">${value}</td>
</tr>`;
}

function itemRow(i: LetterItem, start: "left" | "right", first: boolean): string {
  const line = first ? "" : `border-top:1px solid ${LINE};`;
  const href = webAddress(i.url);
  const title = href
    ? `<a class="ink" href="${escapeHtml(href)}" style="color:${INK};text-decoration:underline">${words(i.title)}</a>`
    : words(i.title);
  const text = i.text
    ? `<div class="muted" style="padding-top:2px;font-size:15px;line-height:1.5;color:${MUTED}" dir="auto">${words(i.text)}</div>`
    : "";
  return `<tr><td class="line" align="${start}" style="${line}padding:13px 0;text-align:${start}">
<div class="ink" style="font-size:16px;line-height:1.4;font-weight:700;color:${INK}">${title}</div>
${text}
</td></tr>`;
}

/** What makes a card of each row on a phone; only a letter with a table carries it. */
const cards = (start: "left" | "right"): string => {
  const end = start === "left" ? "right" : "left";
  return `
@media (max-width:520px){
.rows thead,.rows .none{display:none!important}
.rows,.rows tbody{display:block!important}
.rows tr{display:block!important;padding:10px 0!important;border-top:1px solid ${LINE}}
.rows td{display:block!important;overflow:hidden;padding:3px 0!important;border:0!important;text-align:${end}!important}
.rows .word{text-align:${start}!important}
.rows .name{display:block!important;float:${start};padding-${end}:12px}
}`;
};

/**
 * Rows under the names of their columns. A phone has no room for six of them: there each row is a
 * card, and every value stands beside its name, which is hidden everywhere else.
 */
function dataTable(t: LetterTable, start: "left" | "right"): string {
  const end = start === "left" ? "right" : "left";
  const side = (i: number): string => (t.columns[i]?.figure ? end : start);
  /** Room before the next column; the last one ends where the letter does. */
  const gap = (i: number): string => {
    const next = i === t.columns.length - 1 ? "0" : "12px";
    return start === "left" ? `padding:9px ${next} 9px 0` : `padding:9px 0 9px ${next}`;
  };
  const names = t.columns
    .map(
      (c, i) =>
        `<th class="muted line" role="columnheader" scope="col" valign="bottom" align="${side(i)}" style="border-bottom:1px solid ${LINE};${gap(i)};font-size:13px;line-height:1.35;font-weight:400;color:${MUTED}">${escapeHtml(c.label)}</th>`,
    )
    .join("");
  const row = (cells: readonly string[], total: boolean): string =>
    `<tr role="row" class="line">${t.columns
      .map((c, i) => {
        const text = cells[i] ?? "";
        // "Total" and the currency in front of it are nobody's value
        const word = total && !c.figure;
        const name = !word
          ? `<span class="name muted" style="display:none;mso-hide:all;font-weight:400;color:${MUTED}">${escapeHtml(c.label)}</span>`
          : "";
        return `<td class="ink line${text ? "" : " none"}${word ? " word" : ""}" role="cell" valign="top" align="${side(i)}" style="border-bottom:1px solid ${LINE};${gap(i)};font-size:14px;line-height:1.4;font-weight:${total ? "700" : "400"};color:${INK}">${name}<bdi>${escapeHtml(text)}</bdi></td>`;
      })
      .join("")}</tr>`;
  return `<table role="table" class="rows" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:12px 0 8px;border-collapse:collapse">
<thead><tr role="row">${names}</tr></thead>
<tbody>${t.rows.map((r) => row(r, false)).join("\n")}${t.totals.map((r) => row(r, true)).join("\n")}</tbody>
</table>`;
}

function note(n: LetterNote): string {
  const href = webAddress(n.link?.url);
  const link =
    n.link && href
      ? ` <a class="muted" href="${escapeHtml(href)}" style="color:${MUTED};text-decoration:underline">${escapeHtml(n.link.label)}</a>`
      : "";
  return `<p class="muted" style="margin:0 0 6px;font-size:12px;line-height:1.5;color:${MUTED}">${words(n.text)}${link}</p>`;
}

export function letterHtml(l: Letter): string {
  const rtl = l.language === "ar";
  const start = rtl ? "right" : "left";
  // columns side by side need the room; lines of text are easier to read without it
  const width = l.table ? "760" : "600";
  const colour = l.colour ?? DEFAULT_COLOUR;
  const link = readableOnWhite(colour) ? colour : INK;
  const photo = webAddress(l.photo);
  const href = webAddress(l.button?.url);
  const blocks: string[] = [];
  if (l.hello) blocks.push(paragraph(words(l.hello)));
  for (const p of l.lead) blocks.push(paragraph(words(p)));
  if (l.quote) blocks.push(spoken(l.quote, link));
  if (l.days)
    blocks.push(
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:12px 0 8px"><tr>${dayCell(l.days[0], start, true)}${dayCell(l.days[1], start, false)}</tr></table>`,
    );
  if (l.facts?.length)
    blocks.push(
      `<table role="presentation" class="line" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 12px;border-top:1px solid ${LINE};border-bottom:1px solid ${LINE}">${l.facts.map((f, i) => factRow(f, start, i === 0)).join("")}</table>`,
    );
  if (l.items?.length)
    blocks.push(
      `<table role="presentation" class="line" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 12px;border-top:1px solid ${LINE};border-bottom:1px solid ${LINE}">${l.items.map((x, i) => itemRow(x, start, i === 0)).join("")}</table>`,
    );
  if (l.table) blocks.push(dataTable(l.table, start));
  if (l.howTo)
    blocks.push(
      paragraph(`<strong>${words(l.howTo.title)}</strong>`, 16, INK, 16),
      spoken(l.howTo.words, link),
    );
  if (l.button && href)
    blocks.push(
      `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0 18px"><tr><td align="center" bgcolor="${colour}" style="border-radius:12px;background:${colour}"><a href="${escapeHtml(href)}" style="display:inline-block;padding:13px 22px;border-radius:12px;font-size:16px;font-weight:700;line-height:1.3;text-decoration:none;color:${inkOn(colour)}">${words(l.button.label)}</a></td></tr></table>`,
    );
  for (const p of l.after ?? []) blocks.push(paragraph(words(p), 14, MUTED));
  if (l.regards)
    blocks.push(
      `${paragraph(
        `${escapeHtml(l.regards.words)}<br><strong>${escapeHtml(l.regards.name)}</strong>${
          l.regards.phone
            ? `<br><span class="muted" dir="ltr" style="unicode-bidi:isolate;color:${MUTED}">${escapeHtml(l.regards.phone)}</span>`
            : ""
        }`,
      )}`,
    );
  return `<!doctype html>
<html lang="${l.language}" dir="${rtl ? "rtl" : "ltr"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<meta name="format-detection" content="telephone=no,date=no,address=no">
<title>${escapeHtml(plainWords(l.subject))}</title>
<style>
@media (max-width:520px){.pad{padding-left:20px!important;padding-right:20px!important}.title{font-size:23px!important}}
@media (max-width:380px){.half{display:block!important;width:100%!important;padding:0 0 10px!important}}${l.table ? cards(start) : ""}
@media (prefers-color-scheme:dark){
.ground{background:#101413!important}.card{background:#1d2423!important}
.ink{color:#e6ebe9!important}.muted{color:#b6c0bd!important}
.line{border-color:#2f3a38!important}.quote{background:#2a3331!important;color:#e6ebe9!important}
}
</style>
<style>@supports (object-fit:cover){.photo{height:240px!important;object-fit:cover!important}}</style>
</head>
<body class="ground" style="margin:0;padding:0;background:${GROUND}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(plainWords(l.preview))}</div>
<table role="presentation" class="ground" dir="${rtl ? "rtl" : "ltr"}" lang="${l.language}" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${GROUND};font-family:${FONT}">
<tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="${width}" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:${width}px">
<tr><td class="pad" align="${start}" style="padding:0 32px 14px">
<div class="ink" style="font-size:16px;font-weight:700;line-height:1.3;color:${INK}">${escapeHtml(l.sender)}</div>${
    l.about
      ? `\n<div class="muted" style="font-size:13px;line-height:1.4;color:${MUTED}">${escapeHtml(l.about)}</div>`
      : ""
  }
</td></tr>
<tr><td class="card" style="background:#ffffff;border-radius:16px;overflow:hidden">
${photo ? `<img class="photo" src="${escapeHtml(photo)}" alt="" width="600" style="display:block;width:100%;max-width:600px;border-radius:16px 16px 0 0">` : ""}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="pad" align="${start}" style="padding:28px 32px 20px">
<h1 class="ink title" style="margin:0 0 14px;font-size:26px;line-height:1.25;font-weight:800;color:${INK}">${words(l.title)}</h1>
${blocks.join("\n")}
</td></tr></table>
</td></tr>
<tr><td class="pad" align="${start}" style="padding:16px 32px 0">
${l.footer.map((f) => note(f)).join("\n")}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
`;
}
