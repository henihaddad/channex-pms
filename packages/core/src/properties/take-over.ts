import type { AriSnapshot, TableLimits } from "../connectivity/port.js";
import type { RateCell, RestrictionValues } from "../inventory/ari.js";
import {
  BOOKING_RULE_LIMITS,
  NO_BOOKING_RULES,
  openNights,
  type BookingRules,
} from "../inventory/booking-rules.js";
import { LocalDate } from "../shared/local-date.js";
import { byText } from "../shared/order.js";

/**
 * The calendar of a listing that lived elsewhere before (spec 05 §5.3a). What guests could book
 * there they can book here, for the same price, and nothing else: a night whose price nobody ever
 * set, or that somebody had closed, never goes on sale because the listing moved.
 */

const DAYS_A_MONTH = 365.25 / 12;
/** 180 days are six months and 365 are twelve, though the calendar says two or three days more. */
const NEARLY = 5;
/**
 * A calendar that was open this far ahead, with nothing written behind it, is one that rolls on: a
 * program opens the next night every day.
 */
const ROLLS_ON_FROM = 330;
/** The same weekday a year earlier. */
const YEAR = 364;

/** What kept nights closed there by itself, as the booking rules that do the same here. */
export function rulesOfTable({ aheadDays, ...l }: TableLimits): BookingRules {
  return {
    ...NO_BOOKING_RULES,
    noticeDays: Math.min(l.noticeDays, BOOKING_RULE_LIMITS.noticeDays),
    noticeUntil: l.noticeUntil,
    windowMonths: aheadDays === null ? null : monthsOf(aheadDays),
    gapNights: Math.min(l.gapNights, BOOKING_RULE_LIMITS.gapNights),
  };
}

/**
 * The limits with the notice as the calendar shows it: where the provider closes the nights inside
 * it one by one, a night that is still on sale is not one of them, whatever the settings say.
 */
export function limitsAsSeen(
  limits: TableLimits,
  there: Pick<AriSnapshot, "availability">,
  now: TakeOverInput["now"],
): TableLimits {
  const { first } = openNights(rulesOfTable(limits), now);
  const onSale = there.availability
    .filter((a) => a.availability > 0 && a.date >= now.today && a.date < first)
    .map((a) => a.date)
    .sort(byText)[0];
  if (onSale === undefined) return limits;
  const days = LocalDate.parse(now.today).daysUntil(LocalDate.parse(onSale));
  const over = limits.noticeUntil !== null && now.hour >= limits.noticeUntil ? 1 : 0;
  // on sale tonight, after the hour at which tonight should have closed: there is no such hour
  return days < over
    ? { ...limits, noticeDays: 0, noticeUntil: null }
    : { ...limits, noticeDays: days - over };
}

const monthsOf = (days: number): number =>
  Math.min(
    Math.max(Math.floor((days + NEARLY) / DAYS_A_MONTH), 1),
    BOOKING_RULE_LIMITS.windowMonths,
  );

/** A night as the provider answers it: the minimum stay both ways, and 0 for no maximum. */
export function nightOf(r: AriSnapshot["restrictions"][number]): RestrictionValues {
  const arrival = Math.max(r.minStayArrival ?? r.minStay ?? 1, 1);
  const through = Math.max(r.minStayThrough ?? r.minStay ?? 1, 1);
  return {
    ...(r.rate ? { rate: r.rate } : {}),
    minStay: arrival,
    ...(through === arrival ? {} : { minStayThrough: through }),
    ...(r.maxStay ? { maxStay: r.maxStay } : {}),
    closedToArrival: r.closedToArrival ?? false,
    closedToDeparture: r.closedToDeparture ?? false,
    stopSell: r.stopSell ?? false,
  };
}

export interface RoomsThere {
  id: string;
  rooms: number;
  plans: readonly string[];
  /** Rooms nobody is in, by night, once the reservations that came along are counted. */
  free: ReadonlyMap<string, number>;
}

export interface TakeOverInput {
  /** The day and the hour at the place. */
  now: { today: string; hour: number };
  /** Nights the calendar has here. */
  days: number;
  limits: TableLimits;
  there: AriSnapshot;
  types: readonly RoomsThere[];
}

