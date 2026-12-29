import {
  AuthError,
  AuthorizationError,
  byText,
  ContractError,
  maskCardNumbers,
  Money,
  roomTerms,
  ThrottleError,
  toldWhenBooking,
  TransientError,
  ValidationError,
  whoBooked,
  type AdapterDescriptor,
  type AriQuery,
  type AriSnapshot,
  type AttachmentUpload,
  type AvailabilityBatch,
  type BookingRevisionPage,
  type BookingRevisionPayload,
  type BookingServiceLine,
  type BookingTaxLine,
  type CallMeta,
  type ChannelSpec,
  type ChannelUpdate,
  type CloseReason,
  type ConnectionSettings,
  type DerivedOption,
  type ConnectivityProvider,
  type GroupSpec,
  type MappingOptions,
  type OutboundMessage,
  type PropertySpec,
  type ProviderRef,
  type PushResult,
  type RatePlanSpec,
  type Readiness,
  type RestrictionBatch,
  type RestrictionValues,
  type ReviewPage,
  type ReviewQuery,
  type RoomTypeSpec,
  type TableLimits,
  type TestResult,
  type ThreadPage,
  type ThreadQuery,
  type WebhookSpec,
  type ImportedProperty,
  type MarkupChange,
  type RemoteBooking,
  type RemoteBookingPage,
  type RemoteChannel,
  type RemoteFile,
  type RemoteMapping,
  type UnreadableRevision,
  type AirbnbConnectionLinkSpec,
  type RemoteListing,
  type RemoteListingCalendar,
  type RemoteListingDetails,
  type ListingPricing,
  type ListingRule,
  type BookingReport,
  type GuestReview,
  type LiveFeedEvent,
  type LiveFeedPage,
  type LiveFeedQuery,
  type LiveFeedResolution,
} from "@pms/core";
import type { HttpRequest, HttpResponse, HttpTransport } from "../transport/http.js";

export const CHANNEX_PRODUCTION = "https://app.channex.io";
export const CHANNEX_STAGING = "https://staging.channex.io";

/**
 * The URL of Channex's embedded channel screen for a one-time token
 * (docs: Channel IFrame). Headless mode shows only that property's channels.
 */
export function channexChannelScreenUrl(
  base: string,
  token: string,
  propertyId: string,
  opts: { language?: string; channels?: string[] } = {},
): string {
  const q = new URLSearchParams({
    oauth_session_key: token,
    app_mode: "headless",
    redirect_to: "/channels",
    property_id: propertyId,
  });
  if (opts.language) q.set("lng", opts.language);
  if (opts.channels?.length) q.set("channels", opts.channels.join(","));
  return `${base}/auth/exchange?${q.toString()}`;
}

/** The pipeline learns about throttling and outages from these (adaptive limiter, circuit breaker). */
export interface ProviderObserver {
  onResponse?(info: { op: string; status: number; durationMs: number; requestId: string }): void;
}

const PAGE_LIMIT = 100;

/**
 * ChannexProvider: the reference ConnectivityProvider over the documented REST API.
 * Every list call paginates explicitly (default page size is 10; forgetting this
 * silently truncates). Every response is classified per spec 05 §5.10.
 */
export class ChannexProvider implements ConnectivityProvider {
  constructor(
    private readonly http: HttpTransport,
    private readonly observer: ProviderObserver = {},
    /** Where relative links in responses (message attachments) resolve (docs: Messages Collection). */
    private readonly baseUrl: string = CHANNEX_PRODUCTION,
  ) {}

  // ---- provisioning ------------------------------------------------------------------

  async ensureGroup(g: GroupSpec, meta: CallMeta): Promise<ProviderRef> {
    const existing = await this.findExisting(
      "groups.list",
      "/api/v1/groups",
      {},
      (a) => a.title === g.title,
      meta,
    );
    if (existing) return { id: existing };
    // docs: groups-collection (Create Group)
    const body = await this.call(
      "groups.create",
      { method: "POST", path: "/api/v1/groups", body: { group: { title: g.title } } },
      meta,
    );
    return { id: idOf(body) };
  }

  async ensureProperty(p: PropertySpec, meta: CallMeta): Promise<ProviderRef> {
    // one account holds the properties of many: a name is nobody's key (PROV-3)
    const left = p.isFree ? await this.propertyLeftBehind(p, p.isFree, meta) : null;
    if (left) return { id: left };
    // docs: hotels-collection (Create a property)
    const body = await this.call(
      "properties.create",
      {
        method: "POST",
        path: "/api/v1/properties",
        body: {
          property: {
            title: p.title,
            currency: p.currency,
            timezone: p.timezone,
            group_id: p.groupId,
            // Channex keeps the address flat: `address` is the street line (verified on staging)
            ...(p.address?.street !== undefined ? { address: p.address.street } : {}),
            ...(p.address?.city !== undefined ? { city: p.address.city } : {}),
            ...(p.address?.state !== undefined ? { state: p.address.state } : {}),
            ...(p.address?.postcode !== undefined ? { zip_code: p.address.postcode } : {}),
            ...(p.address?.country !== undefined ? { country: p.address.country } : {}),
            settings: p.settings,
          },
        },
      },
      meta,
    );
    return { id: idOf(body) };
  }

  /**
   * What an earlier create left behind when its answer got lost: this very name and currency, no
   * rooms yet, and nobody's.
   */
  private async propertyLeftBehind(
    p: PropertySpec,
    isFree: NonNullable<PropertySpec["isFree"]>,
    meta: CallMeta,
  ): Promise<string | null> {
    // docs: hotels-collection (List properties: filter[title] is an exact match)
    const named = await this.listAll(
      "properties.list",
      "/api/v1/properties",
      { "filter[title]": p.title },
      meta,
    );
    for (const row of named) {
      const a = obj(obj(row).attributes);
      const id = String(obj(row).id);
      if (a.title !== p.title || a.currency !== p.currency || !(await isFree(id))) continue;
      // docs: room-types-collection (Room Types List)
      const rooms = await this.listAll(
        "room_types.list",
        "/api/v1/room_types",
        { "filter[property_id]": id },
        { ...meta, dedupeKey: `${meta.dedupeKey}:${id}:rooms` },
      );
      if (rooms.length === 0) return id;
    }
    return null;
  }

  async ensureRoomType(rt: RoomTypeSpec, meta: CallMeta): Promise<ProviderRef> {
    const existing = await this.findExisting(
      "room_types.list",
      "/api/v1/room_types",
      { "filter[property_id]": rt.propertyId },
      (a) => a.title === rt.title,
      meta,
    );
    if (existing) return { id: existing };
    // docs: room-types-collection (Create Room Type)
    const body = await this.call(
      "room_types.create",
      {
        method: "POST",
        path: "/api/v1/room_types",
        body: {
          room_type: {
            property_id: rt.propertyId,
            title: rt.title,
            count_of_rooms: rt.countOfRooms,
            occ_adults: rt.occAdults,
            occ_children: rt.occChildren,
            occ_infants: rt.occInfants,
            default_occupancy: rt.defaultOccupancy,
          },
        },
      },
      meta,
    );
    return { id: idOf(body) };
  }

  async ensureRatePlan(rp: RatePlanSpec, meta: CallMeta): Promise<ProviderRef> {
    const titles = new Set([rp.title, ...(rp.alsoKnownAs ?? [])]);
    const existing = await this.findExisting(
      "rate_plans.list",
      "/api/v1/rate_plans",
      { "filter[property_id]": rp.propertyId },
      (a, item) =>
        titles.has(String(a.title)) &&
        String(obj(obj(obj(item.relationships).room_type).data).id ?? a.room_type_id) ===
          rp.roomTypeId,
      meta,
    );
    if (existing) return { id: existing };
    // docs: rate-plans-collection (Create Rate Plan) — the title is unique per property ("Duplication
    // in Rate Plan title is not allowed!", verified on staging); with a parent every inherit_* flag
    // defaults to true, which would let Channex overwrite the child cells we derive ourselves
    const body = await this.call(
      "rate_plans.create",
      {
        method: "POST",
        path: "/api/v1/rate_plans",
        body: {
          rate_plan: {
            property_id: rp.propertyId,
            room_type_id: rp.roomTypeId,
            title: rp.title,
            currency: rp.currency,
            sell_mode: rp.sellMode,
            rate_mode: "manual",
            parent_rate_plan_id: rp.parentRatePlanId ?? null,
            ...(rp.parentRatePlanId ? NO_INHERITANCE : {}),
            options: rp.options.map((o) => ({
              occupancy: o.occupancy,
              is_primary: o.isPrimary,
              rate: o.rate,
            })),
          },
        },
      },
      meta,
    );
    return { id: idOf(body) };
  }

  async detachRatePlan(ref: ProviderRef, meta: CallMeta): Promise<void> {
    const path = `/api/v1/rate_plans/${ref.id}`;
    // docs: rate-plans-collection (Get Rate Plan by ID)
    const body = await this.call(
      "rate_plans.get",
      { method: "GET", path },
      { ...meta, dedupeKey: `${meta.dedupeKey}:read` },
    );
    const { attributes, relationships } = obj(obj(body).data);
    const a = obj(attributes);
    if (Object.keys(NO_INHERITANCE).every((flag) => a[flag] !== true)) return;
    const taxSet = relationshipId({ relationships }, "tax_set");
    // docs: rate-plans-collection (Update Rate Plan): "same fields as Create Rate Plan method", so
    // everything that is to stay as it is goes back as it was read
    await this.call(
      "rate_plans.update",
      {
        method: "PUT",
        path,
        body: {
          rate_plan: {
            ...Object.fromEntries(PLAN_FIELDS.flatMap((k) => (k in a ? [[k, a[k]]] : []))),
            property_id: relationshipId({ relationships }, "property"),
            room_type_id: relationshipId({ relationships }, "room_type"),
            ...(taxSet ? { tax_set_id: taxSet } : {}),
            options: arr(a.options).map((raw) => {
              const { derived_option: rule, ...option } = obj(raw);
              // of the options for fewer or more guests each follows the main one, not the parent
              return { ...option, ...(rule && !option.is_primary ? { derived_option: rule } : {}) };
            }),
            ...(a.sell_mode === "per_room" ? { rate_mode: "manual" } : {}),
            ...NO_INHERITANCE,
          },
        },
      },
      meta,
    );
  }

  async ensureWebhook(w: WebhookSpec, meta: CallMeta): Promise<ProviderRef> {
    const existing = await this.findExisting(
      "webhooks.list",
      "/api/v1/webhooks",
      { "filter[property_id]": w.propertyId },
      (a) => a.callback_url === w.callbackUrl,
      meta,
    );
    if (existing) return { id: existing };
    // docs: webhook-collection (Create Webhook)
    const body = await this.call(
      "webhooks.create",
      {
        method: "POST",
        path: "/api/v1/webhooks",
        body: {
          webhook: {
            property_id: w.propertyId,
            callback_url: w.callbackUrl,
            event_mask: w.eventMask,
            request_params: {},
            headers: { "x-channex-webhook-secret": w.secret },
            is_active: true,
            send_data: w.sendData,
          },
        },
      },
      meta,
    );
    return { id: idOf(body) };
  }

