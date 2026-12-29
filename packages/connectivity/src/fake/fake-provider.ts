import {
  Id,
  LocalDate,
  Money,
  NO_RESTRICTION,
  ThrottleError,
  TransientError,
  ValidationError,
  ContractError,
  type AdapterDescriptor,
  type AriQuery,
  type AriSnapshot,
  type AttachmentUpload,
  type AvailabilityBatch,
  type BookingRevisionPage,
  type BookingRevisionPayload,
  type CallMeta,
  type ChannelSpec,
  type ChannelUpdate,
  type MarkupChange,
  type RemoteChannel,
  type RemoteMapping,
  type AirbnbConnectionLinkSpec,
  type RemoteListing,
  type RemoteListingCalendar,
  type RemoteListingDetails,
  type ListingPricing,
  type CloseReason,
  type ConnectionSettings,
  type ConnectivityProvider,
  type DerivedOption,
  type GroupSpec,
  type MappingOptions,
  type OutboundMessage,
  type PropertySpec,
  type ProviderRef,
  type PushResult,
  type RatePlanSpec,
  type Readiness,
  type RestrictionBatch,
  type ReviewPage,
  type ReviewQuery,
  type RoomTypeSpec,
  type TestResult,
  type ThreadPage,
  type ThreadQuery,
  type BookingReport,
  type GuestReview,
  type LiveFeedEvent,
  type LiveFeedPage,
  type LiveFeedQuery,
  type LiveFeedResolution,
  type RestrictionEntry,
  type RestrictionValues,
  type AvailabilityEntry,
  type WebhookSpec,
  type ImportedProperty,
  type RemoteBookingPage,
  type RemoteFile,
  type GuestTold,
  type UnreadableRevision,
} from "@pms/core";
import {
  applyAvailabilityEntries,
  applyRestrictionEntries,
  availKey,
  emptyState,
  expandDates,
  rateKey,
  type AriState,
} from "@pms/sync";
import { limitsOf } from "../channex/provider.js";
import { mulberry32 } from "./rng.js";

export type FaultKind =
  | "429"
  | "5xx"
  | "timeout"
  | "partial_422"
  | "outage"
  | "duplicate_webhook"
  | "reorder_webhooks"
  | "drop_webhook"
  | "unmapped_booking"
  /** It was done, and we never heard so. */
  | "lost_answer";

export interface FaultRule {
  /** Operation name prefix, e.g. "push", "ack", "feed", "webhook". Omit for all. */
  op?: string;
  probability?: number;
  /** Fire at most this many times. */
  times?: number;
  fault: FaultKind;
}

export interface FaultPlan {
  seed: number;
  rules: FaultRule[];
}

/** Everything the fake has seen and done: the oracle for the chaos runner. */
export interface Ledger {
  emitted: BookingRevisionPayload[];
  acks: Array<{ revisionId: string; at: number }>;
  ari: AriState;
  webhooksDelivered: WebhookPayload[];
  webhooksDropped: number;
  /** Every guest-facing message the fake accepted (MSG-6 oracle: notes never appear here). */
  messagesSent: Array<{ threadId: string; id: string; body: string; dedupeKey: string }>;
  reviewResponses: Array<{ reviewId: string; body: string }>;
  bookingReports: Array<{ bookingId: string } & BookingReport>;
  guestReviews: Array<{ reviewId: string; review: GuestReview }>;
  /** Every booking-request decision that reached the OTA. */
  requestResolutions: Array<{ eventId: string; resolution: LiveFeedResolution }>;
  propertySettings: Array<{ propertyId: string; settings: Record<string, unknown> }>;
  /** Rate plans that no longer follow their parent over there. */
  detachedPlans: string[];
  /** PUT /channels/{id} calls: the mapping or settings sets we replaced on the provider. */
  channelUpdates: Array<{ channelId: string; changes: ChannelUpdate }>;
  /** DELETE /channels/{id} calls. */
  channelDeletes: string[];
  /** DELETE /properties/{id} calls. */
  propertyDeletes: string[];
  /** Channels asked for the reservations they already had; `listingId` null when for all of them. */
  reservationLoads: Array<{ channelId: string; listingId: string | null }>;
  calls: Array<{ op: string; dedupeKey: string; outcome: "ok" | FaultKind }>;
}

export interface WebhookPayload {
  event: string;
  property_id: string;
  timestamp: string;
  user_id: null;
  /** One thing that happened, or for `ari` a list with every night that changed. */
  payload: Record<string, unknown> | Array<Record<string, unknown>>;
}

export interface FakeMessage {
  id: string;
  direction: "inbound" | "outbound";
  authorType: "guest" | "staff" | "system";
  body: string;
  sentAt: string;
  attachments: Array<{ id: string; filename: string; contentType: string }>;
}
export interface FakeThread {
  id: string;
  propertyId: string;
  bookingId: string | undefined;
  provider: string;
  guestName: string;
  guestLanguage: string;
  kind: "booking" | "inquiry";
  state: "open" | "closed";
  updatedAt: string;
  messages: FakeMessage[];
}
export interface FakeReview {
  id: string;
  propertyId: string;
  bookingId: string | undefined;
  rating: number;
  text: string;
  ota: string;
  guestName: string;
  insertedAt: string;
  response: string | undefined;
  /** Airbnb: hidden until the host reviews the guest. */
  hidden: boolean;
  /** The OTA refused the reply after we sent it (docs: reply_error). */
  replyError?: string;
}

export interface BookingSpec {
  propertyId: string;
  roomTypeId: string | null;
  ratePlanId: string | null;
  arrivalDate: string;
  departureDate: string;
  /** date → minor units */
  days: Record<string, number>;
  currency?: string;
  adults?: number;
  otaName?: string;
  paymentCollect?: "property" | "ota";
  paymentType?: "credit_card" | "bank_transfer";
  children?: number;
  /** The guest, with the address and the company they gave; without one it is "Guest <suffix>". */
  customer?: BookingRevisionPayload["customer"];
  otaReservationCode?: string;
  /** What the channel says it keeps, minor units. */
  otaCommission?: number;
  /** Fees and taxes the channel reports beside the nights. */
  services?: BookingRevisionPayload["services"];
  taxes?: BookingRevisionPayload["taxes"];
  /** The card the channel passes on for the property to charge. */
  guarantee?: BookingRevisionPayload["guarantee"];
  /** What the guest wrote when booking: when they come and what they ask for. */
  told?: GuestTold;
  /** On which terms the channel sold the room: meals, promotions, what cancelling costs. */
  terms?: BookingRevisionPayload["rooms"][number]["meta"];
}

/** The message a revision comes in, guest and card and all (docs: bookings-collection). */
function asChannexWrites(rev: BookingRevisionPayload) {
  const { customer, rooms, guarantee, currency } = rev;
  const { email, address, company, ...who } = customer;
  return {
    ...{ type: "booking_revision", id: rev.revisionId },
    attributes: {
      ...{ booking_id: rev.bookingId, status: rev.status, ota_name: rev.otaName },
      ...{ arrival_date: rev.arrivalDate, departure_date: rev.departureDate, currency },
      ...{ arrival_hour: rev.arrivalHour ?? null, notes: rev.wishes?.join("\n") ?? null },
      customer: {
        ...{ ...who, mail: email },
        ...{ address: address?.line, zip: address?.postcode, city: address?.city },
        company: company && {
          ...{ title: company.name, number: company.number, number_type: company.numberKind },
        },
      },
      rooms: rooms.map(({ guests, occupancy, meta }) => ({
        ...{ guests, occupancy },
        meta: {
          ...{ room_type_code: meta?.roomTypeCode, rate_plan_code: meta?.ratePlanCode },
          ...{ meal_plan: meta?.mealPlan, payment_instruction: meta?.paymentInstruction },
          promotion: meta?.promotions?.map((from_name) => ({ from_name })),
          cancel_penalties: meta?.cancelling?.map(({ from, amountMinor }) => ({
            ...{ from: `${from}T00:00:00`, currency },
            amount: Money.of(amountMinor, currency).toDecimalString(),
          })),
        },
      })),
      ...(guarantee ? { guarantee: { card_number: guarantee.maskedNumber } } : {}),
    },
  };
}

