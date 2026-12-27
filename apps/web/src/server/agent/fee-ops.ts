import { z } from "zod";
import {
  breakEvenMarkup,
  FEE_KINDS,
  FEE_UNITS,
  FEE_UNITS_OF,
  freeFeeId,
  MAX_DISCOUNT_BPS,
  MAX_FEES,
  MAX_MARKUP_BPS,
  OTA_CHANNELS,
  parsePercentBps,
  stayFeeProblem,
  type Markups,
  type StayFee,
} from "@pms/core";
import type { ChannelAdds, ChargesChange, FeePlace } from "@/components/fees/types";
import type { ActorCtx } from "../with-permission";
import { HttpProblem, notFound } from "../errors";
import { feesOverview, saveCharges } from "../fees";
import { op } from "./op";

/**
 * Fees, discounts and taxes for the host's assistant (spec 04 §4.7a, spec 10 §10.2b): "add a
 * €60 cleaning fee at the two lofts, and 10 % off for a week" is one call a place, with the same
 * checks as the console's own page.
 */

const id = z.string().min(1).max(64);
const byProperty = (i: { propertyId: string }) => ({ kind: "property" as const, id: i.propertyId });
const nights = z.coerce.number().int().min(1).max(365).nullable().optional();
const percent = (max: number) => z.coerce.number().min(0).max(max).nullable().optional();
const minor = z.coerce.number().int().min(0).max(100_000_000);

const asPercent = (bps: number | null) => (bps === null ? null : bps / 100);
/** Left out keeps what is stored; null or 0 takes it away; "7.5" is read as typed, never as a float. */
const bpsOf = (typed: number | null | undefined, stored: number | null): number | null =>
  typed === undefined ? stored : typed === null ? null : parsePercentBps(typed.toFixed(2)) || null;

const STATUS = {
  off: "not_connected",
  later: "when_activated",
  own: "not_sent",
  sending: "sending",
  same: "in_force",
  refused: "refused",
} as const satisfies Record<ChannelAdds["state"], string>;

const readAdds = (a: ChannelAdds) => {
  const cover = a.keeps && breakEvenMarkup(a.keeps.bps);
  return {
    channel: a.channel,
    markupPercent: a.markupBps / 100,
    status: STATUS[a.state],
    ...(a.error ? { error: a.error } : {}),
    // what guests there pay on top while the channel goes by another figure
    ...((a.state === "refused" || a.state === "own") && a.nowBps !== null
      ? { addsNowPercent: a.nowBps / 100 }
      : {}),
    ...(a.keeps ? { keepsPercent: a.keeps.bps / 100 } : {}),
    ...(cover ? { coveringPercent: cover / 100 } : {}),
  };
};

const read = (p: FeePlace) => ({
  propertyId: p.propertyId,
  property: p.name,
  currency: p.currency,
  fees: p.fees.map((f) => ({
    id: f.id,
    kind: f.kind,
    ...(f.name === null ? {} : { name: f.name }),
    amountMinor: f.amountMinor,
    per: f.per,
    ...(f.includedGuests === null ? {} : { includedGuests: f.includedGuests }),
    ...(f.minNights === null ? {} : { minNights: f.minNights }),
    ...(f.maxNights === null ? {} : { maxNights: f.maxNights }),
  })),
  discounts: {
    weeklyPercent: asPercent(p.discounts.weeklyBps),
    monthlyPercent: asPercent(p.discounts.monthlyBps),
    earlyBirdPercent: asPercent(p.discounts.earlyBirdBps),
    earlyBirdDays: p.discounts.earlyBirdDays,
    lastMinutePercent: asPercent(p.discounts.lastMinuteBps),
    lastMinuteDays: p.discounts.lastMinuteDays,
  },
  taxes: {
    vatPercent: p.taxes.vatBps / 100,
    vatIncluded: p.taxes.vatIncluded === true,
    cityTaxPerAdultNightMinor: p.taxes.cityTaxPerPersonNightMinor,
    cityTaxMaxNights: p.taxes.cityTaxMaxNights,
  },
  airbnb: p.airbnb && {
    listingActive: p.airbnb.active,
    charges: p.airbnb.follows?.state ?? ("own" as const),
    ...(p.airbnb.follows?.error ? { error: p.airbnb.follows.error } : {}),
  },
  channels: p.adds.map(readAdds),
});

