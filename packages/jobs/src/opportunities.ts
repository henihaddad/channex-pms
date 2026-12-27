import {
  channelOpportunities,
  coveredByRules,
  crowdAround,
  extendOpportunities,
  LAST_YEAR_SPREAD,
  lateStayOf,
  LocalDate,
  NIGHT_KINDS,
  nightOpportunities,
  sameNightsLastYear,
  stillSells,
  weekendOpportunity,
  YEAR_DAYS,
  type Clock,
  type Opportunity,
  type PlanNight,
  type RoomNights,
  byText,
} from "@pms/core";
import {
  DrizzleOpportunityRepository,
  DrizzleYieldRepository,
  type FreeNightsPlan,
  type Tx,
} from "@pms/db";

/** Nights ahead: far enough for next summer's prices, seen from the turn of the year. */
const AHEAD_DAYS = 200;
/** How nights sold: the last half year, both seasons being too much of an average. */
const HISTORY_DAYS = 180;
const HISTORY_MONTHS = 6;
/** Guests who leave within this many days can still be asked to stay on. */
const LEAVING_DAYS = 14;
/** Money to collect: guests who are in, or arrive within this many days. */
const OWING_DAYS = 3;

export interface OpportunityScan {
  opportunities: Opportunity[];
  listings: Map<string, { title: string; currency: string; today: string }>;
  /** Only where a listing has several: a flat needs no name for its one room type. */
  roomTypes: Map<string, string>;
}

/**
 * What is worth doing next (spec 11 §11.8), found in the calendar as it is now. Every number
 * comes from the organization's own bookings and prices: there is no market data here to be
 * wrong about. `propertyIds` narrows the answer, not the evidence: how a city fills and how
 * nights sell is always read over every listing.
 */
