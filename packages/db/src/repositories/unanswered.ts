import { sql } from "drizzle-orm";

/**
 * A conversation (alias `t`) whose guest nobody has answered, and nobody has an answer waiting for.
 * One the guest never wrote in asks for nothing, whatever was sent into it.
 */
export const UNANSWERED = sql`t.state = 'open' and t.answer_needed and t.last_inbound_at is not null
  and (t.last_outbound_at is null or t.last_outbound_at < t.last_inbound_at)
  and not exists (select 1 from message w where w.thread_id = t.id and w.delivery_state = 'scheduled')`;
