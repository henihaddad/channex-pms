import { SYSTEM_ROLE_TABLE } from "@pms/authz";
import type { Repair } from "@pms/core";
import { and, eq, sql } from "drizzle-orm";
import * as s from "../schema/index.js";
import { dayThere } from "../moments.js";
import { rawRows, type Tx } from "../tenant.js";

/** What became of the bill that was made of a repair for the owner; "kept" when it is not theirs to pay after all. */
export type RepairBill = "submitted" | "approved" | "rejected" | "kept" | "on_statement";

export interface RepairRow extends Repair {
  id: string;
  propertyId: string;
  propertyTitle: string;
  unitId: string | null;
  unitName: string | null;
  /** The only unit of its listing, so its name says nothing more. */
  oneUnit: boolean;
  address: Record<string, string>;
  currency: string;
  severity: string;
  category: string;
  description: string;
  photos: string[];
  reportedVia: string;
  createdOn: string;
  closedOn: string | null;
  assigneeName: string | null;
  /** Whose home it is today, and whether they pay for repairs by their agreement. */
  owner: { name: string; pays: boolean } | null;
  bill: RepairBill | null;
  /** Nights that were closed for it and are not over. */
  closedNights: { blockId: string; until: string } | null;
  /** Whoever sleeps there from today on: guests, also those of other sites, and the owner. */
  stays: Array<{ from: string; to: string }>;
}

export interface RepairPerson {
  id: string;
  name: string;
  /** Repairs are what they do here. */
  technician: boolean;
}

/** The people a repair can be given to: whoever may say how it goes. */
const REPAIR_ROLES = Object.entries(SYSTEM_ROLE_TABLE)
  .filter(([, role]) => role.allow.has("maintenance:update"))
  .map(([key]) => key);

const BILL = sql`case when e.statement_id is not null then 'on_statement'
  when not e.rebillable and e.state <> 'rejected' then 'kept' else e.state end`;

