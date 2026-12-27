import {
  OFFER_MODES,
  type HourPrice,
  type NightOfferRule,
  type OfferMode,
  type StayOfferSettings,
  type TimeOfferRule,
} from "./types.js";

/** `HH:MM` as minutes after midnight, or `null` when it is not a time. */
export function minutesOf(time: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export function clockOf(minutes: number): string {
  const m = Math.max(0, Math.min(24 * 60 - 1, minutes));
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/**
 * Nothing is offered until the host switches it on. The numbers are what the page starts
 * from: a tenth of a night for each hour, and 15 % off a night that nobody booked.
 */
export const DEFAULT_STAY_OFFERS: StayOfferSettings = {
  early: { mode: "off", limit: "11:00", price: { kind: "share", bps: 1_000 }, opensDays: 3 },
  late: { mode: "off", limit: "15:00", price: { kind: "share", bps: 1_000 }, opensDays: 2 },
  night: { mode: "off", discountBps: 1_500, maxNights: 3, opensDays: 7 },
  cleanMinutes: 120,
};

export const MAX_HOUR_BPS = 5_000;
export const MAX_NIGHT_DISCOUNT_BPS = 9_000;
export const MAX_EXTRA_NIGHTS = 14;
export const MAX_OPENS_DAYS = 60;
export const MAX_CLEAN_MINUTES = 12 * 60;

export type StayOfferProblem =
  "limit" | "price" | "discount" | "nights" | "opens" | "clean" | "early_limit" | "late_limit";

/** What is wrong with settings a person typed, against the property's own times. */
export function stayOfferProblems(
  s: StayOfferSettings,
  house?: { checkInTime: string; checkOutTime: string },
): StayOfferProblem[] {
  const out = new Set<StayOfferProblem>();
  const whole = (n: number, min: number, max: number) =>
    Number.isInteger(n) && n >= min && n <= max;
  for (const r of [s.early, s.late]) {
    if (minutesOf(r.limit) === null) out.add("limit");
    if (r.price.kind === "share" ? !whole(r.price.bps, 0, MAX_HOUR_BPS) : r.price.minor < 0)
      out.add("price");
    if (r.price.kind === "amount" && !Number.isSafeInteger(r.price.minor)) out.add("price");
    if (!whole(r.opensDays, 0, MAX_OPENS_DAYS)) out.add("opens");
  }
  if (!whole(s.night.discountBps, 0, MAX_NIGHT_DISCOUNT_BPS)) out.add("discount");
  if (!whole(s.night.maxNights, 1, MAX_EXTRA_NIGHTS)) out.add("nights");
  if (!whole(s.night.opensDays, 0, MAX_OPENS_DAYS)) out.add("opens");
  if (!whole(s.cleanMinutes, 0, MAX_CLEAN_MINUTES)) out.add("clean");
  if (house) {
    const early = minutesOf(s.early.limit);
    const late = minutesOf(s.late.limit);
    const from = minutesOf(house.checkInTime);
    const until = minutesOf(house.checkOutTime);
    if (s.early.mode !== "off" && early !== null && from !== null && early + 60 > from)
      out.add("early_limit");
    if (s.late.mode !== "off" && late !== null && until !== null && late - 60 < until)
      out.add("late_limit");
  }
  return [...out];
}

const record = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
const int = (v: unknown, fallback: number, min: number, max: number): number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : fallback;
const mode = (v: unknown): OfferMode =>
  OFFER_MODES.includes(v as OfferMode) ? (v as OfferMode) : "off";

function price(v: unknown, fallback: HourPrice): HourPrice {
  const p = record(v);
  if (p.kind === "amount" && typeof p.currency === "string" && /^[A-Z]{3}$/.test(p.currency))
    return {
      kind: "amount",
      minor: int(p.minor, 0, 0, Number.MAX_SAFE_INTEGER),
      currency: p.currency,
    };
  if (p.kind === "share") return { kind: "share", bps: int(p.bps, 0, 0, MAX_HOUR_BPS) };
  return fallback;
}

function timeRule(v: unknown, d: TimeOfferRule): TimeOfferRule {
  const r = record(v);
  return {
    mode: mode(r.mode),
    limit: typeof r.limit === "string" && minutesOf(r.limit) !== null ? r.limit : d.limit,
    price: price(r.price, d.price),
    opensDays: int(r.opensDays, d.opensDays, 0, MAX_OPENS_DAYS),
  };
}

function nightRule(v: unknown, d: NightOfferRule): NightOfferRule {
  const r = record(v);
  return {
    mode: mode(r.mode),
    discountBps: int(r.discountBps, d.discountBps, 0, MAX_NIGHT_DISCOUNT_BPS),
    maxNights: int(r.maxNights, d.maxNights, 1, MAX_EXTRA_NIGHTS),
    opensDays: int(r.opensDays, d.opensDays, 0, MAX_OPENS_DAYS),
  };
}

/** Stored settings, read back; anything unknown falls back to the default and never switches an offer on. */
export function parseStayOffers(raw: unknown): StayOfferSettings {
  const r = record(raw);
  const d = DEFAULT_STAY_OFFERS;
  return {
    early: timeRule(r.early, d.early),
    late: timeRule(r.late, d.late),
    night: nightRule(r.night, d.night),
    cleanMinutes: int(r.cleanMinutes, d.cleanMinutes, 0, MAX_CLEAN_MINUTES),
  };
}

/** Whether a guest could be offered anything at all. */
export const offersAnything = (s: StayOfferSettings): boolean =>
  s.early.mode !== "off" || s.late.mode !== "off" || s.night.mode !== "off";
