/** One thing in a list: what it is, what to know about it, and where it is. */
export interface MailRow {
  what: string;
  more?: string;
  url?: string;
  /** A remark, not something to open: no weight and no link. */
  quiet?: boolean;
}

export interface MailSection {
  title: string;
  rows: readonly MailRow[];
  /** Where the rest of a long list is. */
  more?: { label: string; url: string };
}

/** One mail, already in the reader's language, before it becomes HTML and plain text. */
export interface MailContent {
  subject: string;
  heading: string;
  /** Plain text. A line break stays a line break; nothing here is ever read as HTML. */
  paragraphs: string[];
  /** The two or three things people look the mail up for: dates, reference, amount. */
  facts: [label: string, value: string][];
  /** Lists under a title of their own: the morning brief. */
  sections?: readonly MailSection[];
  button: { label: string; url: string } | null;
  /** Small print under the button. */
  notes: string[];
  /** A quiet link at the end: where a mail that comes every day is changed or stopped. */
  small?: { label: string; url: string };
}

export interface MailFrame {
  /** Whose mail it is: the property for a guest, the product for the team. */
  sender: string;
  lang: string;
  rtl: boolean;
  /** "If the button does not work, open this address:" in the reader's language. */
  linkHint: string;
}

export const escapeHtml = (s: string): string =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/** Only a web address may become a link: a value from a guest never turns into `javascript:`. */
const safeUrl = (url: string): string | null => (/^https?:\/\//i.test(url) ? url : null);

const lines = (s: string): string => escapeHtml(s).replace(/\r?\n/g, "<br>");

/** The plain-text half, for readers and mail apps that prefer it. */
export function toText(c: MailContent): string {
  const parts = [c.heading, ...c.paragraphs];
  if (c.facts.length) parts.push(c.facts.map(([k, v]) => `${k}: ${v}`).join("\n"));
  for (const s of c.sections ?? [])
    parts.push(
      [
        s.title.toUpperCase(),
        ...s.rows.flatMap((r) => [`- ${r.what}`, ...(r.more ? [`  ${r.more}`] : [])]),
        ...(s.more ? [`  ${s.more.label}: ${s.more.url}`] : []),
      ].join("\n"),
    );
  if (c.button) parts.push(`${c.button.label}:\n${c.button.url}`);
  parts.push(...c.notes);
  if (c.small) parts.push(`${c.small.label}: ${c.small.url}`);
  return parts.filter((p) => p !== "").join("\n\n");
}

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

/**
 * The HTML half: one column, inline styles and tables, because that is what mail apps
 * agree on. No remote images, so nothing is blocked and nobody is tracked.
 */
export function toHtml(c: MailContent, f: MailFrame): string {
  const start = f.rtl ? "right" : "left";
  const end = f.rtl ? "left" : "right";
  const p = (html: string, style: string) =>
    `<p style="margin:0 0 16px;font-family:${FONT};${style}">${html}</p>`;
  const facts = c.facts
    .map(
      ([k, v]) =>
        `<tr><td style="padding:10px 0;border-top:1px solid #e3e8e6;font-family:${FONT};font-size:14px;color:#5c6b66;text-align:${start}">${escapeHtml(k)}</td>` +
        `<td style="padding:10px 0;border-top:1px solid #e3e8e6;font-family:${FONT};font-size:14px;font-weight:600;color:#14211d;text-align:${end}"><bdi>${escapeHtml(v)}</bdi></td></tr>`,
    )
    .join("");
  const link = (label: string, to: string | undefined, style: string): string => {
    const at = to === undefined ? null : safeUrl(to);
    return at === null
      ? escapeHtml(label)
      : `<a href="${escapeHtml(at)}" style="${style}">${escapeHtml(label)}</a>`;
  };
  const sections = (c.sections ?? [])
    .map((s) => {
      const rows = s.rows
        .map(
          (r) =>
            `<tr><td style="padding:10px 0;border-top:1px solid #e3e8e6;font-family:${FONT};text-align:${start}">` +
            `<div style="font-size:15px;line-height:1.4;color:#14211d;${r.quiet ? "" : "font-weight:600"}">${link(r.what, r.quiet ? undefined : r.url, "color:#14211d;text-decoration:none")}</div>` +
            (r.more
              ? `<div style="font-size:13px;line-height:1.5;color:#5c6b66">${escapeHtml(r.more)}</div>`
              : "") +
            `</td></tr>`,
        )
        .join("");
      const more = s.more
        ? `<tr><td style="padding:8px 0;border-top:1px solid #e3e8e6;font-family:${FONT};font-size:13px;text-align:${start}">${link(s.more.label, s.more.url, "color:#0f766e;font-weight:600")}</td></tr>`
        : "";
      return (
        `<h2 style="margin:20px 0 6px;font-family:${FONT};font-size:13px;line-height:1.4;font-weight:700;color:#0f766e">${escapeHtml(s.title)}</h2>` +
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-bottom:1px solid #e3e8e6">${rows}${more}</table>`
      );
    })
    .join("");
  const url = c.button ? safeUrl(c.button.url) : null;
  const button =
    c.button && url
      ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px"><tr><td style="border-radius:999px;background:#0f766e">` +
        `<a href="${escapeHtml(url)}" style="display:inline-block;padding:13px 26px;font-family:${FONT};font-size:16px;font-weight:600;color:#ffffff;text-decoration:none">${escapeHtml(c.button.label)}</a></td></tr></table>`
      : "";
  const hint = url
    ? p(
        `${escapeHtml(f.linkHint)}<br><a href="${escapeHtml(url)}" style="color:#0f766e;word-break:break-all">${escapeHtml(url)}</a>`,
        "font-size:12px;line-height:1.5;color:#5c6b66",
      )
    : "";
  return [
    `<!doctype html><html lang="${escapeHtml(f.lang)}" dir="${f.rtl ? "rtl" : "ltr"}"><head><meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${escapeHtml(c.subject)}</title></head>`,
    `<body style="margin:0;padding:0;background:#f3f6f5">`,
    // the grey line a mail app shows after the subject
    `<div style="display:none;max-height:0;overflow:hidden">${escapeHtml((c.paragraphs[0] ?? "").slice(0, 140))}</div>`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f6f5"><tr><td align="center" style="padding:24px 12px">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;border-top:4px solid #0f766e"><tr><td style="padding:28px 28px 12px;text-align:${start}">`,
    p(escapeHtml(f.sender), "font-size:14px;font-weight:600;color:#0f766e"),
    `<h1 style="margin:0 0 16px;font-family:${FONT};font-size:24px;line-height:1.3;color:#14211d">${escapeHtml(c.heading)}</h1>`,
    ...c.paragraphs.map((t) => p(lines(t), "font-size:16px;line-height:1.6;color:#14211d")),
    facts
      ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 20px;border-bottom:1px solid #e3e8e6">${facts}</table>`
      : "",
    sections ? `<div style="margin:0 0 24px">${sections}</div>` : "",
    button,
    ...c.notes.map((t) => p(lines(t), "font-size:13px;line-height:1.5;color:#5c6b66")),
    c.small
      ? p(
          link(c.small.label, c.small.url, "color:#0f766e"),
          "font-size:13px;line-height:1.5;color:#5c6b66",
        )
      : "",
    // a mail of links does not spell one of them out
    sections ? "" : hint,
    `</td></tr></table></td></tr></table></body></html>`,
  ].join("");
}
