import {
  directBookingChange,
  directBookingRevision,
  Id,
  LocalDate,
  type BookingRevisionPayload,
} from "@pms/core";
import type { Word } from "@pms/db";
import { mulberry32 } from "@pms/connectivity";
import {
  CHANGED_THEIR_MIND,
  KEPT,
  STORY,
  type MoneyStory,
  type ShowcaseListing,
  type Told,
} from "./data";
import {
  everybody,
  pick,
  reachOf,
  toldBy,
  UNWELCOME,
  type Rng,
  type ShowcaseGuest,
  type SoldBy,
} from "./people";

/**
 * A year of stays and what is booked ahead (spec 12 §12.3b): which room, which nights, who sold it
 * and who comes. All of it is drawn before anything is written, so that the units, the nights and
 * the codes of the doors can be written at once. The same seed and day give the same stays.
 */

/** A place of the sample as it is stored. */
export interface PlacedProperty {
  key: string;
  listing: ShowcaseListing;
  id: string;
  /** What the pretend channel calls it; null in a customer's sample, which no channel knows. */
  remote: string | null;
  roomTypes: Array<{
    id: string;
    planId: string;
    title: string;
    sleeps: number;
    baseMinor: number;
    units: string[];
  }>;
}

export interface ShowcaseStay {
  place: PlacedProperty;
  room: PlacedProperty["roomTypes"][number];
  unitId: string;
  /** The first night, counted from today. */
  from: number;
  nights: number;
  soldBy: SoldBy;
  guest: ShowcaseGuest;
  adults: number;
  children: number;
  /** When they booked, and when they took it back, in minutes before now. */
  booked: number;
  cancelled: number | null;
  /** Where its money has a story of its own. */
  money?: MoneyStory;
}
/** A stay before it is anybody's: some are for somebody who speaks the language of a conversation. */
type Drawn = Omit<ShowcaseStay, "guest"> & { language?: string; guest?: ShowcaseGuest };

/** Per-mille price factor by month and by weekday (Monday first). */
const SEASON = [720, 760, 880, 1000, 1080, 1220, 1380, 1440, 1160, 1000, 780, 860];
const WEEKDAY = [940, 920, 930, 960, 1140, 1180, 980];

export function showcaseRate(baseMinor: number, date: string): number {
  const d = LocalDate.parse(date);
  const raw = (baseMinor * SEASON[d.month - 1]! * WEEKDAY[d.dayOfWeek - 1]!) / 1_000_000;
  return Math.round(raw / 100) * 100;
}

/** The places whose prices the engine has set by itself, and for so many days (spec 06 §6.5c). */
export const BY_ITSELF = { places: ["alfama", "chiado", "belem"], days: 84 };
/** What it asks beside the season's price: in per mille by weekday, and a little by the week. */
const SMARTER = { weekday: [985, 960, 975, 1_020, 1_125, 1_170, 1_005], week: [0, 30, 15, 45] };

function smartRate(baseMinor: number, date: string): number {
  const d = LocalDate.parse(date);
  const week = SMARTER.week[Math.floor(d.day / 7) % SMARTER.week.length]!;
  const raw = (showcaseRate(baseMinor, date) * (SMARTER.weekday[d.dayOfWeek - 1]! + week)) / 1_000;
  return Math.round(raw / 100) * 100;
}

/** Whether a stay was booked at a price that the engine had set. */
export const soldByItself = (s: Pick<ShowcaseStay, "place" | "booked">): boolean =>
  BY_ITSELF.places.includes(s.place.key) && s.booked < BY_ITSELF.days * 1_440;

/** How likely a stay begins on a free night by how far away it is, before the place's own luck. */
const PACE = [
  { below: 0, share: 1 },
  { below: 8, share: 0.92 },
  { below: 21, share: 0.62 },
  { below: 45, share: 0.36 },
  { below: 90, share: 0.17 },
  { below: Infinity, share: 0.06 },
];

/** Chance (0 to 1) that a stay begins on a free night of a month, once the month is over. */
export const startsAStay = (demand: number, month: number, share = 1): number =>
  Math.min(0.97, (demand / 100) * (SEASON[month - 1]! / 1000) * share);

/** The same for a night so many days from today: who comes later has mostly not booked yet. */
const fillChance = (demand: number, ahead: number, month: number): number =>
  startsAStay(demand, month, PACE.find(({ below }) => ahead < below)!.share);

