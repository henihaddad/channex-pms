import type { Part } from "../inventory/combined.js";
import { byCharacter } from "../shared/text.js";

/**
 * Two parties for the same bed (spec 08 §8.11a). Whatever closes the calendar in time, a
 * booking can still slip through: two channels sell the last night in the same minute, a site
 * that only shares a calendar tells us an hour late, an owner blocks nights somebody just
 * booked. What decides how bad it gets is how soon the host knows, so it is looked for after
 * every booking and every calendar reading, in one place, whatever it came from.
 */
export interface Claim {
  /** Unique among all claims: the room of a booking, an entry of a calendar, a closed range. */
  id: string;
  kind: "booking" | "calendar" | "block";
  listingId: string;
  /** First night. */
  from: string;
  /** Half-open. */
  to: string;
  /** When it was made, or first seen, ISO. Who came last is asked to move first. */
  at: string;
}

export interface DoubleBooking {
  /** The same for as long as the same parties want the same nights. */
  key: string;
  /** Where there is not enough room. */
  listingId: string;
  from: string;
  to: string;
  /** How many rooms are missing on the worst night. */
  missing: number;
  /** Everybody on those nights, first come first. */
  claims: Claim[];
  /** Who came last: with them somewhere else, everybody has a bed. */
  tooMany: string[];
}

export function doubleBookings(input: {
  today: string;
  /** Rooms per listing. */
  rooms: ReadonlyMap<string, number>;
  parts: readonly Part[];
  claims: readonly Claim[];
}): DoubleBooking[] {
  const byListing = new Map<string, Taker[]>();
  const put = (listingId: string, claim: Claim, takes: number) => {
    const list = byListing.get(listingId);
    if (list) list.push({ claim, takes });
    else byListing.set(listingId, [{ claim, takes }]);
  };
  for (const claim of input.claims) {
    if (claim.to <= input.today || claim.from >= claim.to) continue;
    put(claim.listingId, claim, 1);
    // a stay in the whole takes its parts
    for (const p of input.parts) if (p.wholeId === claim.listingId) put(p.partId, claim, p.needs);
  }

  const found = new Map<string, DoubleBooking>();
  for (const [listingId, takers] of byListing) {
    const rooms = input.rooms.get(listingId);
    if (rooms === undefined || takers.reduce((n, t) => n + t.takes, 0) <= rooms) continue;
    takers.sort(
      (a, b) => a.claim.at.localeCompare(b.claim.at) || a.claim.id.localeCompare(b.claim.id),
    );
    for (const run of shortRuns(takers, rooms)) {
      if (run.to <= input.today) continue;
      // nights closed after a stay was booked are the host's own doing, not a second guest
      if (run.tooMany.every((c) => c.kind === "block")) continue;
      const tooMany = run.tooMany.map((c) => c.id);
      const key = `${run.from}|${[...tooMany].sort(byCharacter).join("|")}`;
      const same = found.get(key);
      if (!same) {
        found.set(key, {
          key,
          listingId,
          from: run.from,
          to: run.to,
          missing: run.missing,
          claims: run.claims,
          tooMany,
        });
        continue;
      }
      // a stay in the whole can be in the way of several parts: say it once, with everybody
      const all = new Map([...same.claims, ...run.claims].map((c) => [c.id, c]));
      same.claims = [...all.values()].sort(
        (a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id),
      );
      same.missing = Math.max(same.missing, run.missing);
      if (run.to > same.to) same.to = run.to;
      if (run.claims.every((c) => c.listingId === listingId)) same.listingId = listingId;
    }
  }
  return [...found.values()].sort(
    (a, b) => a.from.localeCompare(b.from) || a.key.localeCompare(b.key),
  );
}

interface Taker {
  claim: Claim;
  takes: number;
}

/**
 * Runs of nights on which more is taken than there is. Nights belong together as long as the
 * same parties came last: one long stay in the way of two short ones is one problem, and one
 * long stay that two others were booked into is two.
 */
function shortRuns(
  /** First come first. */
  takers: readonly Taker[],
  rooms: number,
): Array<{ from: string; to: string; missing: number; claims: Claim[]; tooMany: Claim[] }> {
  const days = [...new Set(takers.flatMap((t) => [t.claim.from, t.claim.to]))].sort(byCharacter);
  const runs: ReturnType<typeof shortRuns> = [];
  for (const [i, from] of days.entries()) {
    const to = days[i + 1];
    if (to === undefined) break;
    const there = takers.filter((t) => t.claim.from <= from && t.claim.to >= to);
    const missing = there.reduce((n, t) => n + t.takes, 0) - rooms;
    if (missing <= 0) continue;
    const tooMany: Claim[] = [];
    for (let n = there.length - 1, short = missing; n >= 0 && short > 0; n--) {
      tooMany.unshift(there[n]!.claim);
      short -= there[n]!.takes;
    }
    const last = runs.at(-1);
    const goesOn =
      last?.to === from &&
      last.tooMany.length === tooMany.length &&
      last.tooMany.every((c, n) => c.id === tooMany[n]!.id);
    if (!goesOn) {
      runs.push({ from, to, missing, claims: there.map((t) => t.claim), tooMany });
      continue;
    }
    last.to = to;
    last.missing = Math.max(last.missing, missing);
    const have = new Set(last.claims.map((c) => c.id));
    last.claims = takers
      .map((t) => t.claim)
      .filter((c) => have.has(c.id) || there.some((t) => t.claim.id === c.id));
  }
  return runs;
}

/** A listing that is free for all nights of a stay. */
export interface OtherListing {
  listingId: string;
  propertyId: string;
  /** Largest party it takes. */
  sleeps: number;
  /** Same house, same town, or somewhere else. */
  near: "same_house" | "same_town" | "elsewhere";
  /** What the nights cost there; null when a night has no price. */
  priceMinor: number | null;
  currency: string;
}

/**
 * Where a guest without a bed could go: big enough, as near as possible, and rather a bit
 * better than what they booked. Never something smaller than the party. When nobody told us
 * how many they are, homes as big as the one they booked come first, then the biggest.
 */
export function rankOtherListings(
  options: readonly OtherListing[],
  stay: {
    guests: number | null;
    /** How many the home they booked sleeps. */
    booked: number;
    paidMinor: number | null;
    currency: string;
  },
): OtherListing[] {
  const near = { same_house: 0, same_town: 1, elsewhere: 2 } as const;
  const distance = (o: OtherListing): number =>
    o.priceMinor === null || stay.paidMinor === null || o.currency !== stay.currency
      ? Number.MAX_SAFE_INTEGER
      : // a cheaper place is a harder thing to offer than one that costs us a little
        o.priceMinor >= stay.paidMinor
        ? o.priceMinor - stay.paidMinor
        : 2 * (stay.paidMinor - o.priceMinor);
  /** Beds that may be missing: only a guess is needed when the party is not known. */
  const short = (o: OtherListing): number =>
    stay.guests === null ? Math.max(0, stay.booked - o.sleeps) : 0;
  return options
    .filter((o) => o.sleeps >= (stay.guests ?? 1))
    .sort(
      (a, b) =>
        short(a) - short(b) ||
        near[a.near] - near[b.near] ||
        distance(a) - distance(b) ||
        a.sleeps - b.sleeps ||
        a.listingId.localeCompare(b.listingId),
    );
}
