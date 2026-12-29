import type { Money } from "../shared/money.js";
import { parseStayFees, type StayFee } from "../booking-engine/stay-price.js";

/**
 * Pricing defaults per property (spec 06 §6.6, "Pricing & availability"): what each OTA
 * adds on top of the local rate, how a suggested price is rounded, and the length-of-stay and
 * booking-window discounts. Local state stays authoritative (rule 6): these are settings
 * kept with the property; nothing here talks to a channel.
 *
 * Persona: the `revenue_manager` of spec 02 and the owner-operator who prices by hand.
 */

/** The channels a markup can be set for. Direct always sells at the local price. */
export const OTA_CHANNELS = ["airbnb", "booking_com", "vrbo", "expedia"] as const;
export type OtaChannel = (typeof OTA_CHANNELS)[number];
export type ChannelKey = OtaChannel | "direct" | "other";
export const isOta = (channel: ChannelKey): channel is OtaChannel =>
  channel !== "direct" && channel !== "other";
/** Basis points added per channel (1550 = +15.5 %). A missing channel adds nothing. */
export type Markups = Partial<Record<OtaChannel, number>>;

/** How the prices smart pricing works out are rounded. */
export const PRICE_ROUNDINGS = ["none", "unit", "five"] as const;
export type PriceRounding = (typeof PRICE_ROUNDINGS)[number];

export interface PricingDiscounts {
  /** Basis points off for stays of 7 nights or more (800 = 8 %). */
  weeklyBps: number | null;
  /** Basis points off for stays of 28 nights or more. */
  monthlyBps: number | null;
  earlyBirdBps: number | null;
  /** Booked at least this many days ahead. */
  earlyBirdDays: number;
  lastMinuteBps: number | null;
  /** Booked at most this many days ahead. */
  lastMinuteDays: number;
}

export interface PricingDefaults {
  /** What each channel is to add; what it does add is with its connection (`channel_markup`). */
  markupBps: Markups;
  rounding: PriceRounding;
  /** Taken off direct stays; a stay gets one, the largest that applies (`earnedDiscount`). */
  discounts: PricingDiscounts;
  /** Added to every direct stay (spec 10 §10.2b). A channel keeps its own fees and discounts. */
  fees: StayFee[];
}

export const DEFAULT_PRICING: PricingDefaults = {
  markupBps: {},
  rounding: "unit",
  discounts: {
    weeklyBps: null,
    monthlyBps: null,
    earlyBirdBps: null,
    earlyBirdDays: 90,
    lastMinuteBps: null,
    lastMinuteDays: 3,
  },
  fees: [],
};

/** A markup above 100 % or a discount above 90 % is a typo, not a strategy. */
export const MAX_MARKUP_BPS = 10_000;
export const MAX_DISCOUNT_BPS = 9_000;

const bps = (v: unknown, max: number): number | null =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? v : null;
const days = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 730 ? v : fallback;

/**
 * Read stored settings defensively: anything missing or out of range falls back to the
 * default, so a hand-edited or older row can never produce a negative or absurd price.
 */
export function parsePricingDefaults(raw: unknown): PricingDefaults {
  const o = (raw ?? {}) as Record<string, unknown>;
  const m = (o.markupBps ?? {}) as Record<string, unknown>;
  const markupBps: Markups = {};
  for (const ch of OTA_CHANNELS) {
    const v = bps(m[ch], MAX_MARKUP_BPS);
    if (v !== null) markupBps[ch] = v;
  }
  const d = (o.discounts ?? {}) as Record<string, unknown>;
  const D = DEFAULT_PRICING.discounts;
  return {
    markupBps,
    rounding: PRICE_ROUNDINGS.includes(o.rounding as PriceRounding)
      ? (o.rounding as PriceRounding)
      : DEFAULT_PRICING.rounding,
    discounts: {
      weeklyBps: bps(d.weeklyBps, MAX_DISCOUNT_BPS),
      monthlyBps: bps(d.monthlyBps, MAX_DISCOUNT_BPS),
      earlyBirdBps: bps(d.earlyBirdBps, MAX_DISCOUNT_BPS),
      earlyBirdDays: days(d.earlyBirdDays, D.earlyBirdDays),
      lastMinuteBps: bps(d.lastMinuteBps, MAX_DISCOUNT_BPS),
      lastMinuteDays: days(d.lastMinuteDays, D.lastMinuteDays),
    },
    fees: parseStayFees(o.fees),
  };
}

/**
 * "+15.5%", "−8 %", "8,5" → basis points (1550, 800, 850), read exactly as typed with no
 * floats; the sign is ignored because the field says whether it adds or takes off. Empty or
 * unreadable is null, meaning "not set".
 */
export function parsePercentBps(text: string | null | undefined): number | null {
  const v = (text ?? "").replace(/[\s%+−-]/g, "").replace(",", ".");
  const m = /^(\d{1,5})(?:\.(\d{1,2}))?$/.exec(v);
  return m ? Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0")) : null;
}

