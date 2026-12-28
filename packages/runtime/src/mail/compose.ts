import { firstOfMonth, type Brief, type Mailer } from "@pms/core";
import { briefContent } from "./brief.js";
import { CLEANER, type CleanerCopy, type CleanerNotice } from "./cleaner-copy.js";
import { GUEST, TEAM, type GuestCopy, type TeamCopy } from "./copy.js";
import { toHtml, toText, type MailContent } from "./layout.js";

export type Mail = Parameters<Mailer["send"]>[0];

export interface MailAttachment {
  filename: string;
  contentType: string;
  base64: string;
}

export interface RenderedMail {
  subject: string;
  text: string;
  html: string;
  /** The name in front of the address: a guest knows the place, not the software behind it. */
  sender: string;
  attachments: MailAttachment[];
}

const PRODUCT = "OTAbridge";
const GUEST_TEMPLATES = new Set([
  "booking_confirmation",
  "booking_abandoned",
  "guest_message",
  "quote_offer",
  "quote_changed",
  "quote_reminder",
]);

const language = (locale: string): string => locale.toLowerCase().split(/[-_]/)[0] ?? "en";

const fill = (text: string, values: Record<string, string>): string =>
  text.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "");

/** "Wednesday, 30 December 2026": a mail is read far from a calendar, so the weekday helps. */
function longDate(iso: string, lang: string, year: boolean): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const text = new Intl.DateTimeFormat(lang === "en" ? "en-GB" : lang, {
    weekday: "long",
    day: "numeric",
    month: "long",
    ...(year ? { year: "numeric" as const } : {}),
    timeZone: "UTC",
  }).format(new Date(`${iso}T00:00:00Z`));
  return firstOfMonth(text, lang);
}

