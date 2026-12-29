import type { Clash, ClashStay, OurClashStay } from "@/server/moves";

/**
 * Whether it is a stay with a booking here: the guest of a linked site can only be moved or let go
 * over there (spec 06 §6.7a).
 */
export const isOurs = (s: ClashStay): s is OurClashStay => s.link === null;

/**
 * Whether what a linked calendar shows can be this booking of ours: only where the booking is in the
 * very listing the calendar is linked to. Of two parts of a place, one guest has never booked both.
 */
export const canBeOneGuest = (
  clash: Pick<Clash, "stays">,
  there: ClashStay,
  bookingId: string,
): boolean =>
  clash.stays.some(
    (s) => isOurs(s) && s.bookingId === bookingId && s.roomTypeId === there.roomTypeId,
  );

/**
 * Who wants the same rooms, each once, for a sentence: a guest of ours by name, and one from the
 * calendar of a linked site by the site, which is all there is to know.
 */
export const clashNames = (
  stays: readonly ClashStay[],
  words: { guest: string; from: (site: string) => string },
): string[] => [
  ...new Set(
    stays.map((s) => (s.link ? words.from(s.link.name) : (s.guest?.short ?? words.guest))),
  ),
];
