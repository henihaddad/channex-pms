import { sql } from "drizzle-orm";
import { rawRows, type Tx } from "../tenant.js";

/** The statement a conversation with an owner is about, and where an answer goes. */
export interface OwnerThread {
  statementId: string;
  periodFrom: string;
  periodTo: string;
  propertyTitle: string;
  ownerName: string;
  ownerEmail: string | null;
  locale: string;
  /** The mailbox of the home, for an owner who answers the mail instead of the page. */
  contactEmail: string | null;
}

/** An owner who questions a statement opens a conversation (spec 17 PORT-2): this is its other end. */
export async function ownerThread(tx: Tx, threadId: string): Promise<OwnerThread | null> {
  const [r] = await rawRows<OwnerThread>(
    tx,
    sql`select st.id as "statementId", st.period_from::text as "periodFrom", st.period_to::text as "periodTo",
          p.title as "propertyTitle", o.name as "ownerName", o.email as "ownerEmail", o.locale,
          p.settings->'content'->>'email' as "contactEmail"
        from owner_statement st join owner o on o.id = st.owner_id join property p on p.id = st.property_id
        where st.dispute_thread_id = ${threadId} limit 1`,
  );
  return r ?? null;
}
