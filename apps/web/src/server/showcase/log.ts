import type { Id, LocalDate } from "@pms/core";
import { DrizzleAuditWriter, rawRows, sql, type Tx } from "@pms/db";
import type { WebContainer } from "../container";

/** The log goes back so far; how the company began stands before that. */
const DAYS = 30;

/**
 * The activity log of the host and their colleagues (spec 03 §3.9), read from what they did: a repair
 * given to somebody, a statement sent, a guest let in. In the order in which it happened, because each
 * entry vouches for the one before it.
 */
export async function seedLog(
  c: Pick<WebContainer, "sha256Hex">,
  tx: Tx,
  {
    orgId,
    userId,
    today,
    nowMs,
  }: { orgId: string; userId: string; today: LocalDate; nowMs: number },
): Promise<number> {
  const theDesk = sql`coalesce((select subject_id from "grant" where org_id = ${orgId} and role_key = 'guest_relations' limit 1), ${userId}::uuid)`;
  const on = (daysAgo: number, time: string) =>
    sql`((${today.minusDays(daysAgo).toString()}::date + ${time}::time) at time zone 'Europe/Lisbon')`;
  const now = new Date(nowMs).toISOString();
  const done = await rawRows<{ action: string; kind: string; id: string; who: string; at: string }>(
    tx,
    sql`with host as (select ${userId}::uuid as id), desk as (select ${theDesk} as id), days(action, kind, id, who, at) as (
        select 'maintenance:create', 'maintenance_issue', id, (select id from host), created_at from maintenance_issue where org_id = ${orgId} and reported_via = 'staff'
        union all select 'maintenance:assign', 'maintenance_issue', id, assigned_by, created_at + interval '35 minutes' from maintenance_issue where org_id = ${orgId} and assigned_by is not null
        union all select 'maintenance:update', 'maintenance_issue', id, closed_by, closed_at from maintenance_issue where org_id = ${orgId}
        union all select 'expense:approve', 'owner_expense', id, approved_by, approved_at from owner_expense where org_id = ${orgId} and category = 'maintenance'
        union all select 'statement:approve', 'owner_statement', id, approved_by, approved_at from owner_statement where org_id = ${orgId}
        union all select 'statement:send', 'owner_statement', id, approved_by, sent_at from owner_statement where org_id = ${orgId}
        union all select 'payout:execute', 'owner_statement', statement_id, initiated_by, created_at from owner_payout where org_id = ${orgId}
        union all select 'message:send', 'message_thread', thread_id, author_id, max(sent_at) from message where org_id = ${orgId} and author_type = 'staff' group by thread_id, author_id
        union all select 'review:respond', 'review', review_id, author_id, sent_at from review_response where org_id = ${orgId}
        union all select 'booking:check_in_out', 'booking', booking_id, (select id from desk), checked_in_at from stay_state where org_id = ${orgId} and checked_in_at > ${on(3, "00:00")}
        union all select 'booking:check_in_out', 'booking', booking_id, (select id from desk), checked_out_at from stay_state where org_id = ${orgId} and checked_out_at > ${on(3, "00:00")}
        union all select 'block:create', 'unit_block', id, (select id from host), ${on(9, "15:10")} + row_number() over (order by date_from) * interval '3 minutes' from unit_block where org_id = ${orgId}
        union all select 'payment:capture', 'payment_plan', id, (select id from host), ${on(10, "10:05")} from payment_plan where org_id = ${orgId} and channels @> '["booking_com"]'::jsonb
      ), beginnings(action, kind, id, who, at) as (
        select 'property:create', 'property', id, (select id from host), created_at + row_number() over (order by title) * interval '9 minutes' from property where org_id = ${orgId}
        union all select 'channel:create', 'channel_connection', id, (select id from host), created_at + interval '4 hours' + row_number() over (order by id) * interval '2 minutes' from channel_connection where org_id = ${orgId}
        union all select 'ari:update_rate', 'property', property_id, coalesce(updated_by, (select id from host)), enabled_at + row_number() over (order by property_id) * interval '6 minutes' from smart_pricing where org_id = ${orgId}
        union all select 'owner:create', 'owner', id, (select id from host), created_at from owner where org_id = ${orgId}
        union all select 'member:invite', 'grant', id, (select id from host), created_at from "grant" where org_id = ${orgId} and created_by = ${userId} and subject_id <> ${userId}
      )
      select action, kind, id, who, to_char(at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as at
      from (select * from days where at > ${on(DAYS, "00:00")} union all select * from beginnings) e
      where at < ${now} and who is not null order by e.at, id`,
  );
  const log = new DrizzleAuditWriter(tx, c.sha256Hex);
  for (const { action, kind, id, who, at } of done)
    await log.append({
      ...{ orgId: orgId as Id, actor: { type: "user", id: who }, action, surface: "web" },
      ...{ subject: { kind, id }, occurredAt: at },
    });
  return done.length;
}
