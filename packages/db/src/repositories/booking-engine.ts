import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import {
  activeHoldsByDate,
  channelKey,
  markupsOnChannels,
  parsePricingDefaults,
  type ChannelKey,
  type PricingDefaults,
  Id,
  type Crypto,
  type Extra,
  type GuaranteePolicy,
  type PromoCode,
  type Quote,
  type SearchableRoomType,
  type TaxRules,
  type BillNow,
  type Instalment,
  type InstalmentTerms,
  type PaymentRule,
} from "@pms/core";
import * as s from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";
import { BOOKING_DUE, PAID } from "./booking-money.js";

const num = (v: unknown): number => Number(v ?? 0);

const inList = (ids: readonly string[]): SQL =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/** The rows of each of them, in the order they came. */
function groupedBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(key(row));
    if (group) group.push(row);
    else groups.set(key(row), [row]);
  }
  return groups;
}

export interface EngineSettings {
  propertyId: string;
  enabled: boolean;
  connectionId: string | null;
  guarantee: GuaranteePolicy;
  taxes: TaxRules;
  theme: Record<string, string>;
  description: string | null;
  attributes: string[];
  lat: string | null;
  lng: string | null;
  accessRevealHours: number;
  analyticsSnippet: string | null;
  abandonmentEmails: boolean;
  houseManual: string | null;
}

export interface StorefrontProperty {
  id: string;
  title: string;
  currency: string;
  timezone: string;
  address: Record<string, string>;
  settings: EngineSettings;
  photos: Array<{ id: string; storageKey: string; kind: string }>;
  policy: {
    title: string;
    cancellation: Record<string, unknown>;
    deposit: Record<string, unknown>;
    checkInTime: string;
    checkOutTime: string;
  } | null;
  minRateMinor: number | null;
  /** What the booking site shows on a card (spec 10 §10.3): the kind, who it sleeps, the reviews. */
  kind: string;
  /** The largest room type's maximum occupancy; null when no room type says. */
  sleeps: number | null;
  /** Visible reviews: the count and the sum of their ratings out of ten (no float average stored). */
  reviews: { count: number; ratingSum: number };
  /** What each channel adds now, for the "€122 on Airbnb" comparison, and what booking direct takes off. */
  pricing: Pick<PricingDefaults, "markupBps" | "discounts">;
  /** The channels the property is live on, by channel key, direct excluded. */
  listedOn: ChannelKey[];
}

export interface HoldRow {
  id: string;
  propertyId: string;
  roomTypeId: string;
  ratePlanId: string;
  arrivalDate: string;
  departureDate: string;
  rooms: number;
  adults: number;
  children: number;
  childAges: number[];
  quote: Quote;
  promoCode: string | null;
  extras: Array<{ id: string; quantity: number }>;
  locale: string;
  guest: {
    name: string;
    surname: string;
    email: string;
    phone: string | null;
    language: string;
    requests: string | null;
  } | null;
  consentMarketing: boolean;
  state: string;
  expiresAt: string;
  idempotencyKey: string | null;
  bookingId: string | null;
  paymentIntentId: string | null;
  /** The offer whose nights it keeps (spec 10 §10.5b). */
  stayQuoteId: string | null;
}

/** A hold as far as giving its room back, or finding out about its payment, goes. */
export interface HeldRoom {
  id: string;
  propertyId: string;
  roomTypeId: string;
  arrivalDate: string;
  departureDate: string;
  state: string;
  /** A payment started for this hold (a redirect checkout the guest may still complete). */
  paymentIntentId: string | null;
  paymentStartedAt: string | null;
  expiresAt: string;
}

const DEFAULT_SETTINGS = (propertyId: string): EngineSettings => ({
  propertyId,
  enabled: false,
  connectionId: null,
  guarantee: { kind: "pay_at_property" },
  taxes: { vatBps: 0, cityTaxPerPersonNightMinor: 0, cityTaxMaxNights: null },
  theme: {},
  description: null,
  attributes: [],
  lat: null,
  lng: null,
  accessRevealHours: 24,
  analyticsSnippet: null,
  abandonmentEmails: false,
  houseManual: null,
});

/** The direct channel's storage: settings, storefront reads, holds, promo codes, extras, guest sessions, pre-check-in (spec 10). */
/**
 * The organization whose places `/book` shows (spec 10 §10.3): the one the address names, by its id
 * or by the short name it chose, if it has a booking site. An address that names nobody opens the
 * only booking site there is, and nothing where there are several. Runs without a tenant.
 */
export async function storefrontOrg(
  tx: Tx,
  named: string | null,
): Promise<{ id: string; name: string } | null> {
  const asked =
    named === null ? sql`` : Id.is(named) ? sql`and o.id = ${named}` : sql`and o.slug = ${named}`;
  const found = await rawRows<{ id: string; name: string }>(
    tx,
    sql`select o.id, o.name from organization o
        where exists (select 1 from booking_engine_settings s join property p on p.id = s.property_id
                      where s.org_id = o.id and s.enabled and p.archived_at is null) ${asked}
        limit 2`,
  );
  return found.length === 1 ? found[0]! : null;
}

