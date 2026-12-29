import { cache } from "react";
import { paymentByLink, withoutTenant, type PaymentLink } from "@pms/db";
import { container } from "./container";

/**
 * What a payment link stands for: an amount of a stay, or its damage deposit. The link knows no
 * tenant: its token's hash finds it.
 */
export const paymentOfLink = cache(async (token: string): Promise<PaymentLink | null> => {
  if (!token || token.length > 200) return null;
  const c = await container();
  return withoutTenant(c.db.db, (tx) => paymentByLink(tx, c.crypto.sha256Hex(token)));
});
