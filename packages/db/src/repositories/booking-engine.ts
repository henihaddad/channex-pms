import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  amenityId,
  channelKey,
  distinctAmenities,
  parsePricingDefaults,
  type ChannelKey,
  type Markups,
  type PricingDefaults,
  Id,
  type Crypto,
  type Extra,
  type GuaranteePolicy,
  type PromoCode,
  type Quote,
  type SearchableRoomType,
  type TaxRules,
  type PaymentRule,
  type StayTerms,
  readQuote,
  readTerms,
} from "@pms/core";
import * as s from "../schema/index.js";
import { dayThere } from "../moments.js";
import { rawRows, uuids, type Tx } from "../tenant.js";
import { MARKUPS_IN_FORCE, markupsInForce } from "./channel-markup.js";
import { placeColour } from "./letterhead.js";

/** The day at the place. */
const HERE = dayThere(sql`now()`);
const num = (v: unknown): number => Number(v ?? 0);
const texts = (v: unknown): string[] =>
  (Array.isArray(v) ? v : []).filter((x): x is string => typeof x === "string" && x.length > 0);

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

/** As many photos as the page of a place shows. */
const PHOTOS_SHOWN = 40;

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
  /** What the place has and how it is described: written for the site, else the listing's own. */
  amenities: string[];
  description: string | null;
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
  /** The fees and discounts every direct price includes (spec 10 §10.2b). */
  pricing: PricingDefaults;
  /** What each channel it is live on adds now, for the "€122 on Airbnb" comparison (§10.3). */
  markupBps: Markups;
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
  pets: number;
  quote: Quote;
  /** What the quote was worked out from; null on a hold made before terms were kept. */
  terms: StayTerms | null;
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

/** A host as their guests see them. */
export interface HostBrand {
  id: string;
  name: string;
  /** As it was typed in the booking site's settings; null keeps the product's own. */
  colour: string | null;
}

/**
 * The organization whose places `/book` shows (spec 10 §10.3): the one the address names, by its id
 * or by the short name it chose, if it has a booking site. An address that names nobody opens the
 * only booking site there is, and nothing where there are several. An account that is closing sells
 * nothing any more (spec 12 §12.3). Runs without a tenant.
 */
export async function storefrontOrg(tx: Tx, named: string | null): Promise<HostBrand | null> {
  const asked =
    named === null ? sql`` : Id.is(named) ? sql`and o.id = ${named}` : sql`and o.slug = ${named}`;
  const found = await rawRows<HostBrand>(
    tx,
    sql`select o.id, o.name, ${placeColour(sql`null::uuid`, sql`o.id`)} as colour from organization o
        where o.state <> 'offboarding' and exists (select 1 from booking_engine_settings s join property p on p.id = s.property_id
                      where s.org_id = o.id and s.enabled and p.archived_at is null) ${asked}
        limit 2`,
  );
  return found.length === 1 ? found[0]! : null;
}

