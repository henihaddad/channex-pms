import type { AvailabilityEntry, RestrictionEntry } from "../inventory/ari.js";
import type { DerivedOption } from "../inventory/derive.js";

/** Every provider call carries these (CX-2, CX-3). */
export interface CallMeta {
  dedupeKey: string;
  requestId: string;
}

export interface ProviderRef {
  id: string;
}

export interface GroupSpec {
  title: string;
}

export interface PropertySpec {
  title: string;
  currency: string;
  timezone: string;
  groupId?: string;
  /** `street`, `postcode`, `city`, `state`, `country` (ISO 3166-1 alpha-2). */
  address?: Record<string, string>;
  settings?: Record<string, unknown>;
  /**
   * An earlier call may have created it without us hearing the answer. One of this name that has no
   * rooms yet is then taken up instead of making a second one, if this says that nobody uses it.
   * Without it a new one is made: another property of the same name is somebody else's (PROV-3).
   */
  isFree?: (remoteId: string) => Promise<boolean>;
}

export interface RoomTypeSpec {
  propertyId: string;
  title: string;
  countOfRooms: number;
  occAdults: number;
  occChildren: number;
  occInfants: number;
  defaultOccupancy: number;
}

export interface RatePlanSpec {
  propertyId: string;
  roomTypeId: string;
  /** Unique per property on Channex (docs: Rate Plans Collection); the job scopes it by room type. */
  title: string;
  /** Titles the same plan may already carry on the provider (created before titles were scoped). */
  alsoKnownAs?: string[];
  currency: string;
  sellMode: "per_room" | "per_person";
  /**
   * The provider-side parent, recorded for reference only: derivation is ours (rule 6, spec 06),
   * so the child is created with every `inherit_*` flag off and its cells are pushed by us.
   */
  parentRatePlanId?: string;
  /** Per-room plans carry one option at the room's maximum adult occupancy (docs: Occupancy Options). */
  options: Array<{ occupancy: number; isPrimary: boolean; rate: number }>;
}

/** Webhook registration (PROV-4): exactly one endpoint per property with the full event mask. */
export interface WebhookSpec {
  propertyId: string;
  callbackUrl: string;
  eventMask: string;
  secret: string;
  sendData: boolean;
}

/**
 * How far a calendar over there goes, and which of its nights it keeps closed by itself, counted
 * like our own booking rules.
 */
export interface TableLimits {
  /** Nights it has, from today on. */
  days: number;
  /** Nights further ahead than this are closed; null when none are. */
  aheadDays: number | null;
  /** Whole days between booking and arrival. */
  noticeDays: number;
  /** The hour from which today no longer counts; null is midnight. */
  noticeUntil: number | null;
  /** Nights it keeps free between two stays. */
  gapNights: number;
}

/** A provider-side property read back for adoption (Q7: adopt an existing Channex property). */
export interface ImportedProperty {
  property: {
    id: string;
    title: string;
    currency: string;
    /** Null when nobody has set one. */
    timezone: string | null;
    groupId?: string;
    /** With the keys of `PropertySpec.address`; what the provider does not know is left out. */
    address?: Record<string, string>;
    limits: TableLimits;
  };
  roomTypes: Array<{
    id: string;
    title: string;
    countOfRooms: number;
    occAdults: number;
    occChildren: number;
    occInfants: number;
  }>;
  ratePlans: Array<{
    id: string;
    roomTypeId: string;
    title: string;
    currency: string;
    parentRatePlanId: string | null;
    /** How its nights follow the parent's. Left out for a plan that has anything of its own. */
    follows?: DerivedOption;
  }>;
}

/** One request: entries in FIFO order, for one property. */
export interface AvailabilityBatch {
  propertyId: string;
  entries: AvailabilityEntry[];
}
export interface RestrictionBatch {
  propertyId: string;
  entries: RestrictionEntry[];
}