/** Rooms that stay closed while others of their type are on sale; half-open, one entry a room. */
export interface ClosedBefore {
  roomTypeId: string;
  dateFrom: string;
  dateTo: string;
}

/** A night of a plan as it comes to us. */
export interface NightTaken extends RateCell {
  /** It is what the provider already has. */
  same: boolean;
  /**
   * Closed because no room was left there and we know of nobody in it: somebody closed it, or its
   * guest has not reached us yet.
   */
  shut: boolean;
}

export interface TakenOver {
  /** Every night of every plan. */
  nights: NightTaken[];
  closed: ClosedBefore[];
  /** How late and how far ahead guests could book there. */
  rules: BookingRules;
  /** The last night on sale where the calendar stopped for good; null when nothing was on sale. */
  endsAfter?: string | null;
}

/** What one room type had on sale, asked night by night. */
class TypeThere {
  private readonly cells: ReadonlyMap<string, ReadonlyMap<string, RestrictionValues>>;
  private readonly rooms: ReadonlyMap<string, number>;
  private readonly firstOpen: string;
  /** The last night of the table over there, as far as our own calendar goes. */
  readonly tableEnd: string;
  private readonly aheadEnd: string;
  /** The last night that could be booked; null when none could. */
  readonly last: string | null;

  constructor(
    readonly type: RoomsThere,
    private readonly input: TakeOverInput,
    readonly dates: readonly string[],
  ) {
    this.cells = new Map(
      type.plans.map((id) => [
        id,
        new Map(
          input.there.restrictions
            .filter((r) => r.ratePlanId === id)
            .map((r) => [r.date, nightOf(r)]),
        ),
      ]),
    );
    this.rooms = new Map(
      input.there.availability
        .filter((a) => a.roomTypeId === type.id)
        .map((a) => [a.date, a.availability]),
    );
    const { days, aheadDays } = input.limits;
    this.firstOpen = openNights(rulesOfTable(input.limits), input.now).first;
    this.tableEnd = dates[Math.min(days, dates.length) - 1] ?? input.now.today;
    // the night the clock draws its line on counts for neither side
    this.aheadEnd = (aheadDays === null ? undefined : dates[aheadDays - 1]) ?? dates.at(-1)!;
    this.last = dates.filter((d) => d <= this.tableEnd && this.bookable(d)).at(-1) ?? null;
  }

  cell(plan: string, date: string): RestrictionValues | undefined {
    return this.cells.get(plan)?.get(date);
  }
  hasPrice(date: string): boolean {
    return this.type.plans.some((p) => {
      const v = this.cell(p, date);
      return v?.rate !== undefined && !v.stopSell;
    });
  }
  /**
   * Whether more nights open by themselves as time goes by. A calendar that stops earlier, or that
   * has prices for nights nobody could book, was closed by a person.
   */
  get goesOn(): boolean {
    const { last, tableEnd } = this;
    if (last === null || last === tableEnd) return last !== null;
    return (
      LocalDate.parse(this.input.now.today).daysUntil(LocalDate.parse(last)) >= ROLLS_ON_FROM &&
      !this.dates.some(
        (d) => d > last && d <= tableEnd && this.type.plans.some((p) => this.cell(p, d)?.rate),
      )
    );
  }
  /** Whether the number of rooms over there says what somebody wanted, not what the clock closed. */
  private counts(date: string): boolean {
    return date >= this.firstOpen && date <= this.aheadEnd;
  }
  private bookable(date: string): boolean {
    if (date < this.firstOpen || !this.hasPrice(date)) return false;
    const booked = (this.type.free.get(date) ?? 0) < this.type.rooms;
    return date > this.aheadEnd || booked || (this.rooms.get(date) ?? 0) > 0;
  }
  /** Rooms nobody is in and that were not for sale all the same. */
  private held(date: string): number {
    if (!this.counts(date) || !this.hasPrice(date)) return 0;
    return Math.max(0, (this.type.free.get(date) ?? 0) - (this.rooms.get(date) ?? 0));
  }
  /** Nobody could book the night although a room was free: somebody closed it. */
  shut(date: string): boolean {
    return this.held(date) > 0 && (this.rooms.get(date) ?? 0) === 0;
  }
  /** Rooms somebody kept back while others were on sale. */
  keptBack(date: string): number {
    return this.shut(date) ? 0 : this.held(date);
  }

