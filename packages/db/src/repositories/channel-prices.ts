import { sql } from "drizzle-orm";
import {
  byCharacter,
  channelKey,
  measuredFee,
  OTA_CHANNELS,
  parsePricingDefaults,
  MAX_FEE_BPS,
  type MarkupProblem,
  type OtaChannel,
  type PricingDefaults,
} from "@pms/core";
import { dayThere } from "../moments.js";
import { rawRows, type Tx } from "../tenant.js";

/** One listing on one channel: what is asked for there and what the channel has. */
export interface ChannelPriceConnection {
  id: string;
  propertyId: string;
  adapterCode: string;
  channel: OtaChannel;
  /** The provider's connection; one Airbnb account is one for the whole portfolio. */
  channexChannelId: string | null;
  state: string;
  settings: Record<string, unknown>;
  wantedBps: number;
  sentBps: number | null;
  sentAt: string | null;
  /** The day of it at the listing. */
  sentOn: string | null;
  problem: MarkupProblem | null;
}

export interface ChannelPriceListing {
  propertyId: string;
  title: string;
  city: string | null;
  currency: string;
  markupBps: PricingDefaults["markupBps"];
  /** The middle price of the nights ahead, for the worked example; null without prices. */
  priceMinor: number | null;
}

/** What a channel kept, on the bookings it reported a commission for. */
export interface MeasuredChannelFee {
  channel: OtaChannel;
  bps: number;
  bookings: number;
}

const isOta = (c: string): c is OtaChannel => (OTA_CHANNELS as readonly string[]).includes(c);
const num = (v: unknown): number => Number(v ?? 0);

/**
 * Prices on each channel (spec 06 §6.6a): the wish is kept with the property
 * (`settings.pricing.markupBps`), what was sent with the connection, and what a channel
 * keeps is measured on the account's own bookings unless the host typed it.
 */