/** Lists come ten at a time here, so whoever forgets to turn the page finds out. */
function pageOf<T>(all: readonly T[], cursor: string | undefined) {
  const page = cursor ? Number(cursor) : 1;
  const size = 10;
  return {
    slice: all.slice((page - 1) * size, page * size),
    ...(page * size < all.length ? { nextCursor: String(page + 1) } : {}),
  };
}

/**
 * What Channex answers about a night it was sent: every field, the minimum stay as two, and never
 * the prices per number of guests (docs: ari; `fixtures/recorded/get_restrictions_200.json`).
 */
function answered({ rates: _perGuest, minStay, ...v }: RestrictionValues): RestrictionValues {
  const arrival = v.minStayArrival ?? minStay ?? NO_RESTRICTION.minStayArrival;
  const through = v.minStayThrough ?? minStay ?? NO_RESTRICTION.minStayThrough;
  return {
    maxStay: NO_RESTRICTION.maxStay,
    closedToArrival: NO_RESTRICTION.closedToArrival,
    closedToDeparture: NO_RESTRICTION.closedToDeparture,
    stopSell: NO_RESTRICTION.stopSell,
    ...v,
    ...(arrival === through ? { minStay: arrival } : {}),
    minStayArrival: arrival,
    minStayThrough: through,
  };
}

/**
 * In-memory ConnectivityProvider that behaves like Channex, including the
 * failures that matter (spec 04 §4.3, spec 15 M1): 429 storms, 5xx, timeouts,
 * partially valid batches, outages, duplicate/reordered/dropped webhooks and
 * unmapped bookings. The whole test suite and demo seed run against it.
 */
export class FakeProvider implements ConnectivityProvider {
  readonly ledger: Ledger = {
    emitted: [],
    acks: [],
    ari: emptyState(),
    webhooksDelivered: [],
    webhooksDropped: 0,
    messagesSent: [],
    reviewResponses: [],
    bookingReports: [],
    guestReviews: [],
    requestResolutions: [],
    propertySettings: [],
    detachedPlans: [],
    channelUpdates: [],
    channelDeletes: [],
    propertyDeletes: [],
    reservationLoads: [],
    calls: [],
  };
  /** Set by the harness: where webhooks go. */
  webhookSink: ((payload: WebhookPayload) => Promise<void>) | null = null;

  private readonly rand: () => number;
  private readonly fired = new Map<FaultRule, number>();
  private readonly unacked = new Map<string, BookingRevisionPayload>();
  private readonly acked = new Set<string>();
  private readonly unreadable = new Map<string, UnreadableRevision & { propertyId: string }>();
  private readonly bookings = new Map<string, BookingRevisionPayload>();
  private readonly created = new Map<string, unknown>();
  private readonly removalDates = new Map<string, string>();
  private readonly deletedChannels = new Set<string>();
  private readonly liveFeed = new Map<string, LiveFeedEvent & { propertyId: string }>();
  private readonly listingMappings = new Map<
    string,
    Array<{ id: string; ratePlanId: string; listingId: string; markupBps: number }>
  >();
  /** What each listing charges on Airbnb: read and written by tests as the host would in the app. */
  readonly listingPricing = new Map<string, ListingPricing>();
  private readonly pendingWebhooks: WebhookPayload[] = [];
  private readonly threads = new Map<string, FakeThread>();
  private readonly reviews = new Map<string, FakeReview>();
  private readonly attachments = new Map<string, AttachmentUpload>();
  /** What guests sent, under the link their message carries. */
  private readonly files = new Map<string, RemoteFile>();
  /** Harness hook: message and review timestamps come from here (defaults to the synthetic clock). */
  nowSource: (() => string) | null = null;
  /** Channex reports our own pushes back to us as well (docs: webhook-collection, ARI); off unless asked. */
  reportsPushes = false;
  private clock = 0;
  /** Revision numbers are unique in the database, so another seed counts in another million. */
  private systemSeq: number;

  constructor(readonly plan: FaultPlan = { seed: 1, rules: [] }) {
    this.rand = mulberry32(plan.seed);
    this.systemSeq = 1000 + (plan.seed - 1) * 1_000_000;
  }

  // ---- fault machinery --------------------------------------------------------------

  private pick(op: string): FaultKind | null {
    for (const rule of this.plan.rules) {
      if (rule.op && !op.startsWith(rule.op)) continue;
      const n = this.fired.get(rule) ?? 0;
      if (rule.times !== undefined && n >= rule.times) continue;
      if (rule.probability !== undefined && this.rand() > rule.probability) continue;
      this.fired.set(rule, n + 1);
      return rule.fault;
    }
    return null;
  }

  private guard(op: string, meta: CallMeta): FaultKind | null {
    this.clock += 1;
    const fault = this.pick(op);
    this.ledger.calls.push({ op, dedupeKey: meta.dedupeKey, outcome: fault ?? "ok" });
    switch (fault) {
      case "429":
        throw new ThrottleError(250);
      case "5xx":
      case "outage":
        throw new TransientError(`${op}: simulated ${fault}`);
      case "timeout":
        throw new TransientError(`${op}: simulated timeout`);
      default:
        return fault;
    }
  }

  // ---- provisioning ------------------------------------------------------------------

  async ensureGroup(g: GroupSpec, meta: CallMeta): Promise<ProviderRef> {
    this.guard("ensureGroup", meta);
    return this.remember("group", g);
  }
  async ensureProperty({ isFree, ...p }: PropertySpec, meta: CallMeta): Promise<ProviderRef> {
    const fault = this.guard("ensureProperty", meta);
    if (isFree)
      for (const { id, spec } of this.made("property")) {
        const mine = spec.title === p.title && spec.currency === p.currency;
        const empty = !this.made("room_type").some((rt) => rt.spec.propertyId === id);
        if (mine && empty && (await isFree(id))) return { id };
      }
    // two of the same name are two properties, as on Channex
    const id = Id.next();
    this.created.set(`property:${JSON.stringify({ ...p, id })}`, id);
    if (fault === "lost_answer") throw new TransientError("ensureProperty: the answer got lost");
    return { id };
  }
  /** What exists at the provider of one kind, as it was made. */
  private made(kind: string): Array<{ id: string; spec: Record<string, unknown> }> {
    return [...this.created.entries()].flatMap(([k, id]) =>
      k.startsWith(`${kind}:`)
        ? [
            {
              id: String(id),
              spec: JSON.parse(k.slice(kind.length + 1)) as Record<string, unknown>,
            },
          ]
        : [],
    );
  }
  async ensureRoomType(rt: RoomTypeSpec, meta: CallMeta): Promise<ProviderRef> {
    this.guard("ensureRoomType", meta);
    return this.remember("room_type", rt);
  }
  async ensureRatePlan(rp: RatePlanSpec, meta: CallMeta): Promise<ProviderRef> {
    this.guard("ensureRatePlan", meta);
    return this.remember("rate_plan", rp);
  }

  async detachRatePlan(ref: ProviderRef, meta: CallMeta): Promise<void> {
    this.guard("detachRatePlan", meta);
    this.ledger.detachedPlans.push(ref.id);
  }

  async ensureWebhook(w: WebhookSpec, meta: CallMeta): Promise<ProviderRef> {
    this.guard("ensureWebhook", meta);
    return this.remember("webhook", { propertyId: w.propertyId, callbackUrl: w.callbackUrl });
  }

  /** Q7: read back what was provisioned (or seeded via `seedRemoteProperty`) so a PMS can adopt it. */
  async importProperty(ref: ProviderRef, meta: CallMeta): Promise<ImportedProperty> {
    this.guard("importProperty", meta);
    const prop = this.made("property").find((s) => s.id === ref.id);
    if (!prop) throw new ValidationError(`property ${ref.id} not found`);
    const roomTypes = this.made("room_type")
      .filter((s) => s.spec.propertyId === ref.id)
      .map((s) => ({
        id: s.id,
        title: String(s.spec.title),
        countOfRooms: Number(s.spec.countOfRooms),
        occAdults: Number(s.spec.occAdults),
        occChildren: Number(s.spec.occChildren),
        occInfants: Number(s.spec.occInfants ?? 0),
      }));
    const ratePlans = this.made("rate_plan")
      .filter((s) => s.spec.propertyId === ref.id)
      .map((s) => ({
        id: s.id,
        roomTypeId: String(s.spec.roomTypeId),
        title: String(s.spec.title),
        currency: String(s.spec.currency),
        parentRatePlanId:
          typeof s.spec.parentRatePlanId === "string" ? s.spec.parentRatePlanId : null,
        ...(s.spec.follows ? { follows: s.spec.follows as DerivedOption } : {}),
      }));
    const settings = this.ledger.propertySettings.filter((s) => s.propertyId === ref.id);
    return {
      property: {
        id: ref.id,
        title: String(prop.spec.title),
        currency: String(prop.spec.currency),
        timezone: typeof prop.spec.timezone === "string" ? prop.spec.timezone : null,
        ...(typeof prop.spec.groupId === "string" ? { groupId: prop.spec.groupId } : {}),
        ...(prop.spec.address ? { address: prop.spec.address as Record<string, string> } : {}),
        limits: limitsOf(
          Object.assign({}, prop.spec.settings, ...settings.map((s) => s.settings)) as Record<
            string,
            unknown
          >,
        ),
      },
      roomTypes,
      ratePlans,
    };
  }

