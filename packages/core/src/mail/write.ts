import { ACCOUNT_TEMPLATES, accountLetter, type AccountTemplate } from "./account-letters.js";
import { GUEST_TEMPLATES, guestLetter, type GuestTemplate } from "./guest-letters.js";
import { letterHtml, plainWords } from "./html.js";
import { isMailAddress } from "./letterhead.js";
import { letterText } from "./text.js";
import type { Letter, WrittenMail } from "./types.js";

export interface MailRequest {
  template: string;
  locale: string;
  params: Readonly<Record<string, string>>;
}

export interface MailHouse {
  /** Public base URL, without a slash at the end. */
  appUrl: string;
  /** The product's name on its own letters: the name of the address mail is sent from. */
  product: string;
}

const isGuest = (t: string): t is GuestTemplate =>
  (GUEST_TEMPLATES as readonly string[]).includes(t);
const isAccount = (t: string): t is AccountTemplate =>
  (ACCOUNT_TEMPLATES as readonly string[]).includes(t);

/** Every letter there is; a guard test holds this against what the code sends. */
export const MAIL_TEMPLATES: readonly string[] = [...GUEST_TEMPLATES, ...ACCOUNT_TEMPLATES];

/** The letter for a template, before it is drawn. */
export function letterFor(mail: MailRequest, house: MailHouse): Letter {
  if (isGuest(mail.template)) return guestLetter(mail.template, mail.locale, mail.params);
  if (isAccount(mail.template))
    return accountLetter(mail.template, mail.locale, mail.params, house);
  throw new Error(`no letter for the mail template "${mail.template}"`);
}

/** One line, whatever came in: a line break in a header would start a new header. */
const oneLine = (s: string): string =>
  plainWords(s)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .trim();

/** Write a mail: subject, HTML, plain text, attachments, and who it is from. */
export function writeMail(mail: MailRequest, house: MailHouse): WrittenMail {
  const l = letterFor(mail, house);
  const { replyTo } = mail.params;
  return {
    subject: oneLine(l.subject).slice(0, 200),
    html: letterHtml(l),
    text: letterText(l),
    fromName: oneLine(l.sender),
    replyTo: replyTo && isMailAddress(replyTo) ? replyTo : null,
    files: l.files ?? [],
    personal: mail.template === "guest_message",
  };
}