  /** Q7: read a property with its room types and rate plans, paginated explicitly. */
  async importProperty(ref: ProviderRef, meta: CallMeta): Promise<ImportedProperty> {
    // docs: hotels-collection (Retrieve a property)
    const p = await this.call(
      "properties.get",
      { method: "GET", path: `/api/v1/properties/${ref.id}` },
      meta,
    );
    const pa = obj(obj(obj(p).data).attributes);
    const rels = obj(obj(obj(p).data).relationships);
    const groupId = groupIdOf(rels);
    const roomTypes = // docs: room-types-collection (Room Types List)
      (
        await this.listAll(
          "room_types.list",
          "/api/v1/room_types",
          { "filter[property_id]": ref.id },
          meta,
        )
      ).map((r) => {
        const a = obj(obj(r).attributes);
        return {
          id: String(obj(r).id),
          title: String(a.title),
          countOfRooms: Number(a.count_of_rooms ?? 1),
          occAdults: Number(a.occ_adults ?? 2),
          occChildren: Number(a.occ_children ?? 0),
          occInfants: Number(a.occ_infants ?? 0),
        };
      });
    // the list carries no parent_rate_plan_id (verified on staging); the options endpoint does
    // docs: rate-plans-collection (Rate Plan Options)
    const options = await this.call(
      "rate_plans.options",
      {
        method: "GET",
        path: "/api/v1/rate_plans/options",
        query: { "filter[property_id]": ref.id },
      },
      { ...meta, dedupeKey: `${meta.dedupeKey}:options` },
    );
    const parentOf = new Map<string, string | null>();
    for (const o of arr(obj(options).data)) {
      const a = obj(obj(o).attributes);
      parentOf.set(
        String(obj(o).id ?? a.id),
        a.parent_rate_plan_id ? String(a.parent_rate_plan_id) : null,
      );
    }
    const ratePlans = // docs: rate-plans-collection (Rate Plans List)
      (
        await this.listAll(
          "rate_plans.list",
          "/api/v1/rate_plans",
          { "filter[property_id]": ref.id },
          meta,
        )
      ).map((r) => {
        const a = obj(obj(r).attributes);
        const rl = obj(obj(r).relationships);
        const id = String(obj(r).id);
        const parentRatePlanId = parentOf.get(id) ?? null;
        const follows = parentRatePlanId ? followsOf(a) : undefined;
        return {
          id,
          roomTypeId: String(obj(obj(rl.room_type).data).id ?? a.room_type_id),
          title: String(a.title),
          currency: String(a.currency),
          parentRatePlanId,
          ...(follows ? { follows } : {}),
        };
      });
    const address = addressFromWire(pa);
    return {
      property: {
        id: ref.id,
        title: String(pa.title),
        currency: String(pa.currency),
        timezone: filled(pa.timezone) ?? null,
        ...(groupId ? { groupId: String(groupId) } : {}),
        ...(Object.keys(address).length > 0 ? { address } : {}),
        limits: limitsOf(obj(pa.settings)),
      },
      roomTypes,
      ratePlans,
    };
  }

  /**
   * PROV-3: reconcile by natural key before creating, so a retried provisioning
   * step never duplicates a Channex-side row. Lists are paginated explicitly.
   */
  private async findExisting(
    op: string,
    path: string,
    query: Record<string, string>,
    match: (attrs: Record<string, unknown>, item: Record<string, unknown>) => boolean,
    meta: CallMeta,
  ): Promise<string | null> {
    for (let page = 1; page < 50; page++) {
      const body = await this.call(
        op,
        {
          method: "GET",
          path,
          query: {
            ...query,
            "pagination[page]": String(page),
            "pagination[limit]": String(PAGE_LIMIT),
          },
        },
        meta,
      );
      const data = arr(obj(body).data);
      for (const item of data) {
        const o = obj(item);
        if (match(obj(o.attributes), o)) return String(o.id);
      }
      const total = Number(obj(obj(body).meta).total ?? data.length);
      if (page * PAGE_LIMIT >= total || data.length === 0) break;
    }
    return null;
  }

  private async listAll(
    op: string,
    path: string,
    filter: Record<string, string>,
    meta: CallMeta,
  ): Promise<unknown[]> {
    const out: unknown[] = [];
    for (let page = 1; ; page++) {
      const body = await this.call(
        op,
        {
          method: "GET",
          path,
          query: {
            ...filter,
            "pagination[page]": String(page),
            "pagination[limit]": String(PAGE_LIMIT),
          },
        },
        meta,
      );
      const data = arr(obj(body).data);
      out.push(...data);
      const total = Number(obj(obj(body).meta).total ?? data.length);
      if (page * PAGE_LIMIT >= total || data.length === 0) break;
    }
    return out;
  }

  // ---- ARI ---------------------------------------------------------------------------

  async pushAvailability(batch: AvailabilityBatch, meta: CallMeta): Promise<PushResult> {
    const values = batch.entries.map((e) => ({
      property_id: batch.propertyId,
      room_type_id: e.roomTypeId,
      date_from: e.dateFrom,
      date_to: e.dateTo,
      ...(e.days ? { days: e.days } : {}),
      availability: e.availability,
    }));
    // docs: ari (Update Availability) — `days` is documented for restrictions only but honoured
    // on availability too (verified on staging 2026-09-17: sa/su entry applied to weekends only)
    const body = await this.call(
      "availability.push",
      { method: "POST", path: "/api/v1/availability", body: { values } },
      meta,
    );
    return pushResult(body, values);
  }

  async pushRatesAndRestrictions(batch: RestrictionBatch, meta: CallMeta): Promise<PushResult> {
    const values = batch.entries.map((e) => ({
      property_id: batch.propertyId,
      rate_plan_id: e.ratePlanId,
      date_from: e.dateFrom,
      date_to: e.dateTo,
      ...(e.days ? { days: e.days } : {}),
      ...(e.rate !== undefined ? { rate: e.rate } : {}),
      ...(e.rates !== undefined
        ? {
            rates: Object.entries(e.rates).map(([occ, rate]) => ({ occupancy: Number(occ), rate })),
          }
        : {}),
      // Channex properties default to min_stay_type "both": a plain `min_stay` is refused
      // ("please use min_stay_through or min_stay_arrival", verified on staging), so the
      // canonical minStay is sent as both unless the caller sets them separately.
      ...(e.minStayArrival !== undefined
        ? { min_stay_arrival: e.minStayArrival }
        : e.minStay !== undefined
          ? { min_stay_arrival: e.minStay }
          : {}),
      ...(e.minStayThrough !== undefined
        ? { min_stay_through: e.minStayThrough }
        : e.minStay !== undefined
          ? { min_stay_through: e.minStay }
          : {}),
      ...(e.maxStay !== undefined ? { max_stay: e.maxStay } : {}),
      ...(e.closedToArrival !== undefined ? { closed_to_arrival: e.closedToArrival } : {}),
      ...(e.closedToDeparture !== undefined ? { closed_to_departure: e.closedToDeparture } : {}),
      ...(e.stopSell !== undefined ? { stop_sell: e.stopSell } : {}),
    }));
    // docs: ari (Update Restrictions)
    const body = await this.call(
      "restrictions.push",
      { method: "POST", path: "/api/v1/restrictions", body: { values } },
      meta,
    );
    return pushResult(body, values);
  }

  async readAri(q: AriQuery, meta: CallMeta): Promise<AriSnapshot> {
    // rates come back as decimal strings in the plan's currency (docs: ari — "200.00"); the
    // exponent is the plan's, so the currencies are known before parsing
    const currencies = q.currencies ?? (await this.ratePlanCurrencies(q.propertyId, meta));
    const filter = {
      "filter[property_id]": q.propertyId,
      "filter[date][gte]": q.dateFrom,
      "filter[date][lte]": q.dateTo,
    };
    // docs: ari (Get Availability)
    const avail = await this.call(
      "availability.read",
      { method: "GET", path: "/api/v1/availability", query: filter },
      meta,
    );
    // docs: ari (Get Restrictions)
    const restr = await this.call(
      "restrictions.read",
      {
        method: "GET",
        path: "/api/v1/restrictions",
        query: {
          ...filter,
          "filter[restrictions]":
            "rate,min_stay,min_stay_arrival,min_stay_through,max_stay,closed_to_arrival,closed_to_departure,stop_sell",
        },
      },
      meta,
    );
    return parseAriSnapshot(avail, restr, currencies);
  }

  private async ratePlanCurrencies(
    propertyId: string,
    meta: CallMeta,
  ): Promise<Record<string, string>> {
    // docs: rate-plans-collection (Rate Plans List)
    const rows = await this.listAll(
      "rate_plans.list",
      "/api/v1/rate_plans",
      { "filter[property_id]": propertyId },
      { ...meta, dedupeKey: `${meta.dedupeKey}:plans` },
    );
    const out: Record<string, string> = {};
    for (const r of rows) {
      const a = obj(obj(r).attributes);
      if (typeof a.currency === "string") out[String(obj(r).id)] = a.currency;
    }
    return out;
  }

  // ---- channels ----------------------------------------------------------------------

  async getAdapterDescriptor(code: string, meta: CallMeta): Promise<AdapterDescriptor> {
    // docs: channel-api (Get the adapter descriptor)
    const body = await this.call(
      "channels.adapter",
      { method: "GET", path: "/api/v1/channels/adapter", query: { code } },
      meta,
    );
    // Verified on staging: data.params is an object keyed by field name with position/type/title/default/rules.
    const data = obj(obj(body).data);
    const params = obj(data.params);
    const fields = Object.entries(params)
      .map(([name, raw]) => ({ name, def: obj(raw) }))
      .filter(({ def }) => def.type !== "hidden")
      .sort((a, b) => Number(a.def.position ?? 0) - Number(b.def.position ?? 0))
      .map(({ name, def }) => ({
        name,
        type: String(def.type ?? "string"),
        label: String(def.title ?? name),
        required: def.default === undefined && def.type !== "boolean",
        ...(typeof def.description === "string" ? { help: def.description } : {}),
        ...(Array.isArray(def.options) ? { options: def.options.map(String) } : {}),
      }));
    const capabilities = [
      "rates",
      "availability",
      "restrictions",
      ...(data.message_support === true ? ["messaging"] : []),
      ...(typeof data.mapping_mode === "string" ? [`mapping:${data.mapping_mode}`] : []),
      ...arr(data.actions).map((a) => `action:${String(a)}`),
    ];
    return { code, title: String(data.title ?? code), fields, capabilities };
  }

  async testConnection(s: ConnectionSettings, meta: CallMeta): Promise<TestResult> {
    try {
      // docs: channel-api (Test the connection) — rejected credentials are a 200 with
      // `data.success: false` (verified on staging: {"data":{"success":false,"errors":null}})
      const body = await this.call(
        "channels.test_connection",
        {
          method: "POST",
          path: "/api/v1/channels/test_connection",
          body: { channel: s.adapterCode, settings: s.settings },
        },
        meta,
      );
      return parseTestResult(body);
    } catch (e) {
      if (e instanceof ValidationError || e instanceof AuthorizationError)
        return { ok: false, message: e.message };
      throw e;
    }
  }

  async readChannelMappingOptions(s: ConnectionSettings, meta: CallMeta): Promise<MappingOptions> {
    // docs: channel-api (Get the mapping details)
    const body = await this.call(
      "channels.mapping_details",
      {
        method: "POST",
        path: "/api/v1/channels/mapping_details",
        body: { channel: s.adapterCode, settings: s.settings },
      },
      meta,
    );
    const data = obj(obj(body).data);
    const rooms = arr(data.rooms).map((r) => {
      const o = obj(r);
      return {
        code: String(o.id ?? o.code),
        title: String(o.title),
        rates: arr(o.rates).map((x) => {
          const y = obj(x);
          return {
            code: String(y.id ?? y.code),
            title: String(y.title),
            ...(y.occupancy !== undefined ? { occupancy: Number(y.occupancy) } : {}),
            ...(Array.isArray(y.occupancies) && y.occupancies.length
              ? { occupancies: y.occupancies.map(Number) }
              : {}),
            ...(typeof y.readonly === "boolean" ? { readonly: y.readonly } : {}),
            ...(typeof y.max_persons === "number" ? { maxPersons: y.max_persons } : {}),
          };
        }),
      };
    });
    // docs: Channel API examples › mapping details — the hotel's pricing model, copied into every mapping
    const pricingType =
      data.pricing_type === "OBP" || data.pricing_type === "Standard"
        ? data.pricing_type
        : undefined;
    return { ...(pricingType ? { pricingType } : {}), rooms };
  }

