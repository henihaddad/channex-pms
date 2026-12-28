import { rawRows, sql, withoutTenant } from "@pms/db";
import { container } from "./container";

export interface PayLink {
  orgId: string;
  requestId: string;
}

/**
 * The payment link that an address names (spec 10 §10.4c), found by the hash of its token. Nobody
 * signs in to pay: the address is the only way in, and it names one link of one booking.
 */
export async function payLink(token: string): Promise<PayLink | null> {
  if (!/^[\w-]{16,128}$/.test(token)) return null;
  const c = await container();
  const hash = c.sha256Hex(token);
  const [r] = await withoutTenant(c.db.db, (tx) =>
    rawRows<{ org_id: string; id: string }>(
      tx,
      sql`select org_id, id from payment_request where token_hash = ${hash}`,
    ),
  );
  return r ? { orgId: r.org_id, requestId: r.id } : null;
}
