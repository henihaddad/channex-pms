import { cache } from "react";
import { rawRows, sql, storefrontOrg, withoutTenant } from "@pms/db";
import type { EngineDeps } from "@pms/jobs";
import { isHosted } from "@pms/runtime";
import { isId } from "../lib/from-address";
import { container } from "./container";

/** The engine's job dependencies from the web container (fake payments and lock unless configured). */
export async function engineDeps(): Promise<EngineDeps> {
  const c = await container();
  return {
    db: c.db.db,
    clock: c.clock,
    crypto: c.crypto,
    log: c.log,
    mailer: c.mailer,
    payments: c.payments,
    lock: c.lock,
    appUrl: c.config.NEXT_PUBLIC_APP_URL,
  };
}

/**
 * Whose places `/book` shows (spec 10 §10.3). Without a name in the address it opens where somebody
 * runs OTAbridge for themselves and has the only booking site on it. Where several do, one page with
 * everybody's homes would belong to nobody, and would tell each of them who the others are.
 */
export async function storefrontAt(
  named: string | string[] | undefined,
): Promise<{ id: string; name: string } | null> {
  const c = await container();
  const org = [named].flat()[0] || null;
  if (!org && isHosted(c.config)) return null;
  return withoutTenant(c.db.db, (tx) => storefrontOrg(tx, org));
}

/** Public pages know a property id, not a tenant: the storefront resolves the organization first. */
export async function orgForProperty(propertyId: string): Promise<string | null> {
  if (!isId(propertyId)) return null;
  const c = await container();
  const [r] = await withoutTenant(c.db.db, (tx) =>
    rawRows<{ org_id: string }>(
      tx,
      sql`select p.org_id from property p join booking_engine_settings s on s.property_id = p.id
          where p.id = ${propertyId} and s.enabled and p.archived_at is null`,
    ),
  );
  return r?.org_id ?? null;
}

/**
 * A property page's organization, its brand and the property's name in one read, once per
 * request: the page title and the page share it, and the header no longer waits for the
 * page's own transaction to finish before asking for the brand.
 */
export const propertySite = cache(
  async (
    propertyId: string,
  ): Promise<{ orgId: string; org: { id: string; name: string }; title: string } | null> => {
    if (!isId(propertyId)) return null;
    const c = await container();
    const [r] = await withoutTenant(c.db.db, (tx) =>
      rawRows<{ org_id: string; org_name: string; title: string }>(
        tx,
        sql`select p.org_id, o.name as org_name, p.title
            from property p
            join booking_engine_settings s on s.property_id = p.id
            join organization o on o.id = p.org_id
            where p.id = ${propertyId} and s.enabled and p.archived_at is null`,
      ),
    );
    return r ? { orgId: r.org_id, org: { id: r.org_id, name: r.org_name }, title: r.title } : null;
  },
);

export async function orgForHold(holdId: string): Promise<string | null> {
  if (!isId(holdId)) return null;
  const c = await container();
  const [r] = await withoutTenant(c.db.db, (tx) =>
    rawRows<{ org_id: string }>(tx, sql`select org_id from booking_hold where id = ${holdId}`),
  );
  return r?.org_id ?? null;
}

export async function orgForBooking(bookingId: string): Promise<string | null> {
  if (!isId(bookingId)) return null;
  const c = await container();
  const [r] = await withoutTenant(c.db.db, (tx) =>
    rawRows<{ org_id: string }>(tx, sql`select org_id from booking where id = ${bookingId}`),
  );
  return r?.org_id ?? null;
}

/** The organization a public page belongs to, for the booking site's header and footer. */
export async function orgBrand(orgId: string): Promise<{ id: string; name: string }> {
  const c = await container();
  const [r] = await withoutTenant(c.db.db, (tx) =>
    rawRows<{ name: string }>(tx, sql`select name from organization where id = ${orgId}`),
  );
  return { id: orgId, name: r?.name ?? "" };
}
