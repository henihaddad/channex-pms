import { and, eq, sql } from "drizzle-orm";
import {
  channelKey,
  isOta,
  parsePricingDefaults,
  type ChannelKey,
  type ChannelSales,
  type Markups,
} from "@pms/core";
import * as s from "../schema/index.js";
import { rawRows, uuids, type Tx } from "../tenant.js";

export type MarkupState = "sending" | "same" | "refused";

/** A connection of a property, and what it adds to the prices it is sent (spec 06 §6.6). */
export interface MarkupLink {
  connectionId: string;
  propertyId: string;
  channel: ChannelKey;
  /** The provider's channel; null until the connection is switched on for the first time. */
  channelId: string | null;
  /** The provider holds its mappings now, so a rule can be put on them. */
  reachable: boolean;
  /** What it was last asked to add; null when it was never told of a markup. */
  asked: MarkupAsked | null;
}

export interface MarkupAsked {
  bps: number;
  /** What the channel adds as far as we know; behind `bps` while a change is on its way or refused. */
  takenBps: number | null;
  state: MarkupState;
  error: string | null;
}

/** A markup on its way, with the provider's names of the rate plans (and listings) it is for. */
export interface MarkupToSend {
  connectionId: string;
  askedAt: string;
  bps: number;
  mappings: Array<{ ratePlanId: string; listingId: string | null }>;
}

/** A listing we sell through a shared Airbnb connection, by the provider's names. */
export interface SoldListing {
  connectionId: string;
  ratePlanId: string;
  listingId: string;
  markupBps: number;
}

/**
 * What each live channel of a property adds now, by adapter code, for a query over `property p`:
 * the figure the channel confirmed, so a calendar or a booking site never shows a price that
 * nobody sees. Read it with `markupsInForce`.
 */
export const MARKUPS_IN_FORCE = sql`(select jsonb_object_agg(x.adapter_code, x.bps) from (
  select mc.adapter_code, max(mk.taken_bps) as bps from channel_markup mk join channel_connection mc on mc.id = mk.connection_id
  where mc.property_id = p.id and mc.archived_at is null and mc.is_active and mk.taken_bps > 0 group by mc.adapter_code) x)`;

export function markupsInForce(raw: Record<string, number> | null): Markups {
  const out: Markups = {};
  for (const [code, bps] of Object.entries(raw ?? {})) {
    const channel = channelKey(code);
    if (isOta(channel)) out[channel] = bps;
  }
  return out;
}

const AIRBNB_HERE = sql`(c.adapter_code = 'AirBNB' and c.settings->>'managedIn' = 'channex')`;

export class DrizzleChannelMarkupRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  async links(propertyIds?: readonly string[]): Promise<MarkupLink[]> {
    const rows = await rawRows<
      Omit<MarkupLink, "channel" | "asked"> & {
        adapterCode: string;
        bps: number | null;
        takenBps: number | null;
        state: MarkupState | null;
        error: string | null;
      }
    >(
      this.tx,
      // a paused Airbnb connection has no mappings on the provider: its markup returns with them
      sql`select c.id as "connectionId", c.property_id as "propertyId", c.adapter_code as "adapterCode", c.channex_channel_id as "channelId",
            (c.channex_channel_id is not null and (c.is_active or not ${AIRBNB_HERE})) as reachable,
            k.bps, k.taken_bps as "takenBps", k.state, k.error
          from channel_connection c left join channel_markup k on k.connection_id = c.id
          where c.archived_at is null and c.state <> 'removed'
            ${propertyIds ? sql`and c.property_id = any(${uuids(propertyIds)})` : sql``}
          order by c.created_at, c.id`,
    );
    return rows.map(({ adapterCode, bps, takenBps, state, error, ...r }) => ({
      ...r,
      channel: channelKey(adapterCode),
      asked: state === null ? null : { bps: bps!, takenBps, state, error },
    }));
  }

  /** What the property wants this connection to add, and what it was last asked to. */
  async of(connectionId: string): Promise<{ wantedBps: number; asked: MarkupAsked | null }> {
    const [row] = await rawRows<{ propertyId: string; pricing: unknown }>(
      this.tx,
      sql`select p.id as "propertyId", p.settings->'pricing' as pricing from channel_connection c join property p on p.id = c.property_id
          where c.id = ${connectionId}`,
    );
    const link =
      row && (await this.links([row.propertyId])).find((l) => l.connectionId === connectionId);
    if (!link) return { wantedBps: 0, asked: null };
    const { markupBps } = parsePricingDefaults(row.pricing);
    return {
      wantedBps: isOta(link.channel) ? (markupBps[link.channel] ?? 0) : 0,
      asked: link.asked,
    };
  }

  async ask(connectionId: string, bps: number, by: string, at: string): Promise<void> {
    const next = {
      bps,
      state: "sending",
      error: null,
      askedBy: by,
      askedAt: at,
      settledAt: null,
    } as const;
    await this.tx
      .insert(s.channelMarkup)
      .values({ connectionId, orgId: this.orgId, ...next })
      .onConflictDoUpdate({ target: s.channelMarkup.connectionId, set: next });
  }

  /** The channel took it along with its mappings: nothing is left to send. */
  async took(connectionId: string, bps: number, by: string, at: string): Promise<void> {
    const next = {
      bps,
      takenBps: bps,
      state: "same",
      error: null,
      askedBy: by,
      askedAt: at,
      settledAt: at,
    } as const;
    await this.tx
      .insert(s.channelMarkup)
      .values({ connectionId, orgId: this.orgId, ...next })
      .onConflictDoUpdate({ target: s.channelMarkup.connectionId, set: next });
  }

  /** Every markup waiting to go to one channel of the provider, for all the properties on it. */
  async waiting(channelId: string): Promise<MarkupToSend[]> {
    const rows = await rawRows<Omit<MarkupToSend, "mappings"> & { mappings: unknown }>(
      this.tx,
      sql`select k.connection_id as "connectionId", to_char(k.asked_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "askedAt", k.bps,
            coalesce((select jsonb_agg(distinct jsonb_build_object('ratePlanId', coalesce(rp.channex_rate_plan_id, rp.id::text),
                'listingId', case when ${AIRBNB_HERE} then m.ota_room_code end))
              from channel_mapping m join rate_plan rp on rp.id = m.rate_plan_id
              where m.connection_id = c.id and m.status = 'active'), '[]'::jsonb) as mappings
          from channel_markup k join channel_connection c on c.id = k.connection_id
          where c.channex_channel_id = ${channelId} and c.archived_at is null and k.state = 'sending'
          order by k.asked_at, k.connection_id`,
    );
    return rows.map((r) => ({ ...r, mappings: r.mappings as MarkupToSend["mappings"] }));
  }

  /** The listings of every property that is live on one Airbnb connection: none may lose its mapping. */
  async soldListings(channelId: string): Promise<SoldListing[]> {
    return rawRows<SoldListing>(
      this.tx,
      sql`select c.id as "connectionId", coalesce(rp.channex_rate_plan_id, rp.id::text) as "ratePlanId", m.ota_room_code as "listingId",
            coalesce(k.bps, 0) as "markupBps"
          from channel_connection c join channel_mapping m on m.connection_id = c.id and m.status = 'active'
            join rate_plan rp on rp.id = m.rate_plan_id left join channel_markup k on k.connection_id = c.id
          where c.channex_channel_id = ${channelId} and c.archived_at is null and c.is_active and ${AIRBNB_HERE}`,
    );
  }

  /** What the channel said; an answer to an earlier asking is not written over a later one. */
  async settle(
    connectionId: string,
    askedAt: string,
    answer: { state: Exclude<MarkupState, "sending">; error: string | null; at: string },
  ): Promise<void> {
    await this.tx
      .update(s.channelMarkup)
      .set({
        state: answer.state,
        error: answer.error,
        settledAt: answer.at,
        ...(answer.state === "same" ? { takenBps: sql`${s.channelMarkup.bps}` } : {}),
      })
      .where(
        and(
          eq(s.channelMarkup.connectionId, connectionId),
          eq(s.channelMarkup.state, "sending"),
          sql`${s.channelMarkup.askedAt} = ${askedAt}::timestamptz`,
        ),
      );
  }

  /** What each channel kept of the bookings made since that day, as it reported it itself. */
  async sales(since: string): Promise<ChannelSales[]> {
    const rows = await rawRows<{
      propertyId: string;
      otaName: string | null;
      bookings: number;
      paid: string;
      kept: string;
    }>(
      this.tx,
      sql`select b.property_id as "propertyId", b.ota_name as "otaName", count(*)::int as bookings,
            sum(b.total_amount_minor) as paid, sum(b.ota_commission_minor) as kept
          from booking b
          where b.created_at >= ${since}::date and b.status <> 'cancelled' and b.ota_commission_minor > 0 and b.total_amount_minor > 0
          group by b.property_id, b.ota_name`,
    );
    // a channel comes under several names ("Booking.com", "BookingCom"): one line for each
    const lines = new Map<string, ChannelSales>();
    for (const r of rows) {
      const channel = channelKey(r.otaName);
      const key = `${r.propertyId}:${channel}`;
      const had = lines.get(key);
      lines.set(key, {
        propertyId: r.propertyId,
        channel,
        bookings: (had?.bookings ?? 0) + r.bookings,
        paidMinor: (had?.paidMinor ?? 0) + Number(r.paid),
        keptMinor: (had?.keptMinor ?? 0) + Number(r.kept),
      });
    }
    return [...lines.values()];
  }
}