/** Result of a push. A 200 is not blanket success: rejected entries are itemised (spec 05 §5.10 "partial"). */
export interface PushResult {
  accepted: number;
  rejected: Array<{ index: number; reason: string; field?: string }>;
  warnings: string[];
  taskIds: string[];
}

export interface AriQuery {
  propertyId: string;
  dateFrom: string;
  dateTo: string;
  /**
   * Rate plan id → ISO currency, so read-back rates ("200.00", or "20000" in a zero-decimal
   * currency) are parsed with the plan's exponent. Without it the provider looks the plans up.
   */
  currencies?: Record<string, string>;
}

export interface AriSnapshot {
  availability: Array<{ roomTypeId: string; date: string; availability: number }>;
  restrictions: Array<{
    ratePlanId: string;
    date: string;
    rate?: number;
    rates?: Record<number, number>;
    minStay?: number;
    minStayArrival?: number;
    minStayThrough?: number;
    maxStay?: number;
    closedToArrival?: boolean;
    closedToDeparture?: boolean;
    stopSell?: boolean;
  }>;
}

/** Channex booking revision, normalised (spec 03 §3.5, spec 05 §5.6). */
export interface BookingRevisionPayload {
  revisionId: string;
  bookingId: string;
  systemId: string;
  propertyId: string;
  status: "new" | "modified" | "cancelled";
  arrivalDate: string;
  departureDate: string;
  currency: string;
  /** Minor units. */
  amount: number;
  otaName: string;
  otaReservationCode: string;
  insertedAt: string;
  rooms: Array<{
    roomTypeId: string | null;
    ratePlanId: string | null;
    checkinDate: string;
    checkoutDate: string;
    /** date → minor units */
    days: Record<string, number>;
    occupancy: { adults: number; children: number; infants: number; ages?: number[] };
    guests: Array<{ name: string; surname: string }>;
    /** Extras booked for this room (docs: Booking Room › services). */
    services?: BookingServiceLine[];
    /** Taxes of this room, including the ones the OTA collected (`collected_taxes`, withheld). */
    taxes?: BookingTaxLine[];
    meta?: {
      parentRatePlanId?: string;
      paymentInstruction?: string;
      /** What the channel calls the room and the rate it sold; all there is to go by when unmapped. */
      roomTypeCode?: string;
      ratePlanCode?: string;
      /** What the rate includes, in the channel's words: "Breakfast is included in the room rate." */
      mealPlan?: string;
      /** The channel's promotions it was sold with: why it cost less than our calendar said. */
      promotions?: string[];
      /** What cancelling costs the guest from which day on, as they agreed on the channel. */
      cancelling?: Array<{ from: string; amountMinor: number }>;
    };
  }>;
  /** When the guest expects to arrive, by the property's clock: "HH:MM". */
  arrivalHour?: string;
  /** What the guest asked for, a wish per line, in their words or the channel's. */
  wishes?: string[];
  customer: {
    name: string;
    surname: string;
    email?: string;
    phone?: string;
    country?: string;
    language?: string;
    address?: { line?: string; postcode?: string; city?: string };
    /** The company the stay is for; it goes on the invoice. */
    company?: { name: string; number?: string; numberKind?: string };
  };
  /** Booking-level extras plus every room's (docs: Booking Service). */
  services: BookingServiceLine[];
  /** Every room's taxes and collected taxes flattened; the revision itself carries none. */
  taxes: BookingTaxLine[];
  otaCommission?: number;
  /**
   * Who collects the money (docs: Bookings Collection): `ota` when the guest already paid the
   * channel, `property` when we collect; absent when the channel did not say (usually: we collect).
   */
  paymentCollect?: "property" | "ota";
  /** How: a card on the booking, or a bank transfer from the OTA. */
  paymentType?: "credit_card" | "bank_transfer";
  /** Masked card metadata only, never a PAN and not whose it is (BK-7). */
  guarantee?: {
    cardType: string;
    maskedNumber: string;
    expiry: string;
    /** A virtual card issued by the OTA (Booking.com, some Expedia bookings). */
    isVirtual?: boolean;
    /** docs: Bookings Collection › Guarantee › meta — when and how much the virtual card pays. */
    virtualCard?: {
      currency: string;
      balanceMinor: number;
      effectiveDate?: string;
      expirationDate?: string;
    };
  };
  /** The channel's message as it came; null for a booking made here. */
  raw: unknown;
}