const placeIn = async (ctx: ActorCtx, propertyId: string): Promise<FeePlace> => {
  const place = (await feesOverview(ctx, [propertyId])).places[0];
  if (!place) throw notFound();
  return place;
};

export const getFees = op({
  name: "get_fees",
  title: "Fees, discounts, taxes and channel markups",
  description:
    "What a guest who books directly pays on top of the nightly prices at each property: cleaning, linen, pet, extra-guest and other fees, the discounts a stay can earn (a week, 28 nights, booked early, last minute; a stay gets only the largest one it earned), VAT and city tax. Also says whether Airbnb charges the same: own (Airbnb keeps its own), sending, same, or refused with the reason. Booking.com and Vrbo keep the fees set there. `channels` lists what each channel adds to the nightly prices for its own guests (markupPercent) and whether it does (status), with the share of bookings the channel keeps and the markup that covers it: a channel keeping 15 % takes 17.7 % on top, not 15 %. For the price of one stay use quote_stay.",
  permission: "yield_rule:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({ propertyId: id.optional().describe("One property; omit for all") }),
  rest: { method: "GET", path: "/api/v1/pricing/fees" },
  run: async (ctx, i) => ({
    places: (await feesOverview(ctx, i.propertyId ? [i.propertyId] : undefined)).places.map(read),
  }),
});

const PROBLEMS = {
  name: "a fee of kind other needs a name",
  amount: "amountMinor must be more than 0",
  nights: "minNights is larger than maxNights",
};

const feeInput = z.object({
  id: id.optional().describe("The id from get_fees, to change that fee; omit for a new one"),
  kind: z.enum(FEE_KINDS),
  name: z.string().max(60).optional().describe("Only for kind other: what the guest reads"),
  amountMinor: minor.describe("In minor units: 6000 is 60.00"),
  per: z
    .enum(FEE_UNITS)
    .optional()
    .describe(
      "cleaning: stay or guest; linen: guest or stay; pet: stay or night, for each pet; extra_guest: night or stay, for each guest above includedGuests; other: any. The first is the default",
    ),
  includedGuests: z.coerce
    .number()
    .int()
    .min(1)
    .max(50)
    .optional()
    .describe("Only for extra_guest: how many guests the nightly price covers, 2 by default"),
  minNights: nights.describe("Only stays of at least this many nights pay it"),
  maxNights: nights.describe("Only stays of at most this many nights pay it"),
});

/** The fees as stored: new ones get an id, and one that could not be charged is refused by name. */
function feesFrom(given: ReadonlyArray<z.output<typeof feeInput>>): StayFee[] {
  const out: StayFee[] = [];
  const kept = given.flatMap((f) => (f.id ? [{ id: f.id }] : []));
  for (const [n, f] of given.entries()) {
    const units = FEE_UNITS_OF[f.kind];
    const fee: StayFee = {
      id: f.id ?? freeFeeId(f.kind, [...kept, ...out]),
      kind: f.kind,
      name: f.kind === "other" ? (f.name ?? "").trim() : null,
      amountMinor: f.amountMinor,
      per: f.per ?? units[0]!,
      includedGuests: f.kind === "extra_guest" ? (f.includedGuests ?? 2) : null,
      minNights: f.minNights ?? null,
      maxNights: f.maxNights ?? null,
    };
    const problem = stayFeeProblem(fee);
    const wrong = problem
      ? PROBLEMS[problem]
      : units.includes(fee.per)
        ? out.some((o) => o.id === fee.id) && "two fees have the same id"
        : `a ${f.kind} fee is charged per ${units.join(" or ")}`;
    if (wrong)
      throw new HttpProblem(
        422,
        "fee",
        "This fee cannot be charged",
        `Fee ${String(n + 1)}: ${wrong}`,
      );
    out.push(fee);
  }
  return out;
}

