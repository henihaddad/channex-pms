import { channelKey, type ChannelKey } from "../pricing/defaults.js";
import { byText } from "../shared/sort.js";

/** What of a booking the figures of its guest are made of. */
export interface GuestStay {
  status: string;
  nobodyCame: boolean;
  arrivalDate: string;
  departureDate: string;
  currency: string;
  totalMinor: number;
  otaName: string | null;
  /** When it was made, an ISO instant. */
  bookedAt: string;
}

export interface GuestFigures {
  /** Stays that were, are or will be; a cancelled one and one nobody came for is none. */
  stays: number;
  toCome: number;
  nights: number;
  cancelled: number;
  noShows: number;
  /** What the stays are worth, in each currency they were sold in: the largest first. */
  value: Array<{ currency: string; amountMinor: number }>;
  /** Where they booked, whatever became of it, in the order of the stays. */
  channels: ChannelKey[];
  /** First and latest arrival of the stays that have begun. */
  first: string | null;
  last: string | null;
  next: string | null;
  /** The day they last left after a stay. */
  left: string | null;
  /** Their latest departure, of any booking: how long their data is needed is counted from it. */
  over: string | null;
  here: boolean;
  /** Came through a channel, and booked with us afterwards. */
  directAfterChannel: boolean;
}

export function guestFigures(all: readonly GuestStay[], today: string): GuestFigures {
  const stays = all
    .filter((s) => s.status !== "cancelled" && !s.nobodyCame)
    .sort((a, b) => byText(a.arrivalDate, b.arrivalDate));
  const begun = stays.filter((s) => s.arrivalDate <= today);
  const toCome = stays.filter((s) => s.arrivalDate > today);
  const value = new Map<string, number>();
  for (const s of stays) value.set(s.currency, (value.get(s.currency) ?? 0) + s.totalMinor);
  const direct = (s: GuestStay) => channelKey(s.otaName) === "direct";
  const departures = (of: readonly GuestStay[]) => of.map((s) => s.departureDate).sort(byText);
  const leftChannel = departures(stays.filter((s) => !direct(s)))[0];
  return {
    stays: stays.length,
    toCome: toCome.length,
    nights: stays.reduce((n, s) => n + nightsOf(s), 0),
    cancelled: all.filter((s) => s.status === "cancelled").length,
    noShows: all.filter((s) => s.status !== "cancelled" && s.nobodyCame).length,
    value: [...value]
      .map(([currency, amountMinor]) => ({ currency, amountMinor }))
      .sort((a, b) => b.amountMinor - a.amountMinor || byText(a.currency, b.currency)),
    channels: [
      ...new Set(
        [...all]
          .sort((a, b) => byText(a.arrivalDate, b.arrivalDate))
          .map((s) => channelKey(s.otaName)),
      ),
    ],
    first: begun[0]?.arrivalDate ?? null,
    last: begun.at(-1)?.arrivalDate ?? null,
    next: toCome[0]?.arrivalDate ?? null,
    left: departures(stays.filter((s) => s.departureDate <= today)).at(-1) ?? null,
    over: departures(all).at(-1) ?? null,
    here: begun.some((s) => s.departureDate > today),
    directAfterChannel:
      leftChannel !== undefined &&
      stays.some((s) => direct(s) && s.bookedAt.slice(0, 10) >= leftChannel),
  };
}

const nightsOf = (s: GuestStay): number =>
  Math.round((Date.parse(s.departureDate) - Date.parse(s.arrivalDate)) / 86_400_000);