/** "−15%", "+20", "20" → −1500, 2000, 2000: a change either way, where the sign is the point. */
export function parseSignedPercentBps(text: string | null | undefined): number | null {
  const bps = parsePercentBps(text);
  return bps !== null && /^\s*[-−]/.test(text ?? "") ? -bps : bps;
}

/** Our own sources: a colleague, the phone, the website, the booking site, an owner's stay. */
export const OWN_CHANNELS: readonly string[] = [
  ...["", "direct", "staff", "manual", "website", "phone", "walkin", "offline"],
  ...["be", "bookingengine", "owner"],
];

/** A name without its spelling: "Booking.com", "booking_com" and "BookingCom" are one channel. */
const plainName = (raw: string): string => raw.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Which channel a booking or connection belongs to, from whatever name the OTA or the
 * adapter uses ("Booking.com", "BookingCom", "AirBNB", "Offline"...). Staff, website and
 * empty sources are direct. `providerCode` keeps the name of a channel that is "other" here.
 */
export function channelKey(raw: string | null | undefined): ChannelKey {
  const s = plainName(raw ?? "");
  // a name without a single Latin letter is a channel all the same
  if (s === "" && raw?.trim()) return "other";
  if (OWN_CHANNELS.includes(s)) return "direct";
  if (s === "booking" || s.includes("bookingcom")) return "booking_com";
  if (s.includes("airbnb")) return "airbnb";
  if (s.includes("vrbo") || s.includes("homeaway")) return "vrbo";
  if (s.includes("expedia") || s.includes("hotelscom")) return "expedia";
  return "other";
}

/**
 * What a channel usually keeps of a booking, in basis points, for a booking that does not say
 * (spec 17 §17.2; Channex passes a commission on for Airbnb and Booking.com only); every place that
 * uses it calls the figure an estimate. In force from the day a booking is made, the newest first.
 *
 * Airbnb: 15.5% from hosts with connected software, https://www.airbnb.com/resources/hosting-homes/a/simplifying-airbnb-service-fees-746
 * Vrbo: 12% since 29 October 2026, 5% before, https://hello.pricelabs.co/vrbo-host-fees/
 * Booking.com and Expedia agree a rate with each place; 15% and 18% are common ones.
 */
export const USUAL_COMMISSION: Readonly<
  Record<OtaChannel, ReadonlyArray<{ from: string | null; bps: number }>>
> = {
  airbnb: [{ from: null, bps: 1550 }],
  booking_com: [{ from: null, bps: 1500 }],
  vrbo: [
    { from: "2026-10-29", bps: 1200 },
    { from: null, bps: 500 },
  ],
  expedia: [{ from: null, bps: 1800 }],
};

/** Basis points of the price, for a booking made on `bookedOn` (ISO day); 0 where nobody takes any. */
export function usualCommissionBps(channel: string | null | undefined, bookedOn: string): number {
  const key = channelKey(channel);
  if (!isOta(key)) return 0;
  return USUAL_COMMISSION[key].find((r) => r.from === null || bookedOn >= r.from)?.bps ?? 0;
}

/**
 * What the guest sees on a channel: the local rate plus that channel's markup, exact to the
 * currency's smallest unit. The provider adds a percentage and cannot round what comes out, so
 * nothing here does either: the calendar shows what is sent.
 */
export function guestPrice(rate: Money, markupBps: number): Money {
  return rate.multiply(10_000 + markupBps, 10_000, "half-up");
}

/**
 * The smallest markup, to a tenth of a percent, that leaves the host the whole local price once
 * the channel has kept its share of what the guest paid. A channel keeping 15 % needs 17.7 % on
 * top, not 15 %: the share is taken from the raised price. Null when that is more than a markup
 * can be.
 */
export function breakEvenMarkup(keptBps: number): number | null {
  if (keptBps <= 0) return 0;
  if (keptBps >= 10_000) return null;
  const bps = Math.ceil((keptBps * 10_000) / (10_000 - keptBps) / 10) * 10;
  return bps > MAX_MARKUP_BPS ? null : bps;
}

/**
 * The booking site's "€122 on Airbnb" (spec 10 §10.3, persona: the guest comparing): the price
 * these nights show on a channel the property is live on, when that channel adds something to
 * ours. Airbnb first, the guest's usual comparison; otherwise the dearest one. Null when no
 * channel costs more than booking direct.
 */
export function channelComparison(
  local: Money,
  /** What each live channel adds now, as it confirmed: a markup it never took is no comparison. */
  adds: Markups,
): { channel: OtaChannel; price: Money } | null {
  const candidates = OTA_CHANNELS.filter((ch) => (adds[ch] ?? 0) > 0).map((channel) => ({
    channel,
    price: guestPrice(local, adds[channel] ?? 0),
  }));
  if (candidates.length === 0) return null;
  const airbnb = candidates.find((c) => c.channel === "airbnb");
  if (airbnb) return airbnb;
  return candidates.reduce((best, c) => (c.price.minor > best.price.minor ? c : best));
}
