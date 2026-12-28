/**
 * What the host decides about their prices (spec 06 §6.5c). The engine never decides these:
 * the base price, the limits, how brave to be, what to look at, and whether it may act.
 */
export const PRICING_MODES = ["off", "suggest", "autopilot"] as const;
export type PricingMode = (typeof PRICING_MODES)[number];

export const PRICING_STRATEGIES = ["fill", "balanced", "earn"] as const;
export type PricingStrategy = (typeof PRICING_STRATEGIES)[number];

/** The reasons a host can switch off, one by one. */
export const PRICING_TOGGLES = [
  "season",
  "weekday",
  "holidays",
  "pace",
  "rooms",
  "lead",
  "gaps",
] as const;
export type PricingToggle = (typeof PRICING_TOGGLES)[number];

export interface SmartPricingSettings {
  mode: PricingMode;
  strategy: PricingStrategy;
  /** The price of an average night; null until the host or the first run sets it. */
  baseMinor: number | null;
  minMinor: number | null;
  maxMinor: number | null;
  /** Largest move autopilot may make in one day, basis points; null for no limit. */
  maxStepBps: number | null;
  /** Hours a price set by hand is left alone (YR-5); null keeps it for good. */
  holdHours: number | null;
  factors: Readonly<Record<PricingToggle, boolean>>;
  /** How far ahead prices are worked out. */
  windowDays: number;
}

export const DEFAULT_SMART_PRICING: SmartPricingSettings = {
  mode: "off",
  strategy: "balanced",
  baseMinor: null,
  minMinor: null,
  maxMinor: null,
  maxStepBps: 2_000,
  holdHours: null,
  factors: {
    season: true,
    weekday: true,
    holidays: true,
    pace: true,
    rooms: true,
    lead: true,
    gaps: true,
  },
  windowDays: 365,
};

const amount = (v: unknown): number | null =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null;

/** Read stored or submitted settings defensively: a value out of range is the default, never a wild price. */
export function parseSmartPricing(raw: unknown): SmartPricingSettings {
  const o = (raw ?? {}) as Record<string, unknown>;
  const D = DEFAULT_SMART_PRICING;
  const f = (o.factors ?? {}) as Record<string, unknown>;
  const within = (v: unknown, lo: number, hi: number, fallback: number | null): number | null =>
    v === null
      ? null
      : typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi
        ? v
        : fallback;
  const minMinor = amount(o.minMinor);
  const maxMinor = amount(o.maxMinor);
  return {
    mode: PRICING_MODES.includes(o.mode as PricingMode) ? (o.mode as PricingMode) : D.mode,
    strategy: PRICING_STRATEGIES.includes(o.strategy as PricingStrategy)
      ? (o.strategy as PricingStrategy)
      : D.strategy,
    baseMinor: amount(o.baseMinor),
    minMinor,
    maxMinor,
    maxStepBps: within(o.maxStepBps, 100, 10_000, D.maxStepBps),
    holdHours: within(o.holdHours, 0, 24 * 365, D.holdHours),
    factors: Object.fromEntries(PRICING_TOGGLES.map((k) => [k, f[k] !== false])) as Record<
      PricingToggle,
      boolean
    >,
    windowDays: within(o.windowDays, 30, 730, D.windowDays) ?? D.windowDays,
  };
}

export type SettingsProblem =
  | "min_above_max"
  | "base_below_min"
  | "base_above_max"
  /** Autopilot without a floor could sell a night for next to nothing; it needs one. */
  | "autopilot_needs_min"
  /** An outside engine already sets prices here by itself: two of them would fight (SP-9). */
  | "outside_engine";

/** What is wrong with these settings before they are saved, or nothing. */
export function smartPricingProblems(s: SmartPricingSettings): SettingsProblem[] {
  const out: SettingsProblem[] = [];
  if (s.minMinor !== null && s.maxMinor !== null && s.minMinor > s.maxMinor)
    out.push("min_above_max");
  if (s.baseMinor !== null && s.minMinor !== null && s.baseMinor < s.minMinor)
    out.push("base_below_min");
  if (s.baseMinor !== null && s.maxMinor !== null && s.baseMinor > s.maxMinor)
    out.push("base_above_max");
  if (s.mode === "autopilot" && s.minMinor === null) out.push("autopilot_needs_min");
  return out;
}