  /** Test helper: a property that exists on the provider side before we know about it. */
  async seedRemoteProperty(input: {
    title: string;
    currency: string;
    timezone: string;
    address?: Record<string, string>;
    /** As the provider calls them: `state_length`, `cut_off_time`, `max_day_advance`… */
    settings?: Record<string, unknown>;
    roomTypes: Array<{
      title: string;
      countOfRooms: number;
      occAdults?: number;
      occChildren?: number;
      /** By title, or with what is special about them; a plan stands after the one it follows. */
      ratePlans: Array<
        string | { title: string; currency?: string; parent?: string; follows?: DerivedOption }
      >;
    }>;
  }): Promise<string> {
    const meta = { dedupeKey: `seed:${input.title}`, requestId: "seed" };
    const { roomTypes: _, ...property } = input;
    const p = await this.ensureProperty(property, meta);
    for (const rt of input.roomTypes) {
      const r = await this.ensureRoomType(
        {
          propertyId: p.id,
          title: rt.title,
          countOfRooms: rt.countOfRooms,
          occAdults: rt.occAdults ?? 2,
          occChildren: rt.occChildren ?? 0,
          occInfants: 0,
          defaultOccupancy: rt.occAdults ?? 2,
        },
        meta,
      );
      const plans = new Map<string, string>();
      for (const plan of rt.ratePlans) {
        const { title, currency, parent, follows } =
          typeof plan === "string" ? { title: plan } : plan;
        const { id } = this.remember("rate_plan", {
          propertyId: p.id,
          roomTypeId: r.id,
          title,
          currency: currency ?? input.currency,
          sellMode: "per_room",
          options: [{ occupancy: rt.occAdults ?? 2, isPrimary: true, rate: 10000 }],
          ...(parent ? { parentRatePlanId: plans.get(parent) } : {}),
          ...(follows ? { follows } : {}),
        });
        plans.set(title, id);
      }
    }
    return p.id;
  }

  private remember(kind: string, spec: unknown): ProviderRef {
    // idempotent by natural key (PROV-3): same title in the same parent returns the same id
    const key = `${kind}:${JSON.stringify(spec)}`;
    const existing = this.created.get(key);
    if (typeof existing === "string") return { id: existing };
    const id = Id.next();
    this.created.set(key, id);
    return { id };
  }

  // ---- ARI ---------------------------------------------------------------------------

  async pushAvailability(batch: AvailabilityBatch, meta: CallMeta): Promise<PushResult> {
    const fault = this.guard("push.availability", meta);
    const { accepted, rejected } = this.partial(batch.entries, fault);
    applyAvailabilityEntries(this.ledger.ari, accepted);
    if (this.reportsPushes)
      this.reportAri(
        accepted.flatMap((e) =>
          expandDates(e.dateFrom, e.dateTo, e.days).map((date) => ({
            room_type_id: e.roomTypeId,
            date,
            availability: e.availability,
          })),
        ),
      );
    return { accepted: accepted.length, rejected, warnings: [], taskIds: [Id.next()] };
  }

  async pushRatesAndRestrictions(batch: RestrictionBatch, meta: CallMeta): Promise<PushResult> {
    const fault = this.guard("push.restrictions", meta);
    const invalid = batch.entries
      .map((e, i) => ({ e, i }))
      .filter(
        ({ e }) =>
          (e.rate !== undefined && e.rate < 0) ||
          (e.minStay !== undefined && e.minStay < 1) ||
          // "Should be a non null value or not existed field" (docs: ari)
          Object.values(e).includes(null),
      );
    if (invalid.length === batch.entries.length && batch.entries.length > 0)
      throw new ValidationError("restrictions.push: every entry invalid", {
        count: invalid.length,
      });
    const { accepted, rejected } = this.partial(
      batch.entries,
      fault,
      new Set(invalid.map((x) => x.i)),
    );
    applyRestrictionEntries(this.ledger.ari, accepted);
    if (this.reportsPushes)
      this.reportAri(
        accepted.flatMap(({ ratePlanId, dateFrom, dateTo, days, ...values }) =>
          expandDates(dateFrom, dateTo, days).map((date) =>
            this.nightOnTheWire(ratePlanId, date, values),
          ),
        ),
      );
    return { accepted: accepted.length, rejected, warnings: [], taskIds: [Id.next()] };
  }

  /** A `partial_422` fault rejects every other entry, as Channex does when a batch mixes valid and invalid values. */
  private partial<T extends RestrictionEntry | AvailabilityEntry>(
    entries: T[],
    fault: FaultKind | null,
    alwaysInvalid = new Set<number>(),
  ): { accepted: T[]; rejected: PushResult["rejected"] } {
    const accepted: T[] = [];
    const rejected: PushResult["rejected"] = [];
    entries.forEach((e, i) => {
      if (alwaysInvalid.has(i))
        rejected.push({ index: i, reason: "rate: must be non-negative", field: "rate" });
      else if (fault === "partial_422" && i % 2 === 1)
        rejected.push({ index: i, reason: "date: simulated validation error", field: "date" });
      else accepted.push(e);
    });
    return { accepted, rejected };
  }

  async readAri(q: AriQuery, meta: CallMeta): Promise<AriSnapshot> {
    this.guard("readAri", meta);
    const inRange = (date: string) => date >= q.dateFrom && date <= q.dateTo;
    const availability: AriSnapshot["availability"] = [];
    for (const [k, v] of this.ledger.ari.availability) {
      const [roomTypeId, date] = k.split("|") as [string, string];
      if (inRange(date)) availability.push({ roomTypeId, date, availability: v });
    }
    const restrictions: AriSnapshot["restrictions"] = [];
    for (const [k, v] of this.ledger.ari.restrictions) {
      const [ratePlanId, date] = k.split("|") as [string, string];
      if (inRange(date)) restrictions.push({ ratePlanId, date, ...answered(v) });
    }
    return { availability, restrictions };
  }

  /** The `ari` webhook: one entry per night with what changed (docs: webhook-collection, ARI). */
  private reportAri(nights: Array<Record<string, unknown>>): void {
    const [first] = nights;
    if (!first) return;
    const of = this.made(first.rate_plan_id ? "rate_plan" : "room_type").find(
      ({ id }) => id === (first.rate_plan_id ?? first.room_type_id),
    );
    this.queueWebhook({
      event: "ari",
      property_id: of ? (of.spec as { propertyId: string }).propertyId : "",
      timestamp: this.now(),
      user_id: null,
      payload: nights,
    });
  }
  private nightOnTheWire(
    ratePlanId: string,
    date: string,
    v: RestrictionValues,
  ): Record<string, unknown> {
    const plan = this.made("rate_plan").find((p) => p.id === ratePlanId);
    const currency = typeof plan?.spec.currency === "string" ? plan.spec.currency : "EUR";
    const said = {
      rate: v.rate === undefined ? undefined : Money.of(v.rate, currency).toDecimalString(),
      min_stay_arrival: v.minStayArrival ?? v.minStay,
      min_stay_through: v.minStayThrough ?? v.minStay,
      max_stay: v.maxStay,
      closed_to_arrival: v.closedToArrival,
      closed_to_departure: v.closedToDeparture,
      stop_sell: v.stopSell,
    };
    return {
      rate_plan_id: ratePlanId,
      date,
      ...Object.fromEntries(Object.entries(said).filter(([, x]) => x !== undefined)),
    };
  }

