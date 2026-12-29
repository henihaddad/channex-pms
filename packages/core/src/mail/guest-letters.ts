import { hexColour } from "./colour.js";
import { filler, guestLanguage, listParam, longDay, plainDay, stayDates } from "./fill.js";
import { GUEST_WORDS } from "./guest-words.js";
import type { Letter, LetterFact, LetterFile, LetterNote } from "./types.js";

/**
 * The letters a guest gets about their own booking (spec 10 §10.6). They carry the host's name,
 * colour and picture, never the product's. Amounts arrive written out in the guest's language;
 * dates arrive as `YYYY-MM-DD` and are written here.
 */

type Params = Readonly<Record<string, string | undefined>>;

export const GUEST_TEMPLATES = [
  "booking_confirmation",
  "booking_cancelled",
  "booking_abandoned",
  "payment_received",
  "payment_soon",
  "payment_due",
  "payment_reminder",
  "payment_declined",
  "payment_returned",
  "deposit_due",
  "deposit_held",
  "deposit_settled",
  "guest_message",
] as const;
export type GuestTemplate = (typeof GUEST_TEMPLATES)[number];

const base64 = (text: string): string =>
  btoa(Array.from(new TextEncoder().encode(text), (b) => String.fromCharCode(b)).join(""));

/** What a guest still pays, day by day: `toPay` of a confirmation. */
export interface LetterPayment {
  on: string;
  amount: string;
}
const payments = (raw: string | undefined): LetterPayment[] =>
  listParam(raw, ({ on, amount }) =>
    typeof on === "string" && typeof amount === "string" ? { on, amount } : null,
  );

/** The calendar file of the stay, named after the booking. */
function calendarFile(p: Params): LetterFile[] {
  if (!p.ics) return [];
  const name = (p.reference ?? "").replace(/[^\w-]+/g, "") || "stay";
  return [
    {
      filename: `${name}.ics`,
      contentType: "text/calendar; charset=utf-8; method=PUBLISH",
      content: base64(p.ics),
    },
  ];
}