const STAY_LENGTHS = [1, 2, 2, 2, 3, 3, 3, 3, 4, 4, 5, 5, 7, 7, 10];
const DAY = 1_440;
/** So many days ahead guests book, on average: with `PACE` a little more is booked than a year ago. */
const BOOKS_AHEAD = 66;
/** How often a stay was booked with the host themselves, and how often its room was sold before. */
const OFTEN = { direct: 0.09, soldBefore: 0.06 };
/** How many of those who book have been here before: with the host, and through a channel. */
const BACK = { direct: 0.45, channel: 0.07 };
/** Somebody changed their mind in each of the last days, and the nights are free again. */
const LATELY = { from: 12, within: 50, nights: 3, days: 9 };
/** So many minutes ago the last few booked, as on any morning; they come in three days or later. */
const LAST_BOOKED = [95, 310, 640, 1_130];
/** Whoever is not welcome any more left so many days ago, and comes again in so many or later. */
const BARRED = { leftFrom: 40, leftTo: 90, comesFrom: 8 };

export function drawStays(
  places: readonly PlacedProperty[],
  at: { seed: number; today: LocalDate; pastDays: number; futureDays: number },
): ShowcaseStay[] {
  const r = mulberry32(at.seed);
  const drawn: Drawn[] = [];
  for (const [i, place] of places.entries()) {
    for (const room of place.roomTypes)
      for (const unitId of room.units) drawn.push(...drawUnit(r, at, { place, room, unitId }));
    const [room] = place.roomTypes;
    const cancelled = (i % LATELY.days) * DAY + 40 + Math.floor(r() * 600);
    const money = CHANGED_THEIR_MIND[place.key];
    const seller = pick(r, sellers(place));
    drawn.push({
      ...{ place, room: room!, unitId: room!.units[0]!, nights: LATELY.nights, cancelled },
      ...{ from: LATELY.from + Math.floor(r() * LATELY.within) },
      ...(money ? { money, soldBy: "direct" } : { soldBy: seller }),
      ...{ booked: cancelled + (2 + Math.floor(r() * 30)) * DAY, ...party(r, room!.sleeps) },
    });
  }
  bookedThisMorning(drawn);
  return whoStays(r, drawn);
}

/** The last bookings came in since yesterday, one of them from somebody who is not wanted back. */
function bookedThisMorning(drawn: readonly Drawn[]): void {
  const theirs = drawn.filter((s) => s.cancelled === null && s.language === undefined);
  const last = theirs
    .filter((s) => s.from > 2)
    .sort((a, b) => a.booked - b.booked)
    .slice(0, LAST_BOOKED.length);
  for (const [i, s] of last.entries()) s.booked = Math.min(s.booked, LAST_BOOKED[i]!);
  const onBookingCom = (s: Drawn) => sellers(s.place).includes("BookingCom");
  const comes = last.find((s) => s.from >= BARRED.comesFrom && onBookingCom(s));
  const was = theirs.find((s) => {
    const left = -(s.from + s.nights);
    return left >= BARRED.leftFrom && left <= BARRED.leftTo && onBookingCom(s);
  });
  if (comes && was)
    for (const s of [was, comes]) Object.assign(s, { soldBy: "BookingCom", guest: UNWELCOME });
}

const sellers = (place: PlacedProperty): readonly SoldBy[] => place.listing.channels;

function party(r: Rng, sleeps: number): { adults: number; children: number } {
  const children = sleeps > 3 && r() < 0.3 ? 1 + Math.floor(r() * 2) : 0;
  const adults = Math.max(1, Math.min(sleeps - children, 1 + Math.floor(r() * sleeps)));
  return { adults, children };
}

