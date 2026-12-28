import { sql } from "drizzle-orm";
import {
  Id,
  type BookingReport,
  type EarlierReport,
  type ReportKind,
  type SoldStay,
} from "@pms/core";
import { rawRows, type Tx } from "../tenant.js";
import { nobodyCameSql } from "./absent.js";
import { BOOKED_AT } from "./booked-at.js";

/** One thing a channel is told about a booking it sold (spec 05 BK-13). Moments are epoch milliseconds. */
export interface ChannelReportRow extends EarlierReport {
  id: string;
  bookingId: string;
  waivedFees: boolean | null;
  answer: string | null;
  /** A try got no answer: the channel may know all the same. */
  unsure: boolean;
  attempts: number;
  askedBy: string | null;
  askedAt: number;
  /** The next try, while it waits. */
  tryAt: number | null;
}

/** What the rules on telling a channel need to know about a stay, and what its reminders say. */
export interface SoldStayRow extends SoldStay {
  bookingId: string;
  propertyId: string;
  propertyTitle: string;
  channexBookingId: string;
  bookedAt: number;
  /** Nights times rooms, slept or not. */
  roomNights: number;
  /** When the last of its rooms was marked as a no-show. */
  noShowAt: number | null;
}

const ms = (at: ReturnType<typeof sql>) => sql`(extract(epoch from ${at}) * 1000)::float8`;

/** When the guest gave a card, on alias `i`; those from before 0043 only know when they came in. */
export const CARD_GIVEN = sql`coalesce(i.given_at, i.created_at)`;

const REPORT = sql`r.id, r.booking_id as "bookingId", r.kind, r.waived_fees as "waivedFees", r.state, r.answer, r.unsure, r.attempts,
  r.asked_by as "askedBy", ${ms(sql`r.asked_at`)} as "askedAt", ${ms(sql`r.try_at`)} as "tryAt", ${ms(sql`r.told_at`)} as "toldAt", ${ms(sql`r.other_card_by`)} as "otherCardBy"`;

const listOf = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );

export class DrizzleChannelReportRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  /** What was said about these bookings, the newest first. */
  async of(bookingIds: readonly string[]): Promise<ChannelReportRow[]> {
    if (bookingIds.length === 0) return [];
    return rawRows<ChannelReportRow>(
      this.tx,
      sql`select ${REPORT} from channel_report r where r.booking_id in (${listOf(bookingIds)}) order by r.asked_at desc, r.id desc`,
    );
  }

  async stays(bookingIds: readonly string[]): Promise<SoldStayRow[]> {
    if (bookingIds.length === 0) return [];
    return rawRows<SoldStayRow>(
      this.tx,
      sql`select b.id as "bookingId", b.property_id as "propertyId", p.title as "propertyTitle", p.timezone, b.channex_booking_id as "channexBookingId", b.ota_name as "otaName", b.status,
          b.arrival_date::text as "arrivalDate", b.departure_date::text as "departureDate", ${nobodyCameSql("b")} as "nobodyCame", ${ms(BOOKED_AT)} as "bookedAt",
          (select ${ms(sql`max(ss.no_show_at)`)} from stay_state ss where ss.booking_id = b.id and ss.state = 'no_show') as "noShowAt",
          (select count(*)::int from booking_room br join booking_room_day d on d.booking_room_id = br.id where br.booking_id = b.id) as "roomNights",
          -- the card a channel hands over for the guest to be charged with, not one of its own
          (select ${ms(sql`max(${CARD_GIVEN})`)} from payment_instrument i
            where i.booking_id = b.id and i.type = 'card' and i.customer_ref is null and b.payment_collect is distinct from 'ota') as "cardGivenAt"
        from booking b cross join lateral (select x.title, x.timezone from property x where x.id = b.property_id offset 0) p
        where b.id in (${listOf(bookingIds)})`,
    );
  }

  /** Holds the booking, so two people never tell the channel the same thing at the same moment. */
  async hold(bookingId: string): Promise<void> {
    await this.tx.execute(sql`select id from booking where id = ${bookingId} for update`);
  }

  async ask(i: {
    bookingId: string;
    report: BookingReport;
    by: string | null;
    at: string;
  }): Promise<string> {
    const id = Id.next();
    const waived = i.report.kind === "no_show" ? i.report.waivedFees : null;
    await this.tx.execute(sql`
      insert into channel_report (id, org_id, booking_id, kind, waived_fees, asked_by, asked_at, try_at)
      values (${id}, ${this.orgId}, ${i.bookingId}, ${i.report.kind}, ${waived}, ${i.by}, ${i.at}, ${i.at})`);
    return id;
  }

  /**
   * Takes a report that is due for one try, and nobody else gets it meanwhile. From here on nobody
   * knows whether the channel has heard it, until its answer is written down; `unsure` is what was
   * known before.
   */
  async claim(id: string, now: string, until: string): Promise<ChannelReportRow | null> {
    const [r] = await rawRows<ChannelReportRow>(
      this.tx,
      sql`with due as (
            select id, unsure from channel_report where id = ${id} and state = 'waiting' and try_at <= ${now} for update skip locked
          ), r as (
            update channel_report c set attempts = c.attempts + 1, unsure = true, try_at = ${until} from due where c.id = due.id
            returning c.id, c.booking_id, c.kind, c.waived_fees, c.state, c.answer, due.unsure, c.attempts, c.asked_by, c.asked_at, c.try_at, c.told_at, c.other_card_by
          ) select ${REPORT} from r`,
    );
    return r ?? null;
  }

  /** It could not be said now, or nobody knows whether it was heard: again at `at`. */
  async again(id: string, i: { at: string; unsure: boolean }): Promise<void> {
    await this.tx.execute(
      sql`update channel_report set try_at = ${i.at}, unsure = ${i.unsure} where id = ${id} and state = 'waiting'`,
    );
  }

  /** The channel has taken it in: whatever became of the report meanwhile, that is so. */
  async told(id: string, i: { at: string; otherCardBy: string | null }): Promise<void> {
    await this.tx.execute(
      sql`update channel_report set state = 'told', told_at = coalesce(told_at, ${i.at}), other_card_by = ${i.otherCardBy}, try_at = null, unsure = false, answer = null where id = ${id}`,
    );
  }

  async close(
    id: string,
    i: { state: "refused" | "late" | "dropped"; answer?: string; unsure: boolean },
  ): Promise<void> {
    await this.tx.execute(
      sql`update channel_report set state = ${i.state}, answer = ${i.answer ?? null}, unsure = ${i.unsure}, try_at = null where id = ${id} and state = 'waiting'`,
    );
  }

  /** Nobody has to be told any more what still waits about this booking. */
  async drop(bookingId: string, kind: ReportKind): Promise<void> {
    await this.tx.execute(
      sql`update channel_report set state = 'dropped', try_at = null where booking_id = ${bookingId} and kind = ${kind} and state = 'waiting'`,
    );
  }

  /** The bookings somebody may have to be reminded of: nobody came, or a channel was told something. */
  async toWatch(since: string): Promise<string[]> {
    const rows = await rawRows<{ id: string }>(
      this.tx,
      sql`select b.id from (
            select ss.booking_id as id from stay_state ss where ss.org_id = ${this.orgId} and ss.state = 'no_show'
            union select r.booking_id from channel_report r where r.org_id = ${this.orgId} and r.state in ('told', 'refused', 'late')
            offset 0) x
          cross join lateral (select o.id from booking o where o.id = x.id and o.status <> 'cancelled' and o.departure_date >= ${since} offset 0) b`,
    );
    return rows.map((r) => r.id);
  }
}

/**
 * The channel has cancelled the booking. What it may have heard of us was heard then, and what it
 * was going to be told is of no interest any more.
 */
export async function channelEnded(tx: Tx, bookingId: string, at: string): Promise<void> {
  await tx.execute(sql`
    update channel_report set state = case when unsure then 'told' else 'dropped' end, try_at = null, unsure = false,
      told_at = case when unsure then coalesce(told_at, ${at}) end, answer = null
    where booking_id = ${bookingId} and (state = 'waiting' or (unsure and state <> 'told'))`);
}