export const setFees = op({
  name: "set_fees",
  title: "Set fees, discounts, taxes and channel markups",
  description:
    "Change what a direct stay costs on top of its nights at one property. `fees` is the whole list: a fee left out is removed, so read get_fees first. Discounts and taxes change only where given; null takes one away. Bookings already made keep their price. `sameOnAirbnb: true` also charges the fees and discounts on the property's Airbnb listing now and after every later change; false leaves Airbnb with what it has. `channelMarkups` sets what a channel adds to the nightly prices for its guests and tells the channel at once. Confirm the amounts with the host first.",
  permission: "yield_rule:update",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: byProperty,
  schema: z.object({
    propertyId: id,
    fees: z.array(feeInput).max(MAX_FEES).optional(),
    discounts: z
      .object({
        weeklyPercent: percent(MAX_DISCOUNT_BPS / 100).describe("7 nights or more"),
        monthlyPercent: percent(MAX_DISCOUNT_BPS / 100).describe("28 nights or more"),
        earlyBirdPercent: percent(MAX_DISCOUNT_BPS / 100),
        earlyBirdDays: z.coerce
          .number()
          .int()
          .min(1)
          .max(730)
          .optional()
          .describe("Booked this many days ahead or more"),
        lastMinutePercent: percent(MAX_DISCOUNT_BPS / 100),
        lastMinuteDays: z.coerce
          .number()
          .int()
          .min(0)
          .max(365)
          .optional()
          .describe("Booked this many days ahead or less"),
      })
      .optional(),
    taxes: z
      .object({
        vatPercent: percent(100),
        vatIncluded: z.boolean().optional().describe("True when the prices already contain it"),
        cityTaxPerAdultNightMinor: minor.nullable().optional(),
        cityTaxMaxNights: nights.describe("Only the first nights of a stay; null for every night"),
      })
      .optional(),
    sameOnAirbnb: z.boolean().optional(),
    channelMarkups: z
      .partialRecord(z.enum(OTA_CHANNELS), percent(MAX_MARKUP_BPS / 100))
      .optional()
      .describe(
        "In percent by channel, such as {booking_com: 17.7}. A channel named here is told, also when its figure is the same; one left out keeps its own; null takes it away. A place that is not on the channel yet keeps it for its first prices",
      ),
  }),
  rest: { method: "PUT", path: "/api/v1/pricing/fees" },
  run: async (ctx, i) => {
    const had = await placeIn(ctx, i.propertyId);
    const { discounts: d, taxes: t } = i;
    const told = OTA_CHANNELS.filter((ch) => i.channelMarkups?.[ch] !== undefined);
    const change: ChargesChange = {
      propertyId: i.propertyId,
      ...(i.fees && { fees: feesFrom(i.fees) }),
      ...(d && {
        discounts: {
          weeklyBps: bpsOf(d.weeklyPercent, had.discounts.weeklyBps),
          monthlyBps: bpsOf(d.monthlyPercent, had.discounts.monthlyBps),
          earlyBirdBps: bpsOf(d.earlyBirdPercent, had.discounts.earlyBirdBps),
          earlyBirdDays: d.earlyBirdDays ?? had.discounts.earlyBirdDays,
          lastMinuteBps: bpsOf(d.lastMinutePercent, had.discounts.lastMinuteBps),
          lastMinuteDays: d.lastMinuteDays ?? had.discounts.lastMinuteDays,
        },
      }),
      ...(t && {
        taxes: {
          vatBps: bpsOf(t.vatPercent, had.taxes.vatBps) ?? 0,
          vatIncluded: t.vatIncluded ?? had.taxes.vatIncluded === true,
          cityTaxPerPersonNightMinor:
            t.cityTaxPerAdultNightMinor === undefined
              ? had.taxes.cityTaxPerPersonNightMinor
              : (t.cityTaxPerAdultNightMinor ?? 0),
          cityTaxMaxNights:
            t.cityTaxMaxNights === undefined ? had.taxes.cityTaxMaxNights : t.cityTaxMaxNights,
        },
      }),
      ...(i.sameOnAirbnb === undefined ? {} : { airbnb: i.sameOnAirbnb }),
      ...(told.length > 0 && {
        markupBps: Object.fromEntries(
          had.adds.map((a) => [a.channel, bpsOf(i.channelMarkups![a.channel], a.markupBps) ?? 0]),
        ) as Markups,
        tell: told,
      }),
    };
    if (i.sameOnAirbnb && !had.airbnb?.active)
      throw new HttpProblem(
        409,
        "not_on_airbnb",
        "This property has no active Airbnb listing",
        "Leave sameOnAirbnb out, or connect and activate the listing first",
      );
    const saved = await saveCharges(ctx, [change]);
    if (!saved.ok) throw new HttpProblem(422, "fee", "A fee cannot be charged as given");
    return { ...read(await placeIn(ctx, i.propertyId)), before: read(had) };
  },
});

export const FEE_OPS = [getFees, setFees] as const;
