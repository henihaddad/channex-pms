import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import {
  folioBalance,
  Id,
  invoiceNumber,
  nightCharge,
  planDailyClose,
  type FolioLine,
  type FolioLineKind,
  type Payment,
  type PaymentMethod,
} from "@pms/core";
import * as s from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";
import { balanceSql } from "./booking-money.js";

export interface FolioView {
  id: string;
  bookingId: string | null;
  propertyId: string;
  label: string;
  currency: string;
  state: string;
  lines: Array<FolioLine & { invoiceId: string | null }>;
  payments: Payment[];
  invoices: Array<{
    id: string;
    number: string;
    kind: string;
    totalMinor: number;
    issuedAt: string;
  }>;
  balance: ReturnType<typeof folioBalance>;
}

/** A line that is posted by rule: whatever else is ever posted under its key corrects it. */
type KeyedLine = Omit<FolioLine, "id"> & { postingKey: string };

/** Folio line `alias` was posted under `key`, or corrects what was. */
const under = (key: SQL, alias = "l") => {
  const at = sql.raw(alias);
  return sql`(${at}.posting_key = ${key} or starts_with(${at}.posting_key, ${key} || '#'))`;
};

/** Folios, charges, payments, deposits, gapless invoices and the daily close (spec 08 §8.9). */
export class DrizzleBillingRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  async ensureFolio(bookingId: string): Promise<string> {
    const [existing] = await this.tx
      .select({ id: s.folio.id })
      .from(s.folio)
      .where(and(eq(s.folio.bookingId, bookingId), eq(s.folio.label, "Main")))
      .limit(1);
    if (existing) return existing.id;
    const [b] = await this.tx
      .select({ propertyId: s.booking.propertyId, currency: s.booking.currency })
      .from(s.booking)
      .where(eq(s.booking.id, bookingId))
      .limit(1);
    if (!b) throw new RangeError("booking not found");
    const id = Id.next();
    await this.tx
      .insert(s.folio)
      .values({ id, orgId: this.orgId, propertyId: b.propertyId, bookingId, currency: b.currency });
    return id;
  }
  async splitFolio(bookingId: string, label: string): Promise<string> {
    const main = await this.ensureFolio(bookingId);
    const [f] = await this.tx.select().from(s.folio).where(eq(s.folio.id, main)).limit(1);
    const id = Id.next();
    await this.tx.insert(s.folio).values({
      id,
      orgId: this.orgId,
      propertyId: f!.propertyId,
      bookingId,
      label,
      currency: f!.currency,
    });
    return id;
  }
  async folio(id: string): Promise<FolioView | null> {
    const [f] = await this.tx.select().from(s.folio).where(eq(s.folio.id, id)).limit(1);
    if (!f) return null;
    const lines = await this.tx
      .select()
      .from(s.folioLine)
      .where(eq(s.folioLine.folioId, id))
      .orderBy(asc(s.folioLine.date), asc(s.folioLine.createdAt));
    const payments = await this.tx
      .select()
      .from(s.payment)
      .where(eq(s.payment.folioId, id))
      .orderBy(asc(s.payment.receivedAt));
    const invoices = await this.tx
      .select()
      .from(s.invoice)
      .where(eq(s.invoice.folioId, id))
      .orderBy(asc(s.invoice.issuedAt));
    const l = lines.map((x) => ({
      id: x.id as Id,
      kind: x.kind as FolioLineKind,
      description: x.description,
      date: x.date,
      amountMinor: x.amountMinor,
      ...(x.postingKey ? { postingKey: x.postingKey } : {}),
      invoiceId: x.invoiceId,
    }));
    const p = payments.map((x) => ({
      id: x.id as Id,
      method: x.method as PaymentMethod,
      amountMinor: x.amountMinor,
      receivedAt: x.receivedAt,
      state: x.state as Payment["state"],
      ...(x.reason ? { reason: x.reason } : {}),
      ...(x.refundOf ? { refundOf: x.refundOf as Id } : {}),
      ...(x.providerRef ? { providerRef: x.providerRef } : {}),
    }));
    return {
      id: f.id,
      bookingId: f.bookingId,
      propertyId: f.propertyId,
      label: f.label,
      currency: f.currency,
      state: f.state,
      lines: l,
      payments: p,
      invoices: invoices.map((i) => ({
        id: i.id,
        number: i.number,
        kind: i.kind,
        totalMinor: i.totalMinor,
        issuedAt: i.issuedAt,
      })),
      balance: folioBalance(l, p),
    };
  }
  async foliosForBooking(bookingId: string): Promise<FolioView[]> {
    await this.ensureFolio(bookingId);
    const rows = await this.tx
      .select({ id: s.folio.id })
      .from(s.folio)
      .where(eq(s.folio.bookingId, bookingId))
      .orderBy(asc(s.folio.createdAt));
    const out: FolioView[] = [];
    for (const r of rows) out.push((await this.folio(r.id))!);
    return out;
  }
  async addLine(
    folioId: string,
    line: Omit<FolioLine, "id"> & { id?: Id },
    createdBy?: string,
  ): Promise<string> {
    const id = line.id ?? Id.next();
    await this.tx
      .insert(s.folioLine)
      .values({
        id,
        orgId: this.orgId,
        folioId,
        kind: line.kind,
        description: line.description,
        date: line.date,
        amountMinor: line.amountMinor,
        postingKey: line.postingKey ?? null,
        createdBy: createdBy ?? null,
      })
      .onConflictDoNothing();
    return id;
  }
  /**
   * Makes everything posted under the line's key add up to its amount: with that line the first
   * time, afterwards with one for the difference, dated today, because what stands on a bill is
   * never changed. Nothing is written when it adds up already. The caller holds the booking.
   */
  async chargeExactly(
    bookingId: string,
    line: KeyedLine,
    o: { today: string; by: string; /** Where the first line goes. */ folioId?: string },
  ): Promise<void> {
    const key = line.postingKey;
    const posted = await rawRows<{ folioId: string; amountMinor: number }>(
      this.tx,
      sql`select l.folio_id as "folioId", l.amount_minor as "amountMinor" from folio_line l join folio f on f.id = l.folio_id
          where f.booking_id = ${bookingId} and ${under(sql`${key}::text`)} order by l.id`,
    );
    const missing = line.amountMinor - posted.reduce((n, p) => n + p.amountMinor, 0);
    if (missing === 0) return;
    const last = posted.at(-1);
    await this.addLine(
      last?.folioId ?? o.folioId ?? (await this.ensureFolio(bookingId)),
      last
        ? {
            ...line,
            amountMinor: missing,
            date: o.today,
            postingKey: `${key}#${String(posted.length + 1)}`,
          }
        : line,
      o.by,
    );
  }

  /** The nights of a room that the daily close has posted, each with what is still charged for it. */
  async postedNights(bookingId: string, bookingRoomId: string): Promise<KeyedLine[]> {
    const rows = await rawRows<Omit<KeyedLine, "kind">>(
      this.tx,
      sql`select split_part(l.posting_key, '#', 1) as "postingKey", min(l.date)::text as date, min(l.description) as description,
            sum(l.amount_minor)::float8 as "amountMinor"
          from folio_line l join folio f on f.id = l.folio_id
          where f.booking_id = ${bookingId} and starts_with(l.posting_key, ${`room:${bookingRoomId}:`})
          group by 1 order by 1`,
    );
    return rows.map((r) => ({ ...r, kind: "room" }));
  }

  /** Nobody slept there: the nights of the room that are on the bill come off again. */
  async takeOffNights(
    bookingId: string,
    bookingRoomId: string,
    o: { today: string; by: string },
  ): Promise<void> {
    for (const night of await this.postedNights(bookingId, bookingRoomId))
      await this.chargeExactly(bookingId, { ...night, amountMinor: 0 }, o);
  }

  /** The nights of a room that the daily close has gone past, as it posts them. */
  async closedNights(bookingRoomId: string): Promise<KeyedLine[]> {
    const nights = await rawRows<{ date: string; amountMinor: number; description: string }>(
      this.tx,
      sql`select d.date::text, d.amount_minor as "amountMinor", coalesce(rt.title, 'Room') as description
          from booking_room_day d left join room_type rt on rt.id = d.room_type_id
          where d.booking_room_id = ${bookingRoomId}
            and d.date <= (select max(c.business_date) from daily_close c where c.property_id = d.property_id)
          order by d.date`,
    );
    return nights.map((n) => nightCharge({ ...n, bookingRoomId }));
  }

  /** The guest is there after all: the nights so far are on the bill, each at its price. */
  async putOnNights(
    bookingId: string,
    bookingRoomId: string,
    o: { today: string; by: string },
  ): Promise<void> {
    for (const night of await this.closedNights(bookingRoomId))
      await this.chargeExactly(bookingId, night, o);
  }

  /** What is on the bill under every key that starts like this. */
  async sumUnder(bookingId: string, start: string): Promise<number> {
    const [r] = await rawRows<{ minor: number }>(
      this.tx,
      sql`select coalesce(sum(l.amount_minor), 0)::float8 as minor from folio_line l join folio f on f.id = l.folio_id
          where f.booking_id = ${bookingId} and starts_with(l.posting_key, ${start})`,
    );
    return r!.minor;
  }

  async transferLine(lineId: string, toFolioId: string): Promise<void> {
    await this.tx.update(s.folioLine).set({ folioId: toFolioId }).where(eq(s.folioLine.id, lineId));
  }
  async addPayment(
    folioId: string,
    p: {
      method: PaymentMethod;
      amountMinor: number;
      state?: Payment["state"];
      reason?: string;
      providerRef?: string;
      /** The payment this one gives money back from; the amount is then negative. */
      refundOf?: string;
      /** When it came in; now when left out. */
      receivedAt?: string;
    },
    createdBy?: string,
  ): Promise<string> {
    const id = Id.next();
    await this.tx.insert(s.payment).values({
      id,
      orgId: this.orgId,
      folioId,
      method: p.method,
      amountMinor: p.amountMinor,
      state: p.state ?? "captured",
      reason: p.reason ?? null,
      providerRef: p.providerRef ?? null,
      refundOf: p.refundOf ?? null,
      createdBy: createdBy ?? null,
      ...(p.receivedAt ? { receivedAt: p.receivedAt } : {}),
    });
    return id;
  }
  async setPaymentState(id: string, state: Payment["state"], reason: string): Promise<void> {
    await this.tx.update(s.payment).set({ state, reason }).where(eq(s.payment.id, id));
  }

  /**
   * The extras, taxes, discounts and supplements of a stay that comes to nothing. What a guest who
   * was here had before today stays on their bill; the fee, damage and what was already corrected
   * are never in it.
   */
  private async unusedLines(bookingId: string, today: string) {
    return rawRows<{
      id: string;
      folio_id: string;
      kind: FolioLineKind;
      description: string;
      amount_minor: number;
    }>(
      this.tx,
      sql`select l.id, l.folio_id, l.kind, l.description, l.amount_minor
          from folio_line l join folio f on f.id = l.folio_id
          where f.booking_id = ${bookingId}
            and l.kind in ('extra', 'tax', 'tourist_tax', 'cleaning_fee', 'adjustment')
            and l.posting_key is null and l.amount_minor <> 0
            and (l.date >= ${today}::date or not exists (
              select 1 from stay_state ss
              where ss.booking_id = f.booking_id and ss.state in ('checked_in', 'checked_out')))
            -- taken off once, and not put back since
            and coalesce((select sum(r.amount_minor) from folio_line r join folio rf on rf.id = r.folio_id
              where rf.booking_id = f.booking_id and ${under(sql`'cancelled:' || l.id::text`, "r")}), 0) = 0`,
    );
  }

  /**
   * What `reverseUnused` would take off the bill, for a page that says so before anybody cancels.
   * `adjustmentsMinor` is the part of it that changed the price of the stay itself.
   */
  async unused(
    bookingId: string,
    today: string,
  ): Promise<{ minor: number; adjustmentsMinor: number }> {
    const rows = await this.unusedLines(bookingId, today);
    const sum = (of: typeof rows) => of.reduce((n, l) => n + Number(l.amount_minor), 0);
    return {
      minor: sum(rows),
      adjustmentsMinor: sum(rows.filter((l) => l.kind === "adjustment")),
    };
  }

  /**
   * A cancelled stay is not charged for what it never had (spec 10 §10.6): each extra, tax and
   * discount gets a line that takes it off again. Keyed by the line it reverses, so running it twice
   * changes nothing.
   */
  async reverseUnused(bookingId: string, today: string): Promise<number> {
    const rows = await this.unusedLines(bookingId, today);
    for (const l of rows)
      await this.chargeExactly(
        bookingId,
        {
          kind: l.kind,
          description: l.description,
          date: today,
          amountMinor: -Number(l.amount_minor),
          postingKey: `cancelled:${l.id}`,
        },
        { today, by: "cancellation", folioId: l.folio_id },
      );
    return rows.length;
  }

  /** The guest comes after all: what `reverseUnused` took off the bill is on it again. */
  async bringBackUnused(bookingId: string, o: { today: string; by: string }): Promise<void> {
    const off = await rawRows<Omit<KeyedLine, "amountMinor">>(
      this.tx,
      sql`select split_part(l.posting_key, '#', 1) as "postingKey", min(l.kind) as kind, min(l.description) as description, min(l.date)::text as date
          from folio_line l join folio f on f.id = l.folio_id
          where f.booking_id = ${bookingId} and starts_with(l.posting_key, 'cancelled:')
          group by 1 having sum(l.amount_minor) <> 0 order by 1`,
    );
    for (const line of off) await this.chargeExactly(bookingId, { ...line, amountMinor: 0 }, o);
  }

  /** Gapless numbering: lock the sequence row for the property and year, then stamp the lines (spec 08 §8.9). */
  async issueInvoice(
    folioId: string,
    opts: {
      kind?: "invoice" | "credit_note";
      creditsInvoiceId?: string;
      issuedBy?: string;
      prefix?: string;
      year: number;
    },
  ): Promise<{ id: string; number: string; totalMinor: number }> {
    const f = await this.folio(folioId);
    if (!f) throw new RangeError("folio not found");
    const open = f.lines.filter((l) => !l.invoiceId);
    if (open.length === 0) throw new RangeError("nothing to invoice");
    const prefix = opts.prefix ?? "INV";
    await this.tx.execute(
      sql`insert into invoice_sequence (org_id, property_id, year, prefix, last_seq) values (${this.orgId}, ${f.propertyId}, ${opts.year}, ${prefix}, 0) on conflict (property_id, year) do nothing`,
    );
    const [seq] = await rawRows<{ last_seq: number; prefix: string }>(
      this.tx,
      sql`select last_seq, prefix from invoice_sequence where property_id = ${f.propertyId} and year = ${opts.year} for update`,
    );
    const next = (seq?.last_seq ?? 0) + 1;
    await this.tx.execute(
      sql`update invoice_sequence set last_seq = ${next} where property_id = ${f.propertyId} and year = ${opts.year}`,
    );
    const number = invoiceNumber(seq?.prefix ?? prefix, opts.year, next);
    const id = Id.next();
    const totalMinor = open.reduce((a, l) => a + l.amountMinor, 0);
    await this.tx.insert(s.invoice).values({
      id,
      orgId: this.orgId,
      propertyId: f.propertyId,
      folioId,
      number,
      kind: opts.kind ?? "invoice",
      currency: f.currency,
      totalMinor,
      issuedBy: opts.issuedBy ?? null,
      creditsInvoiceId: opts.creditsInvoiceId ?? null,
    });
    for (const l of open)
      await this.tx.update(s.folioLine).set({ invoiceId: id }).where(eq(s.folioLine.id, l.id));
    return { id, number, totalMinor };
  }

  /** Daily close for one property and business date; re-running posts nothing twice. */
  async closeDay(
    propertyId: string,
    businessDate: string,
  ): Promise<{
    postedLines: number;
    flagged: Array<{ bookingId: string; balanceMinor: number }>;
    runs: number;
  }> {
    const nights = await rawRows<{
      bookingRoomId: string;
      bookingId: string;
      date: string;
      amountMinor: number;
      description: string;
    }>(
      this.tx,
      sql`select d.booking_room_id as "bookingRoomId", br.booking_id as "bookingId", d.date::text, d.amount_minor as "amountMinor", coalesce(rt.title, 'Room') as description
        from booking_room_day d join booking_room br on br.id = d.booking_room_id left join room_type rt on rt.id = d.room_type_id
        where d.property_id = ${propertyId} and d.date = ${businessDate} and d.status = 'confirmed'`,
    );
    const existing = await rawRows<{ posting_key: string }>(
      this.tx,
      sql`select l.posting_key from folio_line l join folio f on f.id = l.folio_id where f.property_id = ${propertyId} and l.posting_key is not null and l.date = ${businessDate}`,
    );
    const departed = await rawRows<{ bookingId: string; balanceMinor: number }>(
      this.tx,
      // what the channel collected is not missing here: the same balance the reservation shows
      sql`select b.id as "bookingId", ${balanceSql()}::bigint as "balanceMinor"
        from booking b where b.property_id = ${propertyId} and b.departure_date = ${businessDate} and b.status <> 'cancelled'`,
    );
    const plan = planDailyClose({
      businessDate,
      nights,
      existingPostingKeys: new Set(existing.map((e) => e.posting_key)),
      departedUnbalanced: departed.map((d) => ({
        bookingId: d.bookingId,
        balanceMinor: Number(d.balanceMinor),
      })),
    });
    for (const p of plan.postings)
      await this.addLine(await this.ensureFolio(p.bookingId), p.line, "daily_close");
    const [prev] = await this.tx
      .select({ runs: s.dailyClose.runs })
      .from(s.dailyClose)
      .where(
        and(eq(s.dailyClose.propertyId, propertyId), eq(s.dailyClose.businessDate, businessDate)),
      )
      .limit(1);
    const runs = (prev?.runs ?? 0) + 1;
    await this.tx
      .insert(s.dailyClose)
      .values({
        orgId: this.orgId,
        propertyId,
        businessDate,
        postedLines: plan.postings.length,
        flaggedFolios: plan.flags,
        runs,
      })
      .onConflictDoUpdate({
        target: [s.dailyClose.propertyId, s.dailyClose.businessDate],
        set: {
          postedLines: sql`daily_close.posted_lines + ${plan.postings.length}`,
          flaggedFolios: plan.flags,
          runs,
          closedAt: sql`now()`,
        },
      });
    return { postedLines: plan.postings.length, flagged: plan.flags, runs };
  }
  async lastClose(propertyId: string): Promise<string | null> {
    const [r] = await rawRows<{ d: string | null }>(
      this.tx,
      sql`select max(business_date)::text as d from daily_close where property_id = ${propertyId}`,
    );
    return r?.d ?? null;
  }
}
