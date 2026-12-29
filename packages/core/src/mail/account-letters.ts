import { ACCOUNT_WORDS } from "./account-words.js";
import { NOTICE_WORDS } from "../notify/words.js";
import { accountLanguage, filler, monthName, plainDay } from "./fill.js";
import type { Letter, LetterFile, LetterItem } from "./types.js";

/** The letters of the product itself: signing in, invitations, statements, news, reports, billing. */

type Params = Readonly<Record<string, string | undefined>>;

export const ACCOUNT_TEMPLATES = [
  "magic_link",
  "invitation",
  "owner_statement",
  "scheduled_report",
  "billing_payment_failed",
  "billing_dunning",
  "billing_suspended",
  "account_closing",
  "break_glass_notice",
  "automation_test",
  "notices",
] as const;
export type AccountTemplate = (typeof ACCOUNT_TEMPLATES)[number];

/** The file a report travels in, from the `data:` address the report builder writes. */
function reportFile(p: Params): LetterFile[] {
  const m = /^data:([\w.+/-]+)(?:;[\w=-]+)*;base64,([A-Za-z0-9+/=]+)$/.exec(p.attachment ?? "");
  if (!m) return [];
  const kind = m[1]!;
  const ending = kind === "application/pdf" ? "pdf" : kind === "text/csv" ? "csv" : "txt";
  const name =
    (p.report ?? p.name ?? "report")
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-|-$/g, "")
      .toLowerCase() || "report";
  return [
    {
      filename: `${name}.${ending}`,
      contentType: kind === "text/csv" ? "text/csv; charset=utf-8" : kind,
      content: m[2]!,
    },
  ];
}

/** What is new, as the sender put it into one parameter (spec 09 §9.11). */
function newsItems(raw: string | undefined): LetterItem[] {
  try {
    const list: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(list)
      ? list.flatMap((x: unknown) => {
          const { title, text, url } = (x ?? {}) as Partial<Record<keyof LetterItem, unknown>>;
          return typeof title === "string" && typeof url === "string"
            ? [{ title, url, text: typeof text === "string" ? text : "" }]
            : [];
        })
      : [];
  } catch {
    return [];
  }
}