/** A service line as Channex reports it (docs: Bookings Collection › Booking Service). */
export interface BookingServiceLine {
  name: string;
  /** Minor units of the booking currency. */
  amount: number;
  isInclusive: boolean;
  type?: string;
}
/** A tax line of a booking room (docs: Bookings Collection › Taxes, Collected Taxes). */
export interface BookingTaxLine {
  name: string;
  amount: number;
  isInclusive: boolean;
  /** Collected by the OTA and never paid to the property (`collected_taxes[].is_withheld`). */
  withheldByOta?: boolean;
  type?: string;
}

export interface BookingRevisionPage {
  revisions: BookingRevisionPayload[];
  /** Those we could not make sense of: named, so one of them does not hide the others. */
  unreadable?: UnreadableRevision[];
  nextCursor?: string;
}

/** What can still be said about a revision that does not read as one. */
export interface UnreadableRevision {
  revisionId: string;
  reason: string;
  bookingId?: string;
  /** new | modified | cancelled: whether a booking is missing or a change to one. */
  status?: string;
  otaName?: string;
  otaReservationCode?: string;
  arrivalDate?: string;
  departureDate?: string;
}

/** A booking as the provider's list shows it: enough to see whether we hold it as it is now. */
export interface RemoteBooking {
  id: string;
  /** Its latest revision. */
  revisionId: string;
  status: string;
  arrivalDate: string;
  departureDate: string;
  /** When the guest booked, an instant. */
  bookedAt?: string;
}

export interface RemoteBookingPage {
  bookings: RemoteBooking[];
  nextCursor?: string;
}

export interface AdapterDescriptor {
  code: string;
  title: string;
  fields: Array<{
    name: string;
    type: string;
    label: string;
    required: boolean;
    help?: string;
    options?: string[];
  }>;
  capabilities: string[];
}

export interface ConnectionSettings {
  adapterCode: string;
  propertyId: string;
  settings: Record<string, unknown>;
}

/** docs: Channel API › test_connection — a rejection is `success: false` in a 200, not an error. */
export interface TestResult {
  ok: boolean;
  message?: string;
}

export interface MappingOptions {
  /** Booking.com: `Standard` (one price per rate) or `OBP` (a price per occupancy option). */
  pricingType?: "Standard" | "OBP";
  rooms: Array<{
    code: string;
    title: string;
    rates: Array<{
      code: string;
      title: string;
      occupancy?: number;
      /** OBP hotels: the occupancy options the rate sells. */
      occupancies?: number[];
      /** The most guests the OTA rate takes; a mapping above it is refused (`occupancy_exceeds_max_persons`). */
      maxPersons?: number;
      /** A rate the OTA does not let us write to. */
      readonly?: boolean;
    }>;
  }>;
}

export interface ChannelSpec extends ConnectionSettings {
  /** The provider group the connection belongs to (Channex requires it); read from the property when absent. */
  groupId?: string;
  mappings: Array<{
    ratePlanId: string;
    roomCode: string;
    rateCode: string;
    occupancy?: number;
    /** docs: Channel API examples — required per mapping on Booking.com. */
    pricingType?: "Standard" | "OBP";
    /** Exactly one mapping per room + rate pair sends availability and restrictions. */
    primaryOcc?: boolean;
    readonly?: boolean;
    /** What the channel adds to the rate plan's price, in basis points; left out: nothing. */
    markupBps?: number;
  }>;
}

