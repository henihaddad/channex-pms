import { LocalDate } from "../shared/local-date.js";
import { Money } from "../shared/money.js";
import { clockOf, minutesOf } from "./settings.js";
import { outOfTotal, withTaxes } from "./taxes.js";
import type {
  ExtraState,
  FreeNight,
  HourPrice,
  NightOption,
  OfferChoice,
  OfferMoment,
  OfferStay,
  StayOffer,
  StayOfferKind,
  StayOfferSettings,
  TimeOfferKind,
  TimeOption,
  WhyClosed,
} from "./types.js";

const HOUR = 60;
/** Nobody can use an earlier check-in that begins in ten minutes. */
export const LEAD_MINUTES = 60;

const at = (time: string, fallback: number): number => minutesOf(time) ?? fallback;
const closed = (kind: StayOfferKind, why: WhyClosed): StayOffer => ({ kind, state: "closed", why });
const minusDays = (date: string, n: number): string =>
  LocalDate.parse(date).minusDays(n).toString();
const plusDays = (date: string, n: number): string => LocalDate.parse(date).plusDays(n).toString();

/** To a whole unit of the currency: €14, not €14.23. Something that costs is never rounded to nothing. */
function wholeUnits(minor: number, num: number, den: number, currency: string): number {
  if (minor <= 0 || num <= 0) return 0;
  const unit = 10 ** Money.exponent(currency);
  const units = Money.of(minor, currency).multiply(num, den * unit).minor;
  return Math.max(1, units) * unit;
}

/**
 * What some hours cost before taxes, never more than a whole night. A price in another currency, or a share
 * of a night whose price is not known, is no price: it is never read as "free".
 */
export function hoursPrice(
  hours: number,
  price: HourPrice,
  stay: Pick<OfferStay, "currency" | "nightMinor">,
): number | "currency" | "no_price" {
  if (price.kind === "amount") {
    if (price.minor === 0) return 0;
    if (price.currency !== stay.currency) return "currency";
    const sum = price.minor * hours;
    return stay.nightMinor > 0 ? Math.min(sum, stay.nightMinor) : sum;
  }
  if (price.bps === 0) return 0;
  if (stay.nightMinor <= 0) return "no_price";
  const sum = wholeUnits(stay.nightMinor, price.bps * hours, 10_000, stay.currency);
  return Math.min(sum, stay.nightMinor);
}

function timeOptions(
  times: readonly number[],
  standard: number,
  price: HourPrice,
  stay: OfferStay,
  closes: (time: number) => boolean,
): TimeOption[] | "currency" | "no_price" {
  const out: TimeOption[] = [];
  for (const t of times) {
    const minor = hoursPrice(Math.abs(standard - t) / HOUR, price, stay);
    if (typeof minor === "string") return minor;
    const paid = withTaxes(minor, stay.taxes);
    // a share of a night is a sum of our own making: with the taxes in it, it is a round one too
    const round =
      price.kind === "share"
        ? outOfTotal(
            Math.min(
              wholeUnits(paid.minor, 1, 1, stay.currency),
              withTaxes(stay.nightMinor, stay.taxes).minor,
            ),
            stay.taxes,
          )
        : paid;
    out.push({ time: clockOf(t), ...round, closesNight: closes(t) });
  }
  return out;
}

function earlyCheckIn(stay: OfferStay, s: StayOfferSettings, m: OfferMoment): StayOffer {
  const kind: TimeOfferKind = "early_check_in";
  const rule = s.early;
  if (rule.mode === "off") return closed(kind, { kind: "off" });
  if (stay.status === "cancelled") return closed(kind, { kind: "cancelled" });
  if (stay.checkedIn || m.today > stay.arrivalDate) return closed(kind, { kind: "over" });
  const opens = minusDays(stay.arrivalDate, rule.opensDays);
  if (m.today < opens) return closed(kind, { kind: "too_early", opens });
  if (stay.before.blocked) return closed(kind, { kind: "blocked" });

  const standard = at(stay.checkInTime, 15 * HOUR);
  const limit = at(rule.limit, standard);
  const leave = stay.before.guests === null ? null : at(stay.before.guests, standard);
  const ready = leave === null ? null : leave + s.cleanMinutes;
  const earliest = Math.max(limit, ready ?? 0);
  const notBefore = m.today === stay.arrivalDate ? at(m.now, 0) + LEAD_MINUTES : 0;
  const times: number[] = [];
  for (let t = standard - HOUR; t >= earliest; t -= HOUR) if (t >= notBefore) times.push(t);
  if (times.length === 0) {
    if (standard - HOUR < limit) return closed(kind, { kind: "no_hours" });
    if (leave !== null && ready !== null && standard - HOUR < ready)
      return closed(kind, { kind: "guests_leave", at: clockOf(leave), ready: clockOf(ready) });
    return closed(kind, { kind: "over" });
  }
  // a guest who books the night before leaves at the house check-out, and the clean follows
  const free = at(stay.checkOutTime, 0) + s.cleanMinutes;
  const options = timeOptions(times, standard, rule.price, stay, (t) => {
    return stay.before.forSale && t < free;
  });
  if (typeof options === "string") return closed(kind, { kind: options });
  return {
    kind,
    state: "open",
    ask: rule.mode === "ask",
    day: stay.arrivalDate,
    standard: clockOf(standard),
    options,
  };
}

