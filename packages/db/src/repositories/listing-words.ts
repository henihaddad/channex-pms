import { sql } from "drizzle-orm";
import {
  addressLine,
  normaliseSections,
  type GuideSection,
  type PropertyGuide,
  type TemplateContext,
} from "@pms/core";
import { dayThere } from "../moments.js";
import { rawRows, type Tx } from "../tenant.js";

/** What is written down about a listing, in the shape a message to a guest uses it. */
export interface ListingWords {
  propertyId: string;
  title: string;
  timezone: string;
  currency: string;
  property: TemplateContext["property"];
  guides: PropertyGuide[];
  /** Guests of this listing get a door code: somebody had one in the last three months. */
  doorCodes: boolean;
}

/** The number on the listing (spec 03 §3.2); `contact_phone` is where an import may put it. */
export function listingPhone(settings: Record<string, unknown>): string | undefined {
  const content = (settings.content ?? {}) as Record<string, unknown>;
  return [content.phone, settings.contact_phone].find(
    (x): x is string => typeof x === "string" && x.trim() !== "",
  );
}

/** Every live listing, by name; two questions whatever their number. */
export async function listingWords(tx: Tx): Promise<ListingWords[]> {
  const rows = await rawRows<{
    id: string;
    title: string;
    timezone: string;
    currency: string;
    address: Record<string, unknown> | null;
    settings: Record<string, unknown> | null;
    checkIn: string | null;
    checkOut: string | null;
    doorCodes: boolean;
  }>(
    tx,
    sql`select p.id, p.title, p.timezone, p.currency, p.address, p.settings,
          pol.check_in_time as "checkIn", pol.check_out_time as "checkOut",
          exists (select 1 from booking b join access_credential a on a.booking_id = b.id
                  where b.property_id = p.id and b.departure_date >= ${dayThere(sql`now()`)} - 90 and a.revoked_at is null) as "doorCodes"
        from property p
        left join lateral (select check_in_time, check_out_time from policy where property_id = p.id order by id limit 1) pol on true
        where p.archived_at is null order by p.title, p.id`,
  );
  const guides = await rawRows<{
    propertyId: string;
    locale: string;
    sections: GuideSection[];
    published: boolean;
  }>(
    tx,
    sql`select g.property_id as "propertyId", g.locale, g.sections, g.published
        from property_guide g join property p on p.id = g.property_id where p.archived_at is null`,
  );
  return rows.map((r): ListingWords => {
    const phone = listingPhone(r.settings ?? {});
    const address = addressLine(r.address);
    return {
      propertyId: r.id,
      title: r.title,
      timezone: r.timezone,
      currency: r.currency,
      property: {
        name: r.title,
        ...(address ? { address } : {}),
        ...(r.checkIn ? { check_in_time: r.checkIn } : {}),
        ...(r.checkOut ? { check_out_time: r.checkOut } : {}),
        ...(phone ? { contact_phone: phone } : {}),
      },
      guides: guides
        .filter((g) => g.propertyId === r.id)
        .map(({ sections, ...g }) => ({
          ...g,
          sections: normaliseSections(sections),
          updatedAt: null,
        })),
      doorCodes: r.doorCodes,
    };
  });
}