/** The markup one mapping gets from now on; 0 takes it off (docs: Channel API, `derived_option`). */
export interface MarkupChange {
  ratePlanId: string;
  /** Airbnb: the listing, since its connection holds the listings of every property. */
  listingId?: string;
  bps: number;
}

/** Changes to an existing connection (docs: Channel API › PUT /channels/{id}). */
export interface ChannelUpdate {
  adapterCode: string;
  /** Replaces the stored settings as a whole when present. */
  settings?: Record<string, unknown>;
  /** Replaces the stored mapping set as a whole when present. */
  mappings?: ChannelSpec["mappings"];
}

export interface Readiness {
  /** No readiness gaps: the channel can be activated, or keeps selling. */
  ready: boolean;
  issues: string[];
  /**
   * The provider holds the channel switched off. Channex creates every channel inactive and
   * activation is our call (CH-4), so this is not a gap before activation; after it, it is a
   * regression the health poll reports.
   */
  inactive?: boolean;
  /** Channex removes an inactive connection 30 days after deactivation; the date it will do so. */
  expectedRemovalDate?: string;
  /** The channel hands over the reservations it already has when asked (`loadFutureReservations`). */
  handsOverReservations?: boolean;
}

/** What the provider needs to start Airbnb's authorisation on our behalf (Channex: connection link). */
export interface AirbnbConnectionLinkSpec {
  propertyIds: string[];
  groupId?: string;
  /** Where Airbnb sends the host back on success; the provider appends `channel_id` and our `token`. */
  redirectUri: string;
  failureRedirectUri: string;
  /** Our opaque token, echoed back so the callback can bind the result to the session. */
  token: string;
  title: string;
  /** Re-authorise an existing connection instead of creating one. */
  channelId?: string;
  settings?: Record<string, unknown>;
}

/** An Airbnb listing as the connected host account exposes it through the provider. */
export interface RemoteListing {
  id: string;
  title: string;
  type?: string;
  city?: string;
  countryCode?: string;
  occupancies?: number[];
  qualityStatus?: string;
}

/** What Airbnb reports about one listing, enough to create a property from it (spec 07 CH-5 import). */
export interface RemoteListingDetails {
  id: string;
  title: string;
  summary?: string;
  city?: string;
  countryCode?: string;
  /** Maximum guests. */
  capacity?: number;
  bedrooms?: number;
  /** Photo URLs in Airbnb's order. */
  photos: string[];
  amenities: string[];
  /** What the listing charges besides its nightly prices, when Airbnb reports it. */
  pricing?: ListingPricing;
  /** How late and how far ahead it can be booked; without the length of its calendar. */
  limits: Omit<TableLimits, "days">;
}

/**
 * What a listing charges on Airbnb besides the calendar's prices (docs: Airbnb API, Pricing
 * Settings): fees, guests included, discounts, taxes. Amounts are whole units of the currency.
 * What we do not manage is carried as it came and goes back unchanged.
 */
export interface ListingPricing {
  currency: string;
  defaultDailyPrice: number;
  weekendPrice: number | null;
  guestsIncluded: number;
  /** A night, for each guest above `guestsIncluded`; 0 for no charge. */
  pricePerExtraPerson: number;
  fees: ListingFee[];
  rules: ListingRule[];
  /** Occupancy taxes the host attests to on Airbnb. */
  taxes: Record<string, unknown>[];
}

export interface ListingFee {
  /** `PASS_THROUGH_CLEANING_FEE`, `PASS_THROUGH_PET_FEE`… */
  type: string;
  amountType: "flat" | "percent";
  amount: number;
  charge: "PER_GROUP" | "PER_PERSON" | "PER_PET";
  period: "PER_BOOKING" | "PER_NIGHT";
  /** Paid at the property instead of with the booking. */
  offline?: boolean;
  /** Electricity, water: what one unit is. */
  unit?: string;
}

