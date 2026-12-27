import { Money, type AutopilotLanguage } from "@pms/core";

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
export function guestMoney(language: AutopilotLanguage, minor: number, currency: string): string {
  const digits = minor % 10 ** Money.exponent(currency) === 0 ? 0 : Money.exponent(currency);
  return new Intl.NumberFormat(GUEST_LOCALES[language], {
    style: "currency",
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(Number(Money.of(minor, currency).toDecimalString()));
}