  async createChannel(c: ChannelSpec, meta: CallMeta): Promise<ProviderRef> {
    // docs: Channel API examples › Create the connection — group_id is required; the property
    // carries its group under relationships.groups (verified on staging: a bare array)
    let groupId = c.groupId;
    if (!groupId) {
      const prop = await this.call(
        "properties.get",
        { method: "GET", path: `/api/v1/properties/${c.propertyId}` },
        { ...meta, dedupeKey: `${meta.dedupeKey}:group` },
      );
      const g = groupIdOf(obj(obj(obj(prop).data).relationships));
      if (typeof g !== "string")
        throw new ContractError("property without a group; cannot create the channel", {
          propertyId: c.propertyId,
        });
      groupId = g;
    }
    // docs: channel-api-examples/booking.com (Create the connection)
    const body = await this.call(
      "channels.create",
      {
        method: "POST",
        path: "/api/v1/channels",
        body: {
          channel: {
            channel: c.adapterCode,
            group_id: groupId,
            properties: [c.propertyId],
            settings: c.settings,
            // the mapping structure lives under `rate_plans`, one entry per rate plan occupancy
            rate_plans: wireMappings(c.mappings),
          },
        },
      },
      meta,
    );
    return { id: idOf(body) };
  }

  async updateChannel(ref: ProviderRef, changes: ChannelUpdate, meta: CallMeta): Promise<void> {
    // docs: channel-api (Update a channel connection) — same shape as create, wrapped in `channel`;
    // `rate_plans` and `settings` each replace the stored set as a whole when present
    await this.call(
      "channels.update",
      {
        method: "PUT",
        path: `/api/v1/channels/${ref.id}`,
        body: {
          channel: {
            channel: changes.adapterCode,
            ...(changes.settings ? { settings: changes.settings } : {}),
            ...(changes.mappings ? { rate_plans: wireMappings(changes.mappings) } : {}),
          },
        },
      },
      meta,
    );
  }

  async checkReadiness(ref: ProviderRef, meta: CallMeta): Promise<Readiness> {
    // docs: channel-api (Check readiness) — the problems blocking activation, each an entity
    // with a relation and an error code; an empty list means ready
    const check = await this.call(
      "channels.check_readiness",
      { method: "POST", path: `/api/v1/channels/${ref.id}/check_readiness` },
      { ...meta, dedupeKey: `${meta.dedupeKey}:check` },
    );
    const issues = arr(obj(check).data).map((i) => {
      const o = obj(i);
      return [o.entity, o.relation, o.error_code]
        .filter((x) => typeof x === "string" && x !== "")
        .map(String)
        .join(" ")
        .replace(/ (\S+)$/, ": $1");
    });
    // docs: channel-api (Get a channel connection) — is_active and expected_removal_date
    const body = await this.call(
      "channels.get",
      { method: "GET", path: `/api/v1/channels/${ref.id}` },
      meta,
    );
    const attrs = obj(obj(obj(body).data).attributes);
    // Channex creates a channel inactive and activation is our call (CH-4): `is_active` is
    // reported on its own rather than folded into `ready`, otherwise a fresh channel could
    // never pass the readiness check that precedes its activation.
    return {
      ready: issues.length === 0,
      issues,
      ...(attrs.is_active === false ? { inactive: true } : {}),
      // docs: Channel API — set when the connection is inactive and scheduled for deletion
      ...(typeof attrs.expected_removal_date === "string" && attrs.expected_removal_date !== ""
        ? { expectedRemovalDate: attrs.expected_removal_date }
        : {}),
      // docs: channel-api-examples/booking.com (Actions); the Expedia page says the same
      ...(arr(attrs.actions).includes("load_future_reservations")
        ? { handsOverReservations: true }
        : {}),
    };
  }

  async updatePropertySettings(
    ref: ProviderRef,
    settings: Record<string, unknown>,
    meta: CallMeta,
  ): Promise<void> {
    // docs: Hotels Collection › Update Property: attributes absent from the request are left
    // unchanged, but `settings` is one attribute, so the current object is read and merged
    // (verified on staging: a partial object would replace the rest)
    const current = await this.call(
      "properties.get",
      { method: "GET", path: `/api/v1/properties/${ref.id}` },
      { ...meta, dedupeKey: `${meta.dedupeKey}:read` },
    );
    const merged = { ...obj(obj(obj(obj(current).data).attributes).settings), ...settings };
    await this.call(
      "properties.update",
      {
        method: "PUT",
        path: `/api/v1/properties/${ref.id}`,
        body: { property: { settings: merged } },
      },
      meta,
    );
  }

  async deleteProperty(ref: ProviderRef, meta: CallMeta): Promise<void> {
    // docs: hotels-collection (Delete a property) — permanent; without `force` a property that
    // still has a channel is refused
    await this.call(
      "properties.delete",
      { method: "DELETE", path: `/api/v1/properties/${ref.id}`, query: { force: "true" } },
      meta,
    );
  }

  async setChannelActive(ref: ProviderRef, active: boolean, meta: CallMeta): Promise<void> {
    await this.call(
      active ? "channels.activate" : "channels.deactivate",
      { method: "POST", path: `/api/v1/channels/${ref.id}/${active ? "activate" : "deactivate"}` },
      meta,
    );
  }
  async deleteChannel(ref: ProviderRef, meta: CallMeta): Promise<void> {
    // docs: channel-api (Delete a channel connection) — deactivate first; deletion frees the
    // hotel code at once instead of 30 days later
    await this.call(
      "channels.delete",
      { method: "DELETE", path: `/api/v1/channels/${ref.id}` },
      meta,
    );
  }
  async createChannelSession(propertyId: string, meta: CallMeta): Promise<{ token: string }> {
    // docs: channel-iframe (one_time_token)
    const body = await this.call(
      "auth.one_time_token",
      {
        method: "POST",
        path: "/api/v1/auth/one_time_token",
        body: { one_time_token: { property_id: propertyId } },
      },
      meta,
    );
    const token = obj(obj(body).data).token;
    if (typeof token !== "string")
      throw new ContractError("one_time_token without a token", { body });
    return { token };
  }

  async listChannels(propertyId: string, meta: CallMeta): Promise<RemoteChannel[]> {
    // docs: channel-api (List channel connections)
    const rows = await this.listAll(
      "channels.list",
      "/api/v1/channels",
      { "filter[property_id]": propertyId },
      meta,
    );
    return rows.map((raw) => {
      const r = obj(raw);
      const a = obj(r.attributes);
      // `status` exists on Google Hotel ARI connections only (docs: Channel API); elsewhere it is absent
      const status = CHANNEL_STATUSES.find((s) => s === a.status);
      return {
        id: String(r.id),
        adapterCode: String(a.channel ?? ""),
        title: String(a.title ?? a.channel ?? ""),
        isActive: a.is_active === true,
        ...(status ? { status } : {}),
        mappings: arr(a.rate_plans).map(mappingOf),
      };
    });
  }
  async createAirbnbConnectionLink(
    spec: AirbnbConnectionLinkSpec,
    meta: CallMeta,
  ): Promise<{ url: string }> {
    // Channex requires the group; a property carries it under relationships.groups.
    let groupId = spec.groupId;
    if (!groupId) {
      const first = spec.propertyIds[0];
      if (!first) throw new ContractError("connection link needs at least one property", {});
      // docs: hotels-collection (Retrieve a property)
      const prop = await this.call(
        "properties.get",
        { method: "GET", path: `/api/v1/properties/${first}` },
        meta,
      );
      const g = groupIdOf(obj(obj(obj(prop).data).relationships));
      if (typeof g !== "string")
        throw new ContractError("property without a group; cannot build the Airbnb link", {
          body: prop,
        });
      groupId = g;
    }
    // docs: channel-api-examples/airbnb (connection_link)
    const body = await this.call(
      "airbnb.connection_link",
      {
        method: "POST",
        path: "/api/v1/meta/airbnb/connection_link",
        body: {
          connection_link: {
            group_id: groupId,
            properties: spec.propertyIds,
            redirect_uri: spec.redirectUri,
            failure_redirect_uri: spec.failureRedirectUri,
            token: spec.token,
            title: spec.title,
            ...(spec.channelId ? { channel_id: spec.channelId } : {}),
            settings: {
              min_stay_type: "Arrival",
              booking_amount_settings: "Payout Amount",
              ...spec.settings,
            },
          },
        },
      },
      meta,
    );
    const url = obj(obj(obj(body).data).attributes).url;
    if (typeof url !== "string") throw new ContractError("connection_link without a url", { body });
    return { url };
  }

  async listChannelListings(ref: ProviderRef, meta: CallMeta): Promise<RemoteListing[]> {
    // docs: channel-api-examples/airbnb (listings action)
    const body = await this.call(
      "airbnb.listings",
      { method: "GET", path: `/api/v1/channels/${ref.id}/action/listings` },
      meta,
    );
    const values = arr(obj(obj(obj(body).data).listing_id_dictionary).values);
    return values.map((raw) => {
      const v = obj(raw);
      return {
        id: String(v.id),
        title: String(v.title ?? v.id),
        ...(typeof v.type === "string" ? { type: v.type } : {}),
        ...(typeof v.city === "string" ? { city: v.city } : {}),
        ...(typeof v.country_code === "string" ? { countryCode: v.country_code } : {}),
        ...(Array.isArray(v.occupancies) ? { occupancies: v.occupancies.map(Number) } : {}),
        ...(typeof v.quality_status === "string" ? { qualityStatus: v.quality_status } : {}),
      };
    });
  }

  async getChannelListingDetails(
    ref: ProviderRef,
    listingId: string,
    meta: CallMeta,
  ): Promise<RemoteListingDetails> {
    // docs: channel-api-examples/airbnb (listing_details action)
    const body = await this.call(
      "airbnb.listing_details",
      {
        method: "GET",
        path: `/api/v1/channels/${ref.id}/action/listing_details`,
        query: { listing_id: listingId },
      },
      meta,
    );
    const listing = obj(obj(obj(body).data).listing);
    const descriptions = obj(listing.descriptions);
    const photos = arr(listing.images)
      .map((i) => {
        const o = obj(i);
        const u = o.url ?? o.large ?? o.xl_picture_url ?? o.picture_url ?? o.image_url;
        return typeof u === "string" ? u : null;
      })
      .filter((u): u is string => u !== null);
    const amenities = arr(listing.amenities ?? listing.amenity_categories)
      .map((a) => (typeof a === "string" ? a : String(obj(a).name ?? obj(a).id ?? "")))
      .filter(Boolean);
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
    const capacity = num(listing.person_capacity);
    const bedrooms = num(listing.bedrooms);
    return {
      id: String(listing.id ?? listingId),
      title: String(descriptions.name ?? listing.name ?? listing.title ?? listingId),
      ...(typeof descriptions.summary === "string" ? { summary: descriptions.summary } : {}),
      ...(typeof listing.city === "string" ? { city: listing.city } : {}),
      ...(typeof listing.country_code === "string" ? { countryCode: listing.country_code } : {}),
      ...(capacity !== undefined ? { capacity } : {}),
      ...(bedrooms !== undefined ? { bedrooms } : {}),
      ...pricingOf(listing.pricing_settings),
      photos,
      amenities,
      limits: listingLimits(obj(listing.availability_rules)),
    };
  }