/** "November 2026" for a statement's `2026-11`. */
function monthOf(period: string, lang: string): string {
  if (!/^\d{4}-\d{2}$/.test(period)) return period;
  return new Intl.DateTimeFormat(lang === "en" ? "en-GB" : lang, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${period}-01T00:00:00Z`));
}

/**
 * The names and dates of a mail as its reader should see them. The team works in the coming
 * days and reads without the year; `from` and `to` are dates for a stay and times for a cleaning.
 */
function readable(
  params: Record<string, string>,
  lang: string,
  year: boolean,
): Record<string, string> {
  const out: Record<string, string> = { ...params };
  for (const key of ["arrival", "departure", "date", "from", "to"])
    if (out[key]) out[key] = longDate(out[key], lang, year);
  if (out.period) out.period = monthOf(out.period, lang);
  // an amount or a reason that comes worded for each language: `amount_fr` for a reader of French
  for (const [key, value] of Object.entries(params))
    if (key.endsWith(`_${lang}`)) out[key.slice(0, -lang.length - 1)] = value;
  return out;
}

function guestContent(mail: Mail, c: GuestCopy, v: Record<string, string>): MailContent | null {
  const link = mail.params.portalUrl ?? mail.params.url;
  const button = (label: string) => (link ? { label, url: link } : null);
  switch (mail.template) {
    case "booking_confirmation":
      return {
        subject: fill(c.confirmationSubject, v),
        heading: c.confirmationHeading,
        paragraphs: [fill(c.confirmationText, v)],
        facts: (
          [
            [c.arrival, v.arrival],
            [c.departure, v.departure],
            [c.reference, v.reference],
            [c.total, v.total],
            [c.paidNow, v.dueNow],
          ] as [string, string | undefined][]
        ).filter((f): f is [string, string] => Boolean(f[1])),
        button: button(c.confirmationButton),
        notes: [c.confirmationNote],
      };
    case "booking_abandoned":
      return {
        subject: fill(c.abandonedSubject, v),
        heading: c.abandonedHeading,
        paragraphs: [fill(c.abandonedText, v)],
        facts: [],
        button: button(c.abandonedButton),
        notes: [c.abandonedNote],
      };
    case "quote_offer":
    case "quote_changed":
    case "quote_reminder": {
      const own = (mail.params.words ?? "").split(/\n{2,}/).filter((p) => p.trim() !== "");
      const [subject, text] =
        mail.template === "quote_offer"
          ? [c.quoteSubject, c.quoteText]
          : mail.template === "quote_changed"
            ? [c.quoteChangedSubject, c.quoteChangedText]
            : [c.quoteEndsSubject, c.quoteEndsText];
      return {
        subject: fill(subject, v),
        heading: fill(subject, v),
        // the host's own words, already in the guest's language, stand instead of ours
        paragraphs: own.length > 0 ? own : [fill(text, v)],
        facts: (
          [
            [c.arrival, v.arrival],
            [c.departure, v.departure],
            [c.total, v.total],
            [c.quoteUntil, v.until],
          ] as [string, string | undefined][]
        ).filter((f): f is [string, string] => Boolean(f[1])),
        button: button(c.quoteButton),
        notes: [mail.params.kept ? c.quoteKept : c.quoteNotKept],
      };
    }
    case "guest_message":
      return {
        subject: fill(c.messageSubject, v),
        heading: c.messageHeading,
        // the words are the host's own, already in the guest's language
        paragraphs: (mail.params.body ?? "").split(/\n{2,}/).filter((p) => p.trim() !== ""),
        facts: [],
        button: button(c.messageButton),
        notes: link ? [c.messageNote] : [],
      };
    default:
      return null;
  }
}

/** For whoever cleans, with an account or with a link (spec 08 §8.7a). */
function cleanerContent(mail: Mail, c: CleanerCopy, v: Record<string, string>): MailContent {
  const kind = (mail.params.kind ?? "") as CleanerNotice;
  const n = (c.notices as Partial<CleanerCopy["notices"]>)[kind];
  // a clean that nobody is waiting for has no deadline worth a mention
  v.hours = fill(!v.to || v.to >= "23:00" ? c.after : c.between, v);
  const subject = n ? fill(n.subject, v) : (v.text ?? "");
  return {
    subject,
    heading: subject,
    paragraphs: n ? fill(n.text, v).split(/\n{2,}/) : [],
    facts: v.address ? [[c.where, v.address]] : [],
    button: mail.params.url
      ? { label: kind === "link" ? c.linkButton : c.button, url: mail.params.url }
      : null,
    notes: [
      ...(kind === "task_new" ? [c.cannot] : []),
      ...(v.host && kind !== "link" ? [fill(c.why, v)] : []),
    ],
  };
}

function teamContent(
  mail: Mail,
  c: TeamCopy,
  v: Record<string, string>,
  appUrl: string,
): MailContent | null {
  const link = mail.params.portalUrl ?? mail.params.url;
  const button = (label: string, url = link) => (url ? { label, url } : null);
  const plain = (subject: string, text: string, label?: string): MailContent => ({
    subject: fill(subject, v),
    heading: fill(subject, v),
    paragraphs: [fill(text, v)],
    facts: [],
    button: label ? button(label) : null,
    notes: [],
  });
  // a link into the console that has run out leads back to the page that sends a new one
  const signIn = `${appUrl}/api/v1/auth/magic?token=${encodeURIComponent(mail.params.token ?? "")}${mail.params.purpose === "owner_portal" ? "" : "&from=login"}`;
  switch (mail.template) {
    case "magic_link":
      return {
        ...plain(c.magicSubject, c.magicText),
        button: button(c.magicButton, signIn),
        notes: [c.magicNote],
      };
    case "new_password":
      return {
        ...plain(c.newPasswordSubject, c.newPasswordText),
        button: button(c.newPasswordButton, signIn),
        notes: [c.magicNote],
      };
    case "account_notice": {
      const n = c.account[mail.params.kind as keyof TeamCopy["account"]];
      return {
        ...plain(n.subject, n.text),
        button: button(c.accountButton, `${appUrl}/account`),
        notes: [c.accountNote],
      };
    }
    case "invitation":
      return {
        ...plain(c.inviteSubject, c.inviteText),
        button: button(
          c.inviteButton,
          `${appUrl}/invite/${mail.params.orgId ?? ""}/${mail.params.token ?? ""}`,
        ),
      };
    case "owner_statement":
      return {
        ...plain(c.statementSubject, c.statementText, c.statementButton),
        paragraphs: [
          fill(c.statementText, v),
          ...(v.carried ? [v.carried === "owed" ? c.statementOwed : c.statementKept] : []),
        ],
        facts: v.netDue ? [[v.carried ? c.onNext : c.due, v.netDue]] : [],
      };
    case "owner_message":
      return {
        ...plain(c.ownerAnswerSubject, "", c.ownerAnswerButton),
        // the manager's own words
        paragraphs: (mail.params.body ?? "").split(/\n{2,}/).filter((p) => p.trim() !== ""),
        facts: v.property ? [[c.property, v.property]] : [],
        notes: [c.ownerAnswerNote],
      };
    case "scheduled_report":
      return plain(c.reportSubject, c.reportText);
    case "billing_payment_failed":
      return plain(c.paymentFailedSubject, c.paymentFailedText, c.billingButton);
    case "billing_dunning":
      return plain(c.dunningSubject, c.dunningText, c.billingButton);
    case "billing_suspended":
      return plain(c.suspendedSubject, c.suspendedText, c.billingButton);
    case "break_glass_notice":
      return plain(c.breakGlassSubject, c.breakGlassText);
    case "automation_test":
      return {
        ...plain(c.testSubject, c.testText),
        paragraphs: [c.testText, mail.params.body ?? ""],
        notes: v.missing ? [fill(c.testMissing, v)] : [],
      };
    case "staff_notice": {
      const n = c.notices[mail.params.kind ?? ""];
      // an extra of the product has a name in every language, one of the host's has the host's
      v.what = c.extras[mail.params.what ?? ""] ?? v.what ?? "";
      // a notice this version does not know yet still says what the sender wrote
      if (!n) return { ...plain("{text}", ""), paragraphs: [], button: null };
      const subject = fill(n.subject, v);
      return {
        subject: mail.params.urgency === "urgent" ? `${c.urgent}: ${subject}` : subject,
        heading: subject,
        paragraphs: [fill(n.text, v)],
        facts: [],
        button: button(n.button),
        notes: v.property ? [c.why] : [],
      };
    }
    default:
      return null;
  }
}

/** A calendar file and a report travel as files, never as text inside the mail. */
function attachmentsOf(mail: Mail): MailAttachment[] {
  const out: MailAttachment[] = [];
  if (mail.params.ics)
    out.push({
      filename: "stay.ics",
      contentType: "text/calendar; charset=utf-8; method=PUBLISH",
      base64: Buffer.from(mail.params.ics, "utf8").toString("base64"),
    });
  const data = /^data:([\w/+.-]+);base64,(.*)$/s.exec(mail.params.attachment ?? "");
  if (data)
    out.push({
      filename:
        mail.params.attachmentName ?? (data[1] === "application/pdf" ? "report.pdf" : "report.csv"),
      contentType: data[1]!,
      base64: data[2]!,
    });
  return out;
}

/** What a mail says, before it is a mail: a phone that rings for the same thing says the same. */
export function contentOf(
  mail: Mail,
  appUrl: string,
): { content: MailContent; lang: string; linkHint: string } {
  const lang = language(mail.locale);
  const forGuest = GUEST_TEMPLATES.has(mail.template);
  const guest = GUEST[lang as keyof typeof GUEST] ? (lang as keyof typeof GUEST) : "en";
  const team = TEAM[lang as keyof typeof TEAM] ? (lang as keyof typeof TEAM) : "en";
  // whoever cleans is written to in as many languages as a guest
  const forCleaner = mail.template === "cleaner_notice";
  const used = forGuest || forCleaner ? guest : team;
  const values = readable(mail.params, used, forGuest);
  const content =
    mail.template === "morning_brief"
      ? briefContent(
          JSON.parse(mail.params.brief ?? "") as Brief,
          team,
          (path) => `${appUrl}${path}`,
        )
      : forGuest
        ? guestContent(mail, GUEST[guest], values)
        : forCleaner
          ? cleanerContent(mail, CLEANER[guest], values)
          : teamContent(mail, TEAM[team], values, appUrl);
  return {
    content: content ?? {
      subject: mail.template.replace(/_/g, " "),
      heading: mail.template.replace(/_/g, " "),
      paragraphs: [],
      facts: [],
      button: null,
      notes: [],
    },
    lang: used,
    linkHint: (forGuest ? GUEST[guest] : forCleaner ? CLEANER[guest] : TEAM[team]).linkHint,
  };
}

/**
 * Turns "send this template with these values" into the mail a person reads: HTML and plain
 * text, in their language, with the files attached. The one place mail is worded.
 */
export function renderMail(mail: Mail, appUrl: string): RenderedMail {
  const { content: c, lang, linkHint } = contentOf(mail, appUrl);
  const sender =
    (GUEST_TEMPLATES.has(mail.template) && mail.params.property) ||
    (mail.template === "cleaner_notice" && mail.params.host) ||
    PRODUCT;
  return {
    // a header is one line, whatever a guest put in their name
    subject: c.subject.replace(/[\r\n]+/g, " ").slice(0, 200),
    text: toText(c),
    html: toHtml(c, { sender, lang, rtl: lang === "ar", linkHint }),
    sender,
    attachments: attachmentsOf(mail),
  };
}