export interface ListingRule {
  type: "STAYED_AT_LEAST_X_DAYS" | "BOOKED_WITHIN_AT_MOST_X_DAYS" | "BOOKED_BEYOND_AT_LEAST_X_DAYS";
  /** Percent off, at most two decimals. */
  percent: number;
  days: number;
}

/** One day of a listing's calendar as Airbnb holds it: the host's current prices and blocks. */
export interface RemoteCalendarDay {
  date: string;
  available: boolean;
  /** Price in major units of `currency`. */
  price: number | null;
  minNights?: number;
  maxNights?: number;
  closedToArrival?: boolean;
  closedToDeparture?: boolean;
}

export interface RemoteListingCalendar {
  currency: string;
  days: RemoteCalendarDay[];
}

/** A channel connection as the provider holds it, for mirroring connections made in the provider's own UI. */
export interface RemoteMapping {
  /** The mapping's own id on the provider, needed to remove it. */
  id?: string;
  ratePlanId: string;
  roomCode?: string;
  rateCode?: string;
  occupancy?: number;
  /** Airbnb: the listing this mapping sells. */
  listingId?: string;
  /** What the channel adds to the rate plan's price; null when it follows a rule we did not write. */
  markupBps: number | null;
}

export interface RemoteChannel {
  id: string;
  adapterCode: string;
  title: string;
  isActive: boolean;
  /** docs: Channel API — present on Google Hotel ARI connections only; absent elsewhere. */
  status?: "active" | "pending" | "temporal_error" | "permanent_error";
  /** Provider-side rate plan ids the connection maps, with the channel's codes where known. */
  mappings: RemoteMapping[];
}

export interface ThreadQuery {
  propertyId: string;
  updatedSince?: string;
  cursor?: string;
}
export interface ThreadPage {
  threads: Array<{
    id: string;
    bookingId?: string;
    provider: string;
    /** Provider-side last change; drives incremental sync (CXMSG-2). */
    updatedAt?: string;
    guestName?: string;
    guestLanguage?: string;
    /** Airbnb pre-booking inquiries have no booking (CXMSG-6). */
    kind?: "booking" | "inquiry";
    state?: "open" | "closed";
    messages: Array<{
      id: string;
      direction: "inbound" | "outbound";
      /** `system` carries OTA notices such as Airbnb inquiry cards. */
      authorType?: "guest" | "staff" | "system";
      body: string;
      sentAt: string;
      /**
       * Channex lists attachments as relative links (docs: Messages Collection); `id` is the
       * link as given, `url` the absolute one to fetch the bytes from.
       */
      attachments?: Array<{ id: string; filename: string; contentType: string; url?: string }>;
    }>;
  }>;
  nextCursor?: string;
}
export interface OutboundMessage {
  threadId: string;
  body: string;
  attachmentIds?: string[];
}
export interface AttachmentUpload {
  threadId: string;
  filename: string;
  contentType: string;
  bytes: Uint8Array;
}
/** A file from a conversation, as the provider serves it. What it says it is may be wrong. */
export interface RemoteFile {
  bytes: Uint8Array;
  contentType: string | null;
}
export type CloseReason = "resolved" | "no_reply_needed";

/**
 * An Airbnb booking request as Channex's live feed carries it (docs: Airbnb API › Booking
 * Requests). Three kinds wait for the host's decision, each for 24 hours.
 */