/** Problems to be solved in the homes, and what they cost (spec 08 §8.8). */
export class DrizzleMaintenanceRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  /** Those to do, the urgent and the oldest first, or the last hundred that are done. */
  async list(o: {
    done: boolean;
    today: string;
    /** Only what this person was given. */
    assigneeId?: string;
  }): Promise<RepairRow[]> {
    return rawRows<RepairRow>(
      this.tx,
      sql`select i.id, i.property_id as "propertyId", p.title as "propertyTitle", i.unit_id as "unitId", u.name as "unitName",
            one.unit as "oneUnit", p.address, p.currency, i.severity, i.category, i.description, i.photos, i.state,
            i.reported_via as "reportedVia", ${dayThere(sql`i.created_at`)}::text as "createdOn",
            ${dayThere(sql`i.closed_at`)}::text as "closedOn",
            i.assignee_id as "assigneeId", a.name as "assigneeName", i.vendor, i.cost_minor::float8 as "costMinor",
            i.rebill_to_owner as "rebillToOwner",
            case when own.name is not null then jsonb_build_object('name', own.name, 'pays', own.pays) end as owner,
            ${BILL} as bill, nights."closedNights", coalesce(there.stays, '[]'::jsonb) as stays
          from maintenance_issue i
            join property p on p.id = i.property_id
            left join unit u on u.id = i.unit_id
            left join "user" a on a.id = i.assignee_id
            left join owner_expense e on e.id = i.owner_expense_id
            cross join lateral (select count(*) = 1 as unit from unit x where x.property_id = i.property_id and x.archived_at is null) one
            left join lateral (select o.name, coalesce(g.deductibles->'maintenance'->>'kind', 'at_cost') <> 'absorbed' as pays
              from owner_agreement g join owner o on o.id = g.owner_id
              where g.property_id = i.property_id
                and g.effective_from <= ${o.today} and (g.effective_to is null or g.effective_to > ${o.today})
                and (g.unit_ids is null or jsonb_typeof(g.unit_ids) = 'null' or g.unit_ids @> to_jsonb(i.unit_id::text))
              order by g.effective_from desc limit 1) own on true
            left join lateral (select jsonb_build_object('blockId', k.id, 'until', k.date_to) as "closedNights"
              from unit_block k where k.maintenance_issue_id = i.id and k.cancelled_at is null and k.date_to > ${o.today}
              order by k.date_to desc limit 1) nights on true
            left join lateral (select jsonb_agg(jsonb_build_object('from', x.a, 'to', x.b)) as stays from (
              select r.checkin_date as a, r.checkout_date as b from booking_room r join booking b on b.id = r.booking_id
                where b.property_id = i.property_id and b.status <> 'cancelled' and r.checkout_date > ${o.today}
                  and (one.unit or r.assigned_unit_id = i.unit_id)
              union all
              select k.date_from, k.date_to from unit_block k
                where k.property_id = i.property_id and k.cancelled_at is null and k.date_to > ${o.today}
                  and k.reason not in ('maintenance', 'renovation', 'staff') and (one.unit or k.unit_id = i.unit_id)) x) there on true
          where i.org_id = ${this.orgId} and (i.state = 'closed') = ${o.done}
            ${o.assigneeId ? sql`and i.assignee_id = ${o.assigneeId}` : sql``}
          order by ${
            o.done
              ? sql`i.closed_at desc nulls last, i.id`
              : sql`case i.severity when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end, i.created_at, i.id`
          } limit ${o.done ? 100 : 500}`,
    );
  }

  async counts(assigneeId?: string): Promise<{ todo: number; done: number }> {
    const [n] = await rawRows<{ todo: number; done: number }>(
      this.tx,
      sql`select count(*) filter (where state <> 'closed')::int as todo, count(*) filter (where state = 'closed')::int as done
          from maintenance_issue where org_id = ${this.orgId} ${assigneeId ? sql`and assignee_id = ${assigneeId}` : sql``}`,
    );
    return n ?? { todo: 0, done: 0 };
  }

  /** One of them, held until the caller is done with it; null when it is not there. */
  async take(
    id: string,
  ): Promise<
    (Repair & { propertyId: string; description: string; bill: RepairBill | null }) | null
  > {
    const [r] = await rawRows<
      Repair & { propertyId: string; description: string; bill: RepairBill | null }
    >(
      this.tx,
      sql`select i.state, i.assignee_id as "assigneeId", i.vendor, i.cost_minor::float8 as "costMinor", i.rebill_to_owner as "rebillToOwner",
            i.property_id as "propertyId", i.description, ${BILL} as bill
          from maintenance_issue i left join owner_expense e on e.id = i.owner_expense_id
          where i.id = ${id} and i.org_id = ${this.orgId} for update of i`,
    );
    return r ?? null;
  }

  /** The day it was done stays when a finished one is changed, and goes when it is taken up again. */
  async save(id: string, r: Repair, nowIso: string): Promise<void> {
    await this.tx
      .update(s.maintenanceIssue)
      .set({
        state: r.state,
        assigneeId: r.assigneeId,
        vendor: r.vendor,
        costMinor: r.costMinor,
        rebillToOwner: r.rebillToOwner,
        closedAt:
          r.state === "closed"
            ? sql`coalesce(${s.maintenanceIssue.closedAt}, ${nowIso}::timestamptz)`
            : null,
      })
      .where(and(eq(s.maintenanceIssue.id, id), eq(s.maintenanceIssue.orgId, this.orgId)));
  }

  /** Whoever repairs here first, then everybody else who may take one. */
  async people(nowIso: string): Promise<RepairPerson[]> {
    return rawRows<RepairPerson>(
      this.tx,
      sql`select u.id, u.name, bool_or(g.role_key = 'maintenance_tech') as technician
          from "grant" g join "user" u on u.id = g.subject_id
          where g.org_id = ${this.orgId} and g.subject_type = 'user' and g.scope_type = 'organization' and g.revoked_at is null
            and (g.expires_at is null or g.expires_at > ${nowIso})
            and g.role_key in (${sql.join(
              REPAIR_ROLES.map((r) => sql`${r}`),
              sql`, `,
            )})
          group by u.id, u.name order by 3 desc, 2, 1`,
    );
  }
}
