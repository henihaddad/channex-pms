import { sql, type SQL } from "drizzle-orm";
import { SYSTEM_ROLES, SYSTEM_ROLE_TABLE } from "@pms/authz";
import type { GuestsThere, RepairState } from "@pms/core";
import { dayThere } from "../moments.js";
import { ACTING_USER, rawRows, type Tx } from "../tenant.js";
import { cleanPhotos, type CleanPhoto } from "./clean-photos.js";
import { HOUSE_TIMES } from "./operations.js";
import { askNews } from "./outbox.js";

/** A repair, with everything the page and the phone say about it (spec 08 §8.8). */
export interface RepairRow {
  id: string;
  propertyId: string;
  propertyTitle: string;
  /** Null for the whole place. */
  unitId: string | null;
  /** Null for the whole place, and where the place is one room. */
  unitName: string | null;
  currency: string;
  zone: string;
  severity: string;
  category: string;
  description: string;
  state: RepairState;
  reportedVia: string;
  /** What the phone of whoever found it took (OPS-8). */
  photos: CleanPhoto[];
  assigneeId: string | null;
  assigneeName: string | null;
  vendor: string | null;
  outcome: string | null;
  costMinor: number | null;
  rebillToOwner: boolean;
  /** Whether today's agreement lets the owner pay for repairs; null where the place has no owner. */
  ownerPays: boolean | null;
  /** The owner's expense it became once it was closed (spec 17 EXP-1); billed: on a statement. */
  expense: "submitted" | "approved" | "rejected" | "billed" | null;
  createdAt: string;
  closedAt: string | null;
  /** The nights its room is still off sale for, after today. */
  block: { id: string; until: string } | null;
  /** The conversation it was reported in, or the clean it was found at. */
  threadId: string | null;
  taskId: string | null;
  address: Record<string, string>;
  /** Who is in there and who comes next; null once it is fixed, and where nobody can tell the room. */
  stays: GuestsThere[] | null;
}
/** A place and its rooms, to say where something is broken. */
export interface RepairPlace {
  id: string;
  title: string;
  /** Empty where the place is one room. */
  rooms: Array<{ id: string; name: string }>;
  /** The room to take off sale where the place is one room. */
  only: string | null;
}
/** The day at the place. */
const HERE = dayThere(sql`now()`);
const COLUMNS = sql`i.id, i.property_id as "propertyId", p.title as "propertyTitle", i.unit_id as "unitId", case when u.is_system_managed then null else u.name end as "unitName",
  p.currency, p.timezone as zone, i.severity, i.category, i.description, i.state, i.reported_via as "reportedVia", ${cleanPhotos(sql`ph.issue_id = i.id`)} as photos,
  i.assignee_id as "assigneeId", who.name as "assigneeName", i.vendor, i.outcome, i.cost_minor::text as "costMinor", i.rebill_to_owner as "rebillToOwner",
  (select coalesce(a.deductibles->'maintenance'->>'kind', '') <> 'absorbed' from owner_agreement a where a.property_id = p.id and a.effective_from <= ${HERE}
    and (a.effective_to is null or a.effective_to > ${HERE}) order by a.effective_from desc limit 1) as "ownerPays",
  case when x.statement_id is not null then 'billed' else x.state end as expense, i.created_at::text as "createdAt", i.closed_at::text as "closedAt", k.block, i.thread_id as "threadId", i.task_id as "taskId", p.address,
  case when i.state = 'closed' or (i.unit_id is null and rooms.n > 1) then null else coalesce(there.stays, '[]'::jsonb) end as stays`;

/** The roles that see a repair they are given, on their phone or on the office's page. */
const SEE_THEIRS = SYSTEM_ROLES.filter((r) => SYSTEM_ROLE_TABLE[r].allow.has("maintenance:read"));

/** The guests of the coming days in the room a repair is about; the whole place where it is one room. */
const STAYS = sql`select jsonb_agg(jsonb_build_object('arrivalDate', s.arrival_date, 'departureDate', s.departure_date, 'checkIn', s.check_in, 'checkOut', s.check_out)) as stays from (
    select distinct br.checkin_date as arrival_date, br.checkout_date as departure_date,
      left(coalesce(case when br.checkin_date = b.arrival_date then b.agreed_checkin end, pol.check_in_time, ${HOUSE_TIMES.checkIn}), 5) as check_in,
      left(coalesce(case when br.checkout_date = b.departure_date then b.agreed_checkout end, pol.check_out_time, ${HOUSE_TIMES.checkOut}), 5) as check_out
    from booking b join booking_room br on br.booking_id = b.id
      left join lateral (select check_in_time, check_out_time from policy where property_id = b.property_id order by id limit 1) pol on true
    where b.property_id = i.property_id and b.status <> 'cancelled' and br.checkout_date >= ${HERE}
      and (u.is_system_managed or rooms.n = 1 or br.assigned_unit_id = i.unit_id)
      and not exists (select 1 from stay_state ss where ss.booking_room_id = br.id and ss.state = 'no_show')
    order by br.checkin_date limit 5
  ) s`;

const TABLES = sql`maintenance_issue i join property p on p.id = i.property_id left join unit u on u.id = i.unit_id
  left join "user" who on who.id = i.assignee_id left join owner_expense x on x.id = i.owner_expense_id
  left join lateral (
    select jsonb_build_object('id', b.id, 'until', b.date_to) as block from unit_block b
    where b.maintenance_issue_id = i.id and b.cancelled_at is null and b.reduces_availability and b.date_to > ${HERE}
    order by b.date_to desc limit 1
  ) k on true
  left join lateral (select count(*)::int as n from unit where property_id = p.id and archived_at is null) rooms on true
  left join lateral (${STAYS}) there on i.state <> 'closed'`;

