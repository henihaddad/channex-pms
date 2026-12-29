/** How nights sold: the organization's own last half year, booked days ahead or not at all. */
export interface SalesHistory {
  /** Days between the booking and the night, and how many nights were sold that way. */
  soldByLead: ReadonlyMap<number, number>;
  /** Nights that were on sale and never sold. */
  unsold: number;
}

/** Fewer nights than this say nothing. */
const ENOUGH_NIGHTS = 30;
const MAX_LEAD = 365;

/**
 * "Of the nights still free N days before, how many sold in the end?" The answer to whether an
 * empty night is worth worrying about, from what actually happened here. Whole percent, or null
 * when there is too little history to say.
 */
export function stillSells(h: SalesHistory): (daysAhead: number) => number | null {
  // sold from N days ahead or later: running total from tonight outwards
  const from = new Array<number>(MAX_LEAD + 1).fill(0);
  let sum = 0;
  for (let lead = 0; lead <= MAX_LEAD; lead++) {
    sum += h.soldByLead.get(lead) ?? 0;
    from[lead] = sum;
  }
  return (daysAhead) => {
    const sold = from[Math.min(Math.max(Math.trunc(daysAhead), 0), MAX_LEAD)]!;
    const free = sold + Math.max(h.unsold, 0);
    return free < ENOUGH_NIGHTS ? null : Math.floor((sold * 100) / free);
  };
}

/** Stays booked in the last week before arrival; fewer than this and one guest decides. */
const ENOUGH_LATE = 8;

/** The usual length of stays that were booked late, and how many of them there were. */
export interface LateStays {
  nights: number;
  bookings: number;
}

/** How long late guests stay: the listing's own guests when there are enough, else everybody's. */
export function lateStayOf(own: LateStays | undefined, all: LateStays | undefined): number | null {
  const enough = [own, all].find((s) => s !== undefined && s.bookings >= ENOUGH_LATE);
  return enough ? Math.max(enough.nights, 1) : null;
}