export async function findOpportunities(
  tx: Tx,
  orgId: string,
  clock: Clock,
  propertyIds?: readonly string[],
): Promise<OpportunityScan> {
  const repo = new DrizzleOpportunityRepository(tx, orgId);
  const pricing = new DrizzleYieldRepository(tx, orgId);
  const all = (await pricing.properties(propertyIds)).filter((p) => p.state === "live");
  const listings = all.map((p) => ({ id: p.id, today: clock.today(p.timezone).toString() }));
  const todayOf = new Map(listings.map((l) => [l.id, l.today]));
  const scan: OpportunityScan = {
    opportunities: [],
    listings: new Map(
      all.map((p) => [p.id, { title: p.title, currency: p.currency, today: todayOf.get(p.id)! }]),
    ),
    roomTypes: new Map(),
  };
  if (all.length === 0) return scan;
  const today = listings.map((l) => l.today).sort(byText)[0]!;

  const plans = await repo.plans(listings, AHEAD_DAYS);
  const rooms = await repo.rooms(listings, AHEAD_DAYS);
  const noted = await repo.notedNights(listings);
  const chance = stillSells(await repo.sales(today, HISTORY_DAYS));
  const late = await repo.lateStays(today);
  const lastYear = await repo.soldLastYear(listings, AHEAD_DAYS, LAST_YEAR_SPREAD, YEAR_DAYS);
  const booked = await repo.booked(today, AHEAD_DAYS);
  const weeks = await repo.weekShares(today, HISTORY_DAYS);
  const leaving = await repo.leaving(listings, LEAVING_DAYS);
  const owing = await repo.owing(listings, OWING_DAYS);
  const channels = await repo.channels(
    LocalDate.parse(today).minusDays(HISTORY_DAYS).toString(),
    today,
  );
  const settings = await pricing.settings(listings.map((l) => l.id));
  const rules = await pricing.rules();

  const said = new Set<string>();
  for (const d of await repo.decided(today)) {
    if ((NIGHT_KINDS as readonly string[]).includes(d.kind))
      for (const night of d.nights) said.add(`${d.kind}|${d.roomTypeId ?? ""}|${night}`);
    else said.add(d.key);
  }

  const datesFrom = new Map<string, string[]>();
  const dates = (from: string) => {
    const known = datesFrom.get(from);
    if (known) return known;
    const first = LocalDate.parse(from);
    const list = Array.from({ length: AHEAD_DAYS }, (_, i) => first.plusDays(i).toString());
    datesFrom.set(from, list);
    return list;
  };
  const by = <T extends { propertyId: string }>(rows: readonly T[]) => {
    const out = new Map<string, T[]>();
    for (const r of rows) {
      const list = out.get(r.propertyId);
      if (list) list.push(r);
      else out.set(r.propertyId, [r]);
    }
    return (id: string) => out.get(id) ?? [];
  };
  const plansOf = by(plans);
  const roomsOf = by(rooms);
  const leavingFrom = by(leaving);
  const found = scan.opportunities;

  for (const p of all) {
    const day = todayOf.get(p.id)!;
    const ahead = dates(day);
    const weekday = LocalDate.parse(day).dayOfWeek - 1;
    // Friday and Saturday nights, as in the weekend rule (spec 06 §6.5)
    const isWeekend = (i: number) => [4, 5].includes((((weekday + i) % 7) + 7) % 7);
    const setting = settings.get(p.id);
    const cover = coveredByRules(setting && setting.mode !== "off" ? rules : [], p.id);
    const usual = lateStayOf(late.get(p.id), late.get(null));
    const own = roomsOf(p.id);
    const nights = (plan: FreeNightsPlan): Array<PlanNight | null> => {
      const out = new Array<PlanNight | null>(ahead.length).fill(null);
      for (const [i, values, settled] of plan.nights)
        out[i] = { values, settled, noted: noted.has(`${plan.id}|${ahead[i]!}`) };
      return out;
    };
    const calendar = own.map((room): RoomNights => {
      if (own.length > 1) scan.roomTypes.set(room.id, room.title);
      const left = new Array<number>(ahead.length).fill(0);
      for (const [i, available] of room.left) left[i] = available;
      return {
        propertyId: p.id,
        roomTypeId: room.id,
        currency: p.currency,
        roundTo: p.roundTo,
        dates: ahead,
        available: left,
        plans: plansOf(p.id)
          .filter((x) => x.roomTypeId === room.id)
          .map((x) => ({
            ratePlanId: x.id,
            floorMinor: x.floorMinor,
            ceilingMinor: x.ceilingMinor,
            nights: nights(x),
          })),
      };
    });
    for (const room of calendar) {
      const city = p.city ? booked.byCity.get(p.city) : undefined;
      const house = booked.byProperty.get(p.id);
      found.push(
        ...nightOpportunities(room, {
          chance,
          lateStay: usual,
          lastYear: sameNightsLastYear(lastYear.get(room.roomTypeId) ?? new Map(), isWeekend),
          crowd: (i) => crowdAround(city?.get(ahead[i]!), house?.get(ahead[i]!)),
          decided: (kind, i) => said.has(`${kind}|${room.roomTypeId}|${ahead[i]!}`),
          rules: cover,
        }),
        ...extendOpportunities(room, leavingFrom(p.id), (id) => said.has(`extend:${id}`)),
      );
    }
    const week = weeks.get(p.id);
    const weekend =
      week && !cover.handled.has("weekend") ? weekendOpportunity(calendar, week, isWeekend) : null;
    if (weekend) found.push(weekend);
    if (setting?.mode === "suggest" && setting.summary && setting.summary.nights > 0)
      found.push({
        kind: "rules",
        key: `rules:${p.id}`,
        propertyId: p.id,
        roomTypeId: null,
        currency: p.currency,
        nights: [],
        amountMinor: Math.max(setting.summary.upliftMinor, 0),
        chancePct: null,
        facts: { kind: "rules", changes: setting.summary.nights },
        changes: [],
      });
  }

  for (const o of owing)
    found.push({
      kind: "unpaid",
      key: `unpaid:${o.bookingId}`,
      propertyId: o.propertyId,
      roomTypeId: null,
      currency: o.currency,
      nights: [],
      amountMinor: o.dueMinor,
      chancePct: null,
      facts: { kind: "unpaid", bookingId: o.bookingId, arrival: o.arrival },
      changes: [],
    });

  const peers = propertyIds ? (await pricing.properties()).filter((p) => p.state === "live") : all;
  const connections = by(channels.connections);
  const revenue = by(channels.revenue);
  found.push(
    ...channelOpportunities(
      peers.map((p) => ({
        propertyId: p.id,
        currency: p.currency,
        connections: connections(p.id),
        revenue: revenue(p.id),
      })),
      HISTORY_MONTHS,
    ).filter((o) => todayOf.has(o.propertyId)),
  );
  scan.opportunities = found.filter((o) => !said.has(o.key));
  return scan;
}
