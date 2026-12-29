import {
  DEFAULT_SMART_PRICING,
  Id,
  LocalDate,
  NO_BOOKING_RULES,
  type BookingRules,
  type PricingMode,
  type PromoCode,
  type RateCell,
} from "@pms/core";
import {
  DrizzleAnalyticsRepository,
  DrizzleAriStore,
  DrizzleBookingEngineRepository,
  DrizzlePropertyRepository,
  DrizzleSeasonRepository,
  DrizzleSmartPricingRepository,
  chunks,
  schema,
  sql,
  type Tx,
} from "@pms/db";
import { queueAriPush, refreshPlans, saveBookingRules } from "@pms/jobs";
import type { WebContainer } from "../container";
import {
  BY_ITSELF,
  nightsOf,
  showcaseRate,
  soldByItself,
  startsAStay,
  type PlacedProperty,
  type ShowcaseStay,
} from "./stays";

/** What the host has decided about prices, and what they have overlooked (spec 12 §12.3b). */
interface Decided {
  orgId: string;
  userId: string;
  today: LocalDate;
  nowMs: number;
}

/** The seasons every place shares, first and last night, in each year they begin. */
const SEASONS = [
  { name: "Quiet months", colour: "#94a3b8", from: "01-10", to: "02-28" },
  { name: "Summer", colour: "#f59e0b", from: "06-15", to: "09-15" },
  { name: "Christmas and New Year", colour: "#ef4444", from: "12-20", to: "01-03" },
];

interface Code extends Pick<PromoCode, "code" | "kind" | "value" | "active"> {
  /** So many guests have used it. */
  uses: number;
  maxUses?: number;
  minNights?: number;
  /** For stays between these days, from one year into the next. */
  winter?: readonly [string, string];
}
const CODES: readonly Code[] = [
  {
    ...{ code: "LONGWINTER", kind: "percent", value: 15, uses: 7 },
    ...{ minNights: 7, winter: ["11-01", "03-31"], active: true },
  },
  { code: "WELCOMEBACK", kind: "percent", value: 10, uses: 23, active: true },
  { code: "OPENING", kind: "amount", value: 2_500, uses: 40, maxUses: 40, active: false },
];

const RULES: Readonly<Record<string, Partial<BookingRules>>> = {
  // nobody can be there on the same evening
  sintra: { noticeDays: 2, windowMonths: 12 },
  ericeira: { noticeDays: 1, noticeUntil: 18, windowMonths: 12 },
  principe: { noticeDays: 0, noticeUntil: 18 },
};

/** Where the engine only says what it would do; elsewhere it sets the prices, or it is switched off. */
const ONLY_SAYS = ["cascais", "ribeira", "ericeira", "principe"];
const modeOf = (key: string): PricingMode => {
  if (BY_ITSELF.places.includes(key)) return "autopilot";
  return ONLY_SAYS.includes(key) ? "suggest" : "off";
};
/** It may go this far below and above the usual price, in percent. */
const WITHIN = { min: 65, max: 190 };

export async function seedPrices(
  c: WebContainer,
  tx: Tx,
  places: readonly PlacedProperty[],
  stays: readonly ShowcaseStay[],
  { orgId, userId, today, nowMs }: Decided,
): Promise<void> {
  await seedSeasons(tx, orgId, today);
  await seedCodes(c, tx, { orgId, userId, today });
  await seedBudgets(c, tx, places, { orgId, userId, today });
  const changes = places.flatMap((p) => {
    const own = RULES[p.key];
    return own ? [{ propertyId: p.id, rules: { ...NO_BOOKING_RULES, ...own } }] : [];
  });
  await saveBookingRules(tx, orgId, changes, nowMs, userId);

  const smart = new DrizzleSmartPricingRepository(tx, orgId);
  const since = new Date(nowMs - BY_ITSELF.days * 86_400_000).toISOString();
  for (const p of places) {
    const mode = modeOf(p.key);
    const [room] = p.roomTypes;
    if (mode === "off" || !room) continue;
    const of = (percent: number) => Math.round((room.baseMinor * percent) / 10_000) * 100;
    await smart.save(
      { ratePlanId: room.planId, propertyId: p.id },
      { ...DEFAULT_SMART_PRICING, mode, minMinor: of(WITHIN.min), maxMinor: of(WITHIN.max) },
      userId,
      since,
    );
  }
  await seedSoldByItself(tx, orgId, stays, { today, since });
  await refreshPlans(tx, orgId, c.clock);
}

/** The nights that were sold at a price of the engine, beside the one the season had for them. */
async function seedSoldByItself(
  tx: Tx,
  orgId: string,
  stays: readonly ShowcaseStay[],
  { today, since }: { today: LocalDate; since: string },
): Promise<void> {
  const nights = stays
    .filter((s) => s.cancelled === null && soldByItself(s))
    .flatMap((s) =>
      Object.entries(nightsOf(s, today)).map(([date, minor]) => ({
        ...{ ratePlanId: s.room.planId, date, orgId, propertyId: s.place.id, state: "applied" },
        ...{ priceMinor: minor, currentMinor: minor, computedAt: since },
        baselineMinor: showcaseRate(s.room.baseMinor, date),
        applied: [{ at: since, minor, by: null }],
      })),
    );
  for (const some of chunks(nights)) await tx.insert(schema.priceSuggestion).values(some);
}

