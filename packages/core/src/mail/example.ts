import { icsFor } from "../booking-engine/search.js";
import { addressLine, type PostalAddress } from "../shared/address.js";
import { amountText } from "../shared/amount-text.js";
import { LocalDate } from "../shared/local-date.js";
import { Money } from "../shared/money.js";
import { guestLanguage } from "./fill.js";
import type { GuestTemplate } from "./guest-letters.js";
import { letterheadParams, type Letterhead } from "./letterhead.js";
import type { GuestLanguage } from "./types.js";
import type { MailRequest } from "./write.js";

/**
 * Letters about a stay that never was, so that a host sees what guests get before there is one:
 * their own place, picture, colour and contact, with somebody else's booking.
 */

const WHO: Record<GuestLanguage, string> = {
  en: "Clara",
  fr: "Camille",
  es: "Lucía",
  pt: "Inês",
  it: "Giulia",
  de: "Hannah",
  nl: "Sanne",
  ar: "ليلى",
};

const SAID: Record<GuestLanguage, string> = {
  en: "The key box is to the left of the door.\nCall me any time if something is missing.",
  fr: "La boîte à clés se trouve à gauche de la porte.\nAppelez-moi à tout moment s’il manque quelque chose.",
  es: "La caja de llaves está a la izquierda de la puerta.\nLlámeme cuando quiera si falta algo.",
  pt: "A caixa das chaves está à esquerda da porta.\nLigue-me a qualquer hora se faltar alguma coisa.",
  it: "La cassetta delle chiavi è a sinistra della porta.\nMi chiami in qualsiasi momento se manca qualcosa.",
  de: "Der Schlüsselkasten hängt links neben der Tür.\nRufen Sie mich jederzeit an, wenn etwas fehlt.",
  nl: "Het sleutelkastje hangt links van de deur.\nBel me gerust als er iets ontbreekt.",
  ar: "صندوق المفاتيح على يسار الباب.\nاتصلوا بي في أي وقت إن نقصكم شيء.",
};

const BROKE: Record<GuestLanguage, string> = {
  en: "The lamp in the bedroom was broken. A new one costs this much.",
  fr: "La lampe de la chambre a été cassée. En voici le prix.",
  es: "Se rompió la lámpara del dormitorio. Esto es lo que cuesta otra.",
  pt: "O candeeiro do quarto partiu-se. É quanto custa um novo.",
  it: "La lampada della camera si è rotta. Questo è il prezzo di una nuova.",
  de: "Die Lampe im Schlafzimmer ging zu Bruch. So viel kostet eine neue.",
  nl: "De lamp in de slaapkamer is gebroken. Dit kost een nieuwe.",
  ar: "انكسر مصباح غرفة النوم. هذا ثمن مصباح جديد.",
};

export interface ExamplePlace extends Letterhead {
  address: PostalAddress;
  currency: string;
  /** "HH:MM". */
  checkIn: string;
  checkOut: string;
}

/** Letters to somebody who has no booking: no number, and no page of their own. */
const BOOKED_NOTHING: ReadonlySet<GuestTemplate> = new Set([
  "booking_abandoned",
  "payment_returned",
]);

export function exampleLetter(
  template: GuestTemplate,
  locale: string,
  place: ExamplePlace,
  o: { today: string; appUrl: string; changed?: boolean },
): MailRequest {
  const language = guestLanguage(locale);
  const day = (n: number): string => LocalDate.parse(o.today).plusDays(n).toString();
  // four nights at about 140 of the usual money, whatever the currency's small change is
  const hundredth = 10 ** Math.max(0, Money.exponent(place.currency) - 2);
  const price = (minor: number): string => amountText(minor * hundredth, place.currency, language);
  const arrival = day(24);
  const departure = day(28);
  const reference = "4F7A2C91";
  const portalUrl = `${o.appUrl}/guest`;
  const address = addressLine(place.address, language);
  const deposit = { amount: price(20_000), how: "hold", returnOn: day(29) };
  const about: Record<GuestTemplate, Record<string, string>> = {
    booking_confirmation: {
      address,
      checkIn: place.checkIn,
      checkOut: place.checkOut,
      ...(o.changed ? { changed: "1" } : {}),
      total: price(64_000),
      paid: price(19_200),
      toPay: JSON.stringify([{ on: day(10), amount: price(44_800) }]),
      ics: icsFor({
        bookingId: reference,
        now: `${o.today}T09:00:00Z`,
        propertyTitle: place.property,
        address,
        arrivalDate: arrival,
        departureDate: departure,
        checkInTime: place.checkIn,
        checkOutTime: place.checkOut,
        reference,
        portalUrl,
      }),
    },
    booking_cancelled: { fee: price(5_000), back: price(14_200) },
    booking_abandoned: { url: `${o.appUrl}/book` },
    payment_received: { amount: price(19_200), nextAmount: price(44_800), nextDate: day(10) },
    payment_soon: {
      amount: price(44_800),
      dueOn: day(10),
      card: "Visa •••• 4242",
      url: `${o.appUrl}/pay`,
    },
    payment_due: { amount: price(44_800), dueOn: day(10), url: `${o.appUrl}/pay` },
    payment_reminder: { amount: price(44_800), dueOn: day(-3), url: `${o.appUrl}/pay` },
    payment_declined: { amount: price(44_800), dueOn: day(0), url: `${o.appUrl}/pay` },
    payment_returned: { amount: price(19_200), sent: "1", url: `${o.appUrl}/book` },
    deposit_due: { ...deposit, url: `${o.appUrl}/pay` },
    deposit_held: deposit,
    deposit_settled: {
      ...deposit,
      kept: price(4_500),
      back: price(15_500),
      reason: BROKE[language],
    },
    guest_message: { body: SAID[language] },
  };
  return {
    template,
    locale: language,
    params: {
      ...letterheadParams(place),
      name: WHO[language],
      ...(BOOKED_NOTHING.has(template) ? {} : { reference, portalUrl }),
      arrival,
      departure,
      ...about[template],
    },
  };
}
