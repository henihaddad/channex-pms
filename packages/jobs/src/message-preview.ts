import {
  fillIn,
  guestGuideVariables,
  LocalDate,
  type AutopilotLanguage,
  type FilledText,
  type StayOffer,
  type TemplateContext,
} from "@pms/core";
import type { ListingWords } from "@pms/db";
import { inWords } from "./guest-format.js";
import { offersText } from "./stay-offer-text.js";
import { guestLanguageOf } from "./stay-extra-phrases.js";

/** Guests who do not exist, one for every language they are written to in. */
const EXAMPLE_GUEST: Record<AutopilotLanguage, [first: string, last: string]> = {
  en: ["Emma", "Clarke"],
  fr: ["Camille", "Laurent"],
  es: ["Lucía", "Romero"],
  pt: ["Inês", "Duarte"],
  ar: ["ليلى", "حداد"],
};

/**
 * A stay that does not exist, in a listing that does (spec 09 §9.5a). Nobody's name or door code
 * is shown to whoever writes the messages, and a new account without a booking sees them too.
 */
function exampleStay(
  l: ListingWords | null,
  language: AutopilotLanguage,
  today: string,
  appUrl: string,
): TemplateContext {
  const arrival = LocalDate.parse(today).plusDays(14);
  const departure = arrival.plusDays(3);
  const currency = l?.currency ?? "EUR";
  const [first_name, last_name] = EXAMPLE_GUEST[language];
  const page = `${appUrl}/guest?token=…`;
  const guide = l ? guestGuideVariables(l.guides, language) : {};
  const offers: StayOffer[] = [
    {
      kind: "early_check_in",
      state: "open",
      ask: false,
      day: arrival.toString(),
      standard: l?.property.check_in_time ?? "15:00",
      options: [{ time: "13:00", minor: 2_000, vatMinor: 0, cityTaxMinor: 0, closesNight: false }],
    },
  ];
  return {
    guest: { first_name, last_name },
    booking: {
      arrival: arrival.toString(),
      departure: departure.toString(),
      nights: 3,
      total: "",
      balance: "",
      reference: "HMX4T8QZ2K",
    },
    property: l?.property ?? { name: "" },
    unit: { name: l?.title ?? "" },
    ...(l === null || l.doorCodes
      ? {
          access: {
            code: "4829",
            valid_from: `${arrival.toString()}T14:00:00Z`,
            valid_to: `${departure.toString()}T12:00:00Z`,
          },
        }
      : {}),
    stay: {
      offers: offersText(language, offers, { currency, page }) ?? "",
      page,
      check_in: `${appUrl}/guest/check-in?token=…`,
      pay: `${appUrl}/pay/…`,
    },
    ...(Object.keys(guide).length > 0 ? { guide } : {}),
    facts: { totalMinor: 42_000, dueMinor: 29_400, currency, timezone: "UTC" },
  };
}

/** A text as a guest of this listing would read it. */
export function previewText(
  body: string,
  l: ListingWords | null,
  how: { language: string; today: string; appUrl: string },
): FilledText {
  return fillIn(
    body,
    inWords(exampleStay(l, guestLanguageOf(how.language), how.today, how.appUrl), how.language),
  );
}
