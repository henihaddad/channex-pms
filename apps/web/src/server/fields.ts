import { decimalToMinor, percentToBps } from "@/lib/amounts";
import { HttpProblem } from "./errors";

/**
 * Fields of a posted form. An empty one is null; one that does not read is refused by its name and
 * never taken for empty: "8o" in "lowest price" must not mean "no lowest price".
 */

/** What was typed. A form sends every line break as two characters; one is kept. */
export const textOf = (fd: FormData, name: string): string =>
  String(fd.get(name) ?? "")
    .replaceAll("\r\n", "\n")
    .trim();

const refused = (code: string, field: string, title: string) =>
  new HttpProblem(422, code, title, undefined, { field });

/** An amount in minor units of the currency. */
export function amountOf(fd: FormData, name: string, currency: string): number | null {
  const minor = decimalToMinor(textOf(fd, name), currency);
  if (minor === undefined) throw refused("amount_unreadable", name, "That is not an amount");
  return minor;
}

/** An amount that has to be there. */
export function amountIn(fd: FormData, name: string, currency: string): number {
  const minor = amountOf(fd, name, currency);
  if (minor === null) throw refused("amount_missing", name, "Fill in the amount");
  return minor;
}

/** A percentage, in basis points. */
export function percentOf(fd: FormData, name: string): number | null {
  const bps = percentToBps(textOf(fd, name));
  if (bps === undefined) throw refused("percent_unreadable", name, "That is not a percentage");
  return bps;
}

/** The lowest and the highest price of a form (fields `floor` and `ceiling`). */
export function limitsOf(fd: FormData, currency: string) {
  const floorMinor = amountOf(fd, "floor", currency);
  const ceilingMinor = amountOf(fd, "ceiling", currency);
  if (floorMinor !== null && ceilingMinor !== null && floorMinor > ceilingMinor)
    throw refused("limits_crossed", "ceiling", "The highest price is below the lowest");
  return { floorMinor, ceilingMinor };
}
