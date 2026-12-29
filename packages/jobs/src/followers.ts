/**
 * Who follows an event about a booking (spec 03 §3.9): each writes its name down once it is done
 * (`claimEvent`), so an event that comes twice is followed once, and one that somebody has not
 * followed is found again (`left-behind.ts`).
 */
export const FOLLOWERS = {
  "booking.revision_applied": {
    /** Takes the nights off sale, or puts them back. */
    availability: "availability.derive",
    /** Cleans, door codes and what is owed. */
    operations: "ops.replan",
  },
  /** The door codes of a stay that got another room, or other hours. */
  "booking.room_changed": { codes: "ops.room_changed" },
  "booking.times_agreed": { codes: "ops.times_agreed" },
} as const;
