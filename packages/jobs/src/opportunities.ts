import {
  byText,
  channelOpportunities,
  extendOpportunities,
  heldByHand,
  isNightKind,
  lateStayOf,
  LocalDate,
  nightOpportunities,
  opensGapsUpTo,
  stillSells,
  type Clock,
  type Opportunity,
  type PlanNight,
  type PlanNights,
  type RoomNights,
} from "@pms/core";
import {
  DrizzleOpportunityRepository,
  DrizzleSmartPricingRepository,
  handEditedAt,
  inTurn,
  type PlanNightRow,
  type RoomNightRow,
  type Tx,
} from "@pms/db";

/** Nights ahead: far enough for the summer, seen from the winter. */
const AHEAD_DAYS = 180;
/** How nights sold and what channels brought: the last half year. */
const HISTORY_DAYS = 180;
const HISTORY_MONTHS = 6;
/** Guests who book late are few: a whole year of them. */
const LATE_DAYS = 365;
/** Guests who leave within this many days can still be asked to stay on. */
const LEAVING_DAYS = 7;

/** Nights that came to us closed: whoever closed them did it elsewhere, for reasons of their own. */
const CAME_CLOSED: ReadonlySet<string> = new Set([
  "seed",
  "taken_over",
  "taken_over_shut",
  "airbnb_import",
]);

export interface FoundOpportunities {
  opportunities: Opportunity[];
  listings: Map<string, { title: string; currency: string; today: string }>;
  /** Only where a listing has several: a flat needs no name for its one room type. */
  roomTypes: Map<string, string>;
}

/** The nights of a room type by position, sold ones with nobody's room left. */
function roomNights(
  rows: readonly RoomNightRow[],
): Pick<RoomNights, "free" | "left" | "opensLater"> & { count: number } {
  const count = (rows.at(-1)?.[0] ?? -1) + 1;
  const free = new Array<number>(count).fill(0);
  const left = new Array<number>(count).fill(0);
  let opensLater = count;
  for (const [i, rooms, open, later] of rows) {
    free[i] = rooms;
    left[i] = later ? rooms : open;
    if (later) opensLater = Math.min(opensLater, i);
  }
  return { count, free, left, opensLater };
}

/**
 * What is worth doing next (spec 11 §11.8), found in the calendar as it is now. Every number comes
 * from the organization's own bookings and prices: there is no market data here to be wrong about.
 * `only` narrows the answer, not the evidence: how nights sell is always read over every listing.
 */
export async function findOpportunities(
  tx: Tx,
  orgId: string,
  clock: Clock,
  only?: readonly string[],
): Promise<FoundOpportunities> {
  const repo = new DrizzleOpportunityRepository(tx, orgId);
  const all = (await repo.listings()).map((l) => ({
    ...l,
    today: clock.today(l.timezone).toString(),
  }));
  const asked = all.filter((l) => !only || only.includes(l.id));
  const scan: FoundOpportunities = {
    opportunities: [],
    listings: new Map(
      asked.map(({ id, title, currency, today }) => [id, { title, currency, today }]),
    ),
    roomTypes: new Map(),
  };
  if (asked.length === 0) return scan;
  const days = asked.map(({ id, today }) => ({ id, today }));
  const today = all.map((l) => l.today).sort(byText)[0]!;
  const back = (n: number) => LocalDate.parse(today).minusDays(n).toString();

  const [plans, planNights, rooms, noted, sales, late, leaving, channels, decided] = await inTurn([
    () => new DrizzleSmartPricingRepository(tx, orgId).plans(),
    () => repo.planNights(days, AHEAD_DAYS),
    () => repo.roomNights(days, AHEAD_DAYS),
    () => repo.notedNights(days),
    () => repo.sales(back(HISTORY_DAYS), today),
    () => repo.lateStays(back(LATE_DAYS)),
    () => repo.leaving(days, LEAVING_DAYS),
    () => repo.channels(back(HISTORY_DAYS), today),
    () => repo.decided(today),
  ]);

  const said = new Set(
    decided.flatMap((d) =>
      isNightKind(d.kind)
        ? d.nights.map((night) => `${d.kind}|${d.roomTypeId ?? ""}|${night}`)
        : [d.key],
    ),
  );
  const chance = stillSells(sales);
  const nowMs = clock.now().epochMilliseconds;
  const found: Opportunity[] = [];
  const asking = new Set<string>();

  for (const l of asked) {
    const usual = lateStayOf(late.get(l.id), late.get(null));
    const first = LocalDate.parse(l.today);
    const own = plans.filter((p) => p.propertyId === l.id);
    const types = new Map(own.map((p) => [p.roomTypeId, p.roomTypeTitle]));
    for (const [roomTypeId, title] of types) {
      if (types.size > 1) scan.roomTypes.set(roomTypeId, title);
      const { count, ...nights } = roomNights(rooms.get(roomTypeId) ?? []);
      const dates = Array.from({ length: count }, (_, i) => first.plusDays(i).toString());
      const ofType = own.filter((p) => p.roomTypeId === roomTypeId);
      const planned = ofType.map((p): PlanNights => {
        const night = ([i, version, values, source, editedAt]: PlanNightRow): PlanNight => ({
          values,
          version,
          byHand: heldByHand(
            handEditedAt({ source, editedAt }, p.enabledAt),
            p.settings.holdHours,
            nowMs,
          ),
          explained: CAME_CLOSED.has(source) || noted.has(`${p.ratePlanId}|${dates[i]!}`),
        });
        const ahead = new Array<PlanNight | null>(count).fill(null);
        for (const row of planNights.get(p.ratePlanId) ?? []) ahead[row[0]] = night(row);
        return {
          ratePlanId: p.ratePlanId,
          gapsUpTo: opensGapsUpTo(p.settings, p.units),
          nights: ahead,
        };
      });
      const room: RoomNights = {
        propertyId: l.id,
        roomTypeId,
        currency: l.currency,
        dates,
        ...nights,
        prepares: l.prepares,
        plans: planned,
      };
      found.push(
        ...nightOpportunities(room, {
          chance,
          lateStay: usual,
          decided: (kind, i) => said.has(`${kind}|${roomTypeId}|${dates[i]!}`),
        }),
      );
      // a booking of two rooms is one guest, who is asked once
      for (const o of extendOpportunities(room, leaving, (id) => said.has(`extend:${id}`)))
        if (!asking.has(o.key)) {
          asking.add(o.key);
          found.push(o);
        }
    }
  }

  const listed = all.map((l) => ({
    propertyId: l.id,
    currency: l.currency,
    ...(channels.get(l.id) ?? { connections: [], revenue: [] }),
  }));
  scan.opportunities = [
    ...found,
    ...channelOpportunities(listed, HISTORY_MONTHS).filter(
      (o) => scan.listings.has(o.propertyId) && !said.has(o.key),
    ),
  ];
  return scan;
}
