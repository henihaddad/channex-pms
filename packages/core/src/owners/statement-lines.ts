/**
 * The lines of a statement, read back as facts (spec 17 §17.2, STMT-6). The engine writes a short
 * English label on every line and a sent statement never changes (INV-13), so a page or a paper in the
 * owner's language does not translate the label: it takes the line apart and words the facts itself.
 *
 * Every line the engine writes can be read (a property test holds the two together); what a person
 * wrote by hand stays as they wrote it.
 *
 * Persona: the `owner`, who reads this once a month and asks when it makes no sense.
 */
import { lineLabel, nightLabel, type StatementLineLike } from "./statement-view.js";
import type { AgreementModel, CommissionBasis } from "./types.js";

export type LineFacts =
  | { is: "night"; guest: string; channel: string }
  | { is: "channel_fee"; channel: string; estimated: boolean }
  | { is: "withheld_tax"; channel: string }
  | { is: "cleaning"; ownerBps: number }
  | {
      is: "fee";
      model: AgreementModel["kind"];
      of: CommissionBasis;
      /** The amount the percentage was taken of. */
      basisMinor: number;
      rateBps: number;
      rentMinor: number;
      /** How much of the period the agreement was in force. */
      days: number;
      ofDays: number;
    }
  | { is: "fee_vat"; rateBps: number }
  | { is: "expense"; category: string; text: string; receipt: boolean; late: boolean }
  | { is: "markup"; category: string; rateBps: number }
  | { is: "owner_stay"; free: boolean; used: number | null; allowance: number | null }
  | { is: "balance_forward" }
  | { is: "hold_back"; rateBps: number }
  | { is: "hold_back_released" }
  | {
      is: "correction";
      why: "gone" | "added" | "price" | "fee" | "restored";
      guest: string;
      channel: string;
      /** The first night that changed, and how many did. */
      from: string;
      nights: number;
      /** The first day of the period it puts right; unknown on statements from before 2026-12-28. */
      period: string | null;
      parts: {
        accommodation: number;
        channelFee: number;
        withheld: number;
        cleaning: number;
        managementFee: number;
        feeVat: number;
        /** What an earlier statement put right already. */
        before: number;
      } | null;
    }
  | { is: "written"; text: string };

/** "19.5" % as 1950 basis points, without a float on the way. */
const bps = (percent: string | undefined): number => {
  const [whole = "0", part = ""] = (percent ?? "0").split(".");
  return Number(whole) * 100 + Number(part.padEnd(2, "0").slice(0, 2));
};
const num = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0));
const text = (v: unknown): string => (typeof v === "string" ? v : "");

const FEE = "Management fee (";
/** A text up to the last `between` in it, and what follows. */
const halves = (all: string, between: string): [string, string?] => {
  const cut = all.lastIndexOf(between);
  return cut < 0 ? [all] : [all.slice(0, cut), all.slice(cut + between.length)];
};
const BASES: Record<string, CommissionBasis> = {
  gross: "gross",
  "net of ota commission": "net_of_ota_commission",
  "net of tax": "net_of_tax",
};

export function readLine(l: StatementLineLike): LineFacts {
  const d = l.description;
  const written: LineFacts = { is: "written", text: d };
  switch (l.kind) {
    case "booking_revenue": {
      const label = nightLabel(d);
      return label ? { is: "night", ...label } : written;
    }
    case "ota_commission": {
      const m = /^OTA commission \((\w+)\) · (.*)$/.exec(d);
      return m ? { is: "channel_fee", channel: m[2]!, estimated: m[1] === "estimate" } : written;
    }
    case "withheld_tax": {
      const m = /^Tax withheld by (.*)$/.exec(d);
      return m ? { is: "withheld_tax", channel: m[1]! } : written;
    }
    case "cleaning": {
      const m = /^Cleaning fee (?:passed to owner|split ([\d.]+)%)$/.exec(d);
      return m ? { is: "cleaning", ownerBps: m[1] ? bps(m[1]) : 10_000 } : written;
    }
    case "management_fee": {
      const [head, basis = ""] = halves(d, ") on ");
      const how = head.startsWith(FEE) ? head.slice(FEE.length) : "";
      const pct = /^(?:tier )?([\d.]+)%/.exec(how);
      const days = /× (\d+)\/(\d+) days$/.exec(how);
      const rent = /^guaranteed rent (\d+) /.exec(how);
      if (!basis.endsWith(" basis") || !(pct ?? days)) return written;
      return {
        is: "fee",
        model: rent
          ? "guaranteed_rent"
          : days
            ? "fixed_fee"
            : how.startsWith("tier")
              ? "tiered"
              : "commission_pct",
        of: BASES[basis.slice(0, -" basis".length)] ?? "gross",
        basisMinor: num(l.basis.basis),
        rateBps: bps(pct?.[1]),
        rentMinor: num(rent?.[1]),
        days: num(days?.[1]),
        ofDays: num(days?.[2]),
      };
    }
    case "fee_vat": {
      const m = /^VAT ([\d.]+)% on management fee$/.exec(d);
      return m ? { is: "fee_vat", rateBps: bps(m[1]) } : written;
    }
    case "expense": {
      const m = /^([a-z_]+): (.*)$/s.exec(d);
      if (!m) return written;
      const { receipt, late } = l.basis;
      return {
        is: "expense",
        category: m[1]!,
        text: m[2]!,
        receipt: receipt !== false,
        late: late === true,
      };
    }
    case "expense_markup": {
      const m = /^Markup ([\d.]+)% on (.*)$/.exec(d);
      return m ? { is: "markup", category: m[2]!, rateBps: bps(m[1]) } : written;
    }
    case "owner_stay": {
      const free = /^Owner stay night \(allowance (\d+)(?:\/(\d+))?\)$/.exec(d);
      if (!free && !d.startsWith("Owner stay night charged")) return written;
      return {
        is: "owner_stay",
        free: free !== null,
        used: free ? num(free[1]) : null,
        allowance: free?.[2] ? num(free[2]) : null,
      };
    }
    case "balance_forward":
      return { is: "balance_forward" };
    case "hold_back": {
      const m = /^Hold-back ([\d.]+)% retained/.exec(d);
      return m ? { is: "hold_back", rateBps: bps(m[1]) } : { is: "hold_back_released" };
    }
    case "adjustment":
      return correction(l) ?? written;
    default:
      return written;
  }
}