export function guestLetter(template: GuestTemplate, locale: string, p: Params): Letter {
  const language = guestLanguage(locale);
  const w = GUEST_WORDS[language];
  const fill = filler(language);
  const brand = p.brand ?? p.property ?? "";
  const place = p.property ?? brand;
  const values = {
    place,
    brand,
    amount: p.amount ?? "",
    dates: stayDates(p.arrival, p.departure, language),
    date: plainDay(p.dueOn ?? p.arrival, language),
    day: plainDay(p.returnOn, language),
    kept: p.kept ?? "",
    rest: p.back ?? "",
  };
  /** How a deposit is with the host: blocked on a card, charged, or handed over. */
  const how = p.how === "hold" || p.how === "charge" ? p.how : "hand";
  const say = (sentence: string, more: Record<string, string> = {}): string =>
    fill(sentence, { ...values, ...more })
      // a mail about a booking whose dates are not known ends its sentence without them
      .replace(/[,،]\s*(?=[.,،]|$)/g, "");
  const reference: LetterFact[] = p.reference
    ? [{ label: w.label.reference, value: p.reference, ltr: true }]
    : [];
  // where nobody can pay by card, the host's own words stand in place of the button (spec 10 §10.4c)
  const howTo = p.howToPay ? { howTo: { title: w.due.ways, words: p.howToPay } } : {};
  const page = p.portalUrl ? { label: w.page.button, url: p.portalUrl } : undefined;
  const noAnswer = (link: boolean): LetterNote =>
    p.replyTo
      ? { text: w.answer }
      : { text: page ? w.noAnswer : "", ...(page && link ? { link: page } : {}) };
  const notes = (link: boolean, why = say(w.why)): LetterNote[] =>
    [noAnswer(link), { text: why }].filter((n) => n.text !== "");
  const letter = (
    l: Pick<Letter, "subject" | "title" | "lead" | "footer"> & Partial<Letter>,
  ): Letter => {
    const colour = hexColour(p.colour);
    return {
      language,
      preview: l.lead[0] ?? l.title,
      sender: brand,
      ...(place !== brand ? { about: place } : {}),
      ...(colour ? { colour } : {}),
      ...(p.photo ? { photo: p.photo } : {}),
      hello: p.name ? fill(w.hello, { name: p.name }) : w.helloAnyone,
      regards: {
        words: w.regards,
        name: p.signature ?? brand,
        ...(p.phone ? { phone: p.phone } : {}),
      },
      ...l,
    };
  };

  switch (template) {
    case "booking_confirmation": {
      const said = p.changed ? w.changed : w.booked;
      const nights = Math.round(
        (Date.parse(`${p.departure ?? ""}T00:00:00Z`) -
          Date.parse(`${p.arrival ?? ""}T00:00:00Z`)) /
          86_400_000,
      );
      const files = calendarFile(p);
      const facts: LetterFact[] = [
        ...(nights > 0
          ? [
              {
                label: w.label.stay,
                value: fill(
                  w.nights[new Intl.PluralRules(language).select(nights)] ?? w.nights.other,
                  { n: String(nights) },
                ),
              },
            ]
          : []),
        ...(p.address ? [{ label: w.label.address, value: p.address }] : []),
        ...reference,
        ...(p.total ? [{ label: w.label.total, value: p.total, strong: true }] : []),
        ...(p.paid ? [{ label: w.label.paid, value: p.paid }] : []),
        ...payments(p.toPay).map(({ on, amount }) => ({
          label: fill(p.cardKept ? w.label.cardOn : w.label.payBy, {
            date: plainDay(on, language),
          }),
          value: amount,
        })),
        ...(p.onSite ? [{ label: w.label.onSite, value: p.onSite }] : []),
        // beside the price and never a part of it
        ...(p.deposit
          ? [
              {
                label: fill(w.deposit.label, { date: plainDay(p.depositOn, language) }),
                value: fill(w.deposit.value, { amount: p.deposit }),
              },
            ]
          : []),
      ];
      return letter({
        subject: say(said.subject),
        title: said.title,
        lead: [said.lead],
        preview: `${longDay(p.arrival, language)}, ${fill(w.label.from, { time: p.checkIn ?? "" })}`,
        days: [
          {
            label: w.label.checkIn,
            day: longDay(p.arrival, language),
            time: fill(w.label.from, { time: p.checkIn ?? "" }),
          },
          {
            label: w.label.checkOut,
            day: longDay(p.departure, language),
            time: fill(w.label.until, { time: p.checkOut ?? "" }),
          },
        ],
        facts: facts.map((f) => ({ ...f, value: f.value.trim() })),
        ...howTo,
        ...(page ? { button: page } : {}),
        after: [...(page ? [w.page.what] : []), ...(files.length > 0 ? [w.page.calendar] : [])],
        footer: notes(false),
        files,
      });
    }
    case "booking_cancelled":
      return letter({
        subject: say(w.cancelled.subject),
        title: w.cancelled.title,
        lead: [say(w.cancelled.lead)],
        facts: [
          ...reference,
          ...(p.fee ? [{ label: w.label.fee, value: p.fee }] : []),
          ...(p.back ? [{ label: w.label.back, value: p.back, strong: true }] : []),
        ],
        ...(p.back ? { after: [w.cancelled.back] } : {}),
        footer: notes(true),
      });
    case "payment_received":
      return letter({
        subject: say(w.received.subject),
        title: w.received.title,
        lead: [say(w.received.lead)],
        facts: [
          ...reference,
          ...(p.nextAmount
            ? [
                {
                  label: fill(w.label.next, { date: plainDay(p.nextDate, language) }),
                  value: p.nextAmount,
                },
              ]
            : []),
        ],
        footer: notes(true),
      });
    case "payment_soon":
      return letter({
        subject: say(w.soon.subject),
        title: say(w.soon.title),
        lead: [
          say(w.soon.lead, {
            from: p.card ? fill(w.soon.named, { card: p.card }) : w.soon.card,
          }),
        ],
        facts: reference,
        ...(p.url ? { button: { label: w.soon.button, url: p.url }, after: [w.soon.how] } : {}),
        footer: notes(true),
      });
    case "payment_due":
    case "payment_reminder":
    case "payment_declined": {
      const said =
        template === "payment_due"
          ? w.due
          : template === "payment_reminder"
            ? w.reminder
            : w.declined;
      return letter({
        subject: say(said.subject),
        title: say(said.title),
        lead: [say(said.lead)],
        ...(p.note ? { quote: p.note } : {}),
        facts: reference,
        ...howTo,
        ...(p.url ? { button: { label: say(w.due.button), url: p.url }, after: [w.due.how] } : {}),
        footer: notes(true),
      });
    }
    case "booking_abandoned":
      return letter({
        subject: say(w.abandoned.subject),
        title: say(w.abandoned.title),
        lead: [say(w.abandoned.lead)],
        ...(p.url ? { button: { label: w.abandoned.button, url: p.url } } : {}),
        footer: [...(p.replyTo ? [{ text: w.answer }] : []), { text: say(w.abandoned.why) }],
      });
    case "payment_returned":
      return letter({
        subject: say(w.returned.subject),
        title: w.returned.title,
        lead: [
          say(p.twice ? w.returned.twice : w.returned.gone),
          say(p.sent ? w.returned.sent : w.returned.byHand),
        ],
        ...(p.url ? { button: { label: w.returned.button, url: p.url } } : {}),
        footer: [...(p.replyTo ? [{ text: w.answer }] : []), { text: say(w.returned.why) }],
      });
    case "deposit_due": {
      const d = w.deposit.due;
      return letter({
        subject: say(p.reminder || p.refused ? d.again : d.subject),
        title: say(d.title),
        lead: [...(p.refused ? [d.refused] : []), say(d[how])],
        facts: reference,
        ...howTo,
        ...(p.url ? { button: { label: d.button, url: p.url }, after: [d.how] } : {}),
        footer: notes(true),
      });
    }
    case "deposit_held": {
      const d = w.deposit.held;
      return letter({
        subject: say(d.subject),
        title: d.title,
        lead: [say(how === "hold" ? d.hold : d.charge)],
        facts: reference,
        footer: notes(true),
      });
    }
    case "deposit_settled": {
      if (!p.kept) {
        const d = w.deposit.back;
        return letter({
          subject: say(d.subject),
          title: d.title,
          lead: [say(how === "hold" ? d.hold : d.charge)],
          facts: reference,
          footer: notes(true),
        });
      }
      const d = w.deposit.kept;
      return letter({
        subject: say(d.subject),
        title: say(d.title),
        lead: [say(d.lead)],
        quote: p.reason ?? "",
        facts: reference,
        ...(p.back ? { after: [say(d[how])] } : {}),
        footer: notes(true),
      });
    }
    case "guest_message": {
      const body = p.body ?? "";
      const {
        hello: _hello,
        regards: _regards,
        ...rest
      } = letter({
        subject: say(w.message.subject),
        title: say(w.message.title),
        lead: [],
        preview: body.replace(/\s+/g, " ").slice(0, 140),
        quote: body,
        ...(p.portalUrl
          ? { button: { label: w.message.button, url: `${p.portalUrl}#messages` } }
          : {}),
        footer: notes(false),
      });
      return rest;
    }
  }
}
