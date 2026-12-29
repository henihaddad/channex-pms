import { guestLetter, type GuestTemplate } from "./guest-letters.js";
import { plainWords } from "./html.js";

/** A title stands alone over a letter; in a message it is the first sentence. */
const sentence = (title: string): string => (/[.!?؟…:]$/.test(title) ? title : `${title}.`);

/** Letters whose first sentence says all of the title again. */
const SAID_TWICE: readonly GuestTemplate[] = ["payment_soon", "deposit_settled"];

/**
 * A letter to a guest as a message in their conversation with the host (spec 10 §10.4d): the same
 * words without what only a mail needs. There is no subject and no small print, no booking number
 * since the conversation is about that booking, and a button is its address on a line of its own,
 * where no channel takes a full stop for a part of it.
 */
export function letterAsMessage(
  template: GuestTemplate,
  locale: string,
  { reference: _, ...params }: Readonly<Record<string, string>>,
): string {
  const l = guestLetter(template, locale, params);
  const colon = l.language === "fr" ? "\u00a0:" : ":";
  const [first, ...more] = l.lead;
  const after = l.after ?? [];
  const parts = [
    l.hello,
    [SAID_TWICE.includes(template) ? null : sentence(l.title), first].filter(Boolean).join(" "),
    ...more,
    l.quote,
    l.facts?.map((f) => `${f.label}${colon} ${f.value}`).join("\n"),
    l.howTo && `${l.howTo.title}${colon}\n${l.howTo.words}`,
    l.button
      ? [`${l.button.label}${colon}`, l.button.url, ...after].join("\n")
      : after.join("\n\n"),
    l.regards && `${l.regards.words}\n${l.regards.name}`,
  ];
  return plainWords(parts.filter(Boolean).join("\n\n")).replace(/\r\n?/g, "\n");
}
