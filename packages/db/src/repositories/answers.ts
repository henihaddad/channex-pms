import { sql } from "drizzle-orm";

/**
 * Whether the guest of conversation `t` has had an answer since a moment: the words of a person,
 * or an answer of the autopilot. "We have passed this on" is none, nor is a message that a rule
 * sent at its hour or one that never arrived (spec 09 §9.5, AUTO-3c).
 */
export const answeredSince = (at: ReturnType<typeof sql>) =>
  sql`exists (select 1 from message o where o.thread_id = t.id and o.kind = 'guest_message' and o.direction = 'outbound'
      and not o.is_holding and o.automation_rule_id is null and o.delivery_state is distinct from 'failed' and o.sent_at >= ${at})`;