function lateCheckOut(stay: OfferStay, s: StayOfferSettings, m: OfferMoment): StayOffer {
  const kind: TimeOfferKind = "late_check_out";
  const rule = s.late;
  if (rule.mode === "off") return closed(kind, { kind: "off" });
  if (stay.status === "cancelled") return closed(kind, { kind: "cancelled" });
  const standard = at(stay.checkOutTime, 11 * HOUR);
  if (
    stay.left ||
    m.today > stay.departureDate ||
    (m.today === stay.departureDate && at(m.now, 0) >= standard)
  )
    return closed(kind, { kind: "over" });
  const opens = minusDays(stay.departureDate, rule.opensDays);
  if (m.today < opens) return closed(kind, { kind: "too_early", opens });
  if (stay.after.blocked) return closed(kind, { kind: "blocked" });

  const limit = at(rule.limit, standard);
  const arrive = stay.after.guests === null ? null : at(stay.after.guests, standard);
  const mustStart = arrive === null ? null : arrive - s.cleanMinutes;
  const latest = Math.min(limit, mustStart ?? 24 * HOUR);
  const times: number[] = [];
  for (let t = standard + HOUR; t <= latest; t += HOUR) times.push(t);
  if (times.length === 0) {
    if (standard + HOUR > limit || arrive === null || mustStart === null)
      return closed(kind, { kind: "no_hours" });
    return closed(kind, {
      kind: "guests_arrive",
      at: clockOf(arrive),
      latest: clockOf(mustStart),
    });
  }
  // a guest who books the night after may come at the house check-in, and the clean is before that
  const arrival = at(stay.checkInTime, 24 * HOUR);
  const options = timeOptions(times, standard, rule.price, stay, (t) => {
    return stay.after.forSale && t + s.cleanMinutes > arrival;
  });
  if (typeof options === "string") return closed(kind, { kind: options });
  return {
    kind,
    state: "open",
    ask: rule.mode === "ask",
    day: stay.departureDate,
    standard: clockOf(standard),
    options,
  };
}

function nightOptions(
  side: "before" | "after",
  nights: readonly FreeNight[],
  stay: OfferStay,
  rule: StayOfferSettings["night"],
): NightOption[] {
  const out: NightOption[] = [];
  const nightly: Record<string, number> = {};
  const had = LocalDate.parse(stay.arrivalDate).daysUntil(LocalDate.parse(stay.departureDate));
  let net = 0;
  let full = 0;
  let next = side === "before" ? minusDays(stay.arrivalDate, 1) : stay.departureDate;
  for (const n of nights.slice(0, rule.maxNights)) {
    if (n.date !== next) break;
    next = side === "before" ? minusDays(n.date, 1) : plusDays(n.date, 1);
    // a night nobody priced is not given away
    if (n.minor <= 0) break;
    const price =
      rule.discountBps === 0
        ? n.minor
        : Math.min(n.minor, wholeUnits(n.minor, 10_000 - rule.discountBps, 10_000, stay.currency));
    nightly[n.date] = price;
    net += price;
    full += n.minor;
    if (!n.edge) continue;
    const length = { nights: had, added: Object.keys(nightly).length };
    out.push({
      side,
      nights: length.added,
      arrivalDate: side === "before" ? n.date : stay.arrivalDate,
      departureDate: side === "after" ? next : stay.departureDate,
      ...withTaxes(net, stay.taxes, length),
      fullMinor: withTaxes(full, stay.taxes, length).minor,
      nightly: { ...nightly },
    });
  }
  return out;
}