  async setListingPricing(
    ref: ProviderRef,
    mappingId: string,
    next: ListingPricing,
    meta: CallMeta,
  ): Promise<ListingPricing> {
    // docs: airbnb-api (Update the pricing settings of a listing)
    const body = await this.call(
      "airbnb.pricing_settings",
      {
        method: "PUT",
        path: `/api/v1/channels/${ref.id}/mappings/${mappingId}/pricing_settings`,
        body: {
          pricing_settings: {
            currency: next.currency,
            default_daily_price: next.defaultDailyPrice,
            ...(next.weekendPrice === null ? {} : { weekend_price: next.weekendPrice }),
            guests_included: next.guestsIncluded,
            price_per_extra_person: next.pricePerExtraPerson,
            pass_through_taxes: next.taxes,
            standard_fees: next.fees.map((f) => ({
              fee_type: f.type,
              amount_type: f.amountType,
              amount: f.amount,
              charge_type: f.charge,
              charge_period: f.period,
              ...(f.offline === undefined ? {} : { offline: f.offline }),
              ...(f.unit === undefined ? {} : { fee_unit_type: f.unit }),
            })),
            default_pricing_rules: next.rules.map((r) => ({
              rule_type: r.type,
              price_change: r.percent,
              threshold_one: r.days,
            })),
          },
        },
      },
      meta,
    );
    const { pricing } = pricingOf(obj(obj(body).data).attributes);
    if (!pricing) throw new ContractError("pricing settings without a currency", { body });
    return pricing;
  }

  async getChannelListingCalendar(
    ref: ProviderRef,
    listingId: string,
    range: { from: string; to: string },
    meta: CallMeta,
  ): Promise<RemoteListingCalendar> {
    // docs: airbnb-api (get_listing_calendar action)
    const body = await this.call(
      "airbnb.listing_calendar",
      {
        method: "GET",
        path: `/api/v1/channels/${ref.id}/action/get_listing_calendar`,
        query: { listing_id: listingId, date_from: range.from, date_to: range.to },
      },
      meta,
    );
    const data = obj(obj(body).data);
    const cal = obj(data.calendar ?? data);
    return {
      currency: String(cal.listing_currency ?? ""),
      days: arr(cal.days).map((d) => {
        const o = obj(d);
        return {
          date: String(o.date),
          available: o.availability === "available" || o.availability === true,
          price: typeof o.daily_price === "number" ? o.daily_price : null,
          ...(typeof o.min_nights === "number" ? { minNights: o.min_nights } : {}),
          ...(typeof o.max_nights === "number" ? { maxNights: o.max_nights } : {}),
          ...(typeof o.closed_to_arrival === "boolean"
            ? { closedToArrival: o.closed_to_arrival }
            : {}),
          ...(typeof o.closed_to_departure === "boolean"
            ? { closedToDeparture: o.closed_to_departure }
            : {}),
        };
      }),
    };
  }

  async setMarkup(
    ref: ProviderRef,
    changes: readonly MarkupChange[],
    meta: CallMeta,
  ): Promise<RemoteMapping[]> {
    const path = `/api/v1/channels/${ref.id}`;
    // docs: channel-api (Retrieve a channel connection) — the stored mappings, settings included
    const now = await this.call(
      "channels.get",
      { method: "GET", path },
      { ...meta, dedupeKey: `${meta.dedupeKey}:read` },
    );
    const attributes = (body: unknown) => obj(obj(obj(body).data).attributes);
    const channel = attributes(now);
    const held = arr(channel.rate_plans);
    const before = held.map(mappingOf);
    const wanted = before.map(
      (m) =>
        changes.find(
          (c) =>
            c.ratePlanId === m.ratePlanId &&
            (c.listingId === undefined || c.listingId === listingOf(m)),
        )?.bps,
    );
    if (wanted.every((bps, i) => bps === undefined || bps === before[i]!.markupBps)) return before;
    // docs: channel-api (Update a channel connection) — `rate_plans` replaces the stored set as a
    // whole, so every mapping goes back as it was read and only the rule on the price differs
    const answer = await this.call(
      "channels.update",
      {
        method: "PUT",
        path,
        body: {
          channel: {
            channel: channel.channel,
            rate_plans: held.map((raw, i) => {
              const settings = obj(obj(raw).settings);
              const bps = wanted[i];
              return {
                rate_plan_id: obj(raw).rate_plan_id,
                settings:
                  bps === undefined
                    ? settings
                    : { ...settings, derived_option: markupRule(bps, settings.derived_option) },
              };
            }),
          },
        },
      },
      meta,
    );
    return arr(attributes(answer).rate_plans).map(mappingOf);
  }

  async mapListing(
    ref: ProviderRef,
    mapping: { ratePlanId: string; listingId: string; markupBps?: number },
    meta: CallMeta,
  ): Promise<ProviderRef> {
    // docs: channel-api-examples/airbnb (mappings)
    const body = await this.call(
      "airbnb.mapping.create",
      {
        method: "POST",
        path: `/api/v1/channels/${ref.id}/mappings`,
        body: {
          mapping: {
            rate_plan_id: mapping.ratePlanId,
            settings: {
              listing_id: mapping.listingId,
              ...(mapping.markupBps ? { derived_option: markupRule(mapping.markupBps) } : {}),
            },
          },
        },
      },
      meta,
    );
    return { id: idOf(body) };
  }

  async removeMapping(ref: ProviderRef, mappingId: string, meta: CallMeta): Promise<void> {
    // docs: channel-api (Delete a mapping)
    await this.call(
      "channels.mapping.delete",
      { method: "DELETE", path: `/api/v1/channels/${ref.id}/mappings/${mappingId}` },
      meta,
    );
  }

  async loadFutureReservations(
    ref: ProviderRef,
    meta: CallMeta,
    listingId?: string,
  ): Promise<void> {
    // docs: channel-api-examples/airbnb (Load the existing reservations),
    // channel-api-examples/booking.com, channel-api-examples/expedia (Actions)
    await this.call(
      "channels.load_future_reservations",
      {
        method: "POST",
        path: `/api/v1/channels/${ref.id}/execute/load_future_reservations`,
        body: listingId ? { listing_id: listingId } : {},
      },
      meta,
    );
  }

  // ---- reservations ------------------------------------------------------------------

  async listBookingRevisions(
    propertyId: string,
    cursor: string | undefined,
    meta: CallMeta,
  ): Promise<BookingRevisionPage> {
    const page = cursor ? Number(cursor) : 1;
    // docs: bookings-collection (Booking Revisions Feed)
    const body = await this.call(
      "booking_revisions.feed",
      {
        method: "GET",
        path: "/api/v1/booking_revisions/feed",
        query: {
          "filter[property_id]": propertyId,
          "pagination[page]": String(page),
          "pagination[limit]": String(PAGE_LIMIT),
          "order[inserted_at]": "asc",
        },
      },
      meta,
    );
    const data = arr(obj(body).data);
    const revisions: BookingRevisionPayload[] = [];
    const unreadable: UnreadableRevision[] = [];
    for (const d of data)
      try {
        revisions.push(parseRevision(obj(d)));
      } catch (e) {
        unreadable.push(unreadableRevision(obj(d), e));
      }
    return {
      revisions,
      ...(unreadable.length > 0 ? { unreadable } : {}),
      ...nextPage(body, page, data.length),
    };
  }

  async ackBookingRevisions(ids: string[], meta: CallMeta): Promise<void> {
    for (const id of ids)
      // docs: bookings-collection (Acknowledge Booking Revision)
      await this.call(
        "booking_revisions.ack",
        { method: "POST", path: `/api/v1/booking_revisions/${id}/ack` },
        { ...meta, dedupeKey: `${meta.dedupeKey}:${id}` },
      );
  }

  async listBookings(
    query: { propertyId: string; departureFrom: string },
    cursor: string | undefined,
    meta: CallMeta,
  ): Promise<RemoteBookingPage> {
    const page = cursor ? Number(cursor) : 1;
    // docs: bookings-collection (Bookings List), api-reference (Filtering data arguments)
    const body = await this.call(
      "bookings.list",
      {
        method: "GET",
        path: "/api/v1/bookings",
        query: {
          "filter[property_id]": query.propertyId,
          "filter[departure_date][gte]": query.departureFrom,
          "pagination[page]": String(page),
          "pagination[limit]": String(PAGE_LIMIT),
        },
      },
      meta,
    );
    const data = arr(obj(body).data);
    const bookings = data.flatMap((d): RemoteBooking[] => {
      const a = obj(obj(d).attributes);
      const property = String(a.property_id ?? relationshipId(d, "property") ?? "");
      // "Most endpoints" read filters (docs: api-reference). Were this not one of them, every
      // listing would page through the bookings of all of them: better no answer than that.
      if (property && property !== query.propertyId)
        throw new ContractError("bookings list: filter[property_id] is not applied", { property });
      const id = obj(d).id ?? a.id;
      if (!property || !id || !a.revision_id) return [];
      return [
        {
          id: String(id),
          revisionId: String(a.revision_id),
          status: String(a.status),
          arrivalDate: String(a.arrival_date),
          departureDate: String(a.departure_date),
          ...(typeof a.inserted_at === "string" ? { bookedAt: utc(a.inserted_at) } : {}),
        },
      ];
    });
    return { bookings, ...nextPage(body, page, data.length) };
  }

  async getBooking(ref: ProviderRef, meta: CallMeta): Promise<BookingRevisionPayload> {
    // docs: bookings-collection (Get Booking by ID) — a Booking, not a revision: its id is the
    // booking's and the revision sits under `revision_id`
    const body = await this.call(
      "bookings.get",
      { method: "GET", path: `/api/v1/bookings/${ref.id}` },
      meta,
    );
    return parseRevision(obj(obj(body).data), "booking");
  }

  async getBookingRevision(ref: ProviderRef, meta: CallMeta): Promise<BookingRevisionPayload> {
    // docs: bookings-collection (Get Booking Revision by ID)
    const body = await this.call(
      "booking_revisions.get",
      { method: "GET", path: `/api/v1/booking_revisions/${ref.id}` },
      meta,
    );
    return parseRevision(obj(obj(body).data));
  }

  async reportBooking(ref: ProviderRef, report: BookingReport, meta: CallMeta): Promise<void> {
    const at = `/api/v1/bookings/${ref.id}`;
    if (report.kind === "no_show")
      await this.call(
        "bookings.no_show",
        // docs: bookings-collection (Reporting API › No Show Report API)
        {
          method: "POST",
          path: `${at}/no_show`,
          body: { no_show_report: { waived_fees: report.waivedFees } },
        },
        meta,
      );
    else if (report.kind === "invalid_card")
      // docs: bookings-collection (Reporting API › Invalid Card Report API), payload empty
      await this.call(
        "bookings.invalid_card",
        { method: "POST", path: `${at}/invalid_card` },
        meta,
      );
    // docs: bookings-collection (Reporting API › Cancel Due Invalid Card Report API), payload empty
    else
      await this.call(
        "bookings.cancel_due_invalid_card",
        { method: "POST", path: `${at}/cancel_due_invalid_card` },
        meta,
      );
  }

  // ---- messaging + reviews -----------------------------------------------------------

  async listThreads(q: ThreadQuery, meta: CallMeta): Promise<ThreadPage> {
    const page = q.cursor ? Number(q.cursor) : 1;
    // docs: messages-collection (Message Threads List)
    const body = await this.call(
      "message_threads.list",
      {
        method: "GET",
        path: "/api/v1/message_threads",
        query: {
          "filter[property_id]": q.propertyId,
          ...(q.updatedSince ? { "filter[updated_at][gte]": q.updatedSince } : {}),
          "pagination[page]": String(page),
          "pagination[limit]": String(PAGE_LIMIT),
        },
      },
      meta,
    );
    const threads = [];
    for (const t of arr(obj(body).data)) {
      const a = obj(obj(t).attributes);
      const guest = obj(a.guest);
      const id = String(obj(t).id);
      // the thread carries only its last message; the conversation is its own collection
      const inline = arr(a.messages);
      const messages = inline.length
        ? inline.map((m) => parseMessage(m, this.baseUrl))
        : await this.threadMessages(id, meta);
      // the booking is a relationship of the thread (docs: Messages Collection); an inquiry has none
      const bookingId =
        relationshipId(t, "booking") ?? (a.booking_id ? String(a.booking_id) : undefined);
      threads.push({
        id,
        ...(bookingId ? { bookingId } : {}),
        provider: String(a.provider ?? a.ota ?? "unknown"),
        ...(a.updated_at ? { updatedAt: String(a.updated_at) } : {}),
        // Channex titles an Airbnb thread with the guest's name
        ...(guest.name || a.guest_name || a.title
          ? { guestName: String(guest.name ?? a.guest_name ?? a.title) }
          : {}),
        ...(guest.language ? { guestLanguage: String(guest.language) } : {}),
        kind: bookingId ? ("booking" as const) : ("inquiry" as const),
        state: a.is_closed === true ? ("closed" as const) : ("open" as const),
        messages,
      });
    }
    const total = Number(obj(obj(body).meta).total ?? threads.length);
    return { threads, ...(page * PAGE_LIMIT < total ? { nextCursor: String(page + 1) } : {}) };
  }