export class DrizzleBookingEngineRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Crypto,
  ) {}

  // ---- settings ---------------------------------------------------------------------------------

  async settings(propertyId: string): Promise<EngineSettings> {
    return (await this.settingsOf([propertyId])).get(propertyId)!;
  }

  /** The settings of each of them; what nobody has set up yet has the defaults. */
  private async settingsOf(propertyIds: string[]): Promise<Map<string, EngineSettings>> {
    const rows = await this.tx
      .select()
      .from(s.bookingEngineSettings)
      .where(inArray(s.bookingEngineSettings.propertyId, propertyIds));
    const of = new Map(propertyIds.map((id) => [id, DEFAULT_SETTINGS(id)]));
    for (const r of rows)
      of.set(r.propertyId, {
        propertyId: r.propertyId,
        enabled: r.enabled,
        connectionId: r.connectionId,
        guarantee: r.guarantee as unknown as GuaranteePolicy,
        taxes: r.taxes as unknown as TaxRules,
        theme: r.theme,
        description: r.description,
        attributes: r.attributes,
        lat: r.lat,
        lng: r.lng,
        accessRevealHours: r.accessRevealHours,
        analyticsSnippet: r.analyticsSnippet,
        abandonmentEmails: r.abandonmentEmails,
        houseManual: r.houseManual,
      });
    return of;
  }

  async saveSettings(
    propertyId: string,
    patch: Partial<Omit<EngineSettings, "propertyId">>,
  ): Promise<void> {
    const current = await this.settings(propertyId);
    const next = { ...current, ...patch };
    await this.tx
      .insert(s.bookingEngineSettings)
      .values({
        propertyId,
        orgId: this.orgId,
        enabled: next.enabled,
        connectionId: next.connectionId,
        guarantee: next.guarantee,
        taxes: next.taxes as unknown as Record<string, unknown>,
        theme: next.theme,
        description: next.description,
        attributes: next.attributes,
        lat: next.lat,
        lng: next.lng,
        accessRevealHours: next.accessRevealHours,
        analyticsSnippet: next.analyticsSnippet,
        abandonmentEmails: next.abandonmentEmails,
        houseManual: next.houseManual,
      })
      .onConflictDoUpdate({
        target: s.bookingEngineSettings.propertyId,
        set: {
          enabled: next.enabled,
          connectionId: next.connectionId,
          guarantee: next.guarantee,
          taxes: next.taxes as unknown as Record<string, unknown>,
          theme: next.theme,
          description: next.description,
          attributes: next.attributes,
          lat: next.lat,
          lng: next.lng,
          accessRevealHours: next.accessRevealHours,
          analyticsSnippet: next.analyticsSnippet,
          abandonmentEmails: next.abandonmentEmails,
          houseManual: next.houseManual,
          updatedAt: sql`now()`,
        },
      });
  }

  // ---- storefront reads (public, no PII) ---------------------------------------------------------

  /**
   * Properties with the engine enabled, for the portfolio storefront (spec 10 §10.3). A guest with
   * an offer of their own sees the listing `evenIfOff`: a host can quote without a booking site.
   */
  async storefront(
    filter: { propertyId?: string | null; attributes?: string[]; evenIfOff?: boolean } = {},
  ): Promise<StorefrontProperty[]> {
    const rows = await rawRows<{
      id: string;
      title: string;
      currency: string;
      timezone: string;
      address: Record<string, string>;
      min_rate: number | null;
      kind: string;
      sleeps: number | null;
      review_count: number;
      rating_sum: number;
      pricing: unknown;
      markups: Record<string, number | null> | null;
      content_photos: unknown;
      channels: string[] | null;
    }>(
      this.tx,
      sql`select p.id, p.title, p.currency, p.timezone, p.address, p.kind,
            (select min((rd.values->>'rate')::bigint) from rate_day rd join rate_plan rp on rp.id = rd.rate_plan_id where rp.property_id = p.id and rd.date >= (now() at time zone p.timezone)::date and rd.date < (now() at time zone p.timezone)::date + 60 and rd.values ? 'rate') as min_rate,
            (select max(rt.max_occupancy) from room_type rt where rt.property_id = p.id and rt.archived_at is null) as sleeps,
            (select count(*)::int from review rv where rv.property_id = p.id and not rv.hidden) as review_count,
            (select coalesce(sum(rv.rating), 0)::int from review rv where rv.property_id = p.id and not rv.hidden) as rating_sum,
            p.settings -> 'pricing' as pricing,
            (select jsonb_object_agg(cc.adapter_code, cc.sent_markup_bps) from channel_connection cc
              where cc.property_id = p.id and cc.archived_at is null and cc.state = 'active') as markups,
            p.settings #> '{content,photos}' as content_photos,
            (select array_agg(distinct cc.adapter_code) from channel_connection cc
              where cc.property_id = p.id and cc.archived_at is null and cc.adapter_code <> 'direct' and cc.state in ('active', 'mapped')) as channels
          from property p left join booking_engine_settings bes on bes.property_id = p.id
          where p.org_id = ${this.orgId} and p.archived_at is null
            ${filter.evenIfOff ? sql`` : sql`and p.state = 'live' and bes.enabled`}
            ${filter.propertyId ? sql`and p.id = ${filter.propertyId}` : sql``}
          order by p.title`,
    );
    if (rows.length === 0) return [];
    // one question for all of them: a portfolio of two hundred would ask six hundred otherwise
    const ids = rows.map((r) => r.id);
    const settingsOf = await this.settingsOf(ids);
    const photosOf = groupedBy(
      await rawRows<{ property_id: string; id: string; storage_key: string; kind: string }>(
        this.tx,
        sql`select property_id, id, storage_key, kind from (
              select property_id, id, storage_key, kind, position,
                row_number() over (partition by property_id order by position) as place
              from photo where property_id in (${inList(ids)})) ph
            where place <= 12 order by property_id, place`,
      ),
      (p) => p.property_id,
    );
    const policyOf = groupedBy(
      await rawRows<{
        property_id: string;
        title: string;
        cancellation: Record<string, unknown>;
        deposit: Record<string, unknown>;
        check_in_time: string;
        check_out_time: string;
      }>(
        this.tx,
        sql`select distinct on (property_id) property_id, title, cancellation, deposit, check_in_time, check_out_time
            from policy where property_id in (${inList(ids)}) order by property_id, id`,
      ),
      (p) => p.property_id,
    );
    const out: StorefrontProperty[] = [];
    for (const r of rows) {
      const settings = settingsOf.get(r.id)!;
      if (
        filter.attributes?.length &&
        !filter.attributes.every((a) => settings.attributes.includes(a))
      )
        continue;
      const photos = photosOf.get(r.id) ?? [];
      const [policy] = policyOf.get(r.id) ?? [];
      out.push({
        id: r.id,
        title: r.title,
        currency: r.currency,
        timezone: r.timezone,
        address: r.address,
        settings,
        // uploaded photos first; a listing imported with photo URLs in its content uses those
        photos:
          photos.length > 0
            ? photos.map((p) => ({ id: p.id, storageKey: p.storage_key, kind: p.kind }))
            : (Array.isArray(r.content_photos) ? r.content_photos : [])
                .filter((u): u is string => typeof u === "string" && u.length > 0)
                .slice(0, 12)
                .map((u, i) => ({ id: `content-${String(i)}`, storageKey: u, kind: "photo" })),
        kind: r.kind,
        sleeps: r.sleeps === null ? null : num(r.sleeps),
        reviews: { count: num(r.review_count), ratingSum: num(r.rating_sum) },
        pricing: {
          markupBps: markupsOnChannels(r.markups),
          discounts: parsePricingDefaults(r.pricing).discounts,
        },
        listedOn: [...new Set((r.channels ?? []).map((c) => channelKey(c)))].filter(
          (c) => c !== "direct",
        ),
        policy: policy
          ? {
              title: policy.title,
              cancellation: policy.cancellation,
              deposit: policy.deposit,
              checkInTime: policy.check_in_time,
              checkOutTime: policy.check_out_time,
            }
          : null,
        minRateMinor: r.min_rate === null ? null : num(r.min_rate),
      });
    }
    return out;
  }

  /** What booking this listing direct takes off, and the calendar its days are counted in. */
  async directPricing(
    propertyId: string,
  ): Promise<{ discounts: PricingDefaults["discounts"]; timezone: string }> {
    const [r] = await rawRows<{ pricing: unknown; timezone: string }>(
      this.tx,
      sql`select settings -> 'pricing' as pricing, timezone from property where id = ${propertyId}`,
    );
    return {
      discounts: parsePricingDefaults(r?.pricing).discounts,
      timezone: r?.timezone ?? "UTC",
    };
  }

  /** The names a guest sees for a held room and rate, for the checkout summary. */
  async labels(
    roomTypeId: string,
    ratePlanId: string,
  ): Promise<{ roomType: string | null; ratePlan: string | null }> {
    const [r] = await rawRows<{ room_type: string | null; rate_plan: string | null }>(
      this.tx,
      sql`select (select title from room_type where id = ${roomTypeId}) as room_type,
                 (select title from rate_plan where id = ${ratePlanId}) as rate_plan`,
    );
    return { roomType: r?.room_type ?? null, ratePlan: r?.rate_plan ?? null };
  }

  /** Room types with their rate plans' cells and availability for a stay: the input to `searchOffers` (BE-2). */
  async searchable(
    propertyId: string,
    arrivalDate: string,
    departureDate: string,
  ): Promise<SearchableRoomType[]> {
    return (
      (await this.searchableOf([propertyId], arrivalDate, departureDate)).get(propertyId) ?? []
    );
  }

  /** The same for several listings, by listing. */
  async searchableOf(
    propertyIds: string[],
    arrivalDate: string,
    departureDate: string,
  ): Promise<Map<string, SearchableRoomType[]>> {
    if (propertyIds.length === 0) return new Map();
    const rts = await rawRows<{
      id: string;
      property_id: string;
      title: string;
      max_occupancy: number | null;
      occ_adults: number;
      occ_children: number;
    }>(
      this.tx,
      sql`select id, property_id, title, max_occupancy, occ_adults, occ_children from room_type where property_id in (${inList(propertyIds)}) and archived_at is null order by title`,
    );
    const cells = await rawRows<{
      id: string;
      room_type_id: string;
      title: string;
      currency: string;
      direct_only: boolean;
      meal_plan: string | null;
      date: string;
      values: Record<string, unknown>;
    }>(
      this.tx,
      sql`select rp.id, rp.room_type_id, rp.title, rp.currency, rp.direct_only, rp.meal_plan, rd.date::text, rd.values
          from rate_plan rp join rate_day rd on rd.rate_plan_id = rp.id
          where rp.property_id in (${inList(propertyIds)}) and rp.archived_at is null and rd.date >= ${arrivalDate} and rd.date < ${departureDate}
            and not exists (select 1 from channel_mapping cm join channel_connection cc on cc.id = cm.connection_id where cm.rate_plan_id = rp.id and cc.adapter_code <> 'direct' and cc.archived_at is null and rp.direct_only)
          order by rp.title, rd.date`,
    );
    const avail = await rawRows<{ room_type_id: string; date: string; available: number }>(
      this.tx,
      sql`select ad.room_type_id, ad.date::text, ad.available
          from availability_day ad join room_type rt on rt.id = ad.room_type_id
          where rt.property_id in (${inList(propertyIds)}) and rt.archived_at is null and ad.date >= ${arrivalDate} and ad.date < ${departureDate}`,
    );
    const cellsOf = groupedBy(cells, (c) => c.room_type_id);
    const availabilityOf = groupedBy(avail, (a) => a.room_type_id);
    const rooms = rts.map((rt) => ({
      propertyId: rt.property_id,
      roomType: {
        roomTypeId: rt.id,
        title: rt.title,
        maxOccupancy: rt.max_occupancy ?? rt.occ_adults + rt.occ_children,
        availability: new Map(
          (availabilityOf.get(rt.id) ?? []).map((a) => [a.date, num(a.available)]),
        ),
        ratePlans: [...groupedBy(cellsOf.get(rt.id) ?? [], (c) => c.id).values()].map((nights) => {
          const [plan] = nights;
          return {
            ratePlanId: plan!.id,
            title: plan!.title,
            currency: plan!.currency,
            directOnly: plan!.direct_only,
            mealPlan: plan!.meal_plan,
            cells: nights.map((c) => ({ ratePlanId: c.id, date: c.date, values: c.values })),
          };
        }),
      } satisfies SearchableRoomType,
    }));
    return new Map(
      [...groupedBy(rooms, (r) => r.propertyId)].map(([id, of]) => [id, of.map((r) => r.roomType)]),
    );
  }

  // ---- holds (BE-5, BE-6) --------------------------------------------------------------------------

  /** Live holds per date for a room type; the availability derivation subtracts them (INV-2). */
  async activeHolds(
    propertyId: string,
    roomTypeId: string,
    dateFrom: string,
    dateTo: string,
    nowIso: string,
  ): Promise<Map<string, number>> {
    return activeHoldCounts(this.tx, propertyId, roomTypeId, dateFrom, dateTo, nowIso);
  }

  async createHold(h: {
    propertyId: string;
    roomTypeId: string;
    ratePlanId: string;
    arrivalDate: string;
    departureDate: string;
    adults: number;
    children: number;
    childAges: number[];
    quote: Quote;
    promoCode: string | null;
    extras: Array<{ id: string; quantity: number }>;
    locale: string;
    expiresAt: string;
    guest?: NonNullable<HoldRow["guest"]>;
    stayQuoteId?: string;
  }): Promise<string> {
    const id = Id.next();
    await this.tx.insert(s.bookingHold).values({
      id,
      orgId: this.orgId,
      propertyId: h.propertyId,
      roomTypeId: h.roomTypeId,
      ratePlanId: h.ratePlanId,
      arrivalDate: h.arrivalDate,
      departureDate: h.departureDate,
      adults: h.adults,
      children: h.children,
      childAges: h.childAges,
      quote: h.quote as unknown as Record<string, unknown>,
      promoCode: h.promoCode,
      extras: h.extras,
      locale: h.locale,
      expiresAt: h.expiresAt,
      ...(h.guest ? { guestEnc: await this.crypto.seal(JSON.stringify(h.guest)) } : {}),
      ...(h.stayQuoteId ? { stayQuoteId: h.stayQuoteId } : {}),
    });
    return id;
  }

  async hold(id: string): Promise<HoldRow | null> {
    const [r] = await this.tx
      .select()
      .from(s.bookingHold)
      .where(and(eq(s.bookingHold.id, id), eq(s.bookingHold.orgId, this.orgId)));
    if (!r) return null;
    return {
      id: r.id,
      propertyId: r.propertyId,
      roomTypeId: r.roomTypeId,
      ratePlanId: r.ratePlanId,
      arrivalDate: r.arrivalDate,
      departureDate: r.departureDate,
      rooms: r.rooms,
      adults: r.adults,
      children: r.children,
      childAges: r.childAges,
      quote: r.quote as unknown as Quote,
      promoCode: r.promoCode,
      extras: r.extras,
      locale: r.locale,
      guest: r.guestEnc
        ? (JSON.parse(await this.crypto.open(r.guestEnc)) as HoldRow["guest"])
        : null,
      consentMarketing: r.consentMarketing,
      state: r.state,
      expiresAt: new Date(r.expiresAt).toISOString(),
      idempotencyKey: r.idempotencyKey,
      bookingId: r.bookingId,
      paymentIntentId: r.paymentIntentId,
      stayQuoteId: r.stayQuoteId,
    };
  }

  async updateHold(
    id: string,
    patch: {
      quote?: Quote;
      extras?: Array<{ id: string; quantity: number }>;
      promoCode?: string | null;
      guest?: NonNullable<HoldRow["guest"]>;
      consentMarketing?: boolean;
      paymentIntentId?: string | null;
      paymentStartedAt?: string | null;
      paymentCheckAt?: string | null;
      state?: "held";
      expiresAt?: string;
    },
  ): Promise<void> {
    await this.tx
      .update(s.bookingHold)
      .set({
        ...(patch.quote ? { quote: patch.quote as unknown as Record<string, unknown> } : {}),
        ...(patch.extras ? { extras: patch.extras } : {}),
        ...(patch.promoCode !== undefined ? { promoCode: patch.promoCode } : {}),
        ...(patch.guest ? { guestEnc: await this.crypto.seal(JSON.stringify(patch.guest)) } : {}),
        ...(patch.consentMarketing !== undefined
          ? { consentMarketing: patch.consentMarketing }
          : {}),
        ...(patch.paymentIntentId !== undefined ? { paymentIntentId: patch.paymentIntentId } : {}),
        ...(patch.paymentStartedAt !== undefined
          ? { paymentStartedAt: patch.paymentStartedAt }
          : {}),
        ...(patch.paymentCheckAt !== undefined ? { paymentCheckAt: patch.paymentCheckAt } : {}),
        ...(patch.state ? { state: patch.state } : {}),
        ...(patch.expiresAt ? { expiresAt: patch.expiresAt } : {}),
        updatedAt: sql`now()`,
      })
      .where(and(eq(s.bookingHold.id, id), eq(s.bookingHold.orgId, this.orgId)));
  }

  /**
   * BE-6: convert the hold exactly once. The idempotency key is unique per org;
   * a second confirm with the same key returns the booking the first one made.
   */
  async claimHold(
    id: string,
    idempotencyKey: string,
  ): Promise<{ claimed: boolean; bookingId: string | null; state: string }> {
    const rows = await rawRows<{
      state: string;
      booking_id: string | null;
      idempotency_key: string | null;
    }>(
      this.tx,
      sql`select state, booking_id, idempotency_key from booking_hold where id = ${id} and org_id = ${this.orgId} for update`,
    );
    const r = rows[0];
    if (!r) return { claimed: false, bookingId: null, state: "missing" };
    if (r.state === "converted")
      return { claimed: false, bookingId: r.booking_id, state: "converted" };
    if (r.state !== "held") return { claimed: false, bookingId: null, state: r.state };
    await this.tx.execute(
      sql`update booking_hold set idempotency_key = ${idempotencyKey}, updated_at = now() where id = ${id}`,
    );
    return { claimed: true, bookingId: null, state: "held" };
  }

  async convertHold(id: string, bookingId: string): Promise<void> {
    await this.tx.execute(
      sql`update booking_hold set state = 'converted', booking_id = ${bookingId}, payment_check_at = null, updated_at = now()
          where id = ${id} and org_id = ${this.orgId}`,
    );
  }

  async releaseHold(id: string, state: "released" | "expired" = "released"): Promise<void> {
    await this.tx.execute(
      sql`update booking_hold set state = ${state}, updated_at = now() where id = ${id} and org_id = ${this.orgId} and state = 'held'`,
    );
  }

  /** Holds past their expiry, still counted against availability: the sweep releases them (BE-5). */
  async expiredHolds(nowIso: string): Promise<HeldRoom[]> {
    return this.heldRooms(sql`state = 'held' and expires_at <= ${nowIso}`);
  }

  /**
   * Holds whose guest went to pay and did not come back, when it is time to ask the service again:
   * the nights of an offer are kept for days, and a page that was opened can be paid after the
   * room was given back.
   */
  async paymentsToCheck(nowIso: string): Promise<HeldRoom[]> {
    return this.heldRooms(
      sql`payment_check_at <= ${nowIso} and payment_intent_id is not null and state <> 'converted'
            and not (state = 'held' and expires_at <= ${nowIso})`,
    );
  }

  private async heldRooms(where: ReturnType<typeof sql>): Promise<HeldRoom[]> {
    const utc = (column: string) =>
      sql`to_char(${sql.raw(column)} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
    return rawRows<HeldRoom>(
      this.tx,
      sql`select id, property_id as "propertyId", room_type_id as "roomTypeId", arrival_date::text as "arrivalDate",
            departure_date::text as "departureDate", state, payment_intent_id as "paymentIntentId",
            ${utc("payment_started_at")} as "paymentStartedAt", ${utc("expires_at")} as "expiresAt"
          from booking_hold where org_id = ${this.orgId} and ${where}`,
    );
  }

  /** Abandoned checkouts with consent (spec 10 §10.5): guest details entered, no booking, hold gone. */
  /**
   * Checkouts that a guest left and asked to be written to about. The one of a quote is no such
   * checkout: a quote has a reminder and an address of its own (spec 10 §10.5b).
   */
  async abandoned(sinceIso: string): Promise<
    Array<{
      id: string;
      propertyId: string;
      guest: NonNullable<HoldRow["guest"]>;
      arrivalDate: string;
      locale: string;
    }>
  > {
    const rows = await rawRows<{
      id: string;
      property_id: string;
      guest_enc: string;
      arrival_date: string;
      locale: string;
    }>(
      this.tx,
      sql`select id, property_id, guest_enc, arrival_date::text, locale from booking_hold where org_id = ${this.orgId} and state in ('expired', 'released') and stay_quote_id is null and consent_marketing and guest_enc is not null and recovery_mailed_at is null and updated_at >= ${sinceIso}`,
    );
    const out = [];
    for (const r of rows)
      out.push({
        id: r.id,
        propertyId: r.property_id,
        guest: JSON.parse(await this.crypto.open(r.guest_enc)) as NonNullable<HoldRow["guest"]>,
        arrivalDate: r.arrival_date,
        locale: r.locale,
      });
    return out;
  }

  async markRecoveryMailed(holdId: string): Promise<void> {
    await this.tx.execute(
      sql`update booking_hold set recovery_mailed_at = now() where id = ${holdId} and org_id = ${this.orgId}`,
    );
  }

  // ---- promo codes and extras (spec 10 §10.5) ------------------------------------------------------

  async promo(code: string): Promise<PromoCode | null> {
    const [r] = await this.tx
      .select()
      .from(s.promoCode)
      .where(
        and(eq(s.promoCode.orgId, this.orgId), eq(s.promoCode.code, code.trim().toUpperCase())),
      );
    return r
      ? {
          code: r.code,
          kind: r.kind as PromoCode["kind"],
          value: r.value,
          validFrom: r.validFrom,
          validTo: r.validTo,
          stayFrom: r.stayFrom,
          stayTo: r.stayTo,
          minNights: r.minNights,
          maxUses: r.maxUses,
          uses: r.uses,
          singleUse: r.singleUse,
          active: r.active,
          propertyId: r.propertyId,
        }
      : null;
  }

  async listPromos(): Promise<Array<PromoCode & { id: string }>> {
    const rows = await this.tx
      .select()
      .from(s.promoCode)
      .where(eq(s.promoCode.orgId, this.orgId))
      .orderBy(s.promoCode.code);
    return rows.map((r) => ({
      id: r.id,
      code: r.code,
      kind: r.kind as PromoCode["kind"],
      value: r.value,
      validFrom: r.validFrom,
      validTo: r.validTo,
      stayFrom: r.stayFrom,
      stayTo: r.stayTo,
      minNights: r.minNights,
      maxUses: r.maxUses,
      uses: r.uses,
      singleUse: r.singleUse,
      active: r.active,
      propertyId: r.propertyId,
    }));
  }

  async savePromo(p: Omit<PromoCode, "uses"> & { createdBy: string }): Promise<string> {
    const id = Id.next();
    await this.tx
      .insert(s.promoCode)
      .values({
        id,
        orgId: this.orgId,
        propertyId: p.propertyId,
        code: p.code.trim().toUpperCase(),
        kind: p.kind,
        value: p.value,
        validFrom: p.validFrom,
        validTo: p.validTo,
        stayFrom: p.stayFrom,
        stayTo: p.stayTo,
        minNights: p.minNights,
        maxUses: p.maxUses,
        singleUse: p.singleUse,
        active: p.active,
        createdBy: p.createdBy,
      })
      .onConflictDoUpdate({
        target: [s.promoCode.orgId, s.promoCode.code],
        set: {
          kind: p.kind,
          value: p.value,
          validFrom: p.validFrom,
          validTo: p.validTo,
          stayFrom: p.stayFrom,
          stayTo: p.stayTo,
          minNights: p.minNights,
          maxUses: p.maxUses,
          singleUse: p.singleUse,
          active: p.active,
          propertyId: p.propertyId,
        },
      });
    return id;
  }

  async usePromo(code: string): Promise<void> {
    await this.tx.execute(
      sql`update promo_code set uses = uses + 1 where org_id = ${this.orgId} and code = ${code.trim().toUpperCase()}`,
    );
  }

  async extras(
    propertyId: string,
  ): Promise<
    Array<Extra & { description: string | null; active: boolean; needsConfirmation: boolean }>
  > {
    const rows = await this.tx
      .select()
      .from(s.extra)
      .where(and(eq(s.extra.propertyId, propertyId), eq(s.extra.orgId, this.orgId)))
      .orderBy(s.extra.name);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      priceMinor: r.priceMinor,
      per: r.per as Extra["per"],
      description: r.description,
      active: r.active,
      needsConfirmation: r.needsConfirmation,
    }));
  }

  async saveExtra(e: {
    id?: string | null;
    propertyId: string;
    name: string;
    description: string | null;
    priceMinor: number;
    per: Extra["per"];
    active: boolean;
    needsConfirmation?: boolean;
  }): Promise<string> {
    const id = e.id ?? Id.next();
    await this.tx
      .insert(s.extra)
      .values({
        id,
        orgId: this.orgId,
        propertyId: e.propertyId,
        name: e.name,
        description: e.description,
        priceMinor: e.priceMinor,
        per: e.per,
        active: e.active,
        needsConfirmation: e.needsConfirmation ?? false,
      })
      .onConflictDoUpdate({
        target: s.extra.id,
        set: {
          name: e.name,
          description: e.description,
          priceMinor: e.priceMinor,
          per: e.per,
          active: e.active,
          needsConfirmation: e.needsConfirmation ?? false,
        },
      });
    return id;
  }

  async setDirectOnly(ratePlanId: string, directOnly: boolean): Promise<void> {
    await this.tx.execute(
      sql`update rate_plan set direct_only = ${directOnly} where id = ${ratePlanId} and org_id = ${this.orgId}`,
    );
  }

  // ---- guest portal (spec 10 §10.6) ----------------------------------------------------------------

  async createGuestSession(
    bookingId: string,
    tokenHash: string,
    expiresAt: string,
  ): Promise<string> {
    const id = Id.next();
    await this.tx
      .insert(s.guestSession)
      .values({ id, orgId: this.orgId, bookingId, tokenHash, expiresAt });
    return id;
  }

  /**
   * The token of the stay's own link to the guest page: the same one each time, so a message, an
   * automatic answer and the team all point at one address. Works until 30 days after departure.
   */
  async stayToken(bookingId: string, nowIso: string): Promise<string | null> {
    const [b] = await rawRows<{ token: string | null; expires: string }>(
      this.tx,
      sql`select (select g.token_enc from guest_session g where g.booking_id = b.id and g.token_enc is not null
              and g.expires_at > ${nowIso} order by g.created_at desc limit 1) as token,
            to_char(b.departure_date + 30, 'YYYY-MM-DD"T00:00:00Z"') as expires
          from booking b where b.id = ${bookingId}`,
    );
    if (!b) return null;
    if (b.token) return this.crypto.open(b.token);
    const token = this.crypto.randomToken(32);
    await this.tx.insert(s.guestSession).values({
      id: Id.next(),
      orgId: this.orgId,
      bookingId,
      tokenHash: this.crypto.sha256Hex(token),
      tokenEnc: await this.crypto.seal(token),
      expiresAt: b.expires,
    });
    return token;
  }

  async guestSession(
    tokenHash: string,
    nowIso: string,
  ): Promise<{ id: string; bookingId: string } | null> {
    const [r] = await rawRows<{ id: string; booking_id: string }>(
      this.tx,
      sql`select id, booking_id from guest_session where token_hash = ${tokenHash} and expires_at > ${nowIso}`,
    );
    if (!r) return null;
    await this.tx.execute(sql`update guest_session set last_seen_at = now() where id = ${r.id}`);
    return { id: r.id, bookingId: r.booking_id };
  }
}

/** Payment rules and the instalments they produce (spec 10 §10.4). */
export class DrizzlePaymentRuleRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  async listRules(): Promise<PaymentRule[]> {
    const rows = await this.tx
      .select()
      .from(s.paymentRule)
      .orderBy(asc(s.paymentRule.position), asc(s.paymentRule.id));
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      trigger: r.trigger as PaymentRule["trigger"],
      offsetDays: r.offsetDays,
      amount:
        r.amountKind === "percent"
          ? { kind: "percent", percentBps: r.amountValue }
          : r.amountKind === "fixed"
            ? { kind: "fixed", amountMinor: r.amountValue }
            : { kind: "remainder" },
      propertyIds: r.propertyIds,
      channels: r.channels,
      enabled: r.enabled,
      position: r.position,
    }));
  }

  async saveRule(r: PaymentRule): Promise<void> {
    const row = {
      orgId: this.orgId,
      name: r.name,
      trigger: r.trigger,
      offsetDays: r.offsetDays,
      amountKind: r.amount.kind,
      amountValue:
        r.amount.kind === "percent"
          ? r.amount.percentBps
          : r.amount.kind === "fixed"
            ? r.amount.amountMinor
            : 0,
      propertyIds: r.propertyIds,
      channels: r.channels,
      enabled: r.enabled,
      position: r.position,
    };
    await this.tx
      .insert(s.paymentRule)
      .values({ id: r.id, ...row })
      .onConflictDoUpdate({ target: s.paymentRule.id, set: row });
  }

  async deleteRule(id: string): Promise<void> {
    await this.tx.delete(s.paymentRule).where(eq(s.paymentRule.id, id));
  }

  /** Write a booking's instalments; re-running with the same plan changes nothing. */
  async saveSchedule(
    bookingId: string,
    currency: string,
    instalments: readonly Instalment[],
  ): Promise<void> {
    for (const i of instalments)
      await this.tx
        .insert(s.paymentSchedule)
        .values({
          id: Id.next(),
          orgId: this.orgId,
          bookingId,
          ruleId: i.ruleId,
          name: i.name,
          dueOn: i.dueOn,
          amountMinor: i.amountMinor,
          trigger: i.terms.trigger,
          offsetDays: i.terms.offsetDays,
          amountKind: i.terms.amount.kind,
          amountValue:
            i.terms.amount.kind === "percent"
              ? i.terms.amount.percentBps
              : i.terms.amount.kind === "fixed"
                ? i.terms.amount.amountMinor
                : null,
          currency,
        })
        .onConflictDoNothing();
  }

  /** The bill that the instalments of a stay follow (core `replanInstalments`). */
  async billOf(bookingId: string): Promise<ScheduledBill | null> {
    const [r] = await rawRows<{
      status: string;
      currency: string;
      arrival: string;
      timezone: string;
      due: string;
      paid: string;
      extra: string;
    }>(
      this.tx,
      sql`select b.status, b.currency, b.arrival_date::text as arrival, p.timezone,
            ${BOOKING_DUE}::bigint as due, ${PAID}::bigint as paid,
            coalesce((select sum(m.amount_minor) from payment m join folio o on o.id = m.folio_id
              where o.booking_id = b.id and m.state in ('captured', 'refunded')
                and m.received_at > (select min(x.created_at) from payment_schedule x where x.booking_id = b.id)
                and not exists (select 1 from payment_schedule x
                  where x.booking_id = b.id and x.payment_id = coalesce(m.refund_of, m.id))), 0)::bigint as extra
          from booking b join property p on p.id = b.property_id where b.id = ${bookingId}`,
    );
    if (!r) return null;
    const open = num(r.due);
    return {
      cancelled: r.status === "cancelled",
      currency: r.currency,
      arrival: r.arrival,
      timezone: r.timezone,
      openMinor: open,
      totalMinor: open + num(r.paid),
      extraPaidMinor: num(r.extra),
    };
  }

  /** Its new sum and day; an open payment link of it asks for the same. */
  async moveInstalment(id: string, to: { dueOn: string; amountMinor: number }): Promise<void> {
    await this.tx.execute(
      sql`update payment_schedule set amount_value = case when amount_kind = 'fixed' then coalesce(amount_value, amount_minor) else amount_value end,
            due_on = ${to.dueOn}, amount_minor = ${to.amountMinor} where id = ${id}`,
    );
    await this.tx.execute(
      sql`update payment_request set amount_minor = ${to.amountMinor}, updated_at = now()
          where schedule_id = ${id} and state = 'open'`,
    );
  }

  /** What came of trying to collect an instalment. */
  async settleInstalment(
    id: string,
    o: {
      state: "scheduled" | "paid" | "failed" | "cancelled";
      triedOn?: string;
      declined?: boolean;
      error?: string | null;
      paymentId?: string;
    },
  ): Promise<void> {
    await this.tx.execute(
      sql`update payment_schedule set state = ${o.state},
            tried_on = coalesce(${o.triedOn ?? null}::date, tried_on),
            attempts = attempts + ${o.declined ? 1 : 0},
            last_error = ${o.error ?? null},
            payment_id = coalesce(${o.paymentId ?? null}::uuid, payment_id),
            settled_at = ${o.state === "scheduled" ? null : sql`now()`}
          where id = ${id}`,
    );
  }

  async listSchedule(bookingId: string): Promise<ScheduledPayment[]> {
    const rows = await this.tx
      .select()
      .from(s.paymentSchedule)
      .where(eq(s.paymentSchedule.bookingId, bookingId))
      .orderBy(asc(s.paymentSchedule.dueOn));
    return rows.map(toScheduled);
  }

  /** Cancel what a cancelled or shortened booking no longer owes. */
  async cancelSchedule(bookingId: string): Promise<void> {
    await this.tx
      .update(s.paymentSchedule)
      .set({ state: "cancelled", settledAt: sql`now()` })
      .where(
        and(eq(s.paymentSchedule.bookingId, bookingId), eq(s.paymentSchedule.state, "scheduled")),
      );
  }
}

export interface ScheduledPayment {
  id: string;
  bookingId: string;
  ruleId: string | null;
  name: string;
  dueOn: string;
  amountMinor: number;
  currency: string;
  state: "scheduled" | "paid" | "failed" | "cancelled";
  attempts: number;
  /** The day it was last tried, on the listing's clock. */
  triedOn: string | null;
  lastError: string | null;
  terms: InstalmentTerms;
}

export interface ScheduledBill extends Omit<BillNow, "today"> {
  cancelled: boolean;
  timezone: string;
}

const toScheduled = (r: typeof s.paymentSchedule.$inferSelect): ScheduledPayment => ({
  id: r.id,
  bookingId: r.bookingId,
  ruleId: r.ruleId,
  name: r.name,
  dueOn: r.dueOn,
  amountMinor: r.amountMinor,
  currency: r.currency,
  state: r.state as ScheduledPayment["state"],
  attempts: r.attempts,
  triedOn: r.triedOn,
  lastError: r.lastError,
  terms: {
    trigger: r.trigger as InstalmentTerms["trigger"],
    offsetDays: r.offsetDays,
    amount:
      r.amountKind === "percent"
        ? { kind: "percent", percentBps: r.amountValue ?? 0 }
        : r.amountKind === "remainder"
          ? { kind: "remainder" }
          : { kind: "fixed", amountMinor: r.amountValue ?? r.amountMinor },
  },
});

/**
 * Stays with an instalment that is due and that nobody was asked for yet, across tenants: the
 * queue of the collection job. The caller compares the day with the clock of each listing.
 */
export async function staysWithDuePayments(
  tx: Tx,
  onOrBefore: string,
  limit = 500,
): Promise<Array<{ orgId: string; bookingId: string; timezone: string; dueOn: string }>> {
  return rawRows(
    tx,
    sql`select ps.org_id as "orgId", ps.booking_id as "bookingId", p.timezone, min(ps.due_on)::text as "dueOn"
        from payment_schedule ps join booking b on b.id = ps.booking_id join property p on p.id = b.property_id
        where ps.state = 'scheduled' and ps.due_on <= ${onOrBefore}
          and not exists (select 1 from payment_request r where r.schedule_id = ps.id and r.state <> 'withdrawn')
        group by ps.org_id, ps.booking_id, p.timezone order by min(ps.due_on) limit ${limit}`,
  );
}

/**
 * BE-5: rooms held per date for a room type, for `recomputeAvailability` (no tenant
 * crypto needed, so callers without a repository can subtract holds too).
 */
export async function activeHoldCounts(
  tx: Tx,
  propertyId: string,
  roomTypeId: string,
  dateFrom: string,
  dateTo: string,
  nowIso: string,
): Promise<Map<string, number>> {
  const rows = await rawRows<{
    room_type_id: string;
    arrival_date: string;
    departure_date: string;
    rooms: number;
    expires_at: string;
    state: string;
  }>(
    tx,
    sql`select room_type_id, arrival_date::text, departure_date::text, rooms, expires_at::text, state from booking_hold
        where property_id = ${propertyId} and room_type_id = ${roomTypeId} and state = 'held' and expires_at > ${nowIso}
          and arrival_date <= ${dateTo} and departure_date > ${dateFrom}`,
  );
  return activeHoldsByDate(
    rows.map((r) => ({
      roomTypeId: r.room_type_id,
      arrivalDate: r.arrival_date,
      departureDate: r.departure_date,
      rooms: num(r.rooms),
      expiresAt: new Date(r.expires_at).toISOString(),
      state: r.state,
    })),
    roomTypeId,
    nowIso,
  );
}