  /** Test hook: an edit made in the Channex dashboard or by an OTA (drift, spec 05 §5.4.6). */
  driftRestriction(ratePlanId: string, date: string, values: RestrictionValues): void {
    const k = rateKey(ratePlanId, date);
    this.ledger.ari.restrictions.set(k, {
      ...(this.ledger.ari.restrictions.get(k) ?? {}),
      ...values,
    });
    this.reportAri([this.nightOnTheWire(ratePlanId, date, values)]);
  }
  driftAvailability(roomTypeId: string, date: string, availability: number): void {
    this.ledger.ari.availability.set(availKey(roomTypeId, date), availability);
    this.reportAri([{ room_type_id: roomTypeId, date, availability }]);
  }

  // ---- channels ----------------------------------------------------------------------

  async getAdapterDescriptor(code: string, meta: CallMeta): Promise<AdapterDescriptor> {
    this.guard("channels.adapter", meta);
    return {
      code,
      title: code === "BookingCom" ? "Booking.com" : code,
      capabilities: ["rates", "availability", "restrictions", "messaging"],
      fields: [
        { name: "hotel_id", type: "string", label: "Hotel ID", required: true },
        { name: "currency", type: "string", label: "Currency", required: false },
      ],
    };
  }
  async testConnection(s: ConnectionSettings, meta: CallMeta): Promise<TestResult> {
    this.guard("channels.test", meta);
    return s.settings.hotel_id ? { ok: true } : { ok: false, message: "hotel_id is required" };
  }
  async readChannelMappingOptions(_s: ConnectionSettings, meta: CallMeta): Promise<MappingOptions> {
    this.guard("channels.mapping", meta);
    return {
      rooms: [
        {
          code: "R1",
          title: "Double Room",
          rates: [{ code: "RP1", title: "Standard", occupancy: 2 }],
        },
      ],
    };
  }
  async createChannel(c: ChannelSpec, meta: CallMeta): Promise<ProviderRef> {
    this.guard("channels.create", meta);
    return this.remember("channel", c);
  }
  async updateChannel(ref: ProviderRef, changes: ChannelUpdate, meta: CallMeta): Promise<void> {
    this.guard("channels.update", meta);
    if (this.deletedChannels.has(ref.id))
      throw new ValidationError("channels.update: Resource Not Found", {
        op: "channels.update",
        status: 404,
      });
    this.ledger.channelUpdates.push({ channelId: ref.id, changes });
    // the stored channel spec carries the mapping set the provider now holds
    for (const [key, id] of this.created.entries()) {
      if (id !== ref.id || !key.startsWith("channel:")) continue;
      const spec = JSON.parse(key.slice("channel:".length)) as ChannelSpec;
      const next: ChannelSpec = {
        ...spec,
        ...(changes.settings ? { settings: changes.settings } : {}),
        ...(changes.mappings ? { mappings: changes.mappings } : {}),
      };
      this.created.delete(key);
      this.created.set(`channel:${JSON.stringify(next)}`, id);
      break;
    }
  }
  async checkReadiness(ref: ProviderRef, meta: CallMeta): Promise<Readiness> {
    this.guard("channels.readiness", meta);
    if (this.deletedChannels.has(ref.id))
      throw new ValidationError("channels.get: Resource Not Found", {
        op: "channels.get",
        status: 404,
      });
    const removal = this.removalDates.get(ref.id);
    return {
      ready: true,
      issues: [],
      ...(removal ? { inactive: true, expectedRemovalDate: removal } : {}),
      // docs: channel-api-examples/booking.com, channel-api-examples/expedia; the others list none
      ...(/^(BookingCom|Expedia)$/.test(this.adapterOf(ref.id) ?? "")
        ? { handsOverReservations: true }
        : {}),
    };
  }
  private adapterOf(channelId: string): string | null {
    for (const [key, id] of this.created)
      if (id === channelId && key.startsWith("channel:"))
        return (JSON.parse(key.slice("channel:".length)) as ChannelSpec).adapterCode;
    return null;
  }
  /** Test knob: the provider deleted this channel outright (a shared test hotel reclaimed, a removal in Channex). */
  providerDeletedChannel(channelId: string): void {
    this.deletedChannels.add(channelId);
  }
  /** DELETE /channels/{id}: gone for good, the hotel code free again; a second delete is a 404 like Channex's. */
  async deleteChannel(ref: ProviderRef, meta: CallMeta): Promise<void> {
    this.guard("channels.delete", meta);
    if (this.deletedChannels.has(ref.id))
      throw new ValidationError("channels.delete: Resource Not Found", {
        op: "channels.delete",
        status: 404,
      });
    this.deletedChannels.add(ref.id);
    this.ledger.channelDeletes.push(ref.id);
  }
  /** DELETE /properties/{id}?force=true: gone with everything on it; a second delete is a 404. */
  async deleteProperty(ref: ProviderRef, meta: CallMeta): Promise<void> {
    this.guard("properties.delete", meta);
    if (this.ledger.propertyDeletes.includes(ref.id))
      throw new ValidationError("properties.delete: Resource Not Found", {
        op: "properties.delete",
        status: 404,
      });
    this.ledger.propertyDeletes.push(ref.id);
  }
  /** Test knob: the provider has deactivated this channel and will delete it on `date` (docs: Channel API). */
  scheduleRemoval(channelId: string, date: string | null): void {
    if (date) this.removalDates.set(channelId, date);
    else this.removalDates.delete(channelId);
  }
  async updatePropertySettings(
    ref: ProviderRef,
    settings: Record<string, unknown>,
    meta: CallMeta,
  ): Promise<void> {
    this.guard("properties.update", meta);
    this.ledger.propertySettings.push({ propertyId: ref.id, settings });
  }
  async setChannelActive(ref: ProviderRef, _active: boolean, meta: CallMeta): Promise<void> {
    this.guard("channels.activate", meta);
    if (this.deletedChannels.has(ref.id))
      throw new ValidationError("channels.deactivate: Resource Not Found", {
        op: "channels.deactivate",
        status: 404,
      });
  }
  async createChannelSession(propertyId: string, meta: CallMeta): Promise<{ token: string }> {
    this.guard("channels.session", meta);
    return { token: `fake-session-${propertyId.slice(0, 8)}` };
  }
  /** The channels created through `createChannel` for the property, as the provider's UI would list them. */
  async listChannels(propertyId: string, meta: CallMeta): Promise<RemoteChannel[]> {
    this.guard("channels.list", meta);
    const out: RemoteChannel[] = [];
    for (const [key, id] of this.created.entries()) {
      if (!key.startsWith("channel:") || typeof id !== "string") continue;
      const spec = JSON.parse(key.slice("channel:".length)) as ChannelSpec;
      const props = Array.isArray(spec.settings.properties)
        ? (spec.settings.properties as string[])
        : [spec.propertyId];
      if (!props.includes(propertyId)) continue;
      out.push({
        id,
        adapterCode: spec.adapterCode,
        title: spec.adapterCode,
        isActive: true,
        mappings: [
          ...spec.mappings.map((m) => ({
            ratePlanId: m.ratePlanId,
            roomCode: m.roomCode,
            rateCode: m.rateCode,
            ...(m.occupancy !== undefined ? { occupancy: m.occupancy } : {}),
            markupBps: m.markupBps ?? 0,
          })),
          ...(this.listingMappings.get(id) ?? []).map((m) => ({
            id: m.id,
            ratePlanId: m.ratePlanId,
            roomCode: m.listingId,
            rateCode: m.listingId,
            listingId: m.listingId,
            markupBps: m.markupBps ?? 0,
          })),
        ],
      });
    }
    return out;
  }
  /**
   * Consent is immediate: the link is the caller's own callback with a freshly remembered channel, or
   * with the one that is authorised once more.
   */
  async createAirbnbConnectionLink(
    spec: AirbnbConnectionLinkSpec,
    meta: CallMeta,
  ): Promise<{ url: string }> {
    this.guard("airbnb.connection_link", meta);
    const channelId =
      spec.channelId ??
      this.remember("channel", {
        adapterCode: "AirBNB",
        propertyId: spec.propertyIds[0] ?? "",
        settings: { properties: spec.propertyIds },
        mappings: [],
      }).id;
    const u = new URL(spec.redirectUri);
    u.searchParams.set("success", "true");
    u.searchParams.set("channel_id", channelId);
    u.searchParams.set("token", spec.token);
    return { url: u.toString() };
  }
  async listChannelListings(_ref: ProviderRef, meta: CallMeta): Promise<RemoteListing[]> {
    this.guard("airbnb.listings", meta);
    return [
      {
        id: "10000001",
        title: "Fake Loft by the River",
        type: "Entire home/apt",
        city: "Porto",
        countryCode: "PT",
        occupancies: [1, 2, 3, 4],
      },
      {
        id: "10000002",
        title: "Fake Garden Studio",
        type: "Entire home/apt",
        city: "Porto",
        countryCode: "PT",
        occupancies: [1, 2],
      },
    ];
  }
  async getChannelListingDetails(
    _ref: ProviderRef,
    listingId: string,
    meta: CallMeta,
  ): Promise<RemoteListingDetails> {
    this.guard("airbnb.listing_details", meta);
    const known = await this.listChannelListings(_ref, meta);
    const l = known.find((x) => x.id === listingId);
    if (!l) throw new ValidationError(`listing ${listingId} not found`);
    return {
      id: l.id,
      title: l.title,
      summary: `${l.title}: a bright ${l.type ?? "home"} in ${l.city ?? "town"}, steps from the river.`,
      ...(l.city ? { city: l.city } : {}),
      ...(l.countryCode ? { countryCode: l.countryCode } : {}),
      capacity: Math.max(...(l.occupancies ?? [2])),
      bedrooms: 1,
      photos: [
        `https://fake.example/photos/${l.id}/1.jpg`,
        `https://fake.example/photos/${l.id}/2.jpg`,
      ],
      amenities: ["wifi", "kitchen", "washer"],
      pricing: structuredClone(this.pricingOf(l.id)),
      limits: { aheadDays: null, noticeDays: 1, noticeUntil: null, gapNights: 0 },
    };
  }
  /** The first listing already charges on Airbnb what a host has usually typed there. */
  private pricingOf(listingId: string): ListingPricing {
    const held = this.listingPricing.get(listingId);
    if (held) return held;
    const loft = listingId === "10000001";
    const fresh: ListingPricing = {
      currency: "EUR",
      defaultDailyPrice: loft ? 140 : 95,
      weekendPrice: null,
      guestsIncluded: loft ? 2 : 1,
      pricePerExtraPerson: loft ? 10 : 0,
      fees: loft
        ? [
            {
              type: "PASS_THROUGH_CLEANING_FEE",
              amountType: "flat",
              amount: 45,
              charge: "PER_GROUP",
              period: "PER_BOOKING",
            },
          ]
        : [],
      rules: loft ? [{ type: "STAYED_AT_LEAST_X_DAYS", days: 7, percent: 10 }] : [],
      taxes: [],
    };
    this.listingPricing.set(listingId, fresh);
    return fresh;
  }
  async setListingPricing(
    ref: ProviderRef,
    mappingId: string,
    next: ListingPricing,
    meta: CallMeta,
  ): Promise<ListingPricing> {
    this.guard("airbnb.pricing_settings", meta);
    const mapping = (this.listingMappings.get(ref.id) ?? []).find((m) => m.id === mappingId);
    if (!mapping) throw new ValidationError("airbnb.pricing_settings: not found");
    // docs: "Price per guest per night … between 5 and 300 USD; 0 means no extra-person charge"
    if (next.pricePerExtraPerson !== 0 && next.pricePerExtraPerson < 5)
      throw new ValidationError(
        "airbnb.pricing_settings: price_per_extra_person must be at least 5",
      );
    this.listingPricing.set(mapping.listingId, structuredClone(next));
    return structuredClone(next);
  }
  async getChannelListingCalendar(
    _ref: ProviderRef,
    listingId: string,
    range: { from: string; to: string },
    meta: CallMeta,
  ): Promise<RemoteListingCalendar> {
    this.guard("airbnb.listing_calendar", meta);
    const days: RemoteListingCalendar["days"] = [];
    const base = listingId === "10000002" ? 95 : 140;
    for (
      let d = LocalDate.parse(range.from);
      !d.isAfter(LocalDate.parse(range.to));
      d = d.plusDays(1)
    ) {
      const iso = d.toString();
      const weekend = new Date(`${iso}T00:00:00Z`).getUTCDay() % 6 === 0;
      days.push({
        date: iso,
        available: iso.slice(8, 10) !== "15",
        price: weekend ? base + 20 : base,
        minNights: 2,
        maxNights: 30,
        closedToArrival: false,
        closedToDeparture: false,
      });
    }
    return { currency: "EUR", days };
  }
  /** PUT /channels/{id} with the mapping set as it is held and other rules on the price. */
  async setMarkup(
    ref: ProviderRef,
    changes: readonly MarkupChange[],
    meta: CallMeta,
  ): Promise<RemoteMapping[]> {
    this.guard("channels.update", meta);
    const held = [...this.created].find(([k, id]) => id === ref.id && k.startsWith("channel:"));
    if (!held || this.deletedChannels.has(ref.id))
      throw new ValidationError("channels.update: Resource Not Found", {
        op: "channels.update",
        status: 404,
      });
    const spec = JSON.parse(held[0].slice("channel:".length)) as ChannelSpec;
    const property = Array.isArray(spec.settings.properties)
      ? String(spec.settings.properties[0])
      : spec.propertyId;
    const bpsFor = (m: { ratePlanId: string; listingId?: string }) =>
      changes.find(
        (c) =>
          c.ratePlanId === m.ratePlanId &&
          (c.listingId === undefined || c.listingId === m.listingId),
      )?.bps;
    for (const m of this.listingMappings.get(ref.id) ?? []) m.markupBps = bpsFor(m) ?? m.markupBps;
    const next = spec.mappings.map((m) => ({ ...m, markupBps: bpsFor(m) ?? m.markupBps ?? 0 }));
    this.created.delete(held[0]);
    this.created.set(`channel:${JSON.stringify({ ...spec, mappings: next })}`, held[1]);
    return (await this.listChannels(property, meta)).find((c) => c.id === ref.id)?.mappings ?? [];
  }
  async mapListing(
    ref: ProviderRef,
    mapping: { ratePlanId: string; listingId: string; markupBps?: number },
    meta: CallMeta,
  ): Promise<ProviderRef> {
    this.guard("airbnb.mapping.create", meta);
    const list = this.listingMappings.get(ref.id) ?? [];
    if (list.some((m) => m.listingId === mapping.listingId))
      throw new ValidationError("mapping the same listing twice is rejected");
    const id = Id.next();
    list.push({ id, ...mapping, markupBps: mapping.markupBps ?? 0 });
    this.listingMappings.set(ref.id, list);
    this.attachProperty(ref.id, mapping.ratePlanId);
    return { id };
  }
  /** docs: "If the rate plan's property is not attached to the channel connection yet, it is attached automatically." */
  private attachProperty(channelId: string, ratePlanId: string): void {
    const specOf = (kind: string, id: string): [string, unknown] | null => {
      for (const [key, value] of this.created)
        if (value === id && key.startsWith(`${kind}:`))
          return [key, JSON.parse(key.slice(kind.length + 1))];
      return null;
    };
    const plan = specOf("rate_plan", ratePlanId)?.[1] as RatePlanSpec | undefined;
    const channel = specOf("channel", channelId) as [string, ChannelSpec] | null;
    if (!plan || !channel) return;
    const [key, spec] = channel;
    const has = Array.isArray(spec.settings.properties)
      ? (spec.settings.properties as string[])
      : [spec.propertyId];
    if (has.includes(plan.propertyId)) return;
    const next = {
      ...spec,
      settings: { ...spec.settings, properties: [...has, plan.propertyId] },
    };
    this.created.delete(key);
    this.created.set(`channel:${JSON.stringify(next)}`, channelId);
  }
  async removeMapping(ref: ProviderRef, mappingId: string, meta: CallMeta): Promise<void> {
    this.guard("channels.mapping.delete", meta);
    this.listingMappings.set(
      ref.id,
      (this.listingMappings.get(ref.id) ?? []).filter((m) => m.id !== mappingId),
    );
  }
  async loadFutureReservations(
    ref: ProviderRef,
    meta: CallMeta,
    listingId?: string,
  ): Promise<void> {
    this.guard("channels.load_future_reservations", meta);
    this.ledger.reservationLoads.push({ channelId: ref.id, listingId: listingId ?? null });
    const held = this.heldThere.get(ref.id) ?? [];
    const wanted = (h: { listingId?: string }) => !listingId || h.listingId === listingId;
    this.heldThere.set(
      ref.id,
      held.filter((h) => !wanted(h)),
    );
    for (const h of held.filter(wanted)) this.emitBooking(h.spec);
  }
  private readonly heldThere = new Map<string, Array<{ spec: BookingSpec; listingId?: string }>>();
  /** A stay sold on the channel before it was connected: it only arrives when it is asked for. */
  soldBefore(channelId: string, spec: BookingSpec, listingId?: string): void {
    const held = this.heldThere.get(channelId) ?? [];
    this.heldThere.set(channelId, [...held, { spec, ...(listingId ? { listingId } : {}) }]);
  }