/** The stays in one room, one after the other: a night starts a stay, or it stays empty. */
function drawUnit(
  r: Rng,
  at: { today: LocalDate; pastDays: number; futureDays: number },
  where: Pick<Drawn, "place" | "room" | "unitId">,
): Drawn[] {
  const { place, room } = where;
  const story = STORY[place.key] ?? [];
  const kept = KEPT.filter((k) => k.listing === place.key);
  /** The next night that is spoken for: a stay that is told of, or one that nobody can book. */
  const spokenFor = (after: number) =>
    Math.min(...[...story, ...kept].map((s) => s.from).filter((first) => first > after));
  const drawn: Drawn[] = [];
  let day = Math.floor(r() * 4) - at.pastDays;
  while (day < at.futureDays) {
    day += kept.find((k) => k.from === day)?.nights ?? 0;
    const from = day;
    const told = story.find((s) => s.from === from);
    const next = spokenFor(from);
    if (!told && r() > fillChance(place.listing.demand, from, at.today.plusDays(from).month)) {
      day += 1;
      continue;
    }
    const nights = told?.nights ?? Math.min(pick(r, STAY_LENGTHS), next - from);
    // whoever is still to come booked before now all the same
    const lead = Math.round(-Math.log(1 - r() * 0.98) * BOOKS_AHEAD);
    const daysAgo = told?.bookedDaysAgo ?? (from > 0 ? lead : Math.max(1, lead) - from);
    const booked = daysAgo * DAY + 30 + Math.floor(r() * 900);
    const soldBy = !told && r() < OFTEN.direct ? "direct" : pick(r, sellers(place));
    const stay = { ...where, from, nights, ...party(r, room.sleeps) };
    drawn.push({ ...stay, soldBy, booked, cancelled: null, ...asTold(told) });
    // somebody had the room first and took it back: only then could it be sold again
    if (r() < OFTEN.soldBefore) {
      const cancelled = booked + 60 + Math.floor(r() * 6 * DAY);
      const before = cancelled + (1 + Math.floor(r() * 25)) * DAY;
      drawn.push({ ...stay, soldBy: pick(r, sellers(place)), booked: before, cancelled });
    }
    // most rooms turn over the same day; a few leave a night or two behind
    const gap = r() < 0.55 ? 0 : 1 + Math.floor(r() * 2);
    day = Math.min(from + nights + gap, next);
  }
  return drawn;
}

/** What a story says of a stay, beside its nights. */
const asTold = (told: Told | undefined): Partial<Drawn> =>
  told
    ? {
        language: told.language,
        ...(told.soldBy ? { soldBy: told.soldBy } : {}),
        ...(told.money ? { money: told.money } : {}),
      }
    : {};

/** Who has which stay. Nobody comes back before they have been here, or is in two places at once. */
function whoStays(r: Rng, drawn: readonly Drawn[]): ShowcaseStay[] {
  const people = everybody(r);
  const met = new Set<ShowcaseGuest>();
  const somebodyNew = (language?: string): ShowcaseGuest =>
    people.find((g) => !met.has(g) && (language === undefined || g.language === language)) ??
    pick(r, people);
  /** One entry for every stay: who has come twice is the likeliest to come again. */
  const been: ShowcaseGuest[] = [];
  /** When each of them leaves, or left, for the last time: minutes before now. */
  const left = new Map<ShowcaseGuest, number>();
  const guests = new Map<Drawn, ShowcaseGuest>();
  for (const s of [...drawn].sort((a, b) => b.booked - a.booked)) {
    const comesBack = !s.language && r() < (s.soldBy === "direct" ? BACK.direct : BACK.channel);
    const known = comesBack ? been.filter((g) => left.get(g)! > s.booked) : [];
    const guest = s.guest ?? (known.length > 0 ? pick(r, known) : somebodyNew(s.language));
    met.add(guest);
    guests.set(s, guest);
    if (s.cancelled !== null || guest === UNWELCOME) continue;
    been.push(guest);
    left.set(guest, Math.min(left.get(guest) ?? Infinity, -(s.from + s.nights) * DAY));
  }
  return drawn.map((s) => ({ ...s, guest: guests.get(s)! }));
}

/** What a channel is called in its feed, what it keeps at the end of 2026, and who takes the money. */
const CHANNELS = {
  // Airbnb leaves it open who does, as in the feed
  AirBNB: { otaName: "AirBNB", keepsBps: 1550, collect: {} },
  BookingCom: {
    ...{ otaName: "Booking.com", keepsBps: 1500 },
    collect: { paymentCollect: "property", paymentType: "credit_card" },
  },
  VRBO: { otaName: "Vrbo", keepsBps: 1200, collect: { paymentCollect: "ota" } },
} as const;

/** The cards that Booking.com passes on; they are forgotten thirty days after the guest has left. */
const CARDS = [
  { cardType: "visa", maskedNumber: "**** 4111", expiry: "10/2029" },
  { cardType: "mastercard", maskedNumber: "**** 4444", expiry: "02/2028" },
  { cardType: "visa", maskedNumber: "**** 1881", expiry: "07/2030" },
] as const;
const CARD_KEPT_DAYS = 30;

const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const DIGITS = "0123456789";
const some = (r: Rng, from: string, n: number): string =>
  Array.from({ length: n }, () => pick(r, [...from])).join("");
/** The way each channel writes the number of a reservation. */
const CODES: Readonly<Record<keyof typeof CHANNELS, (r: Rng) => string>> = {
  AirBNB: (r) => `HM${some(r, LETTERS, 8)}`,
  BookingCom: (r) => `4${some(r, DIGITS, 9)}`,
  VRBO: (r) => `HA-${some(r, LETTERS, 6)}`,
};

