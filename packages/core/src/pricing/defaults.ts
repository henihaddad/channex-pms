import { Money } from "../shared/money.js";

/**
 * Pricing defaults per property (spec 06 §6.6, "Pricing & availability"): what each OTA
 * adds on top of the local rate, how a sent price is rounded, and the length-of-stay and
 * booking-window discounts. Local state stays authoritative (rule 6): these are settings
 * kept with the property; nothing here talks to a channel.
 *
 * Persona: the `revenue_manager` of spec 02 and the owner-operator who prices by hand.
 */

/** The channels a markup can be set for. Direct always sells at the local price. */
export const OTA_CHANNELS = ["airbnb", "booking_com", "vrbo", "expedia"] as const;
export type OtaChannel = (typeof OTA_CHANNELS)[number];
export type ChannelKey = OtaChannel | "direct" | "other";

/** How a price with a markup is rounded before it is shown or sent. */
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
  /** Basis points added per OTA (1550 = +15.5 %). A missing channel adds nothing. */
  markupBps: Partial<Record<OtaChannel, number>>;
  rounding: PriceRounding;
  discounts: PricingDiscounts;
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
  const markupBps: Partial<Record<OtaChannel, number>> = {};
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

/** Our own sources: a colleague, the phone, the website, the booking engine. */
export const OWN_CHANNELS: readonly string[] = [
  ...["", "direct", "staff", "manual", "website", "phone", "walkin", "offline"],
  ...["be", "bookingengine", "owner"],
];

/** A name without its spelling: "Booking.com", "booking_com" and "BookingCom" are one channel. */
const plainName = (raw: string): string => raw.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Which channel a booking or connection belongs to, from whatever name the OTA or the
 * adapter uses ("Booking.com", "BookingCom", "AirBNB", "Offline"...). Staff, website and
 * empty sources are direct.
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

const CHANNEL_NAMES: Record<ChannelKey, string> = {
  airbnb: "Airbnb",
  booking_com: "Booking.com",
  vrbo: "Vrbo",
  expedia: "Expedia",
  direct: "Direct",
  other: "Other",
};
export const channelNameOf = (k: ChannelKey): string => CHANNEL_NAMES[k];

/** "hopper_homes" as a name: "Hopper Homes". What somebody wrote with a capital stays as it is. */
const readable = (raw: string): string =>
  /^[a-z0-9_]+$/.test(raw)
    ? raw
        .split("_")
        .filter(Boolean)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ")
    : raw;

/**
 * A channel as people write it, from whatever code the OTA, the adapter or a booking carries:
 * "Airbnb", "Booking.com"; an unknown one keeps its own name. `direct` is the reader's word for
 * bookings that came without a channel.
 */
export function channelName(raw: string | null | undefined, direct = CHANNEL_NAMES.direct): string {
  const k = channelKey(raw);
  if (k === "direct") return direct;
  return k === "other" && raw ? readable(raw) : CHANNEL_NAMES[k];
}

/**
 * The channel as the numbers keep it (spec 11 §11.5): one of ours, or the channel's own name as a
 * code ("agoda", "hopper_homes"), so that a small channel is not lost among "other".
 * `channelCodeSql` in @pms/db says the same to the database.
 */
export function channelCode(raw: string | null | undefined): string {
  const key = channelKey(raw);
  if (key !== "other" || !raw) return key;
  const words = raw.toLowerCase().match(/[a-z0-9]+/g);
  return words ? words.join("_") : raw.trim();
}

/** Whether two names mean one channel: a booking says "Booking.com", its connection "BookingCom". */
export function sameChannel(a: string | null | undefined, b: string | null | undefined): boolean {
  return plainName(channelName(a)) === plainName(channelName(b));
}

/**
 * What a channel usually takes of the price, for bookings that come without a commission (Channex
 * passes it on for Booking.com and Airbnb only). In force from the day a booking is made; the newest
 * first. Vrbo asks 12% of bookings made since 29 October 2026 and asked 5% of hosts who work with a
 * PMS before; Airbnb asks 15.5% of them; the others are what most hosts pay.
 * https://hello.pricelabs.co/vrbo-host-fees/
 * https://www.airbnb.com/resources/hosting-homes/a/simplifying-airbnb-service-fees-746
 */
export const USUAL_COMMISSION: Readonly<
  Record<OtaChannel, ReadonlyArray<{ from: string | null; bps: number }>>
> = {
  booking_com: [{ from: null, bps: 1500 }],
  airbnb: [{ from: null, bps: 1550 }],
  expedia: [{ from: null, bps: 1800 }],
  vrbo: [
    { from: "2026-10-29", bps: 1200 },
    { from: null, bps: 500 },
  ],
};

/** Basis points of the price, for a booking made on `bookedOn` (ISO day); 0 where nobody takes any. */
export function usualCommissionBps(channel: string, bookedOn: string): number {
  const rates = Object.hasOwn(USUAL_COMMISSION, channel)
    ? USUAL_COMMISSION[channel as OtaChannel]
    : [];
  return rates.find((r) => r.from === null || bookedOn >= r.from)?.bps ?? 0;
}

/**
 * What the guest sees on a channel: the local rate plus that channel's markup, rounded
 * the way the property asked. Half-up, so a markup never rounds a price below the local
 * rate; rounding to whole units never goes below the exact marked-up amount either.
 */
export function guestPrice(
  rate: Money,
  markupBps: number,
  rounding: PriceRounding = "unit",
): Money {
  const raised = rate.multiply(10_000 + markupBps, 10_000, "half-up");
  if (rounding === "none" || markupBps === 0) return raised;
  const unit = 10 ** Money.exponent(rate.currency) * (rounding === "five" ? 5 : 1);
  const up = Math.ceil(raised.minor / unit) * unit;
  return Money.of(up, rate.currency);
}

/**
 * The booking site's "€122 on Airbnb" (spec 10 §10.3, persona: the guest comparing):
 * the price this stay shows on a channel the property is actually listed on, when that
 * channel carries a markup. Airbnb first, the guest's usual comparison; otherwise the
 * dearest listed channel. Null when no listed channel costs more than booking direct.
 */
export function channelComparison(
  local: Money,
  pricing: Pick<PricingDefaults, "markupBps" | "rounding">,
  listedOn: readonly ChannelKey[],
): { channel: OtaChannel; price: Money } | null {
  const candidates = OTA_CHANNELS.filter(
    (ch) => listedOn.includes(ch) && (pricing.markupBps[ch] ?? 0) > 0,
  ).map((channel) => ({
    channel,
    price: guestPrice(local, pricing.markupBps[channel] ?? 0, pricing.rounding),
  }));
  if (candidates.length === 0) return null;
  const airbnb = candidates.find((c) => c.channel === "airbnb");
  if (airbnb) return airbnb;
  return candidates.reduce((best, c) => (c.price.minor > best.price.minor ? c : best));
}
