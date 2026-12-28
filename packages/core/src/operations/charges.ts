import type { FolioLine } from "./types.js";

/**
 * What we put on a bill ourselves, by kind and in the words it is stored in. A screen says these in
 * its reader's language (`ourCharge`); every other line stays in the words of whoever charged it.
 */
export const OUR_CHARGES = {
  tax: "VAT",
  tourist_tax: "City tax",
  cancellation_fee: "Cancellation fee",
  no_show_fee: "No-show fee",
} as const;

export type OurCharge = keyof typeof OUR_CHARGES;

/** Which of our own charges a line is, null when somebody described it themselves. */
export function ourCharge(line: { kind: string; description: string }): OurCharge | null {
  const kinds = Object.keys(OUR_CHARGES) as OurCharge[];
  return kinds.find((k) => k === line.kind && OUR_CHARGES[k] === line.description) ?? null;
}

/** One line of a bill as somebody reads it: what it is for, how often, and what that comes to. */
export interface Charge {
  kind: string;
  description: string;
  times: number;
  amountMinor: number;
}

/**
 * A bill's charges as they are read: without the nights, which are the price, and without what was
 * taken off again, because a line and its reversal say nothing together. The same thing twice is
 * one line that says so. They always add up to what the lines add up to.
 */
export function chargesThatCount(
  lines: ReadonlyArray<Pick<FolioLine, "description" | "amountMinor"> & { kind: string }>,
): Charge[] {
  const groups = new Map<string, { kind: string; description: string; amounts: number[] }>();
  for (const l of lines) {
    if (l.kind === "room") continue;
    const key = `${l.kind} ${l.description}`;
    const group = groups.get(key) ?? { kind: l.kind, description: l.description, amounts: [] };
    const undoes = group.amounts.indexOf(-l.amountMinor);
    if (undoes >= 0) group.amounts.splice(undoes, 1);
    else if (l.amountMinor !== 0) group.amounts.push(l.amountMinor);
    groups.set(key, group);
  }
  return [...groups.values()]
    .map(({ kind, description, amounts }) => ({
      kind,
      description,
      times: Math.max(1, amounts.filter((a) => a > 0).length),
      amountMinor: amounts.reduce((a, b) => a + b, 0),
    }))
    .filter((c) => c.amountMinor !== 0);
}
