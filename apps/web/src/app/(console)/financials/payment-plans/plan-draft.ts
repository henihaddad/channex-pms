import {
  atTheDoor,
  checkPlan,
  DEPOSIT_DAYS,
  hasAmounts,
  MAX_PARTS,
  type InstalmentTerms,
  type PaymentPlan,
} from "@pms/core";
import { latinDigits, parsePrice } from "@/components/calendar-price";
import { bpsToPercent, minorToDecimal, percentToBps } from "@/lib/amounts";

/**
 * A payment plan while somebody edits it (spec 10 §10.4c): every field as typed. `readPlan` reads
 * it; what does not read becomes a problem next to its field, never a guess.
 */

/** What the form says of a plan; a payment that is not saved yet has no id. */
export type PlanFields = Omit<PaymentPlan, "id" | "position" | "parts"> & {
  parts: Array<InstalmentTerms & { id?: string }>;
};

export interface PartDraft {
  /** Its own for as long as it is on the screen, so that a removed line takes nobody else's place. */
  key: number;
  /** Null for a payment that is not saved yet. */
  id: string | null;
  share: "percent" | "fixed" | "rest";
  percent: string;
  amount: string;
  when: "confirmation" | "before_arrival" | "arrival" | "after_arrival";
  days: string;
}

/** The damage deposit as typed. What stands in its fields stays there while it is switched off. */
export interface DepositDraft {
  on: boolean;
  amount: string;
  opens: string;
  returns: string;
}

export interface PlanDraft {
  name: string;
  /** False while the name follows the plan; true once somebody typed one. */
  named: boolean;
  parts: PartDraft[];
  keepCard: boolean;
  deposit: DepositDraft;
  everywhere: boolean;
  chosen: string[];
  allChannels: boolean;
  picked: string[];
  enabled: boolean;
}

/** Codes of core's `checkPlan` the form can meet, and its own two. */
export type PlanProblem =
  | "name"
  | "empty"
  | "too_many"
  | "days"
  | "amount"
  | "over_100"
  | "nothing_left"
  | "deposit"
  | "deposit_days"
  | "listings"
  | "channels";

let keys = 0;
const nextKey = (): number => ++keys;

function partDraft(t: InstalmentTerms & { id?: string }, currency: string): PartDraft {
  return {
    key: nextKey(),
    id: t.id ?? null,
    share: t.amount.kind === "remainder" ? "rest" : t.amount.kind,
    percent: t.amount.kind === "percent" ? bpsToPercent(t.amount.percentBps) : "30",
    amount: t.amount.kind === "fixed" ? minorToDecimal(t.amount.amountMinor, currency) : "",
    when: t.trigger !== "confirmation" && t.offsetDays === 0 ? "arrival" : t.trigger,
    days: t.offsetDays > 0 ? String(t.offsetDays) : "30",
  };
}

/** A deposit as fields; without one, the days a host starts from, and no amount. */
function depositDraft(d: PaymentPlan["deposit"], currency: string): DepositDraft {
  const { opensDaysBefore, returnDaysAfter } = d ?? DEPOSIT_DAYS;
  return {
    on: d !== null,
    amount: d ? minorToDecimal(d.amountMinor, currency) : "",
    opens: String(opensDaysBefore),
    returns: String(returnDaysAfter),
  };
}

/** A plan as fields; without one, what most hosts start from. */
export function draftOf(plan: Partial<PlanFields> | null, currency: string): PlanDraft {
  const parts = plan?.parts ?? [
    { trigger: "confirmation", offsetDays: 0, amount: { kind: "remainder" } },
  ];
  const { deposit = null, propertyIds = [], channels = [] } = plan ?? {};
  return {
    name: plan?.name ?? "",
    named: Boolean(plan?.name),
    parts: parts.map((p) => partDraft(p, currency)),
    keepCard: plan?.keepCard ?? true,
    deposit: depositDraft(deposit, currency),
    everywhere: propertyIds.length === 0,
    chosen: propertyIds,
    allChannels: channels.length === 0,
    picked: channels,
    enabled: plan?.enabled ?? true,
  };
}

/**
 * What the amounts of a plan are in: the currency its listings sell in. With several, the one it
 * had (or the account's own) when any of them sells in it, else what most of them sell in.
 */
