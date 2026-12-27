import {
  atTheDoor,
  checkPlan,
  DEPOSIT_DAYS,
  hasAmounts,
  MAX_PARTS,
  type DepositTerms,
  type InstalmentTerms,
  type PaymentPlan,
} from "@pms/core";
import { bpsToPercent, decimalToMinor, minorToDecimal, percentToBps } from "@/lib/amounts";

/**
 * A payment plan while somebody edits it (spec 10 §10.4c): every field as typed. `readPlan` reads
 * it; what does not read becomes a problem next to its field, never a guess.
 */

export type PlanFields = Omit<PaymentPlan, "id" | "position">;

export interface PartDraft {
  /** Its own for as long as it is on the screen, so that a removed line takes nobody else's place. */
  key: number;
  share: "percent" | "fixed" | "rest";
  percent: string;
  amount: string;
  when: "confirmation" | "before_arrival" | "arrival" | "after_arrival";
  days: string;
}

export interface PlanDraft {
  name: string;
  /** False while the name follows the plan; true once somebody typed one. */
  named: boolean;
  parts: PartDraft[];
  keepCard: boolean;
  deposit: { on: boolean; amount: string; opens: string; returns: string };
  everywhere: boolean;
  chosen: string[];
  allChannels: boolean;
  picked: string[];
  enabled: boolean;
}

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

function partDraft(t: InstalmentTerms, currency: string): PartDraft {
  return {
    key: nextKey(),
    share: t.amount.kind === "remainder" ? "rest" : t.amount.kind,
    percent: t.amount.kind === "percent" ? bpsToPercent(t.amount.percentBps) : "30",
    amount: t.amount.kind === "fixed" ? minorToDecimal(t.amount.amountMinor, currency) : "",
    when: t.trigger !== "confirmation" && t.offsetDays === 0 ? "arrival" : t.trigger,
    days: t.offsetDays > 0 ? String(t.offsetDays) : "30",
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
    deposit: {
      on: deposit !== null,
      amount: deposit ? minorToDecimal(deposit.amountMinor, currency) : "",
      opens: String(deposit?.opensDaysBefore ?? DEPOSIT_DAYS.opensDaysBefore),
      returns: String(deposit?.returnDaysAfter ?? DEPOSIT_DAYS.returnDaysAfter),
    },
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
  if (parts.length === 0) return null;
  if (parts.some((p) => p.trigger !== "confirmation" && !atTheDoor(p))) return "later";
  const last = parts.at(-1)!;
  // everything is paid at once: nothing is left for a card to stand for
  return !atTheDoor(last) && last.amount.kind === "remainder" ? null : "guarantee";
}

/** One more payment: the rest when nothing takes it yet, else a share before it. */
export function withOneMore(parts: readonly PartDraft[]): PartDraft[] {
  if (parts.length >= MAX_PARTS) return [...parts];
  const more: PartDraft = {
    key: nextKey(),
    share: "rest",
    percent: "20",
    amount: "",
    when: "before_arrival",
    days: "30",
  };
  const rest = parts.findIndex((p) => p.share === "rest");
  if (rest < 0) return [...parts, more];
  const share: PartDraft = { ...more, share: "percent" };
  // a single payment of everything becomes a first share and the rest
  if (parts.length === 1)
    return [
      { ...share, percent: "30", when: "confirmation" },
      { ...parts[0]!, ...(parts[0]!.when === "confirmation" ? { when: "before_arrival" } : {}) },
    ];
  return [...parts.slice(0, rest), share, ...parts.slice(rest)];
}

/** Digits as an Arabic keyboard types them read as well. */
const latin = (s: string): string =>
  s
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, ".")
    .replace(/٬/g, "");
/** A whole number of days, or -1 for anything else, which `checkPlan` refuses. */
const days = (s: string): number => (/^\s*\d{1,4}\s*$/.test(latin(s)) ? Number(latin(s)) : -1);
/** An amount in the currency's smallest unit, or 0 for anything else, which `checkPlan` refuses. */
const minor = (s: string, currency: string): number => decimalToMinor(latin(s), currency) ?? 0;

const termsOf = (p: PartDraft, currency: string): InstalmentTerms => ({
  trigger: p.when === "arrival" ? "before_arrival" : p.when,
  offsetDays: p.when === "arrival" || p.when === "confirmation" ? 0 : days(p.days),
  amount:
    p.share === "rest"
      ? { kind: "remainder" }
      : p.share === "percent"
        ? { kind: "percent", percentBps: percentToBps(latin(p.percent)) ?? 0 }
        : { kind: "fixed", amountMinor: minor(p.amount, currency) },
});

/** Codes of core's `checkPlan` as the problems of this form. */
const problemOf = (code: string): PlanProblem => code.replace("payment_plan.", "") as PlanProblem;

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
  const deposit: DepositTerms | null = d.deposit.on
    ? {
        amountMinor: minor(d.deposit.amount, currency),
        opensDaysBefore: days(d.deposit.opens),
        returnDaysAfter: days(d.deposit.returns),
      }
    : null;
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
      ...(terms.ok ? [] : [problemOf(terms.error.code)]),
      ...(!d.everywhere && d.chosen.length === 0 ? (["listings"] as const) : []),
      ...(!d.allChannels && d.picked.length === 0 ? (["channels"] as const) : []),
      ...(terms.ok && name === "" ? (["name"] as const) : []),
    ],
  };
}
