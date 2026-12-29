import { cache } from "react";
import { placeColour, rawRows, sql, storefrontOrg, withoutTenant, type HostBrand } from "@pms/db";
import { Id } from "@pms/core";
import type { EngineDeps } from "@pms/jobs";
import { isHosted } from "@pms/runtime";
import { container } from "./container";

export type { HostBrand };

/** The engine's job dependencies from the web container (fake payments unless configured). */
export async function engineDeps(): Promise<EngineDeps> {
  const c = await container();
  return {
    db: c.db.db,
    clock: c.clock,
    crypto: c.crypto,
    log: c.log,
    mailer: c.mailer,
    payments: c.payments,
    appUrl: c.config.NEXT_PUBLIC_APP_URL,
  };
}

/**
 * Whose places `/book` shows (spec 10 §10.3). Without a name in the address it opens where somebody
 * runs OTAbridge for themselves and has the only booking site on it. Where several do, one page with
 * everybody's homes would belong to nobody.
 */
export async function storefrontAt(
  named: string | string[] | undefined,
): Promise<HostBrand | null> {
  const c = await container();
  const org = [named].flat()[0] || null;
  if (!org && isHosted(c.config)) return null;
  return withoutTenant(c.db.db, (tx) => storefrontOrg(tx, org));
}

/** Nothing new is sold on the site of an account that is closing (spec 12 §12.3): it will not be there. */
const STILL_SELLING = sql`o.state <> 'offboarding'`;

/** Public pages know a property id, not a tenant: the storefront resolves the organization first. */
export async function orgForProperty(propertyId: string): Promise<string | null> {
  if (!Id.is(propertyId)) return null;
  const c = await container();
  const [r] = await withoutTenant(c.db.db, (tx) =>
    rawRows<{ org_id: string }>(
      tx,
      sql`select p.org_id from property p join booking_engine_settings s on s.property_id = p.id
          join organization o on o.id = p.org_id
          where p.id = ${propertyId} and s.enabled and p.archived_at is null and ${STILL_SELLING}`,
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
  async (propertyId: string): Promise<{ orgId: string; org: HostBrand; title: string } | null> => {
    if (!Id.is(propertyId)) return null;
    const c = await container();
    const [r] = await withoutTenant(c.db.db, (tx) =>
      rawRows<{ org_id: string; org_name: string; title: string; colour: string | null }>(
        tx,
        sql`select p.org_id, o.name as org_name, p.title, ${placeColour(sql`p.id`, sql`o.id`)} as colour
            from property p
            join booking_engine_settings s on s.property_id = p.id
            join organization o on o.id = p.org_id
            where p.id = ${propertyId} and s.enabled and p.archived_at is null and ${STILL_SELLING}`,
      ),
    );
    return r
      ? {
          orgId: r.org_id,
          org: { id: r.org_id, name: r.org_name, colour: r.colour },
          title: r.title,
        }
      : null;
  },
);

export async function orgForHold(holdId: string): Promise<string | null> {
  if (!Id.is(holdId)) return null;
  const c = await container();
  const [r] = await withoutTenant(c.db.db, (tx) =>
    rawRows<{ org_id: string }>(tx, sql`select org_id from booking_hold where id = ${holdId}`),
  );
  return r?.org_id ?? null;
}

export async function orgForBooking(bookingId: string): Promise<string | null> {
  if (!Id.is(bookingId)) return null;
  const c = await container();
  const [r] = await withoutTenant(c.db.db, (tx) =>
    rawRows<{ org_id: string }>(tx, sql`select org_id from booking where id = ${bookingId}`),
  );
  return r?.org_id ?? null;
}

/** The host a public page belongs to, in the colour of the place it is about. */
export async function orgBrand(
  orgId: string,
  about: { propertyId?: string; bookingId?: string; paymentId?: string } = {},
): Promise<HostBrand> {
  const c = await container();
  const place = about.propertyId
    ? sql`${about.propertyId}::uuid`
    : about.bookingId
      ? sql`(select property_id from booking where id = ${about.bookingId})`
      : sql`(select b.property_id from payment_schedule s join booking b on b.id = s.booking_id where s.id = ${about.paymentId ?? null}::uuid)`;
  const [r] = await withoutTenant(c.db.db, (tx) =>
    rawRows<{ name: string; colour: string | null }>(
      tx,
      sql`select o.name, ${placeColour(place, sql`o.id`)} as colour from organization o where o.id = ${orgId}`,
    ),
  );
  return { id: orgId, name: r?.name ?? "", colour: r?.colour ?? null };
}

export function money(minor: number, currency: string, locale = "en"): string {
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency }).format(minor / 100);
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency}`;
  }
}