export function accountLetter(
  template: AccountTemplate,
  locale: string,
  p: Params,
  s: { appUrl: string; product: string },
): Letter {
  const language = accountLanguage(locale);
  const w = ACCOUNT_WORDS[language];
  const fill = filler(language);
  const values: Record<string, string> = {
    product: s.product,
    org: p.org ?? "",
    brand: p.brand ?? s.product,
    place: p.property ?? "",
    month: monthName(p.period, language),
    minutes: p.minutes ?? "15",
    date: plainDay(p.until, language),
    amount: p.amount ?? "",
    rule: p.rule ?? "",
    missing: p.missing ?? "",
  };
  const say = (sentence: string): string => fill(sentence, values);
  const letter = (
    l: Pick<Letter, "subject" | "title" | "lead" | "footer"> & Partial<Letter>,
  ): Letter => ({ language, preview: l.lead[0] ?? l.title, sender: s.product, ...l });
  const mine = [{ text: say(w.why) }];
  const billing = p.url ? { button: { label: w.billing.button, url: p.url } } : {};

  switch (template) {
    case "magic_link":
      return letter({
        subject: w.signIn.subject,
        title: say(w.signIn.title),
        lead: [say(w.signIn.lead)],
        button: {
          label: w.signIn.button,
          // a link that ran out leads to the page that sends another one of its kind
          url: `${s.appUrl}/api/v1/auth/magic?token=${encodeURIComponent(p.token ?? "")}${p.purpose === "login" ? "&from=login" : ""}`,
        },
        after: [w.signIn.ignore],
        footer: [],
      });
    case "invitation":
      return letter({
        subject: say(w.invitation.subject),
        title: say(w.invitation.title),
        lead: [say(w.invitation.lead)],
        facts: [
          ...(p.role ? [{ label: w.invitation.role, value: p.role }] : []),
          ...(p.by ? [{ label: w.invitation.by, value: p.by }] : []),
        ],
        button: {
          label: w.invitation.button,
          url: `${s.appUrl}/invite/${p.orgId ?? ""}/${p.token ?? ""}`,
        },
        ...(p.until ? { after: [say(w.invitation.valid)] } : {}),
        footer: [],
      });
    case "owner_statement":
      return letter({
        subject: say(w.statement.subject),
        title: say(w.statement.title),
        lead: [say(w.statement.lead)],
        sender: p.brand ?? s.product,
        ...(p.netDue ? { facts: [{ label: w.statement.due, value: p.netDue, strong: true }] } : {}),
        ...(p.portalUrl ? { button: { label: w.statement.button, url: p.portalUrl } } : {}),
        footer: p.brand ? [{ text: say(w.statement.why) }] : [],
      });
    case "scheduled_report":
      return letter({
        subject: p.name ?? p.report ?? "",
        title: p.name ?? p.report ?? "",
        lead: [w.report.lead],
        facts: [
          ...(p.report ? [{ label: w.report.report, value: p.report }] : []),
          ...(p.rows ? [{ label: w.report.lines, value: p.rows }] : []),
        ],
        after: [w.report.stop],
        footer: p.brand ? [{ text: say(w.report.why) }] : [],
        files: reportFile(p),
      });
    case "billing_payment_failed":
      return letter({
        subject: w.paymentFailed.subject,
        title: w.paymentFailed.title,
        lead: [say(w.paymentFailed.lead), w.billing.safe],
        ...billing,
        footer: mine,
      });
    case "billing_dunning":
      return letter({
        subject: w.dunning.subject,
        title: w.dunning.title,
        lead: [w.dunning.lead, w.billing.safe],
        ...(p.attempt ? { facts: [{ label: w.dunning.attempt, value: p.attempt }] } : {}),
        ...billing,
        footer: mine,
      });
    case "billing_suspended":
      return letter({
        subject: w.suspended.subject,
        title: w.suspended.title,
        lead: [w.suspended.lead, w.billing.safe],
        ...billing,
        footer: mine,
      });
    case "account_closing":
      return letter({
        subject: say(w.closing.subject),
        title: say(w.closing.title),
        lead: [say(w.closing.lead)],
        ...(p.by ? { facts: [{ label: w.closing.by, value: p.by }] } : {}),
        ...(p.url ? { button: { label: w.closing.button, url: p.url } } : {}),
        after: [w.closing.after],
        footer: mine,
      });
    case "break_glass_notice":
      return letter({
        subject: w.breakGlass.subject,
        title: w.breakGlass.title,
        lead: [w.breakGlass.lead],
        ...(p.reason ? { facts: [{ label: w.breakGlass.reason, value: p.reason }] } : {}),
        footer: mine,
      });
    case "notices": {
      const n = NOTICE_WORDS[language].mail;
      const items = newsItems(p.items);
      const [only] = items.length === 1 ? items : [];
      return letter({
        subject: p.subject ?? n.title,
        ...(p.org ? { about: p.org } : {}),
        title: only?.title ?? n.title,
        // one piece of news is the letter itself; several are a list
        lead: only ? (only.text ? [only.text] : []) : [n.lead],
        preview: items.map((i) => (only ? i.text : i.title)).join(" · "),
        ...(only ? {} : { items }),
        ...(p.url
          ? { button: { label: only ? n.open : say(n.see), url: only?.url ?? p.url } }
          : {}),
        footer: [
          {
            text: say(n.why),
            ...(p.choose ? { link: { label: n.choose, url: p.choose } } : {}),
          },
        ],
      });
    }
    case "automation_test":
      return letter({
        subject: say(w.test.subject),
        title: w.test.title,
        lead: [say(p.body ? w.test.lead : w.test.empty)],
        ...(p.body ? { quote: p.body } : {}),
        ...(p.missing ? { after: [say(w.test.missing)] } : {}),
        footer: mine,
      });
  }
}