function correction(l: StatementLineLike): LineFacts | null {
  const b = l.basis;
  if (b.kind !== "restatement") return null;
  // before 2026-12-28 a night was put right on a line of its own, at its full price
  const old = /^(Cancelled|Re-priced) after statement: night (\S+) /.exec(l.description);
  if (old)
    return {
      is: "correction",
      why: old[1] === "Cancelled" ? "gone" : "price",
      guest: "",
      channel: "",
      from: old[2]!,
      nights: 1,
      period: null,
      parts: null,
    };
  const label = lineLabel(l.description);
  const why = text(b.why);
  if (!label || !/ after the statement of \S+$/.test(label.rest) || !isWhy(why)) return null;
  return {
    is: "correction",
    why,
    guest: label.guest,
    channel: label.channel,
    from: text(b.from),
    nights: num(b.nights),
    period: text(b.period),
    parts: {
      accommodation: num(b.accommodation),
      channelFee: num(b.channelFee),
      withheld: num(b.withheld),
      cleaning: num(b.cleaning),
      managementFee: num(b.managementFee),
      feeVat: num(b.feeVat),
      before: num(b.before),
    },
  };
}
const WHY = ["gone", "added", "price", "fee", "restored"] as const;
const isWhy = (v: string): v is (typeof WHY)[number] => (WHY as readonly string[]).includes(v);

/** What the engine or the review noted about a statement as a whole. */
export type NoteFacts =
  | { is: "no_agreement"; date: string }
  | { is: "below_minimum"; netMinor: number; minimumMinor: number }
  | { is: "below_zero" }
  | { is: "estimated"; nights: number }
  | { is: "revenue_moved"; percent: number }
  | { is: "corrected"; amountMinor: number }
  | { is: "no_receipt" }
  | { is: "written"; text: string };

export function readNote(note: string): NoteFacts {
  const night = /^night (\S+) of booking \S+ has no agreement in force/.exec(note);
  if (night) return { is: "no_agreement", date: night[1]! };
  const minimum = /^net due (\d+) is below the minimum payout (\d+)/.exec(note);
  if (minimum)
    return { is: "below_minimum", netMinor: num(minimum[1]), minimumMinor: num(minimum[2]) };
  if (/^net due (is negative|-\d+ is below zero)/.test(note)) return { is: "below_zero" };
  const guessed = /^(\d+) night\(s\) (?:carry|use) an estimated OTA commission$/.exec(note);
  if (guessed) return { is: "estimated", nights: num(guessed[1]) };
  const moved = /^gross revenue moved (-?\d+)% against the previous statement$/.exec(note);
  if (moved) return { is: "revenue_moved", percent: num(moved[1]) };
  const corrected = /^adjustments of (-?\d+) minor units restate earlier statements$/.exec(note);
  if (corrected) return { is: "corrected", amountMinor: num(corrected[1]) };
  if (note === "an expense without a receipt is billed") return { is: "no_receipt" };
  return { is: "written", text: note };
}

/** The notes of a statement, each said once: the engine and the review both count guessed fees. */
export function readNotes(notes: readonly string[]): NoteFacts[] {
  const seen = new Set<string>();
  return notes.map(readNote).filter((n) => {
    const key = JSON.stringify(n);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