  /** Every message of one thread, oldest first (the API answers newest first, paginated). */
  private async threadMessages(
    threadId: string,
    meta: CallMeta,
  ): Promise<ThreadPage["threads"][number]["messages"]> {
    const out: ThreadPage["threads"][number]["messages"] = [];
    for (let page = 1; ; page += 1) {
      // docs: messages-collection (Get Messages of Thread)
      const body = await this.call(
        "messages.list",
        {
          method: "GET",
          path: `/api/v1/message_threads/${threadId}/messages`,
          query: { "pagination[page]": String(page), "pagination[limit]": String(PAGE_LIMIT) },
        },
        { ...meta, dedupeKey: `${meta.dedupeKey}:m${String(page)}` },
      );
      const data = arr(obj(body).data);
      out.push(...data.map((m) => parseMessage(m, this.baseUrl)));
      const total = Number(obj(obj(body).meta).total ?? out.length);
      if (page * PAGE_LIMIT >= total || data.length === 0) break;
    }
    return out.sort((x, y) => (x.sentAt < y.sentAt ? -1 : x.sentAt > y.sentAt ? 1 : 0));
  }

  async sendMessage(m: OutboundMessage, meta: CallMeta): Promise<ProviderRef> {
    // `booking:<id>` writes to a booking that has no thread yet (an automation writing first)
    const path = m.threadId.startsWith("booking:")
      ? `/api/v1/bookings/${m.threadId.slice("booking:".length)}/messages`
      : `/api/v1/message_threads/${m.threadId}/messages`;
    // Channex takes either text or one attachment per message, never both: with a `message`
    // field present the attachment is ignored (docs: Messages Collection › Send attachment)
    const bodies: Array<Record<string, string>> = [];
    if (m.body.trim() !== "") bodies.push({ message: m.body });
    for (const id of m.attachmentIds ?? []) bodies.push({ attachment_id: id });
    if (bodies.length === 0) throw new ValidationError("messages.send: nothing to send");
    let last: unknown;
    for (const [i, message] of bodies.entries()) {
      last = await this.call(
        "messages.send",
        { method: "POST", path, body: { message } },
        i === 0 ? meta : { ...meta, dedupeKey: `${meta.dedupeKey}:${String(i)}` },
      );
    }
    return { id: idOf(last) };
  }

  /** `POST /attachments`: the file goes up first and is then sent as a message of its own. */
  async uploadAttachment(a: AttachmentUpload, meta: CallMeta): Promise<ProviderRef> {
    // docs: messages-collection (Send attachment)
    const body = await this.call(
      "attachments.upload",
      {
        method: "POST",
        path: "/api/v1/attachments",
        body: {
          attachment: {
            file: Buffer.from(a.bytes).toString("base64"),
            file_name: a.filename,
            file_type: a.contentType,
          },
        },
      },
      meta,
    );
    return { id: idOf(body) };
  }

  /**
   * The file behind a message's link (MSG-30). Only a link into Channex's own API is followed:
   * our key goes along.
   */
  async downloadAttachment(ref: ProviderRef, meta: CallMeta): Promise<RemoteFile> {
    const link = attachmentLink(ref.id, this.baseUrl);
    if (!link?.href.startsWith(`${this.baseUrl}/api/v1/`))
      throw new ValidationError("attachments.read: the link leads away from Channex");
    // docs: messages-collection (Get Message for Message Thread: a relative URL under /api/v1/)
    const file = await this.call(
      "attachments.read",
      { method: "GET", path: link.pathname + link.search, file: true },
      meta,
    );
    return file as RemoteFile;
  }

  /**
   * Two different calls: `close` ends the conversation; `no_reply_needed` (Booking.com only)
   * keeps it open and tells Booking.com not to count it against the response time.
   */
  async closeThread(ref: ProviderRef, reason: CloseReason, meta: CallMeta): Promise<void> {
    const action = reason === "no_reply_needed" ? "no_reply_needed" : "close";
    await this.call(
      `message_threads.${action}`,
      { method: "POST", path: `/api/v1/message_threads/${ref.id}/${action}` },
      meta,
    );
  }

  async listReviews(q: ReviewQuery, meta: CallMeta): Promise<ReviewPage> {
    const reviews: ReviewPage["reviews"] = [];
    // the list is ordered by received_at (its meta says so), so every page is read; the
    // filter is on updated_at so a review revealed or replied to later is read again
    // (verified on staging: filter[updated_at][gte] is accepted)
    for (let page = 1; ; page += 1) {
      // docs: reviews-collection (Get Reviews List)
      const body = await this.call(
        "reviews.list",
        {
          method: "GET",
          path: "/api/v1/reviews",
          query: {
            "filter[property_id]": q.propertyId,
            ...(q.since ? { "filter[updated_at][gte]": q.since } : {}),
            "pagination[limit]": String(PAGE_LIMIT),
            "pagination[page]": String(page),
          },
        },
        page === 1 ? meta : { ...meta, dedupeKey: `${meta.dedupeKey}:p${String(page)}` },
      );
      const data = arr(obj(body).data);
      reviews.push(...data.map(parseReview));
      const total = Number(obj(obj(body).meta).total ?? reviews.length);
      if (page * PAGE_LIMIT >= total || data.length === 0) break;
    }
    return { reviews };
  }

  async respondToReview(ref: ProviderRef, body: string, meta: CallMeta): Promise<void> {
    // docs: reviews-collection (Reply to Review)
    await this.call(
      "reviews.reply",
      // docs: Reviews Collection › Reply to Review
      { method: "POST", path: `/api/v1/reviews/${ref.id}/reply`, body: { reply: { reply: body } } },
      meta,
    );
  }

  async reviewGuest(ref: ProviderRef, r: GuestReview, meta: CallMeta): Promise<void> {
    await this.call(
      "reviews.guest_review",
      // docs: Reviews Collection › Send Guest Review (Airbnb only)
      {
        method: "POST",
        path: `/api/v1/reviews/${ref.id}/guest_review`,
        body: {
          review: {
            scores: r.scores.map((x) => ({ category: x.category, rating: x.rating })),
            public_review: r.publicReview,
            private_review: r.privateReview ?? "",
            is_reviewee_recommended: r.isRecommended,
            tags: r.tags ?? [],
          },
        },
      },
      meta,
    );
  }

  // ---- Airbnb booking requests (docs: Airbnb API › Booking Requests) --------------------

  async listLiveFeed(q: LiveFeedQuery, meta: CallMeta): Promise<LiveFeedPage> {
    const page = q.cursor ? Number(q.cursor) : 1;
    const body = await this.call(
      "live_feed.list",
      {
        method: "GET",
        path: "/api/v1/live_feed",
        query: {
          "filter[property_id]": q.propertyId,
          ...(q.since ? { "filter[inserted_at][gte]": q.since } : {}),
          "pagination[page]": String(page),
          "pagination[limit]": String(PAGE_LIMIT),
        },
      },
      meta,
    );
    // the feed carries every event kind (messages, reviews, requests); only requests are ours here
    const events = arr(obj(body).data)
      .map(parseLiveFeedEvent)
      .filter((e): e is LiveFeedEvent => e !== null);
    const total = Number(obj(obj(body).meta).total ?? 0);
    return { events, ...(page * PAGE_LIMIT < total ? { nextCursor: String(page + 1) } : {}) };
  }

  async resolveLiveFeedEvent(
    ref: ProviderRef,
    r: LiveFeedResolution,
    meta: CallMeta,
  ): Promise<LiveFeedEvent> {
    // one endpoint, three payload shapes: a boolean for reservation requests, a string for
    // alterations, `type` for inquiries (docs: Airbnb API › Answering a request)
    const resolution: Record<string, unknown> =
      r.kind === "reservation_request"
        ? r.accept
          ? { accept: true }
          : {
              accept: false,
              reason: r.reason ?? "not_comfortable",
              ...(r.messageToGuest ? { decline_message_to_guest: r.messageToGuest } : {}),
              ...(r.messageToAirbnb ? { decline_message_to_airbnb: r.messageToAirbnb } : {}),
            }
        : r.kind === "inquiry"
          ? r.type === "preapproval"
            ? { type: "preapproval", block_instant_booking: r.blockInstantBooking ?? false }
            : { type: "special_offer", total_price: r.totalPrice }
          : { accept: r.accept };
    // docs: airbnb-api (Booking Requests › resolve)
    const body = await this.call(
      "live_feed.resolve",
      { method: "POST", path: `/api/v1/live_feed/${ref.id}/resolve`, body: { resolution } },
      meta,
    );
    const event = parseLiveFeedEvent(obj(body).data);
    if (!event) throw new ContractError("live_feed.resolve: response without an event", { body });
    return event;
  }

  // ---- plumbing ----------------------------------------------------------------------

  private async call(op: string, req: HttpRequest, meta: CallMeta): Promise<unknown> {
    const started = Date.now();
    let res: HttpResponse;
    try {
      res = await this.http.request({
        ...req,
        headers: {
          ...req.headers,
          "x-request-id": meta.requestId,
          "idempotency-key": meta.dedupeKey,
        },
      });
    } catch (e) {
      this.observer.onResponse?.({
        op,
        status: 0,
        durationMs: Date.now() - started,
        requestId: meta.requestId,
      });
      throw new TransientError(`${op}: ${e instanceof Error ? e.message : String(e)}`, { op });
    }
    this.observer.onResponse?.({
      op,
      status: res.status,
      durationMs: Date.now() - started,
      requestId: meta.requestId,
    });
    return classify(op, res);
  }
}

/** "Pause updates for the property for 1 minute and try again" (docs: rate-limits). */
const THROTTLED_FOR_MS = 60_000;

/** Map HTTP outcomes to the taxonomy (spec 05 §5.10). 2xx returns the body. */
export function classify(op: string, res: HttpResponse): unknown {
  if (res.status >= 200 && res.status < 300) return res.body;
  const errors = obj(obj(res.body).errors);
  // Channex puts the reason under `details` ({field: [messages]}); the title alone says "Validation Error"
  const reasons = Object.entries(obj(errors.details))
    .map(
      ([field, msgs]) =>
        `${field}: ${(Array.isArray(msgs) ? msgs : [msgs]).map(String).join(", ")}`,
    )
    .join("; ");
  const detail =
    String(errors.title ?? errors.code ?? `HTTP ${String(res.status)}`) +
    (reasons ? ` (${reasons})` : "");
  switch (res.status) {
    case 401:
      throw new AuthError();
    case 403:
      throw new AuthorizationError(detail, { op, details: errors.details });
    case 400:
    case 404:
    case 422:
      throw new ValidationError(`${op}: ${detail}`, {
        op,
        status: res.status,
        details: errors.details,
      });
    case 429: {
      const ra = Number(res.headers["retry-after"] ?? res.headers["Retry-After"]);
      throw new ThrottleError(Number.isFinite(ra) && ra > 0 ? ra * 1000 : THROTTLED_FOR_MS);
    }
    default:
      if (res.status >= 500)
        throw new TransientError(`${op}: HTTP ${String(res.status)}`, { op, status: res.status });
      throw new ContractError(`${op}: unexpected HTTP ${String(res.status)}`, {
        op,
        status: res.status,
        body: res.body,
      });
  }
}