  // ---- reservations ------------------------------------------------------------------

  /** Emit a new booking (one revision) into the feed and deliver its webhook per the fault plan. */
  emitBooking(spec: BookingSpec): BookingRevisionPayload {
    const unmapped = this.pick("booking.emit") === "unmapped_booking";
    const bookingId = Id.next();
    return this.emitRevision(
      {
        revisionId: Id.next(),
        bookingId,
        systemId: String(this.systemSeq++),
        propertyId: spec.propertyId,
        status: "new",
        arrivalDate: spec.arrivalDate,
        departureDate: spec.departureDate,
        currency: spec.currency ?? "EUR",
        amount: Object.values(spec.days).reduce((a, b) => a + b, 0),
        otaName: spec.otaName ?? "Booking.com",
        ...(spec.paymentCollect ? { paymentCollect: spec.paymentCollect } : {}),
        ...(spec.paymentType ? { paymentType: spec.paymentType } : {}),
        otaReservationCode: spec.otaReservationCode ?? `OTA-${bookingId.slice(-8)}`,
        ...(spec.otaCommission !== undefined ? { otaCommission: spec.otaCommission } : {}),
        insertedAt: this.now(),
        rooms: [
          {
            roomTypeId: unmapped ? null : spec.roomTypeId,
            ratePlanId: unmapped ? null : spec.ratePlanId,
            checkinDate: spec.arrivalDate,
            checkoutDate: spec.departureDate,
            days: spec.days,
            occupancy: { adults: spec.adults ?? 2, children: spec.children ?? 0, infants: 0 },
            guests: [
              spec.customer
                ? { name: spec.customer.name, surname: spec.customer.surname }
                : { name: "Guest", surname: bookingId.slice(-4) },
            ],
            ...(spec.terms ? { meta: spec.terms } : {}),
          },
        ],
        ...spec.told,
        customer: spec.customer ?? {
          name: "Guest",
          surname: bookingId.slice(-4),
          email: `guest-${bookingId.slice(-6)}@example.com`,
        },
        services: spec.services ?? [],
        taxes: spec.taxes ?? [],
        ...(spec.guarantee ? { guarantee: spec.guarantee } : {}),
        raw: null,
      },
      "booking_new",
    );
  }

