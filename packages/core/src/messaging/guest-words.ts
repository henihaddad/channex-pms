import { Money } from "../shared/money.js";

/** The languages in which we write to guests ourselves; anybody else gets English. */
export const GUEST_LANGUAGES = ["en", "fr", "es", "pt", "de", "it", "nl", "ar"] as const;
export type GuestLanguage = (typeof GUEST_LANGUAGES)[number];

/** `pt-BR`, `EN`, null → a language we have words in. */
export function guestLanguage(code: string | null): GuestLanguage {
  const short = (code ?? "en").toLowerCase().split(/[-_]/)[0]!;
  return GUEST_LANGUAGES.find((l) => l === short) ?? "en";
}

const HELLO: Record<GuestLanguage, (name: string) => string> = {
  en: (n) => (n ? `Hi ${n},` : "Hello,"),
  fr: (n) => (n ? `Bonjour ${n},` : "Bonjour,"),
  es: (n) => (n ? `Hola, ${n}:` : "Hola:"),
  pt: (n) => (n ? `Olá ${n},` : "Olá,"),
  de: (n) => (n ? `Hallo ${n},` : "Hallo,"),
  it: (n) => (n ? `Buongiorno ${n},` : "Buongiorno,"),
  nl: (n) => (n ? `Hallo ${n},` : "Hallo,"),
  ar: (n) => (n ? `مرحبًا ${n}،` : "مرحبًا،"),
};

export const helloTo = (language: GuestLanguage, firstName: string): string =>
  HELLO[language](firstName.trim());

/** "Friday 3 October", as the guest says it. */
export const guestDay = (language: GuestLanguage, iso: string): string =>
  new Intl.DateTimeFormat(language === "en" ? "en-GB" : language, {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${iso}T00:00:00Z`));

/** "€1,312.50", as the guest writes it; a round amount without its zeros. */
export function guestMoney(language: GuestLanguage, minor: number, currency: string): string {
  const exp = Money.exponent(currency);
  const digits = minor % 10 ** exp === 0 ? 0 : exp;
  return new Intl.NumberFormat(language === "en" ? "en-GB" : language, {
    style: "currency",
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(Money.of(minor, currency).toDecimalString() as Intl.StringNumericLiteral);
}
