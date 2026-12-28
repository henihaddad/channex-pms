import { ourCharge, type OurCharge } from "@pms/core";

type T = (key: string, values?: Record<string, string | number>) => string;

const OURS: Record<OurCharge, string> = {
  tax: "folio.vat",
  tourist_tax: "folio.kinds.tourist_tax",
  cancellation_fee: "folio.kinds.cancellation_fee",
  no_show_fee: "folio.kinds.no_show_fee",
};

/**
 * What a line of the bill is called: ours in the reader's language, somebody else's in their own
 * words (spec 08 §8.9). `t` speaks for `reservations`.
 */
export function chargeWords(line: { kind: string; description: string }, t: T): string {
  const ours = ourCharge(line);
  return ours ? t(OURS[ours]) : line.description;
}