  modifyBooking(
    bookingId: string,
    /** `told` is all the channel says this time, so `{}` leaves out what it said before. */
    change: {
      arrivalDate?: string;
      departureDate?: string;
      days?: Record<string, number>;
      told?: GuestTold;
    },
  ): BookingRevisionPayload {
    const before = this.bookings.get(bookingId);
    if (!before) throw new ContractError("unknown booking", { bookingId });
    const { arrivalHour, wishes, ...prev } = before;
    const again = { ...(arrivalHour ? { arrivalHour } : {}), ...(wishes ? { wishes } : {}) };
    const room = prev.rooms[0]!;
    const days = change.days ?? room.days;
    return this.emitRevision(
      {
        ...prev,
        ...(change.told ?? again),
        revisionId: Id.next(),
        systemId: String(this.systemSeq++),
        status: "modified",
        insertedAt: this.now(),
        arrivalDate: change.arrivalDate ?? prev.arrivalDate,
        departureDate: change.departureDate ?? prev.departureDate,
        amount: Object.values(days).reduce((a, b) => a + b, 0),
        rooms: [
          {
            ...room,
            checkinDate: change.arrivalDate ?? room.checkinDate,
            checkoutDate: change.departureDate ?? room.checkoutDate,
            days,
          },
        ],
      },
      "booking_modification",
    );
  }

  cancelBooking(bookingId: string): BookingRevisionPayload {
    const prev = this.bookings.get(bookingId);
    if (!prev) throw new ContractError("unknown booking", { bookingId });
    return this.emitRevision(
      {
        ...prev,
        revisionId: Id.next(),
        systemId: String(this.systemSeq++),
        status: "cancelled",
        insertedAt: this.now(),
      },
      "booking_cancellation",
    );
  }

  /** Booking.com cancels a stay it is told nobody came to, or whose card never worked. */
  async reportBooking(ref: ProviderRef, report: BookingReport, meta: CallMeta): Promise<void> {
    this.guard(`bookings.${report.kind}`, meta);
    const b = this.bookings.get(ref.id);
    if (!b) throw new ValidationError("resource_not_found", { id: ref.id });
    if (!/^booking/i.test(b.otaName) || b.status === "cancelled")
      throw new ValidationError("method_not_supported", { id: ref.id });
    this.ledger.bookingReports.push({ bookingId: ref.id, ...report });
    if (report.kind !== "invalid_card") this.cancelBooking(ref.id);
  }

  private emitRevision(said: BookingRevisionPayload, event: string): BookingRevisionPayload {
    const rev = { ...said, raw: asChannexWrites(said) };
    this.bookings.set(rev.bookingId, rev);
    this.unacked.set(rev.revisionId, rev);
    this.ledger.emitted.push(rev);
    this.queueWebhook({
      event,
      property_id: rev.propertyId,
      timestamp: rev.insertedAt,
      user_id: null,
      payload: { booking_id: rev.bookingId, revision_id: rev.revisionId },
    });
    return rev;
  }

  async listBookingRevisions(
    propertyId: string,
    cursor: string | undefined,
    meta: CallMeta,
  ): Promise<BookingRevisionPage> {
    this.guard("feed", meta);
    const all = [...this.unacked.values()]
      .filter((r) => r.propertyId === propertyId)
      .sort((a, b) =>
        a.insertedAt < b.insertedAt
          ? -1
          : a.insertedAt > b.insertedAt
            ? 1
            : a.systemId < b.systemId
              ? -1
              : 1,
      );
    const { slice, ...next } = pageOf(all, cursor);
    const unreadable = [...this.unreadable.values()].flatMap(({ propertyId: at, ...r }) =>
      at === propertyId ? [r] : [],
    );
    return { revisions: slice, ...(unreadable.length > 0 ? { unreadable } : {}), ...next };
  }

  /** Test helper: a revision in the feed that does not read as one, until the answer is called. */
  emitUnreadable(propertyId: string, r: UnreadableRevision): () => void {
    this.unreadable.set(r.revisionId, { ...r, propertyId });
    return () => void this.unreadable.delete(r.revisionId);
  }
  /** Test helper: another system on the same account acknowledged these before we saw them. */
  acknowledgeElsewhere(...revisions: BookingRevisionPayload[]): void {
    for (const r of revisions) if (this.unacked.delete(r.revisionId)) this.acked.add(r.revisionId);
  }

  async listBookings(
    query: { propertyId: string; departureFrom: string },
    cursor: string | undefined,
    meta: CallMeta,
  ): Promise<RemoteBookingPage> {
    this.guard("bookings.list", meta);
    const all = [...this.bookings.values()]
      .filter((b) => b.propertyId === query.propertyId && b.departureDate >= query.departureFrom)
      .map((b) => ({
        id: b.bookingId,
        revisionId: b.revisionId,
        status: b.status,
        arrivalDate: b.arrivalDate,
        departureDate: b.departureDate,
        bookedAt: this.ledger.emitted.find((r) => r.bookingId === b.bookingId)!.insertedAt,
      }));
    const { slice, ...next } = pageOf(all, cursor);
    return { bookings: slice, ...next };
  }

  async ackBookingRevisions(ids: string[], meta: CallMeta): Promise<void> {
    this.guard("ack", meta);
    for (const id of ids) {
      if (this.unacked.delete(id) || this.acked.has(id)) {
        this.acked.add(id);
        this.ledger.acks.push({ revisionId: id, at: this.clock });
      } else throw new ValidationError("ack: unknown revision", { id });
    }
  }

