import { eq, sql, type SQL } from "drizzle-orm";
import type { IssueSeverity, IssueState } from "@pms/core";
import * as s from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";
import { comesSql } from "./absent.js";

/** A repair as the maintenance page shows it, to whoever runs the board and to whoever does it. */
export interface IssueRow {
  id: string;
  propertyId: string;
  propertyTitle: string;
  address: Record<string, string>;
  currency: string;
  unitId: string | null;
  /** The room of a house with several; null where the listing is one place. */
  unitName: string | null;
  severity: IssueSeverity;
  category: string;
  description: string;
  state: IssueState;
  blocksAvailability: boolean;
  reportedVia: string;
  createdAt: string;
  closedAt: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  vendor: string | null;
  costMinor: number | null;
  outcome: string | null;
  /** The owner pays: settled when it is done. */
  rebillToOwner: boolean;
  /** The expense its cost became. */
  ownerExpenseId: string | null;
  /** The listing belongs to an owner with an agreement; and whether that one lets them pay repairs. */
  owned: boolean;
  ownerPaysRepairs: boolean;
  /** Somebody slept there last night and stays: until this day. */
  guestUntil: string | null;
  /** The next day somebody arrives, and whether that is today, where the listing is. */
  nextArrival: string | null;
  arrivesToday: boolean;
  /** The listing is one place, so nobody there means that it is empty. A hotel gives rooms out late. */
  onePlace: boolean;
}

export interface IssueFilter {
  /** Only what this person was given. */
  assigneeId?: string;
  /** Those done since then as well; without it only what is still to do. */
  closedSince?: string;
}

/** Repairs (spec 08 §8.8): what is wrong where, who has it, what was done and what it cost. */
export class DrizzleMaintenanceRepository {
  constructor(private readonly tx: Tx) {}

  /** `now`: an ISO instant; "today" is the day it is where the listing is. */
  private select(now: string, which: SQL, limit: SQL = sql``): Promise<IssueRow[]> {
    return rawRows<IssueRow>(
      this.tx,
      sql`select i.id, i.property_id as "propertyId", p.title as "propertyTitle", p.address, p.currency,
          i.unit_id as "unitId", case when not u.is_system_managed then u.name end as "unitName", i.severity, i.category, i.description, i.state,
          i.blocks_availability as "blocksAvailability", i.reported_via as "reportedVia",
          i.created_at::text as "createdAt", i.closed_at::text as "closedAt",
          i.assignee_id as "assigneeId", who.name as "assigneeName", i.vendor,
          i.cost_minor::float8 as "costMinor", i.outcome,
          i.rebill_to_owner as "rebillToOwner", i.owner_expense_id as "ownerExpenseId",
          deal.id is not null as owned,
          coalesce(deal.deductibles->'maintenance'->>'kind', 'at_cost') <> 'absorbed' as "ownerPaysRepairs",
          stay.until as "guestUntil", stay.next as "nextArrival",
          coalesce(stay.next = d.today::text, false) as "arrivesToday",
          coalesce(u.is_system_managed, false) as "onePlace"
        from maintenance_issue i
        join property p on p.id = i.property_id
        cross join lateral (select (${now}::timestamptz at time zone p.timezone)::date as today) d
        -- an owner reports about their house, not about a unit of it: it is the one there is
        left join unit u on u.id = coalesce(i.unit_id, (select (array_agg(o.id))[1] from unit o
          where o.property_id = i.property_id and o.archived_at is null having count(*) = 1))
        left join "user" who on who.id = i.assignee_id
        left join lateral (
          select a.id, a.deductibles from owner_agreement a
          where a.property_id = i.property_id and a.effective_from <= d.today
            and (a.effective_to is null or a.effective_to > d.today)
          order by a.effective_from desc limit 1
        ) deal on true
        left join lateral (
          select (max(z.departs) filter (where z.arrives < d.today))::text as until,
            (min(z.arrives) filter (where z.arrives >= d.today))::text as next
          from (
            select b.arrival_date as arrives, b.departure_date as departs
              from booking b join booking_room br on br.booking_id = b.id
              where b.property_id = i.property_id and b.departure_date > d.today
                and b.status <> 'cancelled' and ${comesSql()}
                and coalesce(br.assigned_unit_id, case when u.is_system_managed then u.id end) = u.id
            union all
            -- the same rooms, sold through another listing (spec 06 §6.2a)
            select b.arrival_date, b.departure_date from room_type_part x
              join room_type r on r.id = case when x.whole_id = u.room_type_id then x.part_id else x.whole_id end
              join booking b on b.property_id = r.property_id and b.departure_date > d.today and b.status <> 'cancelled'
              join booking_room br on br.booking_id = b.id and br.room_type_id = r.id and ${comesSql()}
              where u.room_type_id in (x.whole_id, x.part_id)
          ) z
        ) stay on i.state <> 'closed'
        where ${which}
        order by i.state = 'closed', i.closed_at desc nulls last,
          case i.severity when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end,
          i.created_at desc, i.id ${limit}`,
    );
  }

  /** What is to do first, most urgent on top; then what was done, the latest first. */
  list(now: string, f: IssueFilter = {}): Promise<IssueRow[]> {
    const open = f.closedSince
      ? sql`(i.state <> 'closed' or i.closed_at >= ${f.closedSince}::timestamptz)`
      : sql`i.state <> 'closed'`;
    return this.select(
      now,
      f.assigneeId ? sql`${open} and i.assignee_id = ${f.assigneeId}` : open,
      sql`limit 500`,
    );
  }

  async one(id: string, now: string): Promise<IssueRow | null> {
    const [row] = await this.select(now, sql`i.id = ${id}`);
    return row ?? null;
  }

  /** Nobody else changes it until the transaction ends: its cost becomes one expense, not two. */
  async lock(id: string): Promise<void> {
    await this.tx.execute(sql`select id from maintenance_issue where id = ${id} for update`);
  }

  async change(
    id: string,
    patch: Partial<{
      state: IssueState;
      assigneeId: string | null;
      vendor: string | null;
      costMinor: number | null;
      outcome: string | null;
      rebillToOwner: boolean;
    }>,
  ): Promise<void> {
    const closed =
      patch.state === undefined
        ? {}
        : { closedAt: patch.state === "closed" ? sql`coalesce(closed_at, now())` : null };
    await this.tx
      .update(s.maintenanceIssue)
      .set({ ...patch, ...closed })
      .where(eq(s.maintenanceIssue.id, id));
  }
}