export class DrizzleChannelPriceRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  /** Every connection to a channel a price can be added on, removed ones excluded. */
  async connections(filter: { propertyId?: string } = {}): Promise<ChannelPriceConnection[]> {
    const rows = await rawRows<{
      id: string;
      property_id: string;
      adapter_code: string;
      channex_channel_id: string | null;
      state: string;
      settings: Record<string, unknown>;
      pricing: unknown;
      sent_markup_bps: number | null;
      sent_at: string | null;
      sent_on: string | null;
      markup_problem: MarkupProblem | null;
    }>(
      this.tx,
      sql`select c.id, c.property_id, c.adapter_code, c.channex_channel_id, c.state, c.settings,
            p.settings -> 'pricing' as pricing, c.sent_markup_bps, c.markup_problem,
            to_char(c.markup_sent_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as sent_at,
            ${dayThere(sql`c.markup_sent_at`)}::text as sent_on
          from channel_connection c join property p on p.id = c.property_id
          where c.org_id = ${this.orgId} and c.archived_at is null and c.adapter_code <> 'direct'
            and p.archived_at is null
            ${filter.propertyId ? sql`and c.property_id = ${filter.propertyId}` : sql``}
          order by c.created_at, c.id`,
    );
    return rows.flatMap((r) => {
      const channel = channelKey(r.adapter_code);
      if (!isOta(channel)) return [];
      return [
        {
          id: r.id,
          propertyId: r.property_id,
          adapterCode: r.adapter_code,
          channel,
          channexChannelId: r.channex_channel_id,
          state: r.state,
          settings: r.settings,
          wantedBps: parsePricingDefaults(r.pricing).markupBps[channel] ?? 0,
          sentBps: r.sent_markup_bps,
          sentAt: r.sent_at,
          sentOn: r.sent_on,
          problem: r.markup_problem,
        },
      ];
    });
  }

  /** The local rate plans each connection maps. */
  async mappedPlans(connectionIds: readonly string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (connectionIds.length === 0) return out;
    for (const r of await rawRows<{ connection_id: string; plans: string[] }>(
      this.tx,
      sql`select connection_id, array_agg(distinct rate_plan_id::text) as plans from channel_mapping
          where connection_id in (${sql.join(
            connectionIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )}) group by 1`,
    ))
      out.set(r.connection_id, r.plans);
    return out;
  }

  /** The listings with what is asked for on each channel and a typical price of theirs. */
  async listings(today: string): Promise<ChannelPriceListing[]> {
    const rows = await rawRows<{
      id: string;
      title: string;
      city: string | null;
      currency: string;
      pricing: unknown;
      price: string | number | null;
    }>(
      this.tx,
      sql`select p.id, p.title, nullif(p.address ->> 'city', '') as city, p.currency,
            p.settings -> 'pricing' as pricing, r.price
          from property p
          left join lateral (
            select percentile_disc(0.5) within group (order by (d.values ->> 'rate')::bigint) as price
            from rate_plan rp join rate_day d on d.rate_plan_id = rp.id
            where rp.property_id = p.id and rp.archived_at is null and rp.parent_rate_plan_id is null
              and d.date >= ${today}::date and d.date < ${today}::date + 60 and d.values ? 'rate'
          ) r on true
          where p.org_id = ${this.orgId} and p.archived_at is null and p.state <> 'archived'
          order by p.title, p.id`,
    );
    return rows.map((r) => ({
      propertyId: r.id,
      title: r.title,
      city: r.city,
      currency: r.currency,
      markupBps: parsePricingDefaults(r.pricing).markupBps,
      priceMinor: r.price === null ? null : num(r.price),
    }));
  }

  /**
   * What each channel kept on bookings made since `sinceDate` that carry a commission. An
   * Airbnb connection authorised through the provider saves the payout as the booking's total
   * (docs: channel-api-examples/airbnb), so its fee is measured on payout plus fee.
   */
  async measuredFees(sinceDate: string): Promise<MeasuredChannelFee[]> {
    const rows = await rawRows<{
      ota_name: string;
      net: boolean;
      bookings: number;
      total: string;
      commission: string;
    }>(
      this.tx,
      sql`select b.ota_name,
            exists (select 1 from channel_connection c where c.property_id = b.property_id
              and c.adapter_code = 'AirBNB' and c.settings ->> 'managedIn' = 'channex') and b.ota_name ilike '%airbnb%' as net,
            count(*)::int as bookings, sum(b.total_amount_minor) as total, sum(b.ota_commission_minor) as commission
          from booking b
          where b.org_id = ${this.orgId} and b.status <> 'cancelled' and b.ota_commission_minor > 0
            and b.total_amount_minor > 0 and b.ota_name is not null and b.created_at >= ${sinceDate}::date
          group by 1, 2`,
    );
    const sums = new Map<
      OtaChannel,
      { bookings: number; paidMinor: number; commissionMinor: number }
    >();
    for (const r of rows) {
      const channel = channelKey(r.ota_name);
      if (!isOta(channel)) continue;
      const s = sums.get(channel) ?? { bookings: 0, paidMinor: 0, commissionMinor: 0 };
      s.bookings += num(r.bookings);
      s.commissionMinor += num(r.commission);
      s.paidMinor += num(r.total) + (r.net ? num(r.commission) : 0);
      sums.set(channel, s);
    }
    return OTA_CHANNELS.flatMap((channel) => {
      const s = sums.get(channel);
      const bps = s
        ? measuredFee({ totalMinor: s.paidMinor, commissionMinor: s.commissionMinor, net: false })
        : null;
      return s && bps !== null ? [{ channel, bps, bookings: s.bookings }] : [];
    });
  }

  /** The fees the host typed, for channels that report none or bill apart. */
  async typedFees(): Promise<Partial<Record<OtaChannel, number>>> {
    const [r] = await rawRows<{ fees: unknown }>(
      this.tx,
      sql`select settings -> 'channel_fee_bps' as fees from organization where id = ${this.orgId}`,
    );
    const o = (r?.fees ?? {}) as Record<string, unknown>;
    const out: Partial<Record<OtaChannel, number>> = {};
    for (const ch of OTA_CHANNELS) {
      const v = o[ch];
      if (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= MAX_FEE_BPS) out[ch] = v;
    }
    return out;
  }

  /** Keep a typed fee, or go back to the measured one with null. */
  async saveTypedFee(channel: OtaChannel, bps: number | null): Promise<void> {
    const fees = await this.typedFees();
    if (bps === null) delete fees[channel];
    else fees[channel] = Math.min(MAX_FEE_BPS, Math.max(0, Math.trunc(bps)));
    await this.tx.execute(
      sql`update organization set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{channel_fee_bps}', ${JSON.stringify(fees)}::jsonb), updated_at = now() where id = ${this.orgId}`,
    );
  }

  /**
   * What listings add on their channels; every other pricing setting stays as it is. The
   * host said so here, so from now on the price rule of those connections is ours to keep.
   */
  async setMarkups(
    changes: ReadonlyArray<{ propertyId: string; channel: OtaChannel; bps: number }>,
  ): Promise<void> {
    if (changes.length === 0) return;
    const ids = [...new Set(changes.map((c) => c.propertyId))].sort(byCharacter);
    const uuids = (list: readonly string[]) =>
      sql.join(
        list.map((id) => sql`${id}::uuid`),
        sql`, `,
      );
    const rows = await rawRows<{ id: string; pricing: unknown }>(
      this.tx,
      sql`select id, settings -> 'pricing' as pricing from property
          where id in (${uuids(ids)}) order by id for update`,
    );
    if (rows.length === 0) return;
    const next = rows.map((r) => {
      const pricing = parsePricingDefaults(r.pricing);
      const markupBps: Record<string, unknown> = { ...pricing.markupBps };
      for (const c of changes) if (c.propertyId === r.id) markupBps[c.channel] = c.bps;
      return { id: r.id, pricing: parsePricingDefaults({ ...pricing, markupBps }) };
    });
    await this.tx.execute(
      sql`update property p
          set settings = jsonb_set(coalesce(p.settings, '{}'::jsonb), '{pricing}', v.pricing), updated_at = now()
          from (values ${sql.join(
            next.map((n) => sql`(${n.id}::uuid, ${JSON.stringify(n.pricing)}::jsonb)`),
            sql`, `,
          )}) as v(id, pricing)
          where p.id = v.id`,
    );
    const asked = new Set(changes.map((c) => `${c.propertyId}:${c.channel}`));
    const taken = (await this.connections()).filter(
      (c) =>
        asked.has(`${c.propertyId}:${c.channel}`) &&
        c.sentBps === null &&
        c.channexChannelId !== null,
    );
    if (taken.length > 0)
      await this.tx.execute(
        sql`update channel_connection set sent_markup_bps = 0, updated_at = now()
            where sent_markup_bps is null and id in (${uuids(taken.map((c) => c.id))})`,
      );
  }

  /** The provider holds this markup now. */
  async markSent(connectionIds: readonly string[], bps: number, at: string): Promise<void> {
    if (connectionIds.length === 0) return;
    await this.tx.execute(
      sql`update channel_connection set sent_markup_bps = ${bps}, markup_sent_at = ${at}::timestamptz, markup_problem = null, updated_at = now()
          where id in (${sql.join(
            connectionIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`,
    );
  }

  async markProblem(connectionId: string, problem: MarkupProblem | null): Promise<void> {
    await this.tx.execute(
      sql`update channel_connection set markup_problem = ${problem ? JSON.stringify(problem) : null}::jsonb, updated_at = now() where id = ${connectionId}`,
    );
  }
}