  async getBooking(ref: ProviderRef, meta: CallMeta): Promise<BookingRevisionPayload> {
    this.guard("bookings.get", meta);
    const b = this.bookings.get(ref.id);
    if (!b) throw new ValidationError("bookings.get: not found", { id: ref.id });
    return b;
  }
  async getBookingRevision(ref: ProviderRef, meta: CallMeta): Promise<BookingRevisionPayload> {
    this.guard("booking_revisions.get", meta);
    const r =
      this.unacked.get(ref.id) ??
      [...this.bookings.values()].find((b) => b.revisionId === ref.id) ??
      this.ledger.emitted.find((e) => e.revisionId === ref.id);
    if (!r) throw new ValidationError("booking_revisions.get: not found", { id: ref.id });
    return r;
  }

  // ---- messaging + reviews (spec 05 §5.8, spec 09) -----------------------------------

  /**
   * A guest writes (or an OTA posts a system notice such as an Airbnb inquiry).
   * Creates the thread when needed and queues a `message` webhook; sync then
   * pulls the thread (a webhook is a trigger, not truth: CXMSG-2).
   */
  emitGuestMessage(input: {
    propertyId: string;
    bookingId?: string;
    threadId?: string;
    provider?: string;
    body: string;
    guestName?: string;
    guestLanguage?: string;
    authorType?: "guest" | "system";
    kind?: "booking" | "inquiry";
    /** Photos and documents they send along; a message may be nothing else. */
    files?: Array<{ filename: string; contentType: string; bytes: Uint8Array }>;
  }): { threadId: string; messageId: string } {
    const at = this.stamp();
    let thread = input.threadId ? this.threads.get(input.threadId) : undefined;
    if (!thread && input.bookingId)
      thread = [...this.threads.values()].find((t) => t.bookingId === input.bookingId);
    if (!thread) {
      thread = {
        id: Id.next(),
        propertyId: input.propertyId,
        bookingId: input.bookingId,
        provider: input.provider ?? "booking_com",
        guestName: input.guestName ?? "Ana Guest",
        guestLanguage: input.guestLanguage ?? "en",
        kind: input.kind ?? (input.bookingId ? "booking" : "inquiry"),
        state: "open",
        updatedAt: at,
        messages: [],
      };
      this.threads.set(thread.id, thread);
    }
    const message: FakeMessage = {
      id: Id.next(),
      direction: "inbound",
      authorType: input.authorType ?? "guest",
      body: input.body,
      sentAt: at,
      attachments: (input.files ?? []).map(({ filename, contentType, bytes }) => {
        const id = `attachments/${Id.next()}/${encodeURIComponent(filename)}`;
        this.files.set(id, { bytes, contentType });
        return { id, filename, contentType };
      }),
    };
    thread.messages.push(message);
    thread.state = "open";
    thread.updatedAt = at;
    this.queueWebhook({
      event: "message",
      property_id: thread.propertyId,
      timestamp: at,
      user_id: null,
      payload: { thread_id: thread.id, message_id: message.id },
    });
    return { threadId: thread.id, messageId: message.id };
  }

  /**
   * The host answers in the OTA's own app, not in the console: an outbound message we
   * never queued, which the next pull has to recognise as a reply (spec 09 MSG-1).
   */
  emitHostReply(input: { threadId: string; body: string }): string {
    const thread = this.threads.get(input.threadId);
    if (!thread) throw new Error(`no thread ${input.threadId}`);
    const at = this.stamp();
    const message: FakeMessage = {
      id: Id.next(),
      direction: "outbound",
      authorType: "staff",
      body: input.body,
      sentAt: at,
      attachments: [],
    };
    thread.messages.push(message);
    thread.updatedAt = at;
    this.queueWebhook({
      event: "message",
      property_id: thread.propertyId,
      timestamp: at,
      user_id: null,
      payload: { thread_id: thread.id, message_id: message.id },
    });
    return message.id;
  }

  /**
   * An Airbnb guest asks for something that waits on the host: an inquiry, a reservation
   * request or an alteration (spec 09 §9.12). Lands in the live feed; an inquiry also opens a
   * thread with a system message, as Channex does. Queues the matching webhook.
   */
  emitBookingRequest(input: {
    propertyId: string;
    kind: "inquiry" | "reservation_request" | "alteration_request";
    checkIn: string;
    checkOut: string;
    guests?: number;
    guestName?: string;
    currency?: string;
    payoutText?: string;
    bookingId?: string;
    threadId?: string;
  }): { eventId: string; threadId?: string } {
    const at = this.stamp();
    const id = Id.next();
    let threadId = input.threadId;
    if (input.kind === "inquiry" && !threadId) {
      const r = this.emitGuestMessage({
        propertyId: input.propertyId,
        body: "inquiry",
        guestName: input.guestName ?? "Ana Guest",
        provider: "airbnb",
        kind: "inquiry",
        authorType: "system",
      });
      threadId = r.threadId;
    }
    const nights = Math.round(
      (Date.parse(input.checkOut) - Date.parse(input.checkIn)) / 86_400_000,
    );
    this.liveFeed.set(id, {
      id,
      propertyId: input.propertyId,
      kind: input.kind,
      insertedAt: at,
      ...(threadId ? { threadId } : {}),
      ...(input.bookingId ? { bookingId: input.bookingId } : {}),
      resolved: false,
      status: "active",
      details: {
        checkIn: input.checkIn,
        checkOut: input.checkOut,
        nights,
        guests: input.guests ?? 2,
        adults: input.guests ?? 2,
        currency: input.currency ?? "EUR",
        ...(input.payoutText ? { payoutText: input.payoutText } : {}),
        guestName: input.guestName ?? "Ana Guest",
        respondBy: new Date(Date.parse(at) + 24 * 3_600_000).toISOString(),
      },
    });
    this.queueWebhook({
      event: input.kind,
      property_id: input.propertyId,
      timestamp: at,
      user_id: null,
      payload: { live_feed_event_id: id, message_thread_id: threadId ?? null, resolved: false },
    });
    return { eventId: id, ...(threadId ? { threadId } : {}) };
  }

  async listLiveFeed(q: LiveFeedQuery, meta: CallMeta): Promise<LiveFeedPage> {
    this.guard("live_feed.list", meta);
    const events = [...this.liveFeed.values()]
      .filter((e) => e.propertyId === q.propertyId && (!q.since || e.insertedAt >= q.since))
      .sort((a, b) => (a.insertedAt < b.insertedAt ? 1 : -1))
      .map(({ propertyId: _p, ...e }) => e);
    return { events };
  }

  async resolveLiveFeedEvent(
    ref: ProviderRef,
    r: LiveFeedResolution,
    meta: CallMeta,
  ): Promise<LiveFeedEvent> {
    this.guard("live_feed.resolve", meta);
    const e = this.liveFeed.get(ref.id);
    if (!e) throw new ValidationError("live_feed.resolve: not found", { id: ref.id });
    if (e.kind !== r.kind)
      throw new ValidationError("live_feed.resolve: resolution kind does not match the event", {
        id: ref.id,
      });
    // a decision is final: resolving again returns the event unchanged (docs)
    if (!e.resolved) {
      e.resolved = true;
      e.resolution =
        r.kind === "reservation_request"
          ? r.accept
            ? "accepted"
            : "declined"
          : r.kind === "inquiry"
            ? r.type
            : r.accept === "accept"
              ? "accepted"
              : r.accept === "decline"
                ? "declined"
                : "cancelled";
      e.status = e.resolution;
      this.ledger.requestResolutions.push({ eventId: ref.id, resolution: r });
    }
    const { propertyId: _p, ...out } = e;
    return out;
  }

  /** A stay was reviewed on the OTA; queues a `review` webhook. */
  emitReview(input: {
    propertyId: string;
    bookingId?: string;
    rating: number;
    text: string;
    ota?: string;
    guestName?: string;
    hidden?: boolean;
  }): string {
    const at = this.stamp();
    const review: FakeReview = {
      id: Id.next(),
      propertyId: input.propertyId,
      bookingId: input.bookingId,
      rating: input.rating,
      text: input.text,
      ota: input.ota ?? "Booking.com",
      guestName: input.guestName ?? "Ana Guest",
      insertedAt: at,
      response: undefined,
      hidden: input.hidden ?? false,
    };
    this.reviews.set(review.id, review);
    this.queueWebhook({
      event: "review",
      property_id: input.propertyId,
      timestamp: at,
      user_id: null,
      payload: { review_id: review.id },
    });
    return review.id;
  }