/** What each night of a stay cost, as its calendar said on the day it was booked. */
export function nightsOf(s: ShowcaseStay, today: LocalDate): Record<string, number> {
  const nights = Array.from({ length: s.nights }, (_, i) => today.plusDays(s.from + i).toString());
  const rate = soldByItself(s) ? smartRate : showcaseRate;
  return Object.fromEntries(nights.map((d) => [d, rate(s.room.baseMinor, d)]));
}

/** Everything there was said about each stay, the way the feed or the desk writes it (spec 05 §5.6). */
export function wordsOf(
  stays: readonly ShowcaseStay[],
  at: { seed: number; today: LocalDate; nowMs: number },
): Array<{ stay: ShowcaseStay; words: [Word, ...Word[]] }> {
  const r = mulberry32(at.seed);
  const known = new Map<ShowcaseGuest, number>();
  return stays.map((stay, i) => {
    const n = known.get(stay.guest) ?? known.size + 1;
    known.set(stay.guest, n);
    const iso = (minutesAgo: number) => new Date(at.nowMs - minutesAgo * 60_000).toISOString();
    const booked = iso(stay.booked);
    const first = firstWord(r, stay, { ...at, i, n, booked });
    if (stay.cancelled === null) return { stay, words: [{ revision: first, at: booked }] };
    const off = iso(stay.cancelled);
    const last =
      stay.soldBy === "direct"
        ? directBookingChange(first, { status: "cancelled", nowIso: off, sequence: 2 })
        : {
            ...first,
            ...{ revisionId: Id.next(), systemId: `sample:${first.bookingId}:2` },
            ...{ status: "cancelled" as const, insertedAt: off },
          };
    return {
      stay,
      words: [
        { revision: first, at: booked },
        { revision: last, at: off },
      ],
    };
  });
}

function firstWord(
  r: Rng,
  s: ShowcaseStay,
  { today, booked, i, n }: { today: LocalDate; booked: string; i: number; n: number },
): BookingRevisionPayload {
  const { place, room, guest } = s;
  const [arrival, departure] = [today.plusDays(s.from), today.plusDays(s.from + s.nights)];
  const days = nightsOf(s, today);
  const amount = Object.values(days).reduce((a, b) => a + b, 0);
  const { home, terms, ...told } = toldBy(r, {
    ...{ soldBy: s.soldBy, guest, arrival, nightsMinor: amount, children: s.children },
    ...{ guestHouse: place.listing.kind === "multi_unit" },
    bookedOn: today.minusDays(Math.floor(s.booked / DAY)),
  });
  const occupancy = { adults: s.adults, children: s.children, infants: 0 };
  const customer = { ...guest, ...reachOf(guest, s.soldBy, { i, n }), ...home };
  const dates = { arrivalDate: arrival.toString(), departureDate: departure.toString() };
  if (s.soldBy === "direct") {
    const made = directBookingRevision(
      {
        ...{ bookingId: Id.next(), propertyId: place.id, roomTypeId: room.id },
        ...{ ratePlanId: room.planId, ...dates, currency: "EUR", occupancy, customer, told },
        ...{ source: "direct", nowIso: booked },
      },
      { ok: true, reasons: [], nightly: days, totalMinor: amount },
    );
    if (!made.ok) throw made.error;
    return made.value;
  }
  const { otaName, keepsBps, collect } = CHANNELS[s.soldBy];
  const bookingId = Id.next();
  const cardKept = s.soldBy === "BookingCom" && s.from + s.nights + CARD_KEPT_DAYS >= 0;
  return {
    ...{ revisionId: Id.next(), bookingId, systemId: `sample:${bookingId}:1` },
    ...{ propertyId: place.id, status: "new", ...dates, currency: "EUR", amount, otaName },
    ...{ otaReservationCode: CODES[s.soldBy](r), insertedAt: booked },
    otaCommission: Math.round((amount * keepsBps) / 10_000),
    rooms: [
      {
        ...{ roomTypeId: room.id, ratePlanId: room.planId, days, occupancy },
        ...{ checkinDate: dates.arrivalDate, checkoutDate: dates.departureDate },
        guests: [{ name: guest.name, surname: guest.surname }],
        ...(terms ? { meta: terms } : {}),
      },
    ],
    ...told,
    customer,
    ...{ services: [], taxes: [], ...collect },
    ...(cardKept ? { guarantee: { ...pick(r, CARDS) } } : {}),
    raw: null,
  };
}