async function seedSeasons(tx: Tx, orgId: string, today: LocalDate): Promise<void> {
  const repo = new DrizzleSeasonRepository(tx, orgId);
  for (const { name, colour, from, to } of SEASONS) {
    const ranges = [today.year - 1, today.year, today.year + 1].map((year) => ({
      from: `${String(year)}-${from}`,
      to: `${String(to < from ? year + 1 : year)}-${to}`,
    }));
    await repo.add({ id: Id.next(), propertyId: null, name, ranges, colour, upliftBps: null });
  }
}

async function seedCodes(
  c: Pick<WebContainer, "crypto">,
  tx: Tx,
  { orgId, userId, today }: Omit<Decided, "nowMs">,
): Promise<void> {
  const repo = new DrizzleBookingEngineRepository(tx, orgId, c.crypto);
  // the winter we are in, or the one that is still to come
  const year = today.month > 3 ? today.year : today.year - 1;
  for (const { uses, winter, maxUses, minNights, ...code } of CODES) {
    const id = await repo.savePromo({
      ...{ ...code, propertyId: null, validFrom: null, validTo: null, createdBy: userId },
      ...{ stayFrom: winter ? `${String(year)}-${winter[0]}` : null },
      ...{ stayTo: winter ? `${String(year + 1)}-${winter[1]}` : null },
      ...{ minNights: minNights ?? null, maxUses: maxUses ?? null, singleUse: false },
    });
    await tx.execute(sql`update promo_code set uses = ${uses} where id = ${id}`);
  }
}

/** Stays of four nights on average, and now and then a night between two of them. */
const soldOf = (chance: number): number => 4.1 / (4.75 + (1 - chance) / chance);

/** What each place should bring in, for this year and the next six months: a good average year. */
async function seedBudgets(
  c: Pick<WebContainer, "crypto">,
  tx: Tx,
  places: readonly PlacedProperty[],
  { orgId, userId, today }: Omit<Decided, "nowMs">,
): Promise<void> {
  const repo = new DrizzleAnalyticsRepository(tx, orgId);
  const months = Array.from({ length: today.month + 6 }, (_, i) =>
    LocalDate.of(today.year + Math.floor(i / 12), (i % 12) + 1, 1),
  );
  for (const p of places)
    await repo.saveBudgets(
      p.id,
      months.map((first) => {
        const nights = Array.from({ length: 31 }, (_, i) => first.plusDays(i)).filter(
          (d) => d.month === first.month,
        );
        const share = soldOf(startsAStay(p.listing.demand, first.month));
        const all = p.roomTypes.flatMap((r) =>
          nights.map((d) => showcaseRate(r.baseMinor, d.toString()) * r.units.length),
        );
        const minor = all.reduce((a, b) => a + b, 0) * share;
        return {
          month: first.toString().slice(0, 7),
          roomRevenueMinor: Math.round(minor / 5_000) * 5_000,
        };
      }),
      userId,
    );
}

/** The place nobody has looked at for a while. */
const FORGOTTEN = "foz";
/** Every stay has to be this long, although gaps of two nights stay empty. */
const AT_LEAST = { nights: 3, days: 120 };
/** Three weeks of the season to come are still at a price from before. */
const OLD_PRICE = { from: 45, to: 72, percent: 62 };
/** Nights closed for a reason nobody wrote down. */
const CLOSED = { from: 14, nights: 4 };

/**
 * What a busy host overlooks (spec 11 §11.8), so that opportunities have something to find on the
 * first day: a minimum stay that leaves gaps nobody can book, old prices and closed nights.
 */
export async function seedOversights(
  tx: Tx,
  places: readonly PlacedProperty[],
  { orgId, userId, today, nowMs }: Decided,
): Promise<void> {
  const place = places.find((p) => p.key === FORGOTTEN);
  const [room] = place?.roomTypes ?? [];
  if (!place || !room) return;
  const day = (n: number) => today.plusDays(n).toString();
  const properties = new DrizzlePropertyRepository(tx, orgId);
  const last = day(AT_LEAST.days);
  const free = new Set(
    (await new DrizzleAriStore(tx).roomsLeft(place.id, day(CLOSED.from), last))
      .filter((n) => n.available > 0)
      .map((n) => n.date),
  );
  // the first free stretch that is long enough: a night that is sold is never closed
  const first = Array.from({ length: 90 }, (_, i) => CLOSED.from + i).find((n) =>
    Array.from({ length: CLOSED.nights }, (_, i) => day(n + i)).every((d) => free.has(d)),
  );
  const closed = new Set(
    first === undefined ? [] : Array.from({ length: CLOSED.nights }, (_, i) => day(first + i)),
  );
  const cells = await properties.rateCells(room.planId, day(0), last);
  const cell = ({ date, values }: RateCell): RateCell => {
    const n = today.daysUntil(LocalDate.parse(date));
    const old = n >= OLD_PRICE.from && n <= OLD_PRICE.to && values.rate !== undefined;
    return {
      ...{ ratePlanId: room.planId, date },
      values: {
        minStay: AT_LEAST.nights,
        ...(old ? { rate: Math.round((values.rate! * OLD_PRICE.percent) / 10_000) * 100 } : {}),
        ...(closed.has(date) ? { stopSell: true } : {}),
      },
    };
  };
  await properties.applyRateCells(
    place.id,
    cells.map((x) => cell(x)),
    "manual",
    userId,
  );
  await queueAriPush(tx, orgId, place.id, nowMs, "manual");
}