  /** Test oracle: the thread as the provider sees it. */
  thread(id: string): FakeThread | undefined {
    return this.threads.get(id);
  }

  async listThreads(q: ThreadQuery, meta: CallMeta): Promise<ThreadPage> {
    this.guard("threads.list", meta);
    const threads = [...this.threads.values()]
      .filter((t) => t.propertyId === q.propertyId)
      .filter((t) => !q.updatedSince || t.updatedAt >= q.updatedSince)
      .sort((a, b) => (a.updatedAt < b.updatedAt ? -1 : 1))
      .map((t) => ({
        id: t.id,
        ...(t.bookingId ? { bookingId: t.bookingId } : {}),
        provider: t.provider,
        updatedAt: t.updatedAt,
        guestName: t.guestName,
        guestLanguage: t.guestLanguage,
        kind: t.kind,
        state: t.state,
        messages: t.messages.map((m) => ({
          id: m.id,
          direction: m.direction,
          authorType: m.authorType,
          body: m.body,
          sentAt: m.sentAt,
          ...(m.attachments.length ? { attachments: m.attachments } : {}),
        })),
      }));
    return { threads };
  }

  /**
   * `booking:<id>` addresses a booking that has no thread yet (an automation
   * writing first); the provider opens the thread. Faults on `messages.send`
   * are how tests see a failed delivery rendered as failed (spec 09 §9.2).
   *
   * Everything here is gone when the program stops, and what is written to the database at once was
   * never here. So a conversation or a review nobody has heard of is taken for a forgotten one.
   */
  async sendMessage(m: OutboundMessage, meta: CallMeta): Promise<ProviderRef> {
    const fault = this.guard("messages.send", meta);
    if (m.body.trim() === "") throw new ValidationError("messages.send: empty body");
    const thread = this.threadFor(m.threadId);
    const at = this.stamp();
    const message: FakeMessage = {
      id: Id.next(),
      direction: "outbound",
      authorType: "staff",
      body: m.body,
      sentAt: at,
      attachments: (m.attachmentIds ?? []).flatMap((id) => {
        const a = this.attachments.get(id);
        return a ? [{ id, filename: a.filename, contentType: a.contentType }] : [];
      }),
    };
    thread.messages.push(message);
    thread.updatedAt = at;
    this.ledger.messagesSent.push({
      threadId: thread.id,
      id: message.id,
      body: m.body,
      dedupeKey: meta.dedupeKey,
    });
    if (fault === "lost_answer") throw new TransientError("messages.send: the answer got lost");
    return { id: message.id };
  }

  private threadFor(address: string): FakeThread {
    const [, bookingId] = /^booking:(.+)$/.exec(address) ?? [];
    const known =
      this.threads.get(address) ??
      [...this.threads.values()].find((t) => bookingId && t.bookingId === bookingId);
    if (known) return known;
    const b = bookingId === undefined ? undefined : this.bookings.get(bookingId);
    const thread: FakeThread = {
      ...{ id: bookingId === undefined ? address : Id.next(), bookingId },
      ...{ propertyId: b?.propertyId ?? "", provider: b?.otaName ?? "" },
      guestName: b ? `${b.customer.name} ${b.customer.surname}` : "",
      ...{ guestLanguage: "en", kind: "booking", state: "open" },
      ...{ updatedAt: this.stamp(), messages: [] },
    };
    this.threads.set(thread.id, thread);
    return thread;
  }

  async uploadAttachment(a: AttachmentUpload, meta: CallMeta): Promise<ProviderRef> {
    this.guard("attachments.upload", meta);
    const id = Id.next();
    this.attachments.set(id, a);
    return { id };
  }
  async downloadAttachment(ref: ProviderRef, meta: CallMeta): Promise<RemoteFile> {
    this.guard("attachments.read", meta);
    const file = this.files.get(ref.id) ?? this.attachments.get(ref.id);
    if (!file) throw new ValidationError("attachments.read: not found", { id: ref.id });
    return { bytes: file.bytes, contentType: file.contentType };
  }
  async closeThread(ref: ProviderRef, _reason: CloseReason, meta: CallMeta): Promise<void> {
    this.guard("threads.close", meta);
    const t = this.threadFor(ref.id);
    t.state = "closed";
    t.updatedAt = this.stamp();
  }
  async listReviews(q: ReviewQuery, meta: CallMeta): Promise<ReviewPage> {
    this.guard("reviews.list", meta);
    return {
      reviews: [...this.reviews.values()]
        .filter((r) => r.propertyId === q.propertyId && (!q.since || r.insertedAt >= q.since))
        .map((r) => ({
          id: r.id,
          ...(r.bookingId ? { bookingId: r.bookingId } : {}),
          rating: r.rating,
          text: r.text,
          ota: r.ota,
          insertedAt: r.insertedAt,
          receivedAt: r.insertedAt,
          guestName: r.guestName,
          canRespond: true,
          hidden: r.hidden,
          ...(r.response !== undefined ? { response: r.response } : {}),
          ...(r.replyError !== undefined
            ? { replyState: "failed" as const, replyError: r.replyError }
            : r.response !== undefined
              ? { replyState: "sent" as const }
              : {}),
        })),
    };
  }
  /** Test knob: the OTA refused a reply we sent; queues an `updated_review` webhook as Channex does. */
  refuseReviewReply(reviewId: string, error: string): void {
    const r = this.reviews.get(reviewId);
    if (!r) throw new ValidationError("reviews.refuse: not found", { id: reviewId });
    r.replyError = error;
    this.queueWebhook({
      event: "updated_review",
      property_id: r.propertyId,
      timestamp: this.stamp(),
      user_id: null,
      payload: { review_id: r.id },
    });
  }
  async respondToReview(ref: ProviderRef, body: string, meta: CallMeta): Promise<void> {
    this.guard("reviews.reply", meta);
    const r = this.reviews.get(ref.id);
    if (r) r.response = body;
    this.ledger.reviewResponses.push({ reviewId: ref.id, body });
  }

  async reviewGuest(ref: ProviderRef, review: GuestReview, meta: CallMeta): Promise<void> {
    this.guard("reviews.guest_review", meta);
    const r = this.reviews.get(ref.id);
    if (r && !r.ota.toLowerCase().includes("airbnb"))
      throw new ValidationError("reviews.guest_review: Airbnb only", { id: ref.id });
    // Airbnb reveals the guest's review once the host has written theirs
    if (r) r.hidden = false;
    this.ledger.guestReviews.push({ reviewId: ref.id, review });
  }

  private stamp(): string {
    this.clock += 1;
    return this.nowSource ? this.nowSource() : this.now();
  }

  // ---- webhooks ----------------------------------------------------------------------

  private queueWebhook(w: WebhookPayload): void {
    this.pendingWebhooks.push(w);
  }

  /**
   * Deliver queued webhooks to the sink, applying duplicate / reorder / drop
   * faults. Channex retries 5xx up to 11 times over ~24 h; the sink returning
   * (not throwing) counts as delivered. Call from the harness whenever "time passes".
   */
  async flushWebhooks(): Promise<number> {
    if (!this.webhookSink) return 0;
    let batch = this.pendingWebhooks.splice(0);
    if (batch.length > 1 && this.pick("webhook.order") === "reorder_webhooks")
      batch = shuffle(batch, this.rand);
    let delivered = 0;
    for (const w of batch) {
      const fault = this.pick("webhook.deliver");
      if (fault === "drop_webhook") {
        this.ledger.webhooksDropped += 1;
        continue;
      }
      const times = fault === "duplicate_webhook" ? 2 : 1;
      for (let i = 0; i < times; i++) {
        await this.webhookSink(w);
        this.ledger.webhooksDelivered.push(w);
        delivered += 1;
      }
    }
    return delivered;
  }

  get pendingWebhookCount(): number {
    return this.pendingWebhooks.length;
  }

  unackedRevisionIds(): string[] {
    return [...this.unacked.keys()];
  }

  private now(): string {
    if (this.nowSource) return this.nowSource();
    return new Date(Date.UTC(2026, 8, 1) + this.clock * 1000).toISOString();
  }
}

function shuffle<T>(xs: T[], rand: () => number): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}