/** The ten flags Channex switches on when a rate plan has a parent (docs: Create Rate Plan). */
const NO_INHERITANCE = {
  inherit_rate: false,
  inherit_closed_to_arrival: false,
  inherit_closed_to_departure: false,
  inherit_stop_sell: false,
  inherit_min_stay_arrival: false,
  inherit_min_stay_through: false,
  inherit_max_stay: false,
  inherit_max_sell: false,
  inherit_max_availability: false,
  inherit_availability_offset: false,
} as const;

/** Of a plan's fields (docs: Create Rate Plan) those that say nothing about its parent. */
const PLAN_FIELDS = [
  ...["title", "currency", "sell_mode", "rate_mode", "meal_type", "auto_rate_settings"],
  ...["children_fee", "infant_fee", "max_stay", "min_stay_arrival", "min_stay_through"],
  ...["closed_to_arrival", "closed_to_departure", "stop_sell"],
];

/** The flags for the restrictions a calendar here has as well. */
const FOLLOWED = [
  ...["inherit_rate", "inherit_closed_to_arrival", "inherit_closed_to_departure"],
  ...["inherit_stop_sell", "inherit_min_stay_arrival", "inherit_min_stay_through"],
  "inherit_max_stay",
];

/**
 * How a plan follows its parent, when it does so in everything and with one rule on the price at
 * most: only then does it follow in the same way here (docs: rate-plans-collection, Derived Options).
 */
function followsOf(a: Record<string, unknown>): DerivedOption | undefined {
  if (!FOLLOWED.every((flag) => a[flag] === true)) return undefined;
  const options = arr(a.options).map(obj);
  const main = options.find((o) => o.is_primary === true) ?? options[0];
  const { rate, ...others } = obj(main?.derived_option);
  if (Object.keys(others).length > 0) return undefined;
  const steps = arr(rate);
  if (steps.length === 0) return { kind: "percent", direction: "increase", value: 0 };
  const [rule, argument] = arr(steps[0]);
  const m = /^(increase|decrease)_by_(percent|amount)$/.exec(String(rule));
  if (steps.length > 1 || !m) return undefined;
  const kind = m[2] as DerivedOption["kind"];
  // amounts are in units of the currency, like every price in a plan's options
  const value = kind === "percent" ? bpsOf(argument) : amountOf(argument, String(a.currency));
  return value === null
    ? undefined
    : { kind, direction: m[1] as DerivedOption["direction"], value };
}

/** An amount in units ("12.50", 10) as minor units; null for anything else. */
function amountOf(v: unknown, currency: string): number | null {
  const units = Number(v);
  return v !== null && v !== "" && Number.isFinite(units) && units >= 0
    ? Money.fromUnits(units, currency).minor
    : null;
}

/** The hour before which the provider's day has not begun: until then "today" is the evening before. */
const DAY_BEGINS = 2;

/**
 * The nights a property's own settings close (docs: hotels-collection, settings; the date changes
 * at two in the morning, docs: properties-and-groups-management, Cut Off Time).
 */
export function limitsOf(s: Record<string, unknown>): TableLimits {
  const count = (v: unknown) => (typeof v === "number" && v > 0 ? Math.trunc(v) : null);
  const hour = typeof s.cut_off_time === "string" ? Number.parseInt(s.cut_off_time, 10) : NaN;
  const off = Number.isNaN(hour) || typeof s.cut_off_days !== "number";
  return {
    days: count(s.state_length) ?? DEFAULT_STATE_LENGTH,
    aheadDays: count(s.max_day_advance),
    noticeDays: off ? 0 : (count(s.cut_off_days) ?? 0),
    noticeUntil: off || hour < DAY_BEGINS ? null : hour,
    gapNights: 0,
  };
}

/** "Length of the inventory table in days (100-730). Default is 500." (docs: hotels-collection) */
const DEFAULT_STATE_LENGTH = 500;

/** Channex keeps the address flat; these are the keys the property forms store. */
function addressFromWire(a: Record<string, unknown>): Record<string, string> {
  const fields = [
    ["street", a.address],
    ["postcode", a.zip_code],
    ["city", a.city],
    ["state", a.state],
    ["country", a.country],
  ] as const;
  return Object.fromEntries(
    fields.flatMap(([k, v]) => (filled(v) ? [[k, filled(v)!] as const] : [])),
  );
}

const filled = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;

const CHANNEL_STATUSES = ["active", "pending", "temporal_error", "permanent_error"] as const;

/** The mapping structure under `rate_plans` (docs: Channel API examples), shared by create and update. */
function wireMappings(mappings: ChannelSpec["mappings"]): Array<Record<string, unknown>> {
  return mappings.map((m) => ({
    rate_plan_id: m.ratePlanId,
    settings: {
      room_type_code: m.roomCode,
      rate_plan_code: m.rateCode,
      ...(m.occupancy !== undefined ? { occupancy: m.occupancy } : {}),
      ...(m.pricingType ? { pricing_type: m.pricingType } : {}),
      ...(m.primaryOcc !== undefined ? { primary_occ: m.primaryOcc } : {}),
      ...(m.readonly !== undefined ? { readonly: m.readonly } : {}),
      ...(m.markupBps ? { derived_option: markupRule(m.markupBps) } : {}),
    },
  }));
}

/**
 * docs: Channel API › ChannelMappingSettings.derived_option: rules applied to the mapped rate
 * plan's value, keyed by restriction, each a `[rule, argument]` pair with the percent as a decimal
 * string. Rules on anything but the price are kept; no markup leaves the price without a rule.
 */
function markupRule(bps: number, held?: unknown): Record<string, unknown> {
  const { rate: _, ...others } = obj(held);
  const percent = `${String(Math.floor(bps / 100))}.${String(bps % 100).padStart(2, "0")}`;
  return bps > 0 ? { ...others, rate: [["increase_by_percent", percent]] } : others;
}

/** The markup a mapping carries: 0 without a rule on the price, null under a rule we do not write. */
function markupOf(settings: Record<string, unknown>): number | null {
  const steps = arr(obj(settings.derived_option).rate);
  if (steps.length === 0) return 0;
  const [rule, argument] = arr(steps[0]);
  return steps.length === 1 && rule === "increase_by_percent" ? bpsOf(argument) : null;
}

/** A percent as Channex writes it ("15.00") in basis points; null for anything else. */
function bpsOf(argument: unknown): number | null {
  const m = /^(\d{1,3})(?:\.(\d{1,2})0*)?$/.exec(String(argument));
  return m ? Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0")) : null;
}

function mappingOf(raw: unknown): RemoteMapping {
  const m = obj(raw);
  const st = obj(m.settings);
  return {
    ...(typeof m.id === "string" ? { id: m.id } : {}),
    ratePlanId: String(m.rate_plan_id ?? ""),
    ...(code(st.room_type_code) ? { roomCode: code(st.room_type_code)! } : {}),
    ...(code(st.rate_plan_code) ? { rateCode: code(st.rate_plan_code)! } : {}),
    ...(typeof st.occupancy === "number" ? { occupancy: st.occupancy } : {}),
    ...(code(st.listing_id) ? { listingId: code(st.listing_id)! } : {}),
    markupBps: markupOf(st),
  };
}

/** Booking.com's codes come back as numbers (docs: Channel API examples), others as text. */
const code = (v: unknown): string | undefined =>
  typeof v === "string" || typeof v === "number" ? String(v) : undefined;

const listingOf = (m: RemoteMapping): string | undefined => m.listingId ?? m.roomCode;

/** docs: Channel API › test_connection: `{data: {success, errors}}`; errors is a string, a list, an object or null. */
export function parseTestResult(body: unknown): TestResult {
  const data = obj(obj(body).data);
  if (data.success === true) return { ok: true, message: "ok" };
  const e = data.errors;
  const message =
    typeof e === "string"
      ? e
      : Array.isArray(e)
        ? e.map(String).join("; ")
        : e && typeof e === "object"
          ? JSON.stringify(e)
          : "The channel rejected the settings";
  return { ok: false, message };
}

/**
 * A 200 is not blanket success: per-entry warnings become rejections (spec 05 §5.10 "partial").
 * Channex lists only the entries it rejected and echoes each one (docs: ari › Warning
 * Notifications; verified on staging: values=[good, bad] answers one warning carrying the bad
 * entry's keys, no index), so a warning is matched back to the sent entry by those keys.
 */
export function pushResult(body: unknown, sent: Array<Record<string, unknown>>): PushResult {
  const metaObj = obj(obj(body).meta);
  const warnings = arr(metaObj.warnings);
  const rejected: PushResult["rejected"] = [];
  const textWarnings: string[] = [];
  const keyOf = (v: Record<string, unknown>): string =>
    [
      v.rate_plan_id ?? v.room_type_id ?? "",
      v.date_from ?? v.date ?? "",
      v.date_to ?? v.date ?? "",
      arr(v.days).map(String).join(","),
    ].join("|");
  const sentKeys = sent.map(keyOf);
  const taken = new Set<number>();
  warnings.forEach((w) => {
    const o = obj(w);
    const warning = obj(o.warning);
    const fields = Object.keys(warning);
    if (fields.length === 0) {
      textWarnings.push(typeof w === "string" ? w : JSON.stringify(w));
      return;
    }
    const reason = fields.map((f) => `${f}: ${arr(warning[f]).map(String).join(", ")}`).join("; ");
    const key = keyOf(o);
    const candidates = sentKeys.flatMap((k, i) => (k === key && !taken.has(i) ? [i] : []));
    const index =
      candidates.find((i) => fields.some((f) => f in sent[i]!)) ??
      candidates[0] ??
      (typeof o.index === "number" ? o.index : -1);
    if (index < 0) {
      // an echo we cannot place: kept as text so the sampled read-back finds the cells
      textWarnings.push(`unmatched rejection ${reason} (${JSON.stringify(o)})`);
      return;
    }
    taken.add(index);
    rejected.push({ index, reason, field: fields[0]! });
  });
  const taskIds = arr(obj(body).data).map((d) => String(obj(d).id));
  return {
    accepted: Math.max(0, sent.length - rejected.length),
    rejected,
    warnings: textWarnings,
    taskIds,
  };
}

/** What Channex says about one night of one rate plan, in our words. */
function restrictionsFromWire(o: Record<string, unknown>, currency: string): RestrictionValues {
  return {
    ...(o.rate !== undefined ? { rate: minorFromWire(o.rate, currency) } : {}),
    // canonical minStay: the explicit field, else arrival and through when they agree
    ...(o.min_stay !== undefined
      ? { minStay: Number(o.min_stay) }
      : o.min_stay_arrival !== undefined && o.min_stay_arrival === o.min_stay_through
        ? { minStay: Number(o.min_stay_arrival) }
        : {}),
    ...(o.min_stay_arrival !== undefined ? { minStayArrival: Number(o.min_stay_arrival) } : {}),
    ...(o.min_stay_through !== undefined ? { minStayThrough: Number(o.min_stay_through) } : {}),
    ...(o.max_stay !== undefined ? { maxStay: Number(o.max_stay) } : {}),
    ...(o.closed_to_arrival !== undefined ? { closedToArrival: Boolean(o.closed_to_arrival) } : {}),
    ...(o.closed_to_departure !== undefined
      ? { closedToDeparture: Boolean(o.closed_to_departure) }
      : {}),
    ...(o.stop_sell !== undefined ? { stopSell: Boolean(o.stop_sell) } : {}),
  };
}

