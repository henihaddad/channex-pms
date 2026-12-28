import { and, eq, sql } from "drizzle-orm";
import { Id, type ChannelReportKind, type ChannelReportState, type ReportedStay } from "@pms/core";
import * as s from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";

/** One thing a channel was told about a booking, and what it said to that. */
export interface ChannelReport {
  id: string;
  kind: ChannelReportKind;
  state: ChannelReportState;
  waivedFees: boolean;
  error: string | null;
  /** When it was answered, or sent while no answer has come. */
  at: string;
}

const iso = (at: ReturnType<typeof sql>) =>
  sql`to_char(${at} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

/** What channels were told about bookings: no-shows and cards that do not work (spec 08 §8.4). */
export class DrizzleChannelReportRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  /** What decides whether a channel can be told something, with what it was told so far, latest first. */
  async stay(bookingId: string): Promise<
    | (Omit<ReportedStay, "reports"> & {
        /** Every room is marked as a no-show: a channel hears about the booking, not about a room. */
        absent: boolean;
        reports: ChannelReport[];
      })
    | null
  > {
    const [b] = await rawRows<Omit<ReportedStay, "reports"> & { absent: boolean }>(
      this.tx,
      sql`select b.ota_name as "otaName", b.status = 'cancelled' as cancelled, b.arrival_date::text as "arrivalDate", p.timezone,
            ${iso(sql`coalesce((select nullif(min(r.inserted_at), '')::timestamp at time zone 'UTC' from booking_revision r where r.booking_id = b.id), b.created_at)`)} as "bookedAt",
            coalesce((select sum(br.checkout_date - br.checkin_date) from booking_room br where br.booking_id = b.id), 0)::int as "roomNights",
            coalesce((select bool_and(coalesce(ss.state, 'expected') = 'no_show') from booking_room br left join stay_state ss on ss.booking_room_id = br.id
              where br.booking_id = b.id), false) as absent,
            (b.payment_collect is distinct from 'ota' and exists (select 1 from payment_instrument i where i.booking_id = b.id)) as "hasGuestCard"
          from booking b join property p on p.id = b.property_id where b.id = ${bookingId}`,
    );
    if (!b) return null;
    const reports = await rawRows<ChannelReport>(
      this.tx,
      sql`select id, kind, state, waived_fees as "waivedFees", error, ${iso(sql`coalesce(settled_at, reported_at)`)} as at
          from channel_report where booking_id = ${bookingId} order by reported_at desc, id desc`,
    );
    return { ...b, reports };
  }

  /** Write down what is about to be said; null when the same is already on its way or was accepted. */
  async add(r: {
    bookingId: string;
    kind: ChannelReportKind;
    waivedFees: boolean;
    by: string;
    at: string;
  }): Promise<string | null> {
    const [row] = await this.tx
      .insert(s.channelReport)
      .values({
        id: Id.next(),
        orgId: this.orgId,
        bookingId: r.bookingId,
        kind: r.kind,
        waivedFees: r.waivedFees,
        reportedBy: r.by,
        reportedAt: r.at,
      })
      .onConflictDoNothing()
      .returning({ id: s.channelReport.id });
    return row?.id ?? null;
  }

  /** A report nobody has answered yet, with the channel's own id of the booking. */
  async unsent(id: string): Promise<{
    remoteId: string;
    kind: ChannelReportKind;
    waivedFees: boolean;
    reportedAt: string;
  } | null> {
    const [r] = await rawRows<{
      remoteId: string;
      kind: ChannelReportKind;
      waivedFees: boolean;
      reportedAt: string;
    }>(
      this.tx,
      sql`select b.channex_booking_id as "remoteId", r.kind, r.waived_fees as "waivedFees", ${iso(sql`r.reported_at`)} as "reportedAt"
          from channel_report r join booking b on b.id = r.booking_id where r.id = ${id} and r.state = 'sending'`,
    );
    return r ?? null;
  }

  async settle(
    id: string,
    state: Exclude<ChannelReportState, "sending">,
    at: string,
    error: string | null = null,
  ): Promise<void> {
    await this.tx
      .update(s.channelReport)
      .set({ state, error, settledAt: at })
      .where(and(eq(s.channelReport.id, id), eq(s.channelReport.state, "sending")));
  }
}
