import { sql } from "drizzle-orm";
import {
  billedNights,
  Id,
  type EarlierCorrection,
  type SentStatement,
  type StatementAdjustment,
  type StatementExpense,
  type StatementSegmentSummary,
} from "@pms/core";
import * as s from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";

/** A line somebody of the team wrote for the owner's next statement. */
export interface WrittenLine {
  id: string;
  text: string;
  /** Above zero for the owner, below zero at the owner's expense. */
  amountMinor: number;
  currency: string;
  /** The draft it stands on; null while there is none. */
  statementId: string | null;
  originStatementId: string | null;
}

/**
 * What a statement has to put right of earlier ones (spec 17 §17.2, STMT-4 and STMT-10): the sent
 * statements as they went out, what later ones corrected already, expenses approved after their month
 * was closed, and lines written by hand.
 */
export class DrizzleOwnerCorrectionsRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  /** Every statement of the agreement an owner has seen, with the nights it paid for. */
  async sent(agreementKey: string): Promise<SentStatement[]> {
    const statements = await rawRows<{
      id: string;
      from: string;
      to: string;
      segments: StatementSegmentSummary[];
    }>(
      this.tx,
      sql`select id, period_from::text as "from", period_to::text as "to", segments from owner_statement
          where org_id = ${this.orgId} and agreement_key = ${agreementKey} and state in ('sent', 'paid')
          order by period_from`,
    );
    const lines = await rawRows<{
      statementId: string;
      kind: string;
      date: string;
      description: string;
      amountMinor: number;
      bookingId: string;
    }>(
      this.tx,
      sql`select l.statement_id as "statementId", l.kind, l.date::text, l.description,
            l.amount_minor as "amountMinor", l.booking_id as "bookingId"
          from owner_statement_line l join owner_statement st on st.id = l.statement_id
          where st.org_id = ${this.orgId} and st.agreement_key = ${agreementKey} and st.state in ('sent', 'paid')
            and l.kind in ('booking_revenue', 'ota_commission', 'withheld_tax', 'cleaning')
          order by l.statement_id, l.seq`,
    );
    const by = new Map<string, typeof lines>();
    for (const l of lines) by.set(l.statementId, [...(by.get(l.statementId) ?? []), l]);
    return statements.map((st) => ({
      id: st.id,
      period: { from: st.from, to: st.to },
      segments: st.segments,
      nights: billedNights(
        (by.get(st.id) ?? []).map((l) => ({
          ...l,
          amountMinor: Number(l.amountMinor),
          basis: {},
        })),
      ),
    }));
  }

  /** What other statements of the agreement put right already, in the order they did. */
  async corrected(agreementKey: string, except: string | null): Promise<EarlierCorrection[]> {
    const rows = await rawRows<EarlierCorrection>(
      this.tx,
      sql`select l.basis->>'originStatementId' as "statementId", l.booking_id as "bookingId",
            l.amount_minor as "amountMinor", l.description
          from owner_statement_line l join owner_statement st on st.id = l.statement_id
          where st.org_id = ${this.orgId} and st.agreement_key = ${agreementKey} and st.state <> 'void'
            and l.kind = 'adjustment' and l.basis->>'kind' = 'restatement'
            and st.id is distinct from ${except}::uuid
          order by st.period_from, l.seq`,
    );
    return rows.map((r) => ({ ...r, amountMinor: Number(r.amountMinor) }));
  }

  /**
   * Approved expenses that no statement carries although the one of their month has gone out: they were
   * approved, or written down, too late for it.
   */
  async lateExpenses(
    agreementKey: string,
    home: { propertyId: string; unitIds: string[] | null; before: string },
    draftId: string | null,
  ): Promise<StatementExpense[]> {
    const units = home.unitIds?.length
      ? sql`and (e.unit_id is null or e.unit_id = any(${`{${home.unitIds.join(",")}}`}::uuid[]))`
      : sql``;
    const rows = await rawRows<StatementExpense>(
      this.tx,
      sql`select e.id, e.date::text, e.category, e.description, e.amount_minor as "amountMinor", e.vendor,
            exists (select 1 from expense_receipt r where r.expense_id = e.id) as "hasReceipt"
          from owner_expense e
          where e.org_id = ${this.orgId} and e.property_id = ${home.propertyId} and e.state = 'approved' and e.rebillable
            and e.date < ${home.before} and (e.statement_id is null or e.statement_id = ${draftId}::uuid) ${units}
            and exists (select 1 from owner_statement st where st.agreement_key = ${agreementKey}
              and st.state in ('sent', 'paid') and e.date >= st.period_from and e.date < st.period_to)
          order by e.date, e.id`,
    );
    return rows.map((r) => ({ ...r, amountMinor: Number(r.amountMinor) }));
  }

  private async lines(agreementKey: string, where = sql``): Promise<WrittenLine[]> {
    const rows = await rawRows<WrittenLine>(
      this.tx,
      sql`select id, text, amount_minor as "amountMinor", currency, statement_id as "statementId",
            origin_statement_id as "originStatementId"
          from owner_adjustment where org_id = ${this.orgId} and agreement_key = ${agreementKey} ${where}
          order by created_at, id`,
    );
    return rows.map((r) => ({ ...r, amountMinor: Number(r.amountMinor) }));
  }

  /** Lines written by hand that are on no statement yet, or on this draft. */
  written(agreementKey: string, draftId: string | null): Promise<WrittenLine[]> {
    return this.lines(
      agreementKey,
      sql`and (statement_id is null or statement_id = ${draftId}::uuid)`,
    );
  }

  async write(line: {
    agreementKey: string;
    originStatementId: string | null;
    text: string;
    amountMinor: number;
    currency: string;
    by: string;
  }): Promise<string> {
    const id = Id.next();
    const { by, ...v } = line;
    await this.tx.insert(s.ownerAdjustment).values({ id, orgId: this.orgId, ...v, writtenBy: by });
    return id;
  }

  /** Takes a line away again, unless an approved or a sent statement stands on it. */
  async takeBack(id: string): Promise<string | null> {
    const [r] = await rawRows<{ agreementKey: string }>(
      this.tx,
      sql`delete from owner_adjustment a where a.id = ${id} and a.org_id = ${this.orgId}
            and not exists (select 1 from owner_statement st where st.id = a.statement_id and st.state <> 'draft')
          returning a.agreement_key as "agreementKey"`,
    );
    return r?.agreementKey ?? null;
  }

  /** The draft now stands on these lines and on no others. */
  async standOn(statementId: string, ids: readonly string[]): Promise<void> {
    await this.tx.execute(
      sql`update owner_adjustment set statement_id = case when id = any(${`{${ids.join(",")}}`}::uuid[]) then ${statementId}::uuid end
          where org_id = ${this.orgId} and (statement_id = ${statementId} or id = any(${`{${ids.join(",")}}`}::uuid[]))`,
    );
  }
}

/** A line written by hand, as the statement takes it. */
export const asAdjustment = (w: WrittenLine, date: string): StatementAdjustment => ({
  id: w.id,
  kind: "manual",
  date,
  description: w.text,
  amountMinor: w.amountMinor,
  originStatementId: w.originStatementId,
  originBookingId: null,
});