function parseAriSnapshot(
  avail: unknown,
  restr: unknown,
  currencies: Record<string, string>,
): AriSnapshot {
  const availability: AriSnapshot["availability"] = [];
  for (const [roomTypeId, byDate] of Object.entries(obj(obj(avail).data))) {
    for (const [date, v] of Object.entries(obj(byDate)))
      availability.push({ roomTypeId, date, availability: Number(v) });
  }
  const restrictions: AriSnapshot["restrictions"] = [];
  for (const [ratePlanId, byDate] of Object.entries(obj(obj(restr).data))) {
    for (const [date, v] of Object.entries(obj(byDate))) {
      const currency = currencies[ratePlanId] ?? "EUR";
      restrictions.push({ ratePlanId, date, ...restrictionsFromWire(obj(v), currency) });
    }
  }
  return { availability, restrictions };
}

/**
 * What an `ari` webhook says about each night, in the shape of a read-back (docs: webhook-collection,
 * ARI). Only what changed is in it. Null when there is no list to read, such as a body that was too
 * long to keep: then nobody can say what changed.
 */
export function parseReportedAri(
  payload: unknown,
  currencies: Record<string, string>,
): AriSnapshot | null {
  if (!Array.isArray(payload)) return null;
  const out: AriSnapshot = { availability: [], restrictions: [] };
  for (const raw of payload) {
    const told = Object.fromEntries(Object.entries(obj(raw)).filter(([, v]) => v !== null));
    const date = dayOf(told.date);
    if (!date) continue;
    if (typeof told.room_type_id === "string" && told.availability !== undefined)
      out.availability.push({
        roomTypeId: told.room_type_id,
        date,
        availability: Number(told.availability),
      });
    if (typeof told.rate_plan_id === "string")
      out.restrictions.push({
        ratePlanId: told.rate_plan_id,
        date,
        ...restrictionsFromWire(told, currencies[told.rate_plan_id] ?? "EUR"),
      });
  }
  return out;
}

const dayOf = (v: unknown): string | undefined =>
  typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined;

/** Channex sends amounts as decimal strings ("200.00"); integers are already minor units. */
function minorFromWire(v: unknown, currency = "EUR"): number {
  if (typeof v === "number") return Number.isInteger(v) ? v : Money.fromUnits(v, currency).minor;
  const text = String(v).trim();
  const decimals = text.split(".")[1]?.length ?? 0;
  // "20000.00" yen, or a night's share with three decimals: an amount, only written longer
  return decimals > Money.exponent(currency)
    ? Money.fromUnits(Number(text), currency).minor
    : Money.parse(text, currency).minor;
}

/**
 * A booking revision (the feed, GET /booking_revisions/:id) or a Booking (GET /bookings/:id,
 * whose id is the booking's with the revision under `revision_id`), normalised. `system_id` is
 * the per-revision message id; when absent the revision id stands in, never `unique_id`, which
 * every revision of a booking shares (docs: Bookings Collection).
 */
export function parseRevision(
  d: Record<string, unknown>,
  shape: "revision" | "booking" = "revision",
): BookingRevisionPayload {
  const a = obj(d.attributes);
  const currency = String(a.currency ?? "EUR");
  const money = (v: unknown): number =>
    v === undefined || v === null || v === "" ? 0 : minorFromWire(v, currency);
  const guarantee = a.guarantee ? obj(a.guarantee) : null;
  const status = String(a.status);
  if (status !== "new" && status !== "modified" && status !== "cancelled")
    throw new ContractError(`unknown booking status ${status}`, { status });
  const revisionId =
    shape === "booking" ? String(a.revision_id ?? d.id ?? a.id) : String(a.id ?? d.id);
  const bookingId =
    shape === "booking"
      ? String(d.id ?? a.id)
      : String(a.booking_id ?? relationshipId(d, "booking") ?? "");
  if (!bookingId) throw new ContractError("revision without a booking", { revisionId });
  const propertyId = String(a.property_id ?? relationshipId(d, "property") ?? "");
  const service = (s: unknown): BookingServiceLine => {
    const o = obj(s);
    return {
      name: String(o.name ?? o.type ?? ""),
      amount: money(o.total_price ?? o.amount),
      isInclusive: Boolean(o.is_inclusive),
      ...(typeof o.type === "string" ? { type: o.type } : {}),
    };
  };
  // docs: Changelog › 2026-08-20: an Airbnb booking carries what is paid out, so the tax Airbnb
  // withheld from it is no part of its amounts any more
  const paidOut = /airbnb/i.test(String(a.ota_name ?? ""));
  const tax = (t: unknown): BookingTaxLine => {
    const o = obj(t);
    return {
      name: String(o.name ?? ""),
      amount: money(o.total_price ?? o.amount),
      isInclusive: Boolean(o.is_inclusive) && !(paidOut && Boolean(o.is_withheld)),
      ...(o.is_withheld !== undefined ? { withheldByOta: Boolean(o.is_withheld) } : {}),
      ...(typeof o.type === "string" ? { type: o.type } : {}),
    };
  };
  const rooms = arr(a.rooms).map((r) => {
    const o = obj(r);
    const occ = obj(o.occupancy);
    // taxes live on the room (docs: Booking Room › taxes, collected_taxes); withheld ones are
    // what the OTA collected and keeps
    const taxes = [
      ...arr(o.taxes).map(tax),
      ...arr(o.collected_taxes).map((t) => ({ withheldByOta: true, ...tax(t) })),
    ];
    const services = arr(o.services).map(service);
    const terms = roomTerms(o.meta, currency);
    return {
      roomTypeId: o.room_type_id ? String(o.room_type_id) : null,
      ratePlanId: o.rate_plan_id ? String(o.rate_plan_id) : null,
      checkinDate: String(o.checkin_date),
      checkoutDate: String(o.checkout_date),
      days: Object.fromEntries(Object.entries(obj(o.days)).map(([k, v]) => [k, money(v)])),
      occupancy: {
        adults: Number(occ.adults ?? 1),
        children: Number(occ.children ?? 0),
        infants: Number(occ.infants ?? 0),
        ...(Array.isArray(occ.ages) ? { ages: occ.ages.map(Number) } : {}),
      },
      guests: arr(o.guests).map((g) => ({
        name: String(obj(g).name ?? ""),
        surname: String(obj(g).surname ?? ""),
      })),
      ...(services.length ? { services } : {}),
      ...(taxes.length ? { taxes } : {}),
      ...(Object.keys(terms).length ? { meta: terms } : {}),
    };
  });
  const nights = {
    arrivalDate: dayOf(a.arrival_date) ?? rooms.map((r) => r.checkinDate).sort(byText)[0],
    departureDate:
      dayOf(a.departure_date) ??
      rooms
        .map((r) => r.checkoutDate)
        .sort(byText)
        .at(-1),
  };
  if (!dayOf(nights.arrivalDate) || !dayOf(nights.departureDate))
    throw new ContractError("revision without its dates", { revisionId });
  return {
    revisionId,
    bookingId,
    systemId: String(a.system_id ?? a.revision_id ?? d.id),
    propertyId,
    status,
    arrivalDate: nights.arrivalDate!,
    departureDate: nights.departureDate!,
    currency,
    amount: money(a.amount),
    otaName: String(a.ota_name ?? ""),
    otaReservationCode: String(a.ota_reservation_code ?? a.unique_id ?? ""),
    insertedAt: String(a.inserted_at ?? ""),
    rooms,
    customer: whoBooked(obj(a.customer)),
    ...toldWhenBooking(a),
    // booking-level lines first, then each room's (docs: services at both levels; taxes per room)
    services: [...arr(a.services).map(service), ...rooms.flatMap((r) => r.services ?? [])],
    taxes: [...arr(a.taxes).map(tax), ...rooms.flatMap((r) => r.taxes ?? [])],
    ...(a.ota_commission !== undefined && a.ota_commission !== null
      ? { otaCommission: money(a.ota_commission) }
      : {}),
    // docs: Bookings Collection — who collects and how; null means unspecified (we collect)
    ...(a.payment_collect === "ota" || a.payment_collect === "property"
      ? { paymentCollect: a.payment_collect }
      : {}),
    ...(a.payment_type === "credit_card" || a.payment_type === "bank_transfer"
      ? { paymentType: a.payment_type }
      : {}),
    ...(guarantee
      ? {
          guarantee: {
            cardType: String(guarantee.card_type ?? ""),
            maskedNumber: maskPan(String(guarantee.card_number ?? "")),
            expiry: String(guarantee.expiration_date ?? ""),
            ...(guarantee.is_virtual !== undefined
              ? { isVirtual: Boolean(guarantee.is_virtual) }
              : {}),
            ...virtualCardOf(obj(guarantee.meta), currency),
          },
        }
      : {}),
    raw: d,
  };
}

/** Channex writes UTC without saying so: "2019-04-23T10:03:29.335485". */
const utc = (at: string): string => (/(?:Z|[+-]\d{2}:?\d{2})$/.test(at) ? at : `${at}Z`);

/** What a person can still find it by, when a revision does not read as one. */
function unreadableRevision(d: Record<string, unknown>, e: unknown): UnreadableRevision {
  const a = obj(d.attributes);
  const text = (key: string, as: string) =>
    typeof a[key] === "string" && a[key] !== "" ? { [as]: a[key] } : {};
  return {
    revisionId: String(d.id ?? a.id),
    reason: e instanceof Error ? e.message : String(e),
    ...text("booking_id", "bookingId"),
    ...text("status", "status"),
    ...text("ota_name", "otaName"),
    ...text("ota_reservation_code", "otaReservationCode"),
    ...text("arrival_date", "arrivalDate"),
    ...text("departure_date", "departureDate"),
  };
}

/** Lists page by number, and `meta.total` says how many there are (docs: API Reference › Pagination). */
function nextPage(body: unknown, page: number, rows: number): { nextCursor?: string } {
  const total = Number(obj(obj(body).meta).total ?? rows);
  return page * PAGE_LIMIT < total ? { nextCursor: String(page + 1) } : {};
}

/**
 * docs: Bookings Collection › Guarantee › meta — the balance is a string whose scale is
 * `virtual_card_decimal_places` ("6755" with "2" places is 67.55): in the currency's own places
 * where none are named. One nobody can read is 0 and never keeps the booking out.
 */
function virtualCardOf(
  meta: Record<string, unknown>,
  bookingCurrency: string,
):
  | { virtualCard: NonNullable<NonNullable<BookingRevisionPayload["guarantee"]>["virtualCard"]> }
  | Record<string, never> {
  const balance = meta.virtual_card_current_balance;
  if (balance === undefined || balance === null || balance === "") return {};
  const code = String(meta.virtual_card_currency_code ?? "");
  const currency = /^[A-Z]{3}$/.test(code) ? code : bookingCurrency;
  const text = String(balance).trim();
  const places = Number(meta.virtual_card_decimal_places ?? Money.exponent(currency));
  const scale = text.includes(".") || !Number.isInteger(places) ? 0 : places;
  const balanceMinor = /^\d+(\.\d+)?$/.test(text)
    ? Money.fromUnits(Number(text) / 10 ** scale, currency).minor
    : 0;
  return {
    virtualCard: {
      currency,
      balanceMinor,
      ...(typeof meta.virtual_card_effective_date === "string"
        ? { effectiveDate: meta.virtual_card_effective_date }
        : {}),
      ...(typeof meta.virtual_card_expiration_date === "string"
        ? { expirationDate: meta.virtual_card_expiration_date }
        : {}),
    },
  };
}

