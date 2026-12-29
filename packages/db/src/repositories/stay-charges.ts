import { and, eq, inArray, sql } from "drizzle-orm";
import { parsePricingDefaults, type PricingDefaults, type TaxRules } from "@pms/core";
import * as s from "../schema/index.js";
import { rawRows, uuids, type Tx } from "../tenant.js";

/** A property with everything a direct stay pays on top of its nights (spec 10 §10.2b). */
export interface PlaceCharges {
  propertyId: string;
  title: string;
  city: string | null;
  photoUrl: string | null;
  currency: string;
  timezone: string;
  pricing: PricingDefaults;
  taxes: TaxRules;
  /** The middle price of the nights ahead on its first rate plan; null while it has none. */
  nightMinor: number | null;
  /** The most guests its largest room takes. */
  maxGuests: number;
  /** Guests can book it on the website. */
  bookable: boolean;
}

/** An Airbnb connection whose listings can charge the fees set here. */
export interface ListingLink {
  connectionId: string;
  propertyId: string;
  channelId: string;
  /** The provider's id of the property, which the connection's mappings are listed by. */
  remotePropertyId: string | null;
  active: boolean;
  listingIds: string[];
  /** Null while Airbnb keeps fees of its own. */
  follows: { state: ListingFeesState; error: string | null; at: string } | null;
}

export type ListingFeesState = "sending" | "same" | "refused";

const NO_TAXES: TaxRules = { vatBps: 0, cityTaxPerPersonNightMinor: 0, cityTaxMaxNights: null };

export class DrizzleStayChargesRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  async places(today: string, propertyIds?: readonly string[]): Promise<PlaceCharges[]> {
    const rows = await rawRows<
      Omit<PlaceCharges, "pricing" | "taxes"> & { pricing: unknown; taxes: TaxRules | null }
    >(
      this.tx,
      sql`select p.id as "propertyId", p.title, nullif(p.address->>'city', '') as city, p.currency, p.timezone,
            coalesce((select ph.storage_key from photo ph where ph.property_id = p.id order by ph.position, ph.id limit 1),
              p.settings #>> '{content,photos,0}') as "photoUrl",
            p.settings->'pricing' as pricing, e.taxes, coalesce(e.enabled, false) as bookable,
            coalesce((select max(rt.max_occupancy) from room_type rt where rt.property_id = p.id and rt.archived_at is null), 2)::int as "maxGuests",
            (select (percentile_disc(0.5) within group (order by (d.values->>'rate')::bigint))::bigint from rate_day d
              where d.date between ${today}::date and ${today}::date + 89 and d.values ? 'rate'
                and d.rate_plan_id = (select rp.id from rate_plan rp where rp.property_id = p.id and rp.archived_at is null
                  and rp.parent_rate_plan_id is null order by rp.created_at, rp.id limit 1)) as "nightMinor"
          from property p left join booking_engine_settings e on e.property_id = p.id
          where p.archived_at is null and p.state <> 'archived'
            ${propertyIds ? sql`and p.id = any(${uuids(propertyIds)})` : sql``}
          order by p.title, p.id`,
    );
    return rows.map((r) => ({
      ...r,
      pricing: parsePricingDefaults(r.pricing),
      taxes: { ...NO_TAXES, ...r.taxes },
    }));
  }

  /** The Airbnb connections of these properties (all of them when none is named). */
  async links(propertyIds?: readonly string[]): Promise<ListingLink[]> {
    const rows = await rawRows<
      Omit<ListingLink, "follows"> & {
        state: ListingFeesState | null;
        error: string | null;
        at: string | null;
      }
    >(
      this.tx,
      sql`select c.id as "connectionId", c.property_id as "propertyId", c.channex_channel_id as "channelId", c.is_active as active,
            p.channex_property_id as "remotePropertyId",
            array(select distinct m.ota_room_code from channel_mapping m where m.connection_id = c.id and m.status = 'active' order by 1) as "listingIds",
            f.state, f.error, to_char(coalesce(f.settled_at, f.asked_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as at
          from channel_connection c join property p on p.id = c.property_id left join listing_fees f on f.connection_id = c.id
          where c.archived_at is null and c.adapter_code = 'AirBNB' and c.settings->>'managedIn' = 'channex' and c.channex_channel_id is not null
            ${propertyIds ? sql`and c.property_id = any(${uuids(propertyIds)})` : sql``}
          order by c.created_at, c.id`,
    );
    return rows
      .filter((r) => r.listingIds.length > 0)
      .map(({ state, error, at, ...r }) => ({
        ...r,
        follows: state === null ? null : { state, error, at: at! },
      }));
  }

  /** From now on this connection's listings charge what is set here: to be sent. */
  async follow(connectionId: string, by: string, at: string): Promise<void> {
    const next = {
      state: "sending",
      error: null,
      askedBy: by,
      askedAt: at,
      settledAt: null,
    } as const;
    await this.tx
      .insert(s.listingFees)
      .values({ connectionId, orgId: this.orgId, ...next })
      .onConflictDoUpdate({ target: s.listingFees.connectionId, set: next });
  }

  async leave(connectionIds: readonly string[]): Promise<void> {
    if (connectionIds.length === 0) return;
    await this.tx
      .delete(s.listingFees)
      .where(inArray(s.listingFees.connectionId, [...connectionIds]));
  }

  /** What Airbnb said to the last sending; an answer to an earlier one is not written over it. */
  async settle(
    connectionId: string,
    askedAt: string,
    answer: { state: Exclude<ListingFeesState, "sending">; error: string | null; at: string },
  ): Promise<boolean> {
    const done = await this.tx
      .update(s.listingFees)
      .set({ state: answer.state, error: answer.error, settledAt: answer.at })
      .where(
        and(
          eq(s.listingFees.connectionId, connectionId),
          eq(s.listingFees.state, "sending"),
          sql`${s.listingFees.askedAt} = ${askedAt}::timestamptz`,
        ),
      )
      .returning({ id: s.listingFees.connectionId });
    return done.length > 0;
  }

  /** A sending nobody has answered yet; null once it was answered, asked again or called off. */
  async asked(connectionId: string, askedAt: string): Promise<ListingLink | null> {
    const [row] = await rawRows<{ propertyId: string }>(
      this.tx,
      sql`select c.property_id as "propertyId" from listing_fees f join channel_connection c on c.id = f.connection_id
          where f.connection_id = ${connectionId} and f.state = 'sending' and f.asked_at = ${askedAt}::timestamptz`,
    );
    if (!row) return null;
    return (
      (await this.links([row.propertyId])).find((l) => l.connectionId === connectionId) ?? null
    );
  }
}
