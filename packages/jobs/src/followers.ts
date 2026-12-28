/**
 * Who follows a booking revision (`booking.revision_applied`, spec 03 §3.9): each writes its name
 * down once it is done (`claimEvent`), so an event that comes twice is followed once, and one that
 * somebody has not followed is found again (`left-behind.ts`).
 */
export const FOLLOWERS = {
  /** Takes the nights off sale, or puts them back. */
  availability: "availability.derive",
  /** Turnovers and door codes. */
  operations: "ops.replan",
  /** What the guest pays and when. */
  money: "guest_money.follow",
} as const;
