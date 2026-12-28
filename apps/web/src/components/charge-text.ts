import { chargeOfLine } from "@pms/core";

type Say = (key: string, values?: Record<string, string>) => string;

/** What the software itself writes on a bill. The bill is kept in one language, and read in yours. */
const FIXED: ReadonlyMap<string, string> = new Map([
  ["VAT", "vat"],
  ["City tax", "cityTax"],
  ["Cancellation fee", "cancellationFee"],
  ["No-show fee", "noShowFee"],
]);
const HOURS: ReadonlyArray<[RegExp, string]> = [
  [/^Early check-in, (\d{1,2}:\d{2})$/, "earlyCheckIn"],
  [/^Late check-out, (\d{1,2}:\d{2})$/, "lateCheckOut"],
];

/**
 * A line of the bill in the reader's language (messages `charges`). What the host wrote stays in
 * the host's words, and a line that takes a charge off again says so.
 */
export function chargeText(description: string, t: Say): string {
  const { charge, cancelled } = chargeOfLine(description);
  const words = named(charge, t);
  return cancelled ? t("cancelled", { charge: words }) : words;
}

function named(charge: string, t: Say): string {
  const key = FIXED.get(charge);
  if (key) return t(key);
  for (const [shape, hours] of HOURS) {
    const time = shape.exec(charge)?.[1];
    if (time) return t(hours, { time });
  }
  return charge;
}
