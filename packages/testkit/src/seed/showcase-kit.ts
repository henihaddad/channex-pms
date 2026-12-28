import type {
  ConnectivityProvider,
  Crypto,
  FakeClock,
  LocalDate,
  LockProvider,
  Mailer,
  PaymentProvider,
} from "@pms/core";
import { rawRows, sql, type Db, type Tx } from "@pms/db";
import type { Logger } from "@pms/runtime";
import type { ShowcaseProperty } from "./showcase-data.js";

/** What the parts of the showcase hand to each other. */

export interface Listing {
  spec: ShowcaseProperty;
  id: string;
  roomTypes: Array<{
    id: string;
    title: string;
    count: number;
    adults: number;
    ratePlanId: string;
    unitIds: string[];
    factor: number;
  }>;
}

export interface MadeBooking {
  id: string;
  propertyId: string;
  roomTypeId: string;
  arrival: string;
  departure: string;
  bookedOn: string;
  cancelled: boolean;
  channel: string;
  channexBookingId: string;
  code: string;
  nightly: Record<string, number>;
  /** The number of the guest in `showcaseGuest`. */
  guest: string;
  adults: number;
  commission: number;
}

export interface Person {
  id: string;
  email: string;
}

/** The portfolio with everything a job of the product asks for, so each can be handed to it. */
export interface Kit {
  db: Db;
  orgId: string;
  clock: FakeClock;
  crypto: Crypto;
  log: Logger;
  mailer: Mailer;
  payments: PaymentProvider;
  lock: LockProvider;
  provider: ConnectivityProvider;
  /** Where the web app runs: links in messages lead there. */
  appUrl: string;
  stamp: string;
  today: LocalDate;
  nowIso: string;
  owner: Person;
  team: Readonly<Record<string, Person>>;
  listings: readonly Listing[];
  made: readonly MadeBooking[];
}

export const listingOf = (k: Kit, key: string): Listing =>
  k.listings.find((l) => l.spec.key === key)!;

/** A day counted from today, as `YYYY-MM-DD`. */
export const dayFrom = (k: Kit, days: number): string => k.today.plusDays(days).toString();

/** What the guest pays for the nights. */
export const nightsOf = (b: MadeBooking): number =>
  Object.values(b.nightly).reduce((a, x) => a + x, 0);

/** Stays that were not cancelled, the first arrival first. */
export const staysOf = (k: Kit, fits: (b: MadeBooking) => boolean = () => true): MadeBooking[] =>
  k.made
    .filter((b) => !b.cancelled && fits(b))
    .sort((a, b) => a.arrival.localeCompare(b.arrival) || a.id.localeCompare(b.id));

/** The first run of nights nobody has, from a day on, as the calendar says it. */
export async function freeNights(
  tx: Tx,
  roomTypeId: string,
  from: string,
  nights: number,
): Promise<{ from: string; to: string } | null> {
  const [run] = await rawRows<{ from: string; to: string }>(
    tx,
    sql`select a.date::text as "from", (a.date + ${nights}::int)::text as "to"
        from availability_day a
        where a.room_type_id = ${roomTypeId} and a.date >= ${from}::date
          and (select count(*) from availability_day n
            where n.room_type_id = a.room_type_id and n.available > 0
              and n.date >= a.date and n.date < a.date + ${nights}::int) = ${nights}::int
        order by a.date limit 1`,
  );
  return run ?? null;
}