export class DrizzleRepairRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  /**
   * Everything still to be fixed, the pressing first, then what was fixed in the last month; and
   * the one somebody followed a link to, however long ago it was fixed.
   */
  async list(also: string | null = null): Promise<RepairRow[]> {
    return this.read(
      sql`i.state <> 'closed' or i.closed_at > now() - interval '30 days' or i.id = ${also}::uuid`,
      sql`i.state = 'closed', case when i.state = 'closed' then null else case i.severity when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end end, coalesce(i.closed_at, i.created_at) desc`,
    );
  }

  /** Held until the transaction ends, so two people closing it at once close it one after the other. */
  async hold(id: string): Promise<RepairRow | null> {
    await this.tx.execute(
      sql`select 1 from maintenance_issue where id = ${id} and org_id = ${this.orgId} for update`,
    );
    const [r] = await this.read(sql`i.id = ${id}`, sql`i.id`);
    return r ?? null;
  }

  private async read(where: SQL, order: SQL): Promise<RepairRow[]> {
    const rows = await rawRows<Omit<RepairRow, "costMinor"> & { costMinor: string | null }>(
      this.tx,
      sql`select ${COLUMNS} from ${TABLES} where i.org_id = ${this.orgId} and (${where}) order by ${order}`,
    );
    return rows.map((r) => ({
      ...r,
      costMinor: r.costMinor === null ? null : Number(r.costMinor),
    }));
  }

  /** What this person has to repair, and what they finished since yesterday. */
  async of(userId: string): Promise<RepairRow[]> {
    return this.read(
      sql`i.assignee_id = ${userId} and (i.state <> 'closed' or i.closed_at > now() - interval '1 day')`,
      sql`i.state = 'closed', case i.severity when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end, i.created_at`,
    );
  }

  /** Where something can be broken: every place, with its rooms where it has several. */
  async places(): Promise<RepairPlace[]> {
    return rawRows(
      this.tx,
      sql`select p.id, p.title, case when count(u.id) > 1 then jsonb_agg(jsonb_build_object('id', u.id, 'name', u.name) order by u.name) else '[]'::jsonb end as rooms,
          case when count(u.id) = 1 then min(u.id::text) end as only
        from property p left join unit u on u.property_id = p.id and u.archived_at is null
        where p.org_id = ${this.orgId} and p.archived_at is null group by p.id, p.title order by p.title, p.id`,
    );
  }

  /**
   * Who can be given a repair: those whose job it is, then the people who clean. Somebody in a crew
   * whose role shows them no repairs would never learn of it.
   */
  async people(): Promise<Array<{ id: string; name: string }>> {
    return rawRows(
      this.tx,
      sql`select u.id, u.name from "grant" g join "user" u on u.id = g.subject_id
          left join lateral (select true as cleans from crew_member m join crew c on c.id = m.crew_id where m.user_id = u.id and c.org_id = ${this.orgId} and c.archived_at is null limit 1) w on true
        where g.org_id = ${this.orgId} and g.subject_type = 'user' and g.revoked_at is null and (g.expires_at is null or g.expires_at > now())
        group by u.id, u.name having bool_or(g.role_key in ('maintenance_tech', 'cleaner')) or (bool_or(w.cleans) and bool_or(g.role_key in (${sql.join(
          SEE_THEIRS.map((r) => sql`${r}`),
          sql`, `,
        )})))
        order by bool_or(g.role_key = 'maintenance_tech') desc, u.name, u.id`,
    );
  }

  async change(
    id: string,
    to: Partial<{
      state: RepairState;
      assigneeId: string | null;
      vendor: string | null;
      outcome: string | null;
      costMinor: number | null;
      rebillToOwner: boolean;
    }>,
  ): Promise<void> {
    const set: SQL[] = [
      ...(to.state === undefined
        ? []
        : [
            sql`state = ${to.state}`,
            to.state === "closed"
              ? sql`closed_at = coalesce(closed_at, now()), closed_by = coalesce(closed_by, ${ACTING_USER})`
              : sql`closed_at = null, closed_by = null`,
          ]),
      ...(to.assigneeId === undefined
        ? []
        : [
            // whoever keeps a repair was given it by the person who gave it, not by the last to save
            sql`assigned_by = case when assignee_id is distinct from ${to.assigneeId}::uuid then ${ACTING_USER} else assigned_by end, assignee_id = ${to.assigneeId}::uuid`,
          ]),
      ...(to.vendor === undefined ? [] : [sql`vendor = ${to.vendor}`]),
      ...(to.outcome === undefined ? [] : [sql`outcome = ${to.outcome}`]),
      ...(to.costMinor === undefined ? [] : [sql`cost_minor = ${to.costMinor}`]),
      ...(to.rebillToOwner === undefined ? [] : [sql`rebill_to_owner = ${to.rebillToOwner}`]),
    ];
    if (set.length === 0) return;
    await this.tx.execute(
      sql`update maintenance_issue set ${sql.join(set, sql`, `)} where id = ${id} and org_id = ${this.orgId}`,
    );
    if (to.assigneeId !== undefined || to.state === "closed") await askNews(this.tx, this.orgId);
  }
}