/** One review as the list returns it (docs: Reviews Collection › Review). */
function parseReview(r: unknown): ReviewPage["reviews"][number] {
  const a = obj(obj(r).attributes);
  const bookingId = relationshipId(r, "booking");
  const expiresAt = a.expired_at ? String(a.expired_at) : undefined;
  // the reply window as the OTA reports it; its date is judged against our clock downstream
  const expired = a.is_expired === true;
  const replyError =
    typeof a.reply_error === "string" && a.reply_error !== "" ? a.reply_error : null;
  const replyState: ReviewPage["reviews"][number]["replyState"] | undefined = replyError
    ? "failed"
    : a.reply_sent_at
      ? "sent"
      : a.reply_scheduled_at
        ? "scheduled"
        : undefined;
  return {
    id: String(obj(r).id),
    ...(bookingId ? { bookingId } : {}),
    ...(a.ota_reservation_id ? { otaReservationCode: String(a.ota_reservation_id) } : {}),
    rating: Number(a.overall_score ?? a.rating ?? 0),
    text: String(a.content ?? a.text ?? ""),
    ota: String(a.ota ?? ""),
    // `inserted_at` is when Channex took the review in (our sync cursor); `received_at`
    // is when the guest wrote it, which is the date a host wants to see
    insertedAt: String(a.inserted_at ?? ""),
    receivedAt: String(a.received_at ?? a.inserted_at ?? ""),
    ...(a.updated_at ? { updatedAt: String(a.updated_at) } : {}),
    ...(a.guest_name ? { guestName: String(a.guest_name) } : {}),
    canRespond: a.is_replied !== true && a.can_reply !== false && !expired,
    ...(expiresAt ? { replyExpiresAt: expiresAt } : {}),
    // Airbnb keeps a review hidden until the host has reviewed the guest
    hidden: a.is_hidden === true,
    ...(a.reply ? { response: String(a.reply) } : {}),
    ...(replyState ? { replyState } : {}),
    ...(replyError ? { replyError } : {}),
  };
}

/** BK-7 / INV-7: keep only first six and last four; an already-masked value passes through; anything short becomes asterisks. */
export function maskPan(input: string): string {
  if (input.includes("*")) return input;
  const digits = input.replace(/\D/g, "");
  if (digits.length < 13) return input.replace(/\d/g, "*");
  return `${digits.slice(0, 6)}${"*".repeat(digits.length - 10)}${digits.slice(-4)}`;
}

/** The property's group: docs show `groups: { data: { id } }`, staging answers a bare array of groups. */
function groupIdOf(rels: Record<string, unknown>): unknown {
  const groups = rels.groups;
  if (Array.isArray(groups)) return obj(groups[0]).id;
  const data = obj(groups).data;
  return Array.isArray(data) ? obj(data[0]).id : obj(data).id;
}

function idOf(body: unknown): string {
  const data = obj(obj(body).data);
  const id = data.id ?? obj(data.attributes).id;
  if (typeof id !== "string") throw new ContractError("response without an id", { body });
  return id;
}

/**
 * An attachment as the docs describe it: a relative link, completed with the environment's
 * `/api/v1/` base (docs: Messages Collection › Get Message for Message Thread). An object with
 * an id (older payloads) is kept as it is.
 */
function parseAttachment(
  x: unknown,
  baseUrl: string,
): NonNullable<ThreadPage["threads"][number]["messages"][number]["attachments"]>[number] {
  if (typeof x === "string") {
    const url = attachmentLink(x, baseUrl);
    const filename = readable(url?.pathname.split("/").filter(Boolean).at(-1) ?? "");
    return {
      id: x,
      filename,
      contentType: contentTypeOf(filename),
      ...(url ? { url: url.href } : {}),
    };
  }
  const o = obj(x);
  const id = String(o.id ?? o.url ?? "");
  return {
    id,
    filename: String(o.filename ?? o.file_name ?? ""),
    contentType: String(o.content_type ?? o.file_type ?? contentTypeOf(String(o.filename ?? ""))),
    ...(typeof o.url === "string" ? { url: o.url } : {}),
  };
}

/** A link as Channex gives it: relative to `/api/v1/`, or, as nothing forbids, a whole address. */
function attachmentLink(link: string, baseUrl: string): URL | null {
  const relative = link.startsWith("/api/") ? link : link.replace(/^\/+/, "");
  return URL.canParse(relative, `${baseUrl}/api/v1/`)
    ? new URL(relative, `${baseUrl}/api/v1/`)
    : null;
}

/** A name out of an address; a lone "%" in it is a percent sign. */
function readable(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

const CONTENT_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
  txt: "text/plain",
};
function contentTypeOf(filename: string): string {
  const ext = filename.toLowerCase().split(".").at(-1) ?? "";
  return CONTENT_TYPES[ext] ?? "application/octet-stream";
}

/** One message as Channex returns it, from a thread's collection or inlined on the thread. */
function parseMessage(
  m: unknown,
  baseUrl: string,
): ThreadPage["threads"][number]["messages"][number] {
  const o = obj(m);
  const a = obj(o.attributes);
  const f = Object.keys(a).length ? a : o;
  const sender = String(f.sender ?? "guest");
  return {
    id: String(o.id),
    direction: sender === "guest" ? ("inbound" as const) : ("outbound" as const),
    authorType:
      sender === "guest"
        ? ("guest" as const)
        : sender === "system"
          ? ("system" as const)
          : ("staff" as const),
    // guests type their card into a message; it must not reach our database (PCI-1)
    body: maskCardNumbers(String(f.message ?? f.body ?? "")),
    sentAt: String(f.inserted_at ?? ""),
    ...(arr(f.attachments).length
      ? { attachments: arr(f.attachments).map((x) => parseAttachment(x, baseUrl)) }
      : {}),
  };
}

const REQUEST_KINDS = new Set(["inquiry", "reservation_request", "alteration_request"]);

/**
 * A live feed event as a booking request, or null for the other kinds. Inquiries carry
 * `booking_details`; reservation and alteration requests carry the stay as `bms`, a booking
 * revision (docs: Airbnb API › Event payload).
 */
function parseLiveFeedEvent(e: unknown): LiveFeedEvent | null {
  const o = obj(e);
  const a = obj(o.attributes);
  const kind = String(a.event ?? "");
  if (!REQUEST_KINDS.has(kind)) return null;
  const p = obj(a.payload);
  const bd = obj(p.booking_details);
  const bms = obj(obj(p.bms).attributes ?? p.bms);
  const occupancy = obj(bms.occupancy);
  const customer = obj(bms.customer);
  const num = (v: unknown): number | undefined =>
    v === undefined || v === null || v === "" || Number.isNaN(Number(v)) ? undefined : Number(v);
  const str = (v: unknown): string | undefined =>
    v === undefined || v === null || v === "" ? undefined : String(v);
  const details: LiveFeedEvent["details"] = {};
  const checkIn = str(bd.checkin_date ?? bms.arrival_date);
  if (checkIn !== undefined) details.checkIn = checkIn;
  const checkOut = str(bd.checkout_date ?? bms.departure_date);
  if (checkOut !== undefined) details.checkOut = checkOut;
  const nights = num(bd.nights);
  if (nights !== undefined) details.nights = nights;
  const adults = num(bd.number_of_adults ?? occupancy.adults);
  if (adults !== undefined) details.adults = adults;
  const children = num(bd.number_of_children ?? occupancy.children);
  if (children !== undefined) details.children = children;
  const infants = num(bd.number_of_infants ?? occupancy.infants);
  if (infants !== undefined) details.infants = infants;
  const pets = num(bd.number_of_pets);
  if (pets !== undefined) details.pets = pets;
  const guests =
    num(bd.number_of_guests) ?? (adults === undefined ? undefined : adults + (children ?? 0));
  if (guests !== undefined) details.guests = guests;
  const currency = str(bd.currency ?? bms.currency);
  if (currency !== undefined) details.currency = currency;
  const payout = str(bd.payout_amount ?? bd.expected_payout_amount_accurate ?? bms.amount);
  if (payout !== undefined) details.payoutText = payout;
  const guestName =
    str(bd.guest_name) ?? str([customer.name, customer.surname].filter(Boolean).join(" "));
  if (guestName !== undefined) details.guestName = guestName;
  const listingId = str(bd.listing_id);
  if (listingId !== undefined) details.listingId = listingId;
  const listingName = str(bd.listing_name);
  if (listingName !== undefined) details.listingName = listingName;
  const roomTypeId = str(bd.room_type_id);
  if (roomTypeId !== undefined) details.roomTypeId = roomTypeId;
  const respondBy = str(bd.non_response_at);
  if (respondBy !== undefined) details.respondBy = respondBy;
  const event: LiveFeedEvent = {
    id: String(o.id),
    kind: kind as LiveFeedEvent["kind"],
    insertedAt: String(a.inserted_at ?? ""),
    resolved: p.resolved === true,
    details,
  };
  const threadId = str(p.message_thread_id);
  if (threadId !== undefined) event.threadId = threadId;
  const bookingId = str(bms.booking_id) ?? str(p.booking_id) ?? relationshipId(e, "booking");
  if (bookingId !== undefined) event.bookingId = bookingId;
  const status = str(p.status);
  if (status !== undefined) event.status = status;
  if (p.resolution !== undefined && p.resolution !== null)
    event.resolution =
      typeof p.resolution === "string" ? p.resolution : JSON.stringify(p.resolution);
  return event;
}

/**
 * How late and how far ahead a listing can be booked, and the days it keeps free between two stays
 * (docs: airbnb-api, Availability Settings). The notice is in hours before the day of arrival is
 * over: 6 is until 18:00 on that day, 24 is the day before, 48 two days before.
 */
function listingLimits(r: Record<string, unknown>): RemoteListingDetails["limits"] {
  const count = (v: unknown) => (typeof v === "number" && v > 0 ? Math.trunc(v) : 0);
  const hours = count(r.booking_lead_time);
  return {
    // -1 is no limit; with 0 every day is closed, which is what the calendar says as well
    aheadDays: count(r.max_days_notice) || null,
    noticeDays: Math.floor(hours / 24),
    noticeUntil: hours % 24 === 0 ? null : 24 - (hours % 24),
    gapNights: count(r.turnover_days),
  };
}

/**
 * What a listing charges, from its details as Airbnb reports them (`listing_currency`) or from
 * the settings of its mapping (`currency`): docs: airbnb-api (Pricing Settings). A listing that
 * reports no currency or no nightly price cannot be changed, so it is left out.
 */
function pricingOf(raw: unknown): { pricing?: ListingPricing } {
  const o = obj(raw);
  const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const currency = o.currency ?? o.listing_currency;
  const nightly = n(o.default_daily_price);
  if (typeof currency !== "string" || nightly === null) return {};
  return {
    pricing: {
      currency,
      defaultDailyPrice: nightly,
      weekendPrice: n(o.weekend_price),
      guestsIncluded: n(o.guests_included) ?? 1,
      pricePerExtraPerson: n(o.price_per_extra_person) ?? 0,
      fees: arr(o.standard_fees).map((raw) => {
        const f = obj(raw);
        return {
          type: String(f.fee_type),
          amountType: f.amount_type === "percent" ? ("percent" as const) : ("flat" as const),
          amount: n(f.amount) ?? 0,
          charge:
            f.charge_type === "PER_PERSON" || f.charge_type === "PER_PET"
              ? f.charge_type
              : ("PER_GROUP" as const),
          period:
            f.charge_period === "PER_NIGHT" ? ("PER_NIGHT" as const) : ("PER_BOOKING" as const),
          ...(typeof f.offline === "boolean" ? { offline: f.offline } : {}),
          ...(typeof f.fee_unit_type === "string" ? { unit: f.fee_unit_type } : {}),
        };
      }),
      rules: arr(o.default_pricing_rules).map((raw) => {
        const r = obj(raw);
        return {
          type: String(r.rule_type) as ListingRule["type"],
          percent: n(r.price_change) ?? 0,
          days: n(r.threshold_one) ?? 0,
        };
      }),
      taxes: arr(o.pass_through_taxes).map(obj),
    },
  };
}

/** The id under `relationships.<name>.data`, where Channex links a resource to another. */
function relationshipId(resource: unknown, name: string): string | undefined {
  const data = obj(obj(obj(obj(resource).relationships)[name]).data);
  return data.id !== undefined && data.id !== null ? String(data.id) : undefined;
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}