function extraNight(stay: OfferStay, s: StayOfferSettings, m: OfferMoment): StayOffer {
  const kind = "extra_night";
  const rule = s.night;
  if (rule.mode === "off") return closed(kind, { kind: "off" });
  if (stay.status === "cancelled") return closed(kind, { kind: "cancelled" });
  const canStart = !stay.checkedIn && m.today < stay.arrivalDate;
  const canEnd =
    !stay.left &&
    (m.today < stay.departureDate || (m.today === stay.departureDate && m.now < stay.checkOutTime));
  if (!canStart && !canEnd) return closed(kind, { kind: "over" });
  const opensBefore = minusDays(stay.arrivalDate, rule.opensDays);
  const opensAfter = minusDays(stay.departureDate, rule.opensDays);
  const beforeOpen = canStart && m.today >= opensBefore;
  const afterOpen = canEnd && m.today >= opensAfter;
  if (!beforeOpen && !afterOpen)
    return closed(kind, { kind: "too_early", opens: canStart ? opensBefore : opensAfter });
  const options = [
    ...(beforeOpen
      ? nightOptions(
          "before",
          stay.before.nights.filter((n) => n.date >= m.today),
          stay,
          rule,
        )
      : []),
    ...(afterOpen ? nightOptions("after", stay.after.nights, stay, rule) : []),
  ];
  if (options.length === 0) return closed(kind, { kind: "nights_taken" });
  // free, but priced in another currency than the one this guest pays in
  if (stay.sellsIn !== stay.currency) return closed(kind, { kind: "currency" });
  return {
    kind,
    state: "open",
    // the channel that took the booking changes its dates; here it can only be asked for
    ask: rule.mode === "ask" || stay.channel !== null,
    channel: stay.channel,
    options,
  };
}

export interface AgreedTimes {
  checkIn: string | null;
  checkOut: string | null;
}

/**
 * Everything a guest could add to this stay right now, each with its times and prices or the
 * reason it is closed. A time that is `agreed` is not offered again; leave it out for the team,
 * who may agree on another one.
 */
export function offersFor(
  stay: OfferStay,
  settings: StayOfferSettings,
  moment: OfferMoment,
  agreed: AgreedTimes = { checkIn: null, checkOut: null },
): StayOffer[] {
  const taken = (offer: StayOffer, at: string | null): StayOffer =>
    at === null || stay.status === "cancelled" ? offer : closed(offer.kind, { kind: "agreed", at });
  return [
    taken(earlyCheckIn(stay, settings, moment), agreed.checkIn),
    taken(lateCheckOut(stay, settings, moment), agreed.checkOut),
    extraNight(stay, settings, moment),
  ];
}

export type Chosen =
  | { kind: TimeOfferKind; ask: boolean; day: string; standard: string; option: TimeOption }
  | { kind: "extra_night"; ask: boolean; channel: string | null; option: NightOption };

/** The option a guest picked, if it is still there. */
export function chosenOption(offers: readonly StayOffer[], choice: OfferChoice): Chosen | null {
  for (const o of offers) {
    if (o.state !== "open" || o.kind !== choice.kind) continue;
    if (o.kind === "extra_night") {
      if (choice.kind !== "extra_night") continue;
      const option = o.options.find((x) => x.side === choice.side && x.nights === choice.nights);
      return option ? { kind: o.kind, ask: o.ask, channel: o.channel, option } : null;
    }
    if (choice.kind === "extra_night") continue;
    const option = o.options.find((x) => x.time === choice.time);
    return option ? { kind: o.kind, ask: o.ask, day: o.day, standard: o.standard, option } : null;
  }
  return null;
}

const NEXT: Readonly<Record<ExtraState, readonly ExtraState[]>> = {
  requested: ["confirmed", "declined", "withdrawn", "lapsed"],
  confirmed: ["cancelled", "lapsed"],
  declined: [],
  withdrawn: [],
  cancelled: [],
  lapsed: [],
};
export const canMoveExtra = (from: ExtraState, to: ExtraState): boolean => NEXT[from].includes(to);

/** The times agreed for a stay. One agreed for another day (the dates moved since) does not count. */
export function agreedTimes(
  extras: ReadonlyArray<{ kind: string; state: string; day: string | null; time: string | null }>,
  stay: { arrivalDate: string; departureDate: string },
): AgreedTimes {
  const find = (kind: TimeOfferKind, day: string) =>
    extras.find((e) => e.kind === kind && e.state === "confirmed" && e.day === day)?.time ?? null;
  return {
    checkIn: find("early_check_in", stay.arrivalDate),
    checkOut: find("late_check_out", stay.departureDate),
  };
}

/** How many stays could have had it, and what one hour or one night would have cost them all. */
export interface OfferLookBackPart {
  stays: number;
  minor: number;
}

/** What could have been sold on stays that are over, at these settings. */
export interface OfferLookBack {
  stays: number;
  /** The currency of every sum here; null when the stays were paid in several. */
  currency: string | null;
  early: OfferLookBackPart;
  late: OfferLookBackPart;
  /** Stays with a free night next to them that nobody booked. */
  night: OfferLookBackPart;
}