export type BookingRequestKind = "inquiry" | "reservation_request" | "alteration_request";
export interface LiveFeedQuery {
  propertyId: string;
  /** Only events inserted at or after this instant. */
  since?: string;
  cursor?: string;
}
export interface LiveFeedEvent {
  id: string;
  kind: BookingRequestKind;
  insertedAt: string;
  /** The guest conversation the request arrived in. */
  threadId?: string;
  /** Alterations name the booking being altered. */
  bookingId?: string;
  /** Once decided, on either side. */
  resolved: boolean;
  /** Airbnb's own status word, and what we sent when we answered. */
  status?: string;
  resolution?: string;
  /** The stay the guest asked about (inquiries) or the requested booking (`bms`). */
  details: {
    checkIn?: string;
    checkOut?: string;
    nights?: number;
    guests?: number;
    adults?: number;
    children?: number;
    infants?: number;
    pets?: number;
    currency?: string;
    /** What the host would receive, as the OTA states it, in major units. */
    payoutText?: string;
    guestName?: string;
    listingId?: string;
    listingName?: string;
    roomTypeId?: string;
    /** When the OTA stops waiting for the host. */
    respondBy?: string;
  };
}
export interface LiveFeedPage {
  events: LiveFeedEvent[];
  nextCursor?: string;
}
/** The one call that answers a request: what goes in depends on its kind. */
export type LiveFeedResolution =
  | { kind: "reservation_request"; accept: true }
  | {
      kind: "reservation_request";
      accept: false;
      reason?:
        | "dates_not_available"
        | "not_a_good_fit"
        | "waiting_for_better_reservation"
        | "not_comfortable";
      messageToGuest?: string;
      messageToAirbnb?: string;
    }
  | { kind: "inquiry"; type: "preapproval"; blockInstantBooking?: boolean }
  /** `totalPrice`: a whole number in the listing's currency, all nights and fees, no taxes or deposit (docs: Airbnb API). */
  | { kind: "inquiry"; type: "special_offer"; totalPrice: number }
  | { kind: "alteration_request"; accept: "accept" | "decline" | "cancel" };
export type GuestReviewCategory = "cleanliness" | "respect_house_rules" | "communication";
/** What Airbnb asks the host about a guest (docs: Reviews Collection › Send Guest Review). */
export interface GuestReview {
  /** 1–5 per category. */
  scores: Array<{ category: GuestReviewCategory; rating: number }>;
  publicReview: string;
  privateReview?: string;
  isRecommended: boolean;
  /** Airbnb tag codes, e.g. `host_review_guest_positive_neat_and_tidy`. */
  tags?: string[];
}
export interface ReviewQuery {
  propertyId: string;
  since?: string;
}
export interface ReviewPage {
  reviews: Array<{
    id: string;
    bookingId?: string;
    /** The OTA's own reservation code, for stays we know only by that code. */
    otaReservationCode?: string;
    rating: number;
    text: string;
    ota: string;
    /** When the provider took the review in: the sync cursor. */
    insertedAt: string;
    /** When the guest wrote it: the date to show. */
    receivedAt?: string;
    guestName?: string;
    /** Whether the OTA accepts a response, and ours when one was posted. */
    canRespond?: boolean;
    /** The end of the OTA's reply window, when it states one. */
    replyExpiresAt?: string;
    /** Airbnb: the review stays hidden until the host reviews the guest. */
    hidden?: boolean;
    response?: string;
    /** What became of our reply on the OTA (docs: `reply_scheduled_at`, `reply_sent_at`, `reply_error`). */
    replyState?: "scheduled" | "sent" | "failed";
    replyError?: string;
    /** The provider's last change to the review; `updated_review` webhooks and the sync filter use it. */
    updatedAt?: string;
  }>;
}

/** What a property may tell the OTA about a booking (docs: Reporting API; Booking.com only). */
export type BookingReport =
  | { kind: "no_show"; waivedFees: boolean }
  | { kind: "invalid_card" }
  | { kind: "cancel_invalid_card" };

/**
 * The connectivity port (spec 04 §4.3). Channex is the reference provider;
 * FakeProvider simulates it, including the failures that matter (CX-1..CX-8).
 */