  /**
   * The nights of a plan from today to the end: as they are over there; closed where they had no
   * price or no room; and after `openTo` closed whatever they say. Nights with no price of their
   * own get the one a year earlier, or the nearest there is: a price for the day somebody opens them.
   */
  nightsOf(plan: string, openTo: string): NightTaken[] {
    const out = new Map<string, RestrictionValues>();
    let near = this.dates.map((d) => this.cell(plan, d)?.rate).find((r) => r !== undefined);
    return this.dates.map((date, i) => {
      const there = date <= this.tableEnd ? this.cell(plan, date) : undefined;
      const yearAgo = i >= YEAR ? out.get(this.dates[i - YEAR]!) : undefined;
      const { rate: own, ...rest } = there ?? {};
      const ahead = this.last !== null && date > this.last && date <= openTo;
      // a night nobody had got round to yet is like the one a year before it
      const base = own === undefined && ahead ? yearAgo : undefined;
      const rate = own ?? base?.rate ?? yearAgo?.rate ?? near;
      if (own !== undefined) near = own;
      const values: RestrictionValues = {
        ...{ minStay: 1, closedToArrival: false, closedToDeparture: false, stopSell: false },
        ...(base ?? rest),
        ...(rate === undefined ? {} : { rate }),
      };
      if (rate === undefined || (own === undefined && !ahead)) values.stopSell = true;
      // the night a year later is like this one, but a guest or a closed week does not come again
      out.set(date, { ...values });
      const shut = this.shut(date);
      if (date > openTo || shut) values.stopSell = true;
      const same = own !== undefined && values.stopSell === there?.stopSell;
      return { ratePlanId: plan, date, values, same, shut };
    });
  }
}

export function takeOver(input: TakeOverInput): TakenOver {
  const today = LocalDate.parse(input.now.today);
  const dates = Array.from({ length: input.days }, (_, i) => today.plusDays(i).toString());
  const end = dates.at(-1)!;
  const rules = rulesOfTable(input.limits);
  const out: TakenOver = { nights: [], closed: [], rules };
  /** How far ahead a guest could book, in months; the shortest counts for the whole place. */
  const ahead = rules.windowMonths === null ? [] : [rules.windowMonths];
  const stopped: Array<string | null> = [];
  for (const type of input.types.filter((t) => t.plans.length > 0)) {
    const t = new TypeThere(type, input, dates);
    const { last, goesOn } = t;
    if (!goesOn) stopped.push(last);
    else if (last !== null && last < end)
      ahead.push(monthsOf(today.daysUntil(LocalDate.parse(last))));
    for (const plan of type.plans)
      out.nights.push(...t.nightsOf(plan, goesOn ? end : (last ?? "")));
    const closed = layers(
      dates.filter((d) => last !== null && d <= last),
      (d) => t.keptBack(d),
    );
    out.closed.push(...closed.map((r) => ({ roomTypeId: type.id, ...r })));
  }
  if (ahead.length > 0) out.rules = { ...rules, windowMonths: Math.min(...ahead) };
  if (stopped.length > 0)
    out.endsAfter =
      stopped
        .filter((d) => d !== null)
        .sort(byText)
        .at(-1) ?? null;
  return out;
}

/**
 * So many rooms on so many nights as spans, one for each room: three rooms closed for a week and a
 * fourth for its last two nights are four spans. `nights` follow each other.
 */
export function layers(
  nights: readonly string[],
  rooms: (night: string) => number,
): Array<{ dateFrom: string; dateTo: string }> {
  const out: Array<{ dateFrom: string; dateTo: string }> = [];
  const open: string[] = [];
  const closeDownTo = (n: number, dateTo: string) => {
    while (open.length > n) out.push({ dateFrom: open.pop()!, dateTo });
  };
  for (const night of nights) {
    const n = rooms(night);
    closeDownTo(n, night);
    while (open.length < n) open.push(night);
  }
  const last = nights.at(-1);
  if (last !== undefined) closeDownTo(0, LocalDate.parse(last).plusDays(1).toString());
  return out;
}