/** Stays that look the same from here: same hours, same neighbours. */
export interface OfferStayGroup {
  stay: OfferStay;
  count: number;
  /** What a night cost in each of them, added up. */
  nightMinor: number;
  /** The same for one free night next to them. */
  edgeMinor: number;
}

const LOOK_BACK_ARRIVAL = "2000-01-03";
const LOOK_BACK_NIGHT = 10_000;

/**
 * Three months of stays in a few lines, so that a page can answer "and with this limit?" while
 * the host moves it. Dates and names are left out: only what decides an offer stays, and the
 * prices added up.
 */
export function groupStays(stays: readonly OfferStay[]): OfferStayGroup[] {
  const side = (x: OfferStay["before"], date: string) => ({
    guests: x.guests,
    blocked: x.blocked,
    forSale: false,
    nights: x.nights.length > 0 ? [{ date, minor: LOOK_BACK_NIGHT, edge: true }] : [],
  });
  const groups = new Map<string, OfferStayGroup>();
  for (const s of stays) {
    if (s.status === "cancelled") continue;
    const stay: OfferStay = {
      status: "new",
      arrivalDate: LOOK_BACK_ARRIVAL,
      departureDate: plusDays(LOOK_BACK_ARRIVAL, 1),
      checkInTime: s.checkInTime,
      checkOutTime: s.checkOutTime,
      currency: s.currency,
      sellsIn: s.sellsIn,
      nightMinor: s.nightMinor > 0 ? LOOK_BACK_NIGHT : 0,
      checkedIn: false,
      left: false,
      channel: null,
      taxes: null,
      before: side(s.before, minusDays(LOOK_BACK_ARRIVAL, 1)),
      after: side(s.after, plusDays(LOOK_BACK_ARRIVAL, 1)),
    };
    const key = JSON.stringify(stay);
    const group = groups.get(key) ?? { stay, count: 0, nightMinor: 0, edgeMinor: 0 };
    group.count += 1;
    group.nightMinor += Math.max(0, s.nightMinor);
    group.edgeMinor += (s.after.nights[0] ?? s.before.nights[0])?.minor ?? 0;
    groups.set(key, group);
  }
  return [...groups.values()];
}

const NOBODY: OfferLookBackPart = { stays: 0, minor: 0 };

/**
 * The last stays again, with the offers as they would have been on the day itself: who left
 * that morning, who came that afternoon. Nothing is guessed about how many guests would have
 * said yes: the sums are what one hour, or one night, would have cost every one of them.
 */
export function offersLookBack(
  groups: readonly OfferStayGroup[],
  settings: StayOfferSettings,
): OfferLookBack {
  const on: StayOfferSettings = {
    ...settings,
    early: { ...settings.early, mode: "ask" },
    late: { ...settings.late, mode: "ask" },
  };
  const money = new Set(groups.map((g) => g.stay.currency));
  const out: OfferLookBack = {
    stays: 0,
    currency: money.size === 1 ? groups[0]!.stay.currency : null,
    early: { ...NOBODY },
    late: { ...NOBODY },
    night: { ...NOBODY },
  };
  const share = (g: OfferStayGroup, minor: number, bps: number) =>
    Money.of(minor, g.stay.currency).multiply(bps, 10_000).minor;
  const hour = (g: OfferStayGroup, price: HourPrice) =>
    price.kind === "amount" ? price.minor * g.count : share(g, g.nightMinor, price.bps);
  for (const g of groups) {
    const { stay: s, count } = g;
    out.stays += count;
    if (earlyCheckIn(s, on, { today: s.arrivalDate, now: "00:00" }).state === "open") {
      out.early.stays += count;
      out.early.minor += hour(g, on.early.price);
    }
    if (lateCheckOut(s, on, { today: s.departureDate, now: "00:00" }).state === "open") {
      out.late.stays += count;
      out.late.minor += hour(g, on.late.price);
    }
    if (s.before.nights.length > 0 || s.after.nights.length > 0) {
      out.night.stays += count;
      out.night.minor += share(g, g.edgeMinor, 10_000 - on.night.discountBps);
    }
  }
  return out;
}

/**
 * What the offers of a stay will be once guests see them, whatever is switched on today: the
 * settings page shows it on the next real stays while the host changes a number.
 */
export function offersPreview(
  stay: OfferStay,
  settings: StayOfferSettings,
  moment: OfferMoment,
): StayOffer[] {
  const seen = <R extends { mode: string }>(rule: R): R => ({
    ...rule,
    mode: rule.mode === "off" ? "ask" : rule.mode,
    opensDays: 10_000,
  });
  return offersFor(
    stay,
    {
      ...settings,
      early: seen(settings.early),
      late: seen(settings.late),
      night: seen(settings.night),
    },
    moment,
  );
}
