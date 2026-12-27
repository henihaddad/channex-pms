/** One mail, already in the reader's language, before it becomes HTML and plain text. */
export interface MailContent {
  subject: string;
  heading: string;
  /** Plain text. A line break stays a line break; nothing here is ever read as HTML. */
  paragraphs: string[];
  /** The two or three things people look the mail up for: dates, reference, amount. */
  facts: [label: string, value: string][];
  button: { label: string; url: string } | null;
  /** Small print under the button. */
  notes: string[];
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
  if (c.button) parts.push(`${c.button.label}:\n${c.button.url}`);
  parts.push(...c.notes);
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
    button,
    ...c.notes.map((t) => p(lines(t), "font-size:13px;line-height:1.5;color:#5c6b66")),
    hint,
    `</td></tr></table></td></tr></table></body></html>`,
  ].join("");
}