export interface ConnectivityProvider {
  // provisioning
  ensureGroup(g: GroupSpec, meta: CallMeta): Promise<ProviderRef>;
  /**
   * Create the property (PROV-3). One provider account can hold the properties of many customers,
   * and titles repeat ("Sea View"), so one of that name is somebody else's; see `isFree`.
   */
  ensureProperty(p: PropertySpec, meta: CallMeta): Promise<ProviderRef>;
  ensureRoomType(rt: RoomTypeSpec, meta: CallMeta): Promise<ProviderRef>;
  ensureRatePlan(rp: RatePlanSpec, meta: CallMeta): Promise<ProviderRef>;
  ensureWebhook(w: WebhookSpec, meta: CallMeta): Promise<ProviderRef>;
  importProperty(ref: ProviderRef, meta: CallMeta): Promise<ImportedProperty>;
  /** Delete a property for good, with the rooms, prices and connections that are still on it. */
  deleteProperty(ref: ProviderRef, meta: CallMeta): Promise<void>;
  /** From now on nothing in this plan follows its parent over there: its nights are ours to send. */
  detachRatePlan(ref: ProviderRef, meta: CallMeta): Promise<void>;
  // ARI
  pushAvailability(batch: AvailabilityBatch, meta: CallMeta): Promise<PushResult>;
  pushRatesAndRestrictions(batch: RestrictionBatch, meta: CallMeta): Promise<PushResult>;
  readAri(query: AriQuery, meta: CallMeta): Promise<AriSnapshot>;
  // channels
  getAdapterDescriptor(code: string, meta: CallMeta): Promise<AdapterDescriptor>;
  testConnection(s: ConnectionSettings, meta: CallMeta): Promise<TestResult>;
  readChannelMappingOptions(s: ConnectionSettings, meta: CallMeta): Promise<MappingOptions>;
  createChannel(c: ChannelSpec, meta: CallMeta): Promise<ProviderRef>;
  /** Replace a connection's settings and/or mapping set on the provider (docs: PUT /channels/{id}). */
  updateChannel(ref: ProviderRef, changes: ChannelUpdate, meta: CallMeta): Promise<void>;
  checkReadiness(ref: ProviderRef, meta: CallMeta): Promise<Readiness>;
  setChannelActive(ref: ProviderRef, active: boolean, meta: CallMeta): Promise<void>;
  /** Delete a deactivated connection outright, freeing its hotel code (docs: DELETE /channels/{id}). */
  deleteChannel(ref: ProviderRef, meta: CallMeta): Promise<void>;
  /** Change a property's provider-side settings, e.g. how far ahead its state reaches (`state_length`). */
  updatePropertySettings(
    ref: ProviderRef,
    settings: Record<string, unknown>,
    meta: CallMeta,
  ): Promise<void>;
  /**
   * A short-lived session for the provider's own channel screen, embedded for
   * the channels only the provider can connect (Airbnb's OAuth lives there).
   */
  createChannelSession(propertyId: string, meta: CallMeta): Promise<{ token: string }>;
  /** The connections the provider holds for a property, to mirror those made in its own UI. */
  listChannels(propertyId: string, meta: CallMeta): Promise<RemoteChannel[]>;
  /** Airbnb's OAuth URL for the host to authorise the provider (CH-5); the connection exists, inactive, when they return. */
  createAirbnbConnectionLink(
    spec: AirbnbConnectionLinkSpec,
    meta: CallMeta,
  ): Promise<{ url: string }>;
  /** The listings of the Airbnb account behind a connection. */
  listChannelListings(ref: ProviderRef, meta: CallMeta): Promise<RemoteListing[]>;
  /** One listing's content as Airbnb reports it: photos, descriptions, capacity, amenities. */
  getChannelListingDetails(
    ref: ProviderRef,
    listingId: string,
    meta: CallMeta,
  ): Promise<RemoteListingDetails>;
  /** The listing's calendar on Airbnb for a date range: the host's current prices and blocks. */
  getChannelListingCalendar(
    ref: ProviderRef,
    listingId: string,
    range: { from: string; to: string },
    meta: CallMeta,
  ): Promise<RemoteListingCalendar>;
  /** Airbnb: change what a mapped listing charges besides its nightly prices; answers with what it has then. */
  setListingPricing(
    ref: ProviderRef,
    mappingId: string,
    next: ListingPricing,
    meta: CallMeta,
  ): Promise<ListingPricing>;
  /** Map one listing to one rate plan on an Airbnb connection (asynchronous on the provider side). */
  mapListing(
    ref: ProviderRef,
    mapping: { ratePlanId: string; listingId: string; markupBps?: number },
    meta: CallMeta,
  ): Promise<ProviderRef>;
  /**
   * Change what a connection adds to the prices of these rate plans, leaving every other mapping
   * and setting as it is; answers with the mappings it has then. The provider sends all prices
   * again. Never two at once on one connection: the whole mapping set is written back.
   */
  setMarkup(
    ref: ProviderRef,
    changes: readonly MarkupChange[],
    meta: CallMeta,
  ): Promise<RemoteMapping[]>;
  /** Remove one rate plan mapping from a connection (Airbnb: un-map a listing). */
  removeMapping(ref: ProviderRef, mappingId: string, meta: CallMeta): Promise<void>;
  /**
   * Bring in the future reservations a channel already has: those made before it was connected or
   * while it was paused. Per listing when one is given (Airbnb's preferred form), else all of the
   * connection. They arrive in the booking feed like any other, a little later.
   */
  loadFutureReservations(ref: ProviderRef, meta: CallMeta, listingId?: string): Promise<void>;
  // reservations
  listBookingRevisions(
    propertyId: string,
    cursor: string | undefined,
    meta: CallMeta,
  ): Promise<BookingRevisionPage>;
  ackBookingRevisions(ids: string[], meta: CallMeta): Promise<void>;
  /**
   * The bookings of a property that end on or after a day, acknowledged or not: what the feed no
   * longer shows because something else acknowledged it first (docs: Bookings List).
   */
  listBookings(
    query: { propertyId: string; departureFrom: string },
    cursor: string | undefined,
    meta: CallMeta,
  ): Promise<RemoteBookingPage>;
  /** The booking's latest revision, read from the Booking resource (docs: Get Booking By ID). */
  getBooking(ref: ProviderRef, meta: CallMeta): Promise<BookingRevisionPayload>;
  /** One revision by its own id, the pull a booking webhook asks for (docs: Get Booking Revision by ID). */
  getBookingRevision(ref: ProviderRef, meta: CallMeta): Promise<BookingRevisionPayload>;
  /** Tell the OTA that a guest did not come or that their card does not work (docs: Reporting API). */
  reportBooking(ref: ProviderRef, report: BookingReport, meta: CallMeta): Promise<void>;
  // messaging + reviews
  listThreads(q: ThreadQuery, meta: CallMeta): Promise<ThreadPage>;
  sendMessage(m: OutboundMessage, meta: CallMeta): Promise<ProviderRef>;
  uploadAttachment(a: AttachmentUpload, meta: CallMeta): Promise<ProviderRef>;
  /** The file behind an attachment of a message, by the `id` that `listThreads` gave it. */
  downloadAttachment(ref: ProviderRef, meta: CallMeta): Promise<RemoteFile>;
  closeThread(ref: ProviderRef, reason: CloseReason, meta: CallMeta): Promise<void>;
  listReviews(q: ReviewQuery, meta: CallMeta): Promise<ReviewPage>;
  respondToReview(ref: ProviderRef, body: string, meta: CallMeta): Promise<void>;
  /** Airbnb only: the host's review of the guest, which also reveals the guest's review of the stay. */
  reviewGuest(ref: ProviderRef, r: GuestReview, meta: CallMeta): Promise<void>;
  /** Airbnb booking requests waiting for a decision, from the provider's live feed. */
  listLiveFeed(q: LiveFeedQuery, meta: CallMeta): Promise<LiveFeedPage>;
  /** Answer one request; a decision is final on the OTA's side. */
  resolveLiveFeedEvent(
    ref: ProviderRef,
    r: LiveFeedResolution,
    meta: CallMeta,
  ): Promise<LiveFeedEvent>;
}
