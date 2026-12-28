import { Money, type AutopilotLanguage, type TemplateContext } from "@pms/core";

/** Days, times and money the way a guest reads them, in the languages a guide can be written in. */

export const GUEST_LOCALES: Record<AutopilotLanguage, string> = {
  en: "en-GB",
  fr: "fr-FR",
  es: "es-ES",
  pt: "pt-PT",
  // Western digits, as in the codes and prices around them
  ar: "ar-u-nu-latn",
};

export const guestDay = (language: AutopilotLanguage, iso: string): string =>
  new Intl.DateTimeFormat(GUEST_LOCALES[language], {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${iso}T00:00:00Z`));

/** "Friday 1 January at 14:00", on the clock of the place it is about. */
export const guestMoment = (language: AutopilotLanguage, iso: string, timeZone: string): string =>
  new Intl.DateTimeFormat(GUEST_LOCALES[language], {
    weekday: "long",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
  }).format(new Date(iso));

/** "15:00 (3 pm)": both ways of telling the time are in use among people who write English. */
export const englishTime = (time: string): string => {
  const [h = 0, m = 0] = time.split(":").map(Number);
  const clock = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${clock} (${hour}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "am" : "pm"})`;
};
export const time = (t: string): string => t.slice(0, 5);

/** A time of day the way a guest reads it in their language. */
export const guestTime = (language: AutopilotLanguage, t: string): string =>
  language === "en" ? englishTime(t) : time(t);

/** "€28", "TND 45.500": without decimals when there are none to show. */
export const guestMoney = (language: AutopilotLanguage, minor: number, currency: string): string =>
  amount(GUEST_LOCALES[language], minor, currency);

function amount(locale: string, minor: number, currency: string): string {
  const digits = minor % 10 ** Money.exponent(currency) === 0 ? 0 : Money.exponent(currency);
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(Number(Money.of(minor, currency).toDecimalString()));
}

/** The conventions of the language a host wrote a text in, which can be any. */
function localeOf(language: string): string {
  const known = GUEST_LOCALES[language.slice(0, 2).toLowerCase() as AutopilotLanguage] as
    string | undefined;
  if (known) return known;
  try {
    return Intl.DateTimeFormat.supportedLocalesOf([language])[0] ?? GUEST_LOCALES.en;
  } catch {
    return GUEST_LOCALES.en; // not a language tag at all
  }
}

/** "+351 210 000 000" in an Arabic sentence: without the marks its groups are read backwards. */
const inOrder = (phone: string, locale: string): string =>
  locale === "ar" ? `\u2066${phone}\u2069` : phone;

/**
 * The days, hours and amounts of a stay as a person reads them, in the language of the text they
 * go into: "Saturday 10 October", never 2026-10-10.
 */
export function inWords(context: TemplateContext, language: string): TemplateContext {
  const { facts, booking, access, property, guide, ...rest } = context;
  const locale = localeOf(language);
  const day = (iso: string): string =>
    new Intl.DateTimeFormat(locale, {
      weekday: "long",
      day: "numeric",
      month: "long",
      timeZone: "UTC",
    }).format(new Date(`${iso}T00:00:00Z`));
  const moment = (iso: string): string =>
    new Intl.DateTimeFormat(locale, {
      weekday: "long",
      day: "numeric",
      month: "long",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone: facts?.timezone ?? "UTC",
    }).format(new Date(iso));
  return {
    ...rest,
    property: {
      ...property,
      ...(property.contact_phone
        ? { contact_phone: inOrder(property.contact_phone, language) }
        : {}),
    },
    ...(guide
      ? {
          guide: guide.emergency_phone
            ? { ...guide, emergency_phone: inOrder(guide.emergency_phone, language) }
            : guide,
        }
      : {}),
    ...(booking
      ? {
          booking: {
            ...booking,
            arrival: day(booking.arrival),
            departure: day(booking.departure),
            ...(facts
              ? {
                  total: amount(locale, facts.totalMinor, facts.currency),
                  balance: amount(locale, facts.dueMinor, facts.currency),
                }
              : {}),
          },
        }
      : {}),
    ...(access
      ? {
          access: {
            ...access,
            ...(access.valid_from ? { valid_from: moment(access.valid_from) } : {}),
            ...(access.valid_to ? { valid_to: moment(access.valid_to) } : {}),
          },
        }
      : {}),
  };
}
