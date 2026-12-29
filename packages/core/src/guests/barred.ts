import { channelKey } from "../pricing/defaults.js";
import { LocalDate } from "../shared/local-date.js";
import { byText } from "../shared/order.js";
import { likeness, type KnownGuest, type Likeness } from "./who.js";

const STRONGEST: readonly Likeness[] = ["guest", "email", "phone", "name"];

/** Which guest the host does not want back this booking looks like most, and by what. */
export function barredBy<T extends KnownGuest>(
  booker: KnownGuest,
  barred: readonly T[],
): { guest: T; by: Likeness } | null {
  let found: { guest: T; by: Likeness } | null = null;
  for (const guest of barred) {
    const by = likeness(booker, guest);
    if (by && (!found || STRONGEST.indexOf(by) < STRONGEST.indexOf(found.by)))
      found = { guest, by };
  }
  return found;
}

/**
 * Whether our own booking page takes them. A name alone turns nobody away: it may be somebody else's.
 */
export const turnedAway = (by: Likeness | undefined): boolean => by !== undefined && by !== "name";

/** Days after check-out in which Booking.com takes a report on a guest. */
const REPORT_DAYS = 7;

/**
 * Where else the host can keep a guest away, since a channel never asks us. Airbnb: "If you block
 * someone, they won't be able to send you messages, book your listing" (airbnb.com/help/article/2020),
 * at any time. Booking.com: with a report on the stay, "from the check-in time to seven days after
 * the check-out", that may say "block the guest from booking your property in the future"
 * (partnerhelp.booking.com, "Reporting guest misconduct"). Read on 2026-12-28.
 */
export type BlockThere =
  { channel: "airbnb" } | { channel: "booking_com"; from: string; until: string; open: boolean };

/** What of a stay says how its guest can be kept away where they booked it. */
export interface StayToBlock {
  otaName: string | null;
  status: string;
  nobodyCame: boolean;
  arrivalDate: string;
  departureDate: string;
}

export function blockThere(stay: StayToBlock, today: string): BlockThere | null {
  const channel = channelKey(stay.otaName);
  if (channel === "airbnb") return { channel };
  // a stay that was cancelled, or that nobody came for, cannot be reported
  if (channel !== "booking_com" || stay.status === "cancelled" || stay.nobodyCame) return null;
  const until = LocalDate.parse(stay.departureDate).plusDays(REPORT_DAYS).toString();
  return {
    channel,
    from: stay.arrivalDate,
    until,
    open: stay.arrivalDate <= today && today <= until,
  };
}

/**
 * One way for each channel they booked with: the one that is open now, else the one that opens next,
 * else the one that was open last.
 */
export function waysToBlock<S extends StayToBlock>(
  stays: readonly S[],
  today: string,
): Array<BlockThere & { stay: S }> {
  const best = new Map<BlockThere["channel"], BlockThere & { stay: S }>();
  for (const stay of stays) {
    const way = blockThere(stay, today);
    if (!way) continue;
    const known = best.get(way.channel);
    if (!known || sooner(way, known, today)) best.set(way.channel, { ...way, stay });
  }
  return [...best.values()].sort((a, b) => byText(a.channel, b.channel));
}

function sooner(way: BlockThere, known: BlockThere, today: string): boolean {
  if (way.channel === "airbnb" || known.channel === "airbnb") return false;
  if (way.open !== known.open) return way.open;
  const [a, b] = [way.until >= today, known.until >= today];
  // of two that are still possible the first one to end, of two that are over the latest
  return a === b ? (a ? way.until < known.until : way.until > known.until) : a;
}
