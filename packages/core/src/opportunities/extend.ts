import { priceOn } from "./nights.js";
import type { Opportunity, RoomNights } from "./types.js";

/** One more night, or two, or three: more than that is a new holiday. */
const EXTEND_MAX = 3;
/** Free nights that go on for longer are only worth a message when they are this close. */
const EXTEND_SOON = 4;
const EXTEND_WITHIN = 7;

export interface LeavingStay {
  bookingId: string;
  roomTypeId: string;
  arrival: string;
  departure: string;
}

/**
 * The nights right after a stay, when they are free and hard to sell to anybody else. What keeps a
 * night from new guests does not keep it from the one who is in: the days that prepare the place
 * move along with them, as long as they still fit in before the next guest.
 */
export function extendOpportunities(
  room: RoomNights,
  leaving: readonly LeavingStay[],
  decided: (bookingId: string) => boolean,
): Opportunity[] {
  const out: Opportunity[] = [];
  const asked = new Set<number>();
  for (const s of leaving) {
    if (s.roomTypeId !== room.roomTypeId || decided(s.bookingId)) continue;
    const from = room.dates.indexOf(s.departure);
    // one question per free night, however many guests leave that morning
    if (from < 0 || from > EXTEND_WITHIN || asked.has(from)) continue;
    const reach = (most: number, ok: (i: number) => boolean): number => {
      let n = 0;
      while (n < most && ok(from + n)) n++;
      return n;
    };
    const more = EXTEND_MAX + 1;
    const length = Math.min(
      reach(more, (i) => priceOn(room, i) !== null),
      reach(more + room.prepares, (i) => (room.free[i] ?? 0) > 0) - room.prepares,
    );
    if (length < 1 || (length > EXTEND_MAX && from > EXTEND_SOON)) continue;
    const nights = Array.from({ length: Math.min(length, EXTEND_MAX) }, (_, k) => from + k);
    asked.add(from);
    out.push({
      kind: "extend",
      key: `extend:${s.bookingId}`,
      propertyId: room.propertyId,
      roomTypeId: room.roomTypeId,
      currency: room.currency,
      nights: nights.map((i) => room.dates[i]!),
      amountMinor: nights.reduce((sum, i) => sum + priceOn(room, i)!, 0),
      chancePct: null,
      facts: {
        kind: "extend",
        bookingId: s.bookingId,
        arrival: s.arrival,
        departure: s.departure,
      },
      changes: [],
    });
  }
  return out;
}
