import { sql } from "drizzle-orm";
import type { PropertyGuide } from "@pms/core";
import { rawRows, uuids, type Tx } from "../tenant.js";
import { guideRow, type StoredGuide } from "./guides.js";
import { readInboxSettings, type InboxSettings, type StoredInbox } from "./messaging.js";
import { HOUSE_TIMES } from "./operations.js";

/** What stands written about a place: the same for every guest who asks (spec 09 §9.2a). */
export interface PlaceSays extends InboxSettings {
  id: string;
  title: string;
  timezone: string;
  currency: string;
  /** The published ones: a guide still being written is quoted to nobody (GUIDE-1). */
  guides: PropertyGuide[];
  address: Record<string, string> | null;
  /** What it has, by the listing or by its page on the host's own site. */
  amenities: string[];
  /** The house's own hours, "HH:MM". */
  hours: { checkIn: string; checkOut: string };
  /** How many hours before the arrival a guest hears how to get in (GUIDE-2). */
  revealHours: number;
}

/** What these places say, each looked up once however many guests ask. */
export async function placesSay(
  tx: Tx,
  orgId: string,
  ids: readonly string[],
): Promise<Map<string, PlaceSays>> {
  if (ids.length === 0) return new Map<string, PlaceSays>();
  const rows = await rawRows<
    Pick<PlaceSays, "id" | "title" | "timezone" | "currency" | "address" | "revealHours"> &
      StoredInbox & {
        amenities: unknown;
        site: unknown;
        checkIn: string | null;
        checkOut: string | null;
      }
  >(
    tx,
    sql`select p.id, p.title, p.timezone, p.currency, p.address, p.settings -> 'house_answers' as house, p.settings -> 'auto_answer' as auto,
          p.settings #> '{content,amenities}' as amenities, be.attributes as site, coalesce(be.access_reveal_hours, 24)::int as "revealHours",
          left(pol.check_in_time, 5) as "checkIn", left(pol.check_out_time, 5) as "checkOut"
        from property p left join booking_engine_settings be on be.property_id = p.id
        left join lateral (select check_in_time, check_out_time from policy where property_id = p.id order by id limit 1) pol on true
        where p.org_id = ${orgId} and p.id = any(${uuids(ids)})`,
  );
  const guides = await rawRows<StoredGuide>(
    tx,
    sql`select property_id as "propertyId", locale, sections, published, updated_at::text as "updatedAt" from property_guide
        where property_id = any(${uuids(ids)}) and published order by locale`,
  );
  const words = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  return new Map(
    rows.map(({ house, auto, amenities, site, checkIn, checkOut, ...p }) => [
      p.id,
      {
        ...p,
        ...readInboxSettings({ house, auto }),
        guides: guides.filter((g) => g.propertyId === p.id).map(guideRow),
        amenities: [...words(amenities), ...words(site)],
        hours: {
          checkIn: checkIn ?? HOUSE_TIMES.checkIn,
          checkOut: checkOut ?? HOUSE_TIMES.checkOut,
        },
      },
    ]),
  );
}
