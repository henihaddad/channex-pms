import { timeOfDay, wishLines, type BookingRevisionPayload, type Crypto } from "@pms/core";
import { sql } from "drizzle-orm";
import { rawRows, type Tx } from "../tenant.js";

/**
 * What a guest told us or the channel besides their name (spec 05 BK-12): when they come, what they
 * ask for, where they live. All of it stands on the booking; the words and the address are sealed.
 */

/**
 * Forms used to keep the hour in a place of their own: until the night job moves it.
 * For `booking b`, like everything here.
 */
export const HOUR_ON_OLD_FORM = sql`(select f.arrival_time from pre_checkin f where f.booking_id = b.id and f.arrival_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')`;

/** When the guest is expected, "HH:MM", or null. */
export const ARRIVAL_HOUR = sql`coalesce(b.arrival_hour, ${HOUR_ON_OLD_FORM})`;

/**
 * The guest says when they come, or somebody here does; null when nobody knows any more. Returns
 * what was known until now, which is how it is taken back.
 */
export async function saveArrivalHour(
  tx: Tx,
  bookingId: string,
  hour: string | null,
): Promise<string | null> {
  const [was] = await rawRows<{ hour: string | null }>(
    tx,
    sql`select ${ARRIVAL_HOUR} as hour from booking b where b.id = ${bookingId} for update`,
  );
  await tx.execute(
    sql`update booking set arrival_hour = ${hour}, updated_at = now() where id = ${bookingId}`,
  );
  await tx.execute(
    sql`update pre_checkin set arrival_time = null where booking_id = ${bookingId} and arrival_time is not null`,
  );
  return was?.hour ?? null;
}

/** The sealed words of a booking, to be opened with `openWishes`. */
export const SEALED_WISHES = sql`jsonb_build_object('booking', b.wishes_enc,
  'form', (select f.preferences_enc from pre_checkin f where f.booking_id = b.id),
  'formBefore', (select f.preferences from pre_checkin f where f.booking_id = b.id))`;

export interface SealedWishes {
  booking: string | null;
  form: string | null;
  /** Written before forms were sealed, until the night job has sealed it. */
  formBefore: string | null;
}

/** What the guest asked for, a wish per line. */
export interface GuestWishes {
  /** When they booked. */
  booking: string[];
  /** On the arrival form, where they did not say the same again. */
  form: string[];
}

export async function openWishes(
  crypto: Crypto,
  sealed: SealedWishes | null | undefined,
): Promise<GuestWishes> {
  const booking = sealed?.booking
    ? (JSON.parse(await crypto.open(sealed.booking)) as string[])
    : [];
  const form = sealed?.form ? await crypto.open(sealed.form) : sealed?.formBefore;
  const all = wishLines(...booking, form);
  return { booking: all.slice(0, booking.length), form: all.slice(booking.length) };
}

export type GuestHome = Pick<BookingRevisionPayload["customer"], "address" | "company">;

export async function openHome(crypto: Crypto, sealed: string | null): Promise<GuestHome> {
  return sealed ? (JSON.parse(await crypto.open(sealed)) as GuestHome) : {};
}

/** Old arrival forms made like the ones written today: at most `limit`, and how many there were. */
export async function sealOldForms(tx: Tx, crypto: Crypto, limit: number): Promise<number> {
  const old = await rawRows<{ id: string; hour: string | null; words: string | null }>(
    tx,
    sql`select booking_id as id, arrival_time as hour, preferences as words from pre_checkin
        where preferences is not null or arrival_time is not null limit ${limit} for update skip locked`,
  );
  if (old.length === 0) return 0;
  const rows = [];
  for (const { id, hour, words } of old) {
    // "late, after midnight" is no hour, and still something they said
    const said = [timeOfDay(hour) ? null : hour, words].filter(Boolean).join("\n");
    rows.push({ id, words: said ? await crypto.seal(said) : null });
  }
  const forms = sql`jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as x(id uuid, words text)`;
  await tx.execute(
    sql`update booking b set arrival_hour = ${ARRIVAL_HOUR} from ${forms} where b.id = x.id and b.arrival_hour is null`,
  );
  await tx.execute(
    sql`update pre_checkin f set preferences_enc = coalesce(f.preferences_enc, x.words), preferences = null, arrival_time = null from ${forms} where f.booking_id = x.id`,
  );
  return old.length;
}
