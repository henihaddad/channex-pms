import { ACCOUNT_WORDS } from "./account-words.js";
import { LINK_WORDS, type LinkWork } from "./link-words.js";
import { NOTICE_WORDS } from "../notify/words.js";
import type { Cadence } from "../analytics/reports.js";
import { accountLanguage, filler, linkLanguage, listParam, monthName, plainDay } from "./fill.js";
import type { Letter, LetterFact, LetterFile, LetterItem, LetterTable } from "./types.js";

/** The letters of the product itself: signing in, invitations, statements, news, reports, billing. */

type Params = Readonly<Record<string, string | undefined>>;

export const ACCOUNT_TEMPLATES = [
  "magic_link",
  "invitation",
  "personal_link",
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

const ENDINGS: Readonly<Record<string, string>> = {
  "application/pdf": "pdf",
  "text/csv": "csv",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
};

/** The file a report travels in, from the `data:` address the report builder writes. */
function reportFile(p: Params): LetterFile[] {
  const m = /^data:([\w.+/-]+)(?:;[\w=-]+)*;base64,([A-Za-z0-9+/=]+)$/.exec(p.attachment ?? "");
  if (!m) return [];
  const kind = m[1]!;
  const name =
    (p.filename ?? p.title ?? "")
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-|-$/g, "")
      .toLowerCase() || "report";
  return [
    {
      filename: `${name}.${ENDINGS[kind] ?? "txt"}`,
      contentType: kind === "text/csv" ? "text/csv; charset=utf-8" : kind,
      content: m[2]!,
    },
  ];
}

const isText = (v: unknown): v is string => typeof v === "string";
const isRows = (v: unknown): v is string[][] =>
  Array.isArray(v) && v.every((row) => Array.isArray(row) && row.every((cell) => isText(cell)));

/** What is new, as the sender put it into one parameter (spec 09 §9.11). */
const newsItems = (raw: string | undefined): LetterItem[] =>
  listParam(raw, ({ title, text, url }) =>
    isText(title) && isText(url) ? { title, url, text: isText(text) ? text : "" } : null,
  );

/** What a report says before its rows: the property, how many of what. */
const reportFacts = (raw: string | undefined): LetterFact[] =>
  listParam(raw, ({ label, value }) => (isText(label) && isText(value) ? { label, value } : null));

/** The table of a report, the only entry of its parameter. */
const reportRows = (raw: string | undefined): LetterTable | undefined =>
  listParam(raw, ({ columns, rows, totals }) =>
    Array.isArray(columns) && isRows(rows) && isRows(totals)
      ? {
          columns: columns.map(
            (c: Partial<Record<keyof LetterTable["columns"][number], unknown>>) => ({
              label: isText(c?.label) ? c.label : "",
              figure: c?.figure === true,
            }),
          ),
          rows,
          totals,
        }
      : null,
  )[0];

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
    shown: p.shown ?? "",
    rows: p.rows ?? "",
    cadence: w.report.cadence[(p.cadence ?? "daily") as Cadence] ?? "",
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
    case "personal_link": {
      // from whoever they work for, in the language of their page
      const theirs = linkLanguage(locale);
      const n = LINK_WORDS[theirs].letter;
      const work: LinkWork = p.work === "repairs" ? "repairs" : "cleans";
      const put = (sentence: string): string =>
        filler(theirs)(sentence, { name: p.name ?? "", org: p.org ?? "" });
      return letter({
        language: theirs,
        subject: put(n.title[work]),
        sender: p.org ?? s.product,
        title: put(n.title[work]),
        hello: put(n.hello),
        lead: [put(n.lead[work])],
        ...(p.url ? { button: { label: n.button, url: p.url } } : {}),
        after: [n.keep],
        footer: [],
      });
    }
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
    case "scheduled_report": {
      const table = reportRows(p.table);
      return letter({
        subject: p.subject ?? p.title ?? "",
        sender: p.brand ?? s.product,
        ...(p.property ? { about: p.property } : {}),
        title: p.title ?? "",
        lead: [p.period, p.nothing].filter(isText),
        facts: reportFacts(p.facts),
        ...(table ? { table } : {}),
        ...(p.url ? { button: { label: w.report.button, url: p.url } } : {}),
        after: p.shown ? [say(w.report.rows)] : [],
        footer: p.brand
          ? [
              {
                text: say(w.report.why),
                ...(p.change ? { link: { label: w.report.change, url: p.change } } : {}),
              },
            ]
          : [],
        files: reportFile(p),
      });
    }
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
      // read by people who come by link too, in the two languages the console has not got
      const theirs = linkLanguage(locale);
      const n = NOTICE_WORDS[theirs].mail;
      const put = (sentence: string): string => filler(theirs)(sentence, values);
      const items = newsItems(p.items);
      const [only] = items.length === 1 ? items : [];
      return letter({
        language: theirs,
        subject: p.subject ?? n.title,
        ...(p.org ? { about: p.org } : {}),
        title: only?.title ?? n.title,
        // one piece of news is the letter itself; several are a list
        lead: only ? (only.text ? [only.text] : []) : [n.lead],
        preview: items.map((i) => (only ? i.text : i.title)).join(" · "),
        ...(only ? {} : { items }),
        ...(p.url
          ? { button: { label: only ? n.open : put(n.see), url: only?.url ?? p.url } }
          : {}),
        footer: [
          {
            text: put(n.why),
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
