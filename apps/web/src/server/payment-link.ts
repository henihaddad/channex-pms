import { paymentByLink, withoutTenant } from "@pms/db";
import { container } from "./container";

/** The amount a payment link stands for. The link knows no tenant: its token's hash finds it. */
export async function paymentOfLink(
  token: string,
): Promise<{ id: string; orgId: string; bookingId: string } | null> {
  if (!token || token.length > 200) return null;
  const c = await container();
  return withoutTenant(c.db.db, (tx) => paymentByLink(tx, c.crypto.sha256Hex(token)));
}