/** The direct channel's storage: settings, storefront reads, holds, promo codes, extras, guest sessions, pre-check-in (spec 10). */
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
  private async settingsOf(propertyIds: readonly string[]): Promise<Map<string, EngineSettings>> {
    const rows = await this.tx
      .select()
      .from(s.bookingEngineSettings)
      .where(inArray(s.bookingEngineSettings.propertyId, [...propertyIds]));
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

  /** Properties with the engine enabled, for the portfolio storefront (spec 10 §10.3). */
  async storefront(
    filter: { propertyId?: string | null; attributes?: string[] } = {},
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
      markups: Record<string, number> | null;
      content: { photos?: unknown; amenities?: unknown; description?: unknown } | null;
      channels: string[] | null;
    }>(
      this.tx,
      sql`select p.id, p.title, p.currency, p.timezone, p.address, p.kind,
            (select min((rd.values->>'rate')::bigint) from rate_day rd join rate_plan rp on rp.id = rd.rate_plan_id where rp.property_id = p.id and rd.date >= ${HERE} and rd.date < ${HERE} + 60 and rd.values ? 'rate') as min_rate,
            (select max(rt.max_occupancy) from room_type rt where rt.property_id = p.id and rt.archived_at is null) as sleeps,
            (select count(*)::int from review rv where rv.property_id = p.id and not rv.hidden) as review_count,
            (select coalesce(sum(rv.rating), 0)::int from review rv where rv.property_id = p.id and not rv.hidden) as rating_sum,
            p.settings -> 'pricing' as pricing, ${MARKUPS_IN_FORCE} as markups,
            p.settings -> 'content' as content,
            (select array_agg(distinct cc.adapter_code) from channel_connection cc
              where cc.property_id = p.id and cc.archived_at is null and cc.adapter_code <> 'direct' and cc.state in ('active', 'mapped')) as channels
          from property p join booking_engine_settings bes on bes.property_id = p.id
          where p.org_id = ${this.orgId} and p.archived_at is null and p.state = 'live' and bes.enabled ${filter.propertyId ? sql`and p.id = ${filter.propertyId}` : sql``}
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
              select property_id, id, storage_key, kind,
                row_number() over (partition by property_id order by position) as place
              from photo where property_id = any(${uuids(ids)})) ph
            where place <= ${PHOTOS_SHOWN} order by property_id, place`,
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
            from policy where property_id = any(${uuids(ids)}) order by property_id, id`,
      ),
      (p) => p.property_id,
    );
    const out: StorefrontProperty[] = [];
    for (const r of rows) {
      const settings = settingsOf.get(r.id)!;
      // what the listing says, unless the host wrote something for the site itself
      const amenities = distinctAmenities(
        settings.attributes.length > 0 ? settings.attributes : texts(r.content?.amenities),
      );
      if (
        filter.attributes?.length &&
        !filter.attributes.every((a) => amenities.some((b) => amenityId(b) === amenityId(a)))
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
        amenities,
        description: settings.description ?? texts([r.content?.description])[0] ?? null,
        // uploaded photos first; a listing imported with photo URLs in its content uses those
        photos:
          photos.length > 0
            ? photos.map((p) => ({ id: p.id, storageKey: p.storage_key, kind: p.kind }))
            : texts(r.content?.photos)
                .slice(0, PHOTOS_SHOWN)
                .map((u, i) => ({ id: `content-${String(i)}`, storageKey: u, kind: "photo" })),
        kind: r.kind,
        sleeps: r.sleeps === null ? null : num(r.sleeps),
        reviews: { count: num(r.review_count), ratingSum: num(r.rating_sum) },
        pricing: parsePricingDefaults(r.pricing),
        markupBps: markupsInForce(r.markups),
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

  /** The same for several places at once, by place. */
  async searchableOf(
    propertyIds: readonly string[],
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
      sql`select id, property_id, title, max_occupancy, occ_adults, occ_children from room_type
          where property_id = any(${uuids(propertyIds)}) and archived_at is null order by title`,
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
          where rp.property_id = any(${uuids(propertyIds)}) and rp.archived_at is null and rd.date >= ${arrivalDate} and rd.date < ${departureDate}
            and not exists (select 1 from channel_mapping cm join channel_connection cc on cc.id = cm.connection_id where cm.rate_plan_id = rp.id and cc.adapter_code <> 'direct' and cc.archived_at is null and rp.direct_only)
          order by rp.title, rd.date`,
    );
    const avail = await rawRows<{ room_type_id: string; date: string; available: number }>(
      this.tx,
      sql`select room_type_id, date::text, open_direct as available from availability_day
          where property_id = any(${uuids(propertyIds)}) and date >= ${arrivalDate} and date < ${departureDate}`,
    );
    const cellsOf = groupedBy(cells, (c) => c.room_type_id);
    const availabilityOf = groupedBy(avail, (a) => a.room_type_id);
    const roomTypeOf = (rt: (typeof rts)[number]): SearchableRoomType => ({
      roomTypeId: rt.id,
      title: rt.title,
      maxOccupancy: rt.max_occupancy ?? rt.occ_adults + rt.occ_children,
      availability: new Map(
        (availabilityOf.get(rt.id) ?? []).map((a) => [a.date, num(a.available)]),
      ),
      ratePlans: [...groupedBy(cellsOf.get(rt.id) ?? [], (c) => c.id).values()].map((nights) => {
        const plan = nights[0]!;
        return {
          ratePlanId: plan.id,
          title: plan.title,
          currency: plan.currency,
          directOnly: plan.direct_only,
          mealPlan: plan.meal_plan,
          cells: nights.map((c) => ({ ratePlanId: c.id, date: c.date, values: c.values })),
        };
      }),
    });
    return new Map(
      [...groupedBy(rts, (rt) => rt.property_id)].map(([id, of]) => [id, of.map(roomTypeOf)]),
    );
  }

  // ---- holds (BE-5, BE-6) --------------------------------------------------------------------------

  async createHold(h: {
    propertyId: string;
    roomTypeId: string;
    ratePlanId: string;
    arrivalDate: string;
    departureDate: string;
    adults: number;
    children: number;
    childAges: number[];
    pets: number;
    quote: Quote;
    terms: StayTerms;
    promoCode: string | null;
    extras: Array<{ id: string; quantity: number }>;
    locale: string;
    expiresAt: string;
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
      pets: h.pets,
      quote: h.quote as unknown as Record<string, unknown>,
      terms: h.terms,
      promoCode: h.promoCode,
      extras: h.extras,
      locale: h.locale,
      expiresAt: h.expiresAt,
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
      pets: r.pets,
      quote: readQuote(r.quote),
      terms: r.terms ? readTerms(r.terms) : null,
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

  /** Hold the row until the transaction ends, and say which booking it already became, if any. */
  async lockedHoldBooking(id: string): Promise<string | null> {
    const [r] = await rawRows<{ booking_id: string | null }>(
      this.tx,
      sql`select booking_id from booking_hold where id = ${id} and org_id = ${this.orgId} for update`,
    );
    return r?.booking_id ?? null;
  }

  async convertHold(id: string, bookingId: string): Promise<void> {
    await this.tx.execute(
      sql`update booking_hold set state = 'converted', booking_id = ${bookingId}, updated_at = now() where id = ${id} and org_id = ${this.orgId}`,
    );
  }

  /**
   * Gives back the room of a hold whose time is over; false when its guest went on to pay in the
   * meantime and keeps it.
   */
  async expireHold(id: string, nowIso: string): Promise<boolean> {
    const rows = await rawRows<{ id: string }>(
      this.tx,
      sql`update booking_hold set state = 'expired', updated_at = now()
          where id = ${id} and org_id = ${this.orgId} and state = 'held' and expires_at <= ${nowIso} returning id`,
    );
    return rows.length > 0;
  }

  /** Holds past their expiry, still counted against availability: the sweep releases them (BE-5). */
  async expiredHolds(nowIso: string): Promise<
    Array<{
      id: string;
      propertyId: string;
      roomTypeId: string;
      arrivalDate: string;
      departureDate: string;
      /** A payment started for this hold (a redirect checkout the guest may still complete). */
      paymentIntentId: string | null;
      expiresAt: string;
    }>
  > {
    const rows = await rawRows<{
      id: string;
      property_id: string;
      room_type_id: string;
      arrival_date: string;
      departure_date: string;
      payment_intent_id: string | null;
      expires_at: string;
    }>(
      this.tx,
      sql`select id, property_id, room_type_id, arrival_date::text, departure_date::text, payment_intent_id,
            to_char(expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as expires_at
          from booking_hold where org_id = ${this.orgId} and state = 'held' and expires_at <= ${nowIso}`,
    );
    return rows.map((r) => ({
      id: r.id,
      propertyId: r.property_id,
      roomTypeId: r.room_type_id,
      arrivalDate: r.arrival_date,
      departureDate: r.departure_date,
      paymentIntentId: r.payment_intent_id,
      expiresAt: r.expires_at,
    }));
  }

  /** Abandoned checkouts with consent (spec 10 §10.5): guest details entered, no booking, hold gone. */
  async abandoned(sinceIso: string): Promise<
    Array<{
      id: string;
      propertyId: string;
      guest: NonNullable<HoldRow["guest"]>;
      arrivalDate: string;
      departureDate: string;
      locale: string;
    }>
  > {
    const rows = await rawRows<{
      id: string;
      property_id: string;
      guest_enc: string;
      arrival_date: string;
      departure_date: string;
      locale: string;
    }>(
      this.tx,
      sql`select id, property_id, guest_enc, arrival_date::text, departure_date::text, locale from booking_hold where org_id = ${this.orgId} and state in ('expired', 'released') and consent_marketing and guest_enc is not null and recovery_mailed_at is null and updated_at >= ${sinceIso}`,
    );
    const out = [];
    for (const r of rows)
      out.push({
        id: r.id,
        propertyId: r.property_id,
        guest: JSON.parse(await this.crypto.open(r.guest_enc)) as NonNullable<HoldRow["guest"]>,
        arrivalDate: r.arrival_date,
        departureDate: r.departure_date,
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
  ): Promise<Array<Extra & { description: string | null; active: boolean }>> {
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
      })
      .onConflictDoUpdate({
        target: s.extra.id,
        set: {
          name: e.name,
          description: e.description,
          priceMinor: e.priceMinor,
          per: e.per,
          active: e.active,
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

  async preCheckin(bookingId: string): Promise<{
    arrivalTime: string | null;
    idDocumentRef: string | null;
    preferences: string | null;
    guests: Array<{ name: string; surname: string }>;
    completedAt: string | null;
  } | null> {
    const [r] = await this.tx
      .select()
      .from(s.preCheckin)
      .where(eq(s.preCheckin.bookingId, bookingId));
    return r
      ? {
          arrivalTime: r.arrivalTime,
          idDocumentRef: r.idDocumentRef,
          preferences: r.preferences,
          guests: r.guests,
          completedAt: r.completedAt,
        }
      : null;
  }

  async savePreCheckin(
    bookingId: string,
    p: {
      arrivalTime: string | null;
      idDocumentRef: string | null;
      preferences: string | null;
      guests: Array<{ name: string; surname: string }>;
    },
  ): Promise<void> {
    await this.tx
      .insert(s.preCheckin)
      .values({ bookingId, orgId: this.orgId, ...p, completedAt: sql`now()` })
      .onConflictDoUpdate({
        target: s.preCheckin.bookingId,
        set: { ...p, completedAt: sql`now()`, updatedAt: sql`now()` },
      });
  }
}

/** The payment rules an organisation collects by (spec 10 §10.4). */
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
}
