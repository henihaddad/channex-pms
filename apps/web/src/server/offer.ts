import { cache } from "react";
import { asSystem, rawRows, sql, withoutTenant } from "@pms/db";
import { offerView, type OfferView } from "@pms/jobs";
import { engineDeps, orgBrand } from "./booking-engine";
import { container } from "./container";

export interface OfferLink {
  orgId: string;
  quoteId: string;
}

/**
 * The quote that an address names (spec 10 §10.5b), found by the hash of its token. Nobody signs
 * in to read an offer: the address is the only way in, and it names one offer to one guest.
 */
export async function offerLink(token: string): Promise<OfferLink | null> {
  if (!/^[\w-]{16,128}$/.test(token)) return null;
  const c = await container();
  const hash = c.sha256Hex(token);
  const [r] = await withoutTenant(c.db.db, (tx) =>
    rawRows<{ org_id: string; id: string }>(
      tx,
      sql`select org_id, id from stay_quote where token_hash = ${hash}`,
    ),
  );
  return r ? { orgId: r.org_id, quoteId: r.id } : null;
}

export interface Offer extends OfferView {
  link: OfferLink;
  host: string;
}

/** The offer behind an address with the name of its host; once for the title and the page. */
export const offerAt = cache(async (token: string): Promise<Offer | null> => {
  const link = await offerLink(token);
  if (!link) return null;
  const deps = await engineDeps();
  const [view, org] = await Promise.all([
    asSystem(deps.db, link.orgId, (tx) => offerView(deps, tx, link.orgId, link.quoteId)),
    orgBrand(link.orgId),
  ]);
  return view ? { ...view, link, host: org.name } : null;
});
