import {
  parseHostContact,
  type ExamplePlace,
  type HostContact,
  type Letterhead,
  type PostalAddress,
} from "@pms/core";
import { sql, type SQL } from "drizzle-orm";
import { rawRows, type Tx } from "../tenant.js";
import { HOUSE_TIMES } from "./operations.js";

interface Head {
  id: string;
  brand: string;
  title: string;
  address: PostalAddress | null;
  photo: string | null;
  colour: string | null;
  contact: unknown;
}

/** The colour a place wears: its own, else the one most of its host's places wear. */
export const placeColour = (propertyId: SQL, orgId: SQL): SQL => sql`coalesce(
    (select nullif(e.theme ->> 'colour', '') from booking_engine_settings e where e.property_id = ${propertyId}),
    (select e.theme ->> 'colour' from booking_engine_settings e where e.org_id = ${orgId} and e.theme ->> 'colour' <> ''
      group by 1 order by count(*) desc, 1 limit 1))`;

const HEAD = sql`select p.id, o.name as brand, p.title, p.address, ${placeColour(sql`p.id`, sql`o.id`)} as colour,
    o.settings -> 'guest_contact' as contact,
    coalesce((select ph.storage_key from photo ph where ph.property_id = p.id order by ph.position, ph.id limit 1),
      p.settings #>> '{content,photos,0}') as photo,
    p.currency,
    coalesce((select check_in_time::text from policy where property_id = p.id order by id limit 1), ${HOUSE_TIMES.checkIn}) as "checkIn",
    coalesce((select check_out_time::text from policy where property_id = p.id order by id limit 1), ${HOUSE_TIMES.checkOut}) as "checkOut"
  from property p join organization o on o.id = p.org_id`;

const headOf = (r: Head): Letterhead & { address: PostalAddress } => ({
  brand: r.brand,
  property: r.title,
  address: r.address ?? {},
  photo: r.photo,
  colour: r.colour,
  contact: parseHostContact(r.contact),
});

/** Whose name, colour and picture the letters to guests carry, and where an answer to them goes. */
export class DrizzleLetterheadRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  async contact(): Promise<HostContact> {
    const [r] = await rawRows<{ contact: unknown }>(
      this.tx,
      sql`select settings -> 'guest_contact' as contact from organization where id = ${this.orgId}`,
    );
    return parseHostContact(r?.contact);
  }

  async saveContact(c: HostContact): Promise<void> {
    await this.tx.execute(
      sql`update organization set settings = jsonb_set(settings, '{guest_contact}', ${JSON.stringify(parseHostContact(c))}::jsonb), updated_at = now() where id = ${this.orgId}`,
    );
  }

  async forProperty(propertyId: string): Promise<(Letterhead & { address: PostalAddress }) | null> {
    const [r] = await rawRows<Head>(this.tx, sql`${HEAD} where p.id = ${propertyId}`);
    return r ? headOf(r) : null;
  }

  /** Every place with what its letters need, for the page that shows them. */
  async places(): Promise<Array<ExamplePlace & { id: string }>> {
    const rows = await rawRows<Head & { currency: string; checkIn: string; checkOut: string }>(
      this.tx,
      sql`${HEAD} where p.org_id = ${this.orgId} and p.archived_at is null order by p.title`,
    );
    return rows.map((r) => ({
      id: r.id,
      ...headOf(r),
      currency: r.currency,
      checkIn: r.checkIn.slice(0, 5),
      checkOut: r.checkOut.slice(0, 5),
    }));
  }
}
