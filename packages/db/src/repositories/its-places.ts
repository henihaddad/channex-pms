import { sql, type SQL } from "drizzle-orm";

/**
 * Prices and availability are kept per place and night: hundreds of rows for every place of every
 * customer, indexed by place. A question about one organization has to go through its places. Asked
 * by organization alone, the database reads everybody's nights to find this one's, and every page
 * that asks gets slower with each new customer.
 */
export const ofItsPlaces = (orgId: string): SQL =>
  sql`property_id = any(array(select id from property where org_id = ${orgId}))`;

/** When a channel last took a price or a free night from this organization. */
export const lastSentAt = (orgId: string): SQL =>
  sql`(select max(greatest(
        (select max(r.synced_at) from rate_day r where r.property_id = p.id),
        (select max(a.synced_at) from availability_day a where a.property_id = p.id)))
      from property p where p.org_id = ${orgId})`;