export function currencyOf(
  covered: ReadonlyArray<{ currency: string }>,
  preferred: string,
): string {
  if (covered.length === 0 || covered.some((l) => l.currency === preferred)) return preferred;
  const count = new Map<string, number>();
  for (const { currency } of covered) count.set(currency, (count.get(currency) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]![0];
}

/** What a kept card would be for: later payments, only the guarantee, or nothing at all. */
export function cardUse(parts: readonly InstalmentTerms[]): "later" | "guarantee" | null {
  const last = parts.at(-1);
  if (!last) return null;
  if (parts.some((p) => p.trigger !== "confirmation" && !atTheDoor(p))) return "later";
  // everything is paid at once: nothing is left for a card to stand for
  return !atTheDoor(last) && last.amount.kind === "remainder" ? null : "guarantee";
}

/** One more payment: the rest when nothing takes it yet, else a share before it. */
export function withOneMore(parts: readonly PartDraft[]): PartDraft[] {
  if (parts.length >= MAX_PARTS) return [...parts];
  const more: PartDraft = {
    key: nextKey(),
    id: null,
    share: "rest",
    percent: "20",
    amount: "",
    when: "before_arrival",
    days: "30",
  };
  const at = parts.findIndex((p) => p.share === "rest");
  const rest = parts[at];
  if (!rest) return [...parts, more];
  // a single payment of everything becomes a first share and the rest
  if (parts.length === 1)
    return [
      { ...more, share: "percent", percent: "30", when: "confirmation" },
      { ...rest, when: rest.when === "confirmation" ? "before_arrival" : rest.when },
    ];
  return [...parts.slice(0, at), { ...more, share: "percent" }, ...parts.slice(at)];
}

/** Figures as an Arabic keyboard types them read as well. */
const latin = (s: string): string => latinDigits(s).replaceAll("٫", ".").replaceAll("٬", "");
/** A whole number of days, or -1 for anything else, which `checkPlan` refuses. */
const days = (s: string): number => (/^\s*\d{1,4}\s*$/.test(latin(s)) ? Number(latin(s)) : -1);

/** An amount that does not read is 0, which `checkPlan` refuses. */
function amountOf(p: PartDraft, currency: string): InstalmentTerms["amount"] {
  if (p.share === "rest") return { kind: "remainder" };
  return p.share === "percent"
    ? { kind: "percent", percentBps: percentToBps(latin(p.percent)) ?? 0 }
    : { kind: "fixed", amountMinor: parsePrice(p.amount, currency) ?? 0 };
}

const termsOf = (p: PartDraft, currency: string): PlanFields["parts"][number] => ({
  ...(p.id ? { id: p.id } : {}),
  trigger: p.when === "arrival" ? "before_arrival" : p.when,
  offsetDays: p.when === "arrival" || p.when === "confirmation" ? 0 : days(p.days),
  amount: amountOf(p, currency),
});

const depositOf = (d: DepositDraft, currency: string): PaymentPlan["deposit"] =>
  d.on
    ? {
        amountMinor: parsePrice(d.amount, currency) ?? 0,
        opensDaysBefore: days(d.opens),
        returnDaysAfter: days(d.returns),
      }
    : null;

/** The plan as typed, and what is wrong with it. `fallback` is its name while nobody typed one. */
export function readPlan(
  d: PlanDraft,
  currency: string,
  fallback: (p: Pick<PlanFields, "parts" | "deposit">) => string,
): { plan: PlanFields; problems: PlanProblem[] } {
  // whatever the others leave can only be known last
  const parts = [...d.parts]
    .sort((a, b) => Number(a.share === "rest") - Number(b.share === "rest"))
    .map((p) => termsOf(p, currency));
  const deposit = depositOf(d.deposit, currency);
  const name = (d.named ? d.name : fallback({ parts, deposit })).trim();
  const plan: PlanFields = {
    name,
    parts,
    keepCard: d.keepCard,
    deposit,
    currency: hasAmounts({ parts, deposit }) ? currency : null,
    propertyIds: d.everywhere ? [] : d.chosen,
    channels: d.allChannels ? [] : d.picked,
    enabled: d.enabled,
  };
  // the name last: a plan that does not work yet has nothing to be called after
  const terms = checkPlan({ ...plan, name: "plan" });
  return {
    plan,
    problems: [
      ...(terms.ok ? [] : [terms.error.code.replace("payment_plan.", "") as PlanProblem]),
      ...(!d.everywhere && d.chosen.length === 0 ? (["listings"] as const) : []),
      ...(!d.allChannels && d.picked.length === 0 ? (["channels"] as const) : []),
      ...(terms.ok && name === "" ? (["name"] as const) : []),
    ],
  };
}
