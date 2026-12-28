/**
 * Channex PMS SDK (Apache-2.0). Hand-written against /api/v1/openapi.json so it
 * has no build-time dependency on the core; regenerate types from the document
 * when the API grows.
 */
export interface ClientOptions {
  baseUrl: string;
  /**
   * An API key (`otab_…`, Settings → API & AI) or an access token from POST /api/v1/auth/login,
   * sent as Bearer. Omit to rely on cookies.
   */
  token?: string;
  /** Organization to act in; required with an access token, ignored with an API key (the key carries it). */
  orgId?: string;
  fetch?: typeof fetch;
}

export interface Problem {
  type?: string;
  title?: string;
  status: number;
  detail?: string;
  missing?: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly problem: Problem,
  ) {
    super(problem.detail ?? problem.title ?? `HTTP ${String(status)}`);
    this.name = "ApiError";
  }
}

export type PropertyKind = "single_unit" | "multi_unit" | "hotel";
export interface PropertyInput {
  title: string;
  kind: PropertyKind;
  currency: string;
  timezone: string;
  address?: Record<string, string>;
  groupIds?: string[];
  roomTypes?: Array<{
    title: string;
    countOfRooms: number;
    occAdults: number;
    occChildren?: number;
  }>;
  ratePlans?: Array<{
    title: string;
    roomTypeTitle?: string;
    baseRateMinor: number;
    minStay?: number;
  }>;
}
export interface PropertySummary {
  id: string;
  title: string;
  kind: PropertyKind;
  state: string;
  currency: string;
  timezone: string;
  channexPropertyId: string | null;
  roomTypes: number;
  ratePlans: number;
  units: number;
  provisioningStep: string | null;
}
export interface RestrictionValues {
  rate?: number;
  minStay?: number | null;
  minStayArrival?: number | null;
  minStayThrough?: number | null;
  maxStay?: number | null;
  closedToArrival?: boolean;
  closedToDeparture?: boolean;
  stopSell?: boolean;
}
/** Where a night stands with the channels. `past`: it was over before it was sent; nothing is sent any more. */
export type SyncState = "pending" | "in_flight" | "synced" | "failed" | "conflicted" | "past";
export type RateCell = [date: string, values: RestrictionValues, state: SyncState, version: number];
export type AvailabilityCell = [date: string, available: number, state: SyncState, version: number];
export interface Grid {
  from: string;
  to: string;
  properties: Array<{
    id: string;
    title: string;
    kind: PropertyKind;
    currency: string;
    state: string;
    groups: string[];
    roomTypes: Array<{
      id: string;
      title: string;
      countOfRooms: number;
      isSystemManaged: boolean;
      cells: AvailabilityCell[];
      ratePlans: Array<{
        id: string;
        title: string;
        parentRatePlanId: string | null;
        cells: RateCell[];
      }>;
    }>;
  }>;
}
export interface CellEdit<V = RestrictionValues> {
  ratePlanId: string;
  date: string;
  values: V;
  expectedVersion?: number;
}
export interface EditResult {
  undoId: string | null;
  outcomes: Array<{
    ok: boolean;
    ratePlanId: string;
    date: string;
    version?: number;
    reason?: "conflict" | "missing";
    current?: { values: RestrictionValues; version: number };
  }>;
}
export type BulkOp =
  | { op: "set_rate"; rateMinor: number }
  | {
      op: "adjust_rate_percent";
      basisPoints: number;
      rounding?: "nearest" | "up" | "down";
      roundToMinor?: number;
    }
  | { op: "adjust_rate_amount"; deltaMinor: number }
  | { op: "set_min_stay"; minStay: number | null }
  | { op: "set_max_stay"; maxStay: number | null }
  | { op: "set_cta"; closed: boolean }
  | { op: "set_ctd"; closed: boolean }
  | { op: "stop_sell"; stop: boolean };
export interface BulkRequest {
  propertyId: string;
  dateFrom: string;
  dateTo: string;
  days?: Array<"mo" | "tu" | "we" | "th" | "fr" | "sa" | "su">;
  ratePlanIds: string[];
  ops: BulkOp[];
  horizonEnd: string;
  override?: boolean;
  dryRun?: boolean;
}
export interface BulkResult {
  applied: boolean;
  id: string | null;
  cellCount: number;
  warnings: string[];
  blocked: string[];
}

/** A range of nights, both ends included (YYYY-MM-DD). */
export interface NightRange {
  propertyId: string;
  /** Omit for every base rate plan of the property. */
  ratePlanIds?: string[];
  firstNight: string;
  lastNight: string;
}
export interface NightsResult {
  applied: boolean;
  propertyId: string;
  ratePlanIds: string[];
  firstNight: string;
  lastNight: string;
  cells: number;
  undoId: string | null;
}
export interface Calendar {
  firstNight: string;
  lastNight: string;
  properties: Array<{
    id: string;
    title: string;
    currency: string;
    roomTypes: Array<{
      id: string;
      title: string;
      available: Record<string, number>;
      ratePlans: Array<{
        id: string;
        title: string;
        derivedFrom: string | null;
        nights: Array<{
          date: string;
          priceMinor: number | null;
          minStay?: number;
          maxStay?: number;
          stopSell: boolean;
          closedToArrival?: boolean;
          closedToDeparture?: boolean;
          sync: SyncState;
        }>;
      }>;
    }>;
  }>;
}
export interface InventoryProperty {
  id: string;
  title: string;
  kind: PropertyKind;
  state: string;
  currency: string;
  timezone: string;
  city: string | null;
  channels: string[];
  roomTypes: Array<{
    id: string;
    title: string;
    units: number;
    ratePlans: Array<{ id: string; title: string; derivedFrom: string | null }>;
  }>;
}
export interface ReservationSummary {
  id: string;
  code: string | null;
  propertyId: string;
  property: string;
  channel: string | null;
  status: string;
  arrival: string;
  departure: string;
  nights: number;
  guest: string;
  adults: number;
  children: number;
  currency: string;
  totalMinor: number;
  balanceMinor: number;
  unit: string | null;
}
export interface ReservationQuery {
  view?: string;
  propertyId?: string;
  dateType?: "arrival" | "departure" | "stay" | "booked";
  from?: string;
  to?: string;
  status?: "new" | "modified" | "cancelled" | "active";
  q?: string;
  limit?: number;
  offset?: number;
}
export interface DirectReservationInput {
  propertyId: string;
  roomTypeId: string;
  ratePlanId: string;
  /** First night. */
  arrivalDate: string;
  /** Check-out day. */
  departureDate: string;
  adults: number;
  children?: number;
  /** First name and surname. */
  guestName: string;
  email?: string;
  phone?: string;
  language?: string;
  /** Overrides the rate plan's price, minor units. */
  totalMinor?: number;
  note?: string;
  /** The payment rules ask the guest for the money on their days, by a payment link. */
  askByRules?: boolean;
}
export type StayExtraKind = "early_check_in" | "late_check_out" | "extra_night" | "extra";
/** Something that was asked for or agreed on top of a stay. */
export interface StayExtra {
  id: string;
  /** In words: "check-out by 13:00 on Tue 13 Oct". */
  what: string;
  kind: StayExtraKind;
  state: string;
  /** Taxes included. */
  priceMinor: number;
  currency: string;
  askedAt: string;
  /** The channel the money is asked for on, when it is not charged here. */
  paidOn?: string;
}
/** What the calendar allows for a stay right now, or what is in the way. */
export type StayOffer =
  | { kind: "early_check_in" | "late_check_out" | "extra_night"; possible: false; because: string }
  | {
      kind: "early_check_in" | "late_check_out";
      possible: true;
      choices: Array<{ day: string; time: string; priceMinor: number }>;
    }
  | {
      kind: "extra_night";
      possible: true;
      choices: Array<{
        side: "before" | "after";
        nights: number;
        arrival: string;
        departure: string;
        priceMinor: number;
        usualPriceMinor: number;
      }>;
    };
export interface StayExtras {
  reservationId: string;
  propertyId: string;
  currency: string;
  channel: string;
  offers: StayOffer[];
  /** The host's own extras, priced for this stay. */
  ownExtras: Array<{ extraId: string; name: string; priceMinor: number }>;
  extras: StayExtra[];
}
export type StayExtraInput = {
  propertyId: string;
  /** Another price than the usual one, taxes included; 0 gives it for free. */
  priceMinor?: number;
  /** Sends the guest a message in their language, unless false. */
  tellGuest?: boolean;
} & (
  | { kind: "early_check_in" | "late_check_out"; time: string }
  | { kind: "extra_night"; side: "before" | "after"; nights?: number }
  | { kind: "extra"; extraId: string; quantity?: number }
);
export interface ExtraRequest extends StayExtra {
  reservationId: string;
  propertyId: string;
  listing: string;
  guest: string;
  arrival: string;
  departure: string;
  /** Whether a yes could be kept right now; otherwise `because` says what is in the way. */
  possible: boolean;
  because?: string;
  /** Hours that would still do. */
  stillPossible?: string[];
}
/** One payment a guest was asked for, or that a payment rule will ask for on its day. */
export interface StayPayment {
  id: string;
  for: string;
  amountMinor: number;
  state: string;
  /** The day a payment rule asks for it. */
  dueOn: string | null;
  sentOn: string | null;
  openedOn: string | null;
  remindedOn: string | null;
  /** The day of the one reminder that is still to come. */
  remindsOn: string | null;
  paidOn: string | null;
}
export interface StayPayments {
  reservationId: string;
  propertyId: string;
  currency: string;
  /** What the guest still owes on the bill. */
  openMinor: number;
  payments: StayPayment[];
}
export interface PaymentRequestInput {
  propertyId: string;
  /** Leave out for everything that is open; the link then follows the bill. */
  amountMinor?: number;
  /** What it is for; the guest reads it. Needed with `addToBill`. */
  label?: string;
  /** It is not on the bill yet: adds it as a charge. */
  addToBill?: boolean;
  /** One reminder after three days; on unless switched off. */
  remind?: boolean;
  /** Writes to the guest in their language. Without it, pass the address on yourself. */
  send?: boolean;
  /** A line of your own in that message. */
  note?: string;
}
export interface PaymentLink {
  id: string;
  reservationId: string;
  url: string;
  amountMinor: number;
  currency: string;
  sent: boolean;
}
export interface WaitingPayment {
  id: string;
  reservationId: string;
  reference: string;
  propertyId: string;
  property: string;
  for: string;
  amountMinor: number;
  currency: string;
  sentAt: string | null;
  openedAt: string | null;
  remindedAt: string | null;
}
/** One clean of a home, and how far whoever does it is. */
export interface Clean {
  id: string;
  propertyId: string;
  home: string;
  date: string;
  from: string;
  /** Null when no guests arrive that day. */
  until: string | null;
  /** departure, changeover, mid_stay, deep, inspection or linen. */
  kind: string;
  guestsArriveThatDay: boolean;
  /** In words, such as "nobody is down for it" or "they said yes". */
  status: string;
  cleaner: { id: string; name: string | null } | null;
  /** Who was asked and said no. */
  cannot: Array<{ name: string; why: string | null }>;
  guestsLeftAt: string | null;
  photos: number;
  note: string | null;
}
export interface Cleaner {
  id: string;
  name: string;
  /** Has an account; the others have a personal link. */
  member?: true;
  language?: string;
  linkOpenedAt?: string | null;
  cleansInTwoWeeks?: number;
  finished?: Array<{ month: string; n: number }>;
}
export interface CleanedHome {
  propertyId: string;
  home: string;
  cleaner: { id: string; name: string | null } | null;
  cleansWithNobody: number;
  wayInWrittenDown: boolean;
}
/** A price for one guest behind a link. */
export interface StayQuote {
  id: string;
  propertyId: string;
  home: string;
  guest: string;
  arrivalDate: string;
  departureDate: string;
  guests: number;
  totalMinor: number;
  currency: string;
  /** "waiting for the guest", "booked", "taken back by the host", "its time is up" or "somebody else has the dates". */
  state: string;
  goodUntil: string;
  datesKeptFree: boolean;
  sentAt: string | null;
  openedAt: string | null;
  bookedAt: string | null;
  reservationId: string | null;
}
export interface StayQuoteInput {
  propertyId: string;
  ratePlanId: string;
  arrivalDate: string;
  departureDate: string;
  adults: number;
  children?: number;
  /** So many percent less than the listing's own direct price. */
  percentOff?: number;
  /** What all the nights cost together, before taxes and extras; beats `percentOff`. */
  nightsMinor?: number;
  /** By the names the listing sells them under. */
  extras?: Array<{ name: string; quantity?: number; free?: boolean }>;
  /** Paid when they book, 0 to 100; leave out for what the listing always asks for. */
  payNowPercent?: number;
  firstName: string;
  surname?: string;
  email?: string;
  phone?: string;
  language?: "en" | "fr" | "es" | "pt" | "ar";
  /** Your own words above the offer. */
  message?: string;
  /** 3 unless given; 0 is until tonight. */
  goodForDays?: number;
  /** Closes the nights on every channel meanwhile; on unless switched off. */
  keepDatesFree?: boolean;
  remind?: boolean;
  /** Writes to the guest in their language. Without it, pass the address on yourself. */
  send?: boolean;
}
export interface MadeQuote {
  quoteId: string;
  url: string | null;
  sent: boolean;
  totalMinor: number;
  payWhenBookingMinor: number;
  currency: string;
  /** What the listing's booking site asks for the same nights right now; null when it is off or would not sell them. */
  bookingSiteAsksMinor: number | null;
  goodUntil: string;
  datesKeptFree: boolean;
}
/** Somebody whose answers are not complete: which ones, never what was answered. */
export interface MissingAnswers {
  guest: string;
  answers: string[] | "not begun yet";
}
export type RegistrationState =
  | "late"
  | "changed_since_sent"
  | "ready_to_send"
  | "answers_missing"
  | "not_arrived_yet"
  | "to_print_and_sign"
  | "sent"
  | "nobody_to_report";
export interface CheckIn {
  reservationId: string;
  propertyId: string;
  listing: string;
  guest: string;
  channel: string;
  arrival: string;
  departure: string;
  done: boolean;
  completedAt: string | null;
  asked: Array<{ what: string; done: boolean }>;
  guestsComing: number;
  /** HH:MM where the listing is. */
  arrivalTime: string | null;
  arrivalTimeNotKnownYet?: true;
  stillMissing: MissingAnswers[];
  notAskedBecauseOfAirbnb?: string[];
  /** The door code and every message that says how to get in wait for the check-in. */
  wayInWaits: boolean;
  letInByTheTeam: boolean;
  linkSentAt: string | null;
  canSendLink: boolean;
  /** Why the guest cannot be asked, or does not have to be. */
  because?: string;
  registration: {
    authority: string;
    state: RegistrationState;
    guests: number;
    dueAt?: string;
    /** The same moment in words, where the listing is. */
    dueBy?: string;
    sentAt: string | null;
  } | null;
}
export interface Registration {
  reservationId: string;
  propertyId: string;
  listing: string;
  guest: string;
  arrival: string;
  state: RegistrationState;
  guests: number;
  dueAt?: string;
  dueBy?: string;
  inFile: boolean;
  /** The authority's upload no longer takes this one. */
  typeByHand?: string;
  stillMissing: MissingAnswers[];
  linkSentAt: string | null;
  sentAt: string | null;
  /** For `registrations.markSent`: a change afterwards brings the stay back to the list. */
  version: string;
}
export interface RegistrationUnit {
  authority: string;
  /** Where the host uploads the file. */
  page: string | null;
  listings: Array<{ propertyId: string; listing: string }>;
  numbersMissing?: string;
  fileNumber: number | null;
  /** Download it with a key that holds `booking:read_pii`; null while nothing is ready. */
  file: string | null;
  stays: Registration[];
}
export interface ConversationSummary {
  id: string;
  propertyId: string;
  property: string;
  channel: string;
  guest: string;
  language: string | null;
  kind: "booking" | "inquiry";
  state: string;
  unread: number;
  lastMessage: string;
  lastMessageAt: string | null;
  replyDueAt: string | null;
  /** The inbox autopilot: an answer goes out by itself, or a draft waits for a person. */
  autopilot?: "waiting" | "ready";
  reservationId: string | null;
  arrival: string | null;
  departure: string | null;
}
export interface Conversation {
  id: string;
  propertyId: string;
  property: string;
  channel: string;
  guest: string;
  language: string | null;
  state: string;
  reservation: Record<string, unknown> | null;
  /** What the inbox autopilot made of the message that waits for an answer. */
  autopilot:
    | {
        outcome: string;
        /** When its answer goes out by itself; `null` when it does not. */
        sendsAt: string | null;
        because: string[];
        /** In the host's own words. */
        draft: string | null;
        draftCoversEverything: boolean;
        draftFrom: string | null;
        pausedUntil?: string;
      }
    | { pausedUntil: string }
    | null;
  messages: Array<{
    id: string;
    at: string;
    from: "guest" | "staff" | "automation" | "system" | "note";
    author: string | null;
    text: string;
    delivery?: string;
  }>;
}
/** off; draft: a person sends what it wrote; send: it answers on its own. */
export type AutopilotMode = "off" | "draft" | "send";
export interface AutopilotListing {
  propertyId: string;
  listing: string;
  mode: AutopilotMode;
  /** Set for this listing alone; otherwise it follows the mode for all. */
  ownMode: boolean;
}
export interface Autopilot {
  mode: AutopilotMode;
  waitMinutes: number;
  hours: { from: string; to: string } | null;
  /** What the host's rules keep for people. */
  leftToTheTeam: string[];
  days: number;
  counts: {
    answeredOnItsOwn: number;
    draftsTheTeamSent: number;
    leftToTheTeam: number;
    onlyThanks: number;
    markedWrong: number;
  };
  lastDrafts: { sent: number; withoutChanges: number };
  /** Asked by guests, answered nowhere in the guide. */
  writtenNowhere: Array<{
    about: string;
    asked: number;
    listings: Array<{ propertyId: string; listing: string; page: string }>;
  }>;
  listings: Array<
    AutopilotListing & { stopped: boolean; guideLanguages: string[]; cannotAnswer: string[] }
  >;
  messages: Array<{
    conversationId: string;
    propertyId: string;
    listing: string;
    guest: string | null;
    at: string;
    message: string;
    outcome: string;
    because: string[];
    answeredFrom: string | null;
    markedWrong?: boolean;
  }>;
}
export interface Review {
  id: string;
  propertyId: string;
  property: string;
  channel: string;
  /** Out of 10. */
  rating: number;
  guest: string;
  text: string;
  receivedAt: string;
  canReply: boolean;
  replyDueAt: string | null;
  reply: { body: string; deliveryState: string; sentAt: string | null } | null;
  reservationId: string | null;
}
export type PricingMode = "off" | "suggest" | "automatic";
export interface PricedListing {
  propertyId: string;
  ratePlanId: string;
  listing: string;
  currency: string;
  mode: PricingMode;
}
export type OpportunityKind =
  | "blocked_nights"
  | "closed_nights"
  | "smart_prices"
  | "behind_others"
  | "balance_due"
  | "no_price"
  | "reviews"
  | "missing_channel"
  | "no_guide";
export interface Opportunity {
  /** Stays the same for as long as it is the same thing. */
  key: string;
  kind: OpportunityKind;
  group: "nights" | "prices" | "money" | "listing";
  propertyId: string;
  listing: string;
  summary: string;
  nights?: string;
  /** Never a forecast: what the nights ask, what is owed, or a difference between two figures. */
  value: { minor: number; currency: string; meaning: string } | null;
  /** The night, arrival or closing date it is about. */
  before: string | null;
  canApply: boolean;
  /** Where a person decides, when there is no button for it. */
  page?: string;
}
export interface PriceSuggestions {
  listings: Array<
    PricedListing & {
      nightsToChange: number;
      nights: Array<{
        night: string;
        priceNowMinor: number | null;
        smartPriceMinor: number;
        minStayNow?: number;
        minStay?: number;
        reason: string;
      }>;
    }
  >;
  /** Listings with suggestions that did not fit in this answer: ask per property. */
  moreListings: number;
  modes: Record<PricingMode, number>;
}
export interface PriceExplanation extends PricedListing {
  night: string;
  status: "open" | "booked" | "blocked" | "closed";
  priceNowMinor: number | null;
  smartPriceMinor: number;
  keptAtHandTypedPrice: boolean;
  minStayNow: number;
  suggestedMinStay: number | null;
  /** The amounts of the used steps add up to `smartPriceMinor`. */
  sum: Array<{
    step: string;
    detail?: string;
    percent: number;
    amountMinor: number;
    used: boolean;
  }>;
}
/** Who or what changed one night, the last change first. */
export interface PriceHistory {
  propertyId: string;
  ratePlanId: string;
  listing: string;
  ratePlan: string;
  /** The rate plan this one's prices follow; they are changed there. */
  followsRatePlan: string | null;
  night: string;
  currency: string;
  priceNowMinor: number | null;
  lastSetAt: string | null;
  changes: Array<{
    at: string;
    who: string;
    /** One sentence for each value that moved. */
    changed: string[];
    priceBeforeMinor?: number | null;
    priceAfterMinor?: number | null;
    partOfAChangeOf?: { nights: number; firstNight: string; lastNight: string };
  }>;
  olderChangesExist: boolean;
}
export interface SmartPricingInput {
  propertyId: string;
  /** Omit for every base rate plan of the property. */
  ratePlanId?: string;
  mode?: PricingMode;
  baseMinor?: number;
  minMinor?: number;
  maxMinor?: number;
  goal?: "fill" | "balanced" | "rate";
}
export type PricedChannel = "airbnb" | "booking_com" | "vrbo" | "expedia";
export interface PriceOnChannel {
  channel: PricedChannel;
  markupPercent: number;
  /** For a typical night; missing while the channel's fee is not known. */
  guestPaysMinor?: number;
  channelKeepsMinor?: number;
  hostKeepsMinor?: number;
  /** `unconfirmed` was typed before prices could be sent: it is not sent until it is set again. */
  status: "none" | "on" | "sending" | "refused" | "waits" | "unconfirmed";
  since?: string;
  problem?: string;
}
export interface ChannelPrices {
  channels: Array<{
    channel: PricedChannel;
    name: string;
    listings: number;
    keepsPercent: number | null;
    source: string;
    /** The fee is taken from the raised price, so this is more than the fee. */
    markupThatCoversIt: number | null;
  }>;
  listings: Array<{
    propertyId: string;
    listing: string;
    currency: string;
    typicalNightMinor: number | null;
    channels: PriceOnChannel[];
  }>;
}
/** The iCal calendar of a site that has no connection, read every ten minutes. */
export interface CalendarLink {
  id: string;
  propertyId: string;
  roomTypeId: string;
  listing: string;
  site: string;
  status: string;
  problem?: string;
  /** When their bookings last closed nights here. */
  weLastReadTheirs: string | null;
  /** Null until `ourAddress` is pasted on that site: it cannot know about bookings from here. */
  theyLastReadOurs: string | null;
  staysAhead: number;
  closedAhead: number;
  doubleBooked: number;
  ourAddress: string | null;
  /** The site has a real connection for this listing: the link adds nothing. */
  alsoConnectedAsChannel?: true;
}
export interface CalendarLinkInput {
  propertyId: string;
  /** Needed when the property has more than one listing. */
  roomTypeId?: string;
  address: string;
  name?: string;
  /** Also close nights the host closed there. Default true. */
  takeClosed?: boolean;
}
/** Nights in a row, both ends included. */
export interface NightSpan {
  from: string;
  to: string;
}
export interface CombinedListings {
  combined: Array<{
    listingId: string;
    listing: string;
    parts: Array<{ listingId: string; listing: string; rooms: number; ofRooms: number }>;
  }>;
  listings: Array<{
    listingId: string;
    propertyId: string;
    listing: string;
    address: string;
    sleeps: number;
    rooms: number;
  }>;
}
export interface CombinedChange {
  saved: boolean;
  closes: Array<{ listing: string; nights: NightSpan[] }>;
  opens: Array<{ listing: string; nights: NightSpan[] }>;
  /** Stays that already want the same beds. */
  doubleBookings: Array<{ title: string; from: string; to: string; stays: number }>;
}
export interface DoubleBookings {
  doubleBookings: Array<{
    listing: string;
    propertyId: string;
    from: string;
    to: string;
    roomsMissing: number;
    leftAsItIs: boolean;
    stays: Array<{
      kind: "reservation" | "other site" | "closed nights";
      reservationId?: string;
      guest?: string;
      bookedOn?: string | null;
      paidMinor?: number | null;
      currency?: string;
      says?: string;
      reason?: string;
      listing: string;
      arrival: string;
      departure: string;
      since: string;
      cameLast: boolean;
    }>;
    /** The host's other homes that are free for whoever came last. */
    freeInstead: Array<{
      listing: string;
      propertyId: string;
      roomTypeId: string;
      city: string | null;
      sleeps: number;
      priceMinor: number | null;
      currency: string;
    }>;
    keptFree: Array<{ listing: string; from: string; to: string }>;
  }>;
}
export interface Today {
  today: string;
  arrivals: Array<{
    reservationId: string;
    guest: string;
    property: string;
    channel: string | null;
    nights: number;
    unit: string | null;
  }>;
  departures: Today["arrivals"];
  inHouse: number;
  needsYou: {
    conversationsWaiting: number;
    conversationsPastDue: number;
    reservationsChanged: number;
    reservationsUnmapped: number;
    nightsRefusedByChannel: number;
    /** Stays whose guests an authority has to hear of now, late ones included. */
    staysToReport?: number;
  };
}

const strings = (q: object): Record<string, string | undefined> =>
  Object.fromEntries(
    Object.entries(q).map(([k, v]) => [k, v === undefined ? undefined : String(v)]),
  );

export function createClient(opts: ClientOptions) {
  const f = opts.fetch ?? fetch;
  async function call<T>(
    method: string,
    path: string,
    body?: unknown,
    query?: Record<string, string | string[] | undefined>,
  ): Promise<T> {
    const url = new URL(path, opts.baseUrl);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v === undefined) continue;
      for (const x of Array.isArray(v) ? v : [v]) url.searchParams.append(k, x);
    }
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    if (opts.orgId && !opts.token?.startsWith("otab_")) headers["x-pms-org"] = opts.orgId;
    const res = await f(url, {
      method,
      headers,
      credentials: "include",
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    const data = text ? (JSON.parse(text) as unknown) : null;
    if (!res.ok && res.status !== 409)
      throw new ApiError(res.status, (data as Problem | null) ?? { status: res.status });
    return data as T;
  }
  return {
    properties: {
      list: () => call<PropertySummary[]>("GET", "/api/v1/properties"),
      create: (input: PropertyInput) => call<PropertySummary>("POST", "/api/v1/properties", input),
      /** Every property with its room types and rate plans: the ids the other calls take. */
      inventory: () => call<InventoryProperty[]>("GET", "/api/v1/properties/inventory"),
      /** Listings that are the same rooms, sold whole and in parts. */
      combined: () => call<CombinedListings>("GET", "/api/v1/properties/combined"),
      /** `parts` replaces what was there; with `previewOnly` nothing is saved. */
      combine: (input: {
        listingId: string;
        parts: Array<{ listingId: string; rooms?: number }>;
        previewOnly?: boolean;
      }) => call<CombinedChange>("PUT", "/api/v1/properties/combined", input),
    },
    today: () => call<Today>("GET", "/api/v1/today"),
    reservations: {
      list: (q: ReservationQuery = {}) =>
        call<{ today: string; total: number; reservations: ReservationSummary[] }>(
          "GET",
          "/api/v1/reservations",
          undefined,
          strings(q),
        ),
      get: (id: string) => call<Record<string, unknown>>("GET", `/api/v1/reservations/${id}`),
      create: (input: DirectReservationInput) =>
        call<{ reservationId: string; status: string }>("POST", "/api/v1/reservations", input),
      cancel: (id: string, propertyId: string) =>
        call<{
          reservationId: string;
          status: string;
          cancellationFeeMinor: number;
          /** What the guest is owed. Nothing was sent: a person does that on the reservation page. */
          toGiveBackMinor: number;
          currency: string;
        }>("POST", `/api/v1/reservations/${id}/cancel`, { propertyId }),
      /** Stays that want the same bed right now, and where whoever came last could sleep. */
      doubleBookings: () => call<DoubleBookings>("GET", "/api/v1/reservations/double-bookings"),
      /** Earlier hours, later hours, extra nights: what is possible and its price, or why not. */
      extras: (id: string) => call<StayExtras>("GET", `/api/v1/reservations/${id}/extras`),
      /** Moves the clean, the door code and the bill, and tells the guest. */
      addExtra: (id: string, input: StayExtraInput) =>
        call<StayExtra>("POST", `/api/v1/reservations/${id}/extras`, input),
      /** Links that asked for money, paid ones too, and the instalments that ask by themselves. */
      payments: (id: string) =>
        call<StayPayments>("GET", "/api/v1/payment-requests", undefined, { reservationId: id }),
      /** A link for everything that is open, a part of it, or something new on the bill. */
      requestPayment: (id: string, input: PaymentRequestInput) =>
        call<PaymentLink>("POST", `/api/v1/reservations/${id}/payment-requests`, input),
      /** The online check-in: what is done, what is missing and whether the door code waits. */
      checkIn: (id: string) => call<CheckIn>("GET", `/api/v1/reservations/${id}/check-in`),
      /** Writes to the guest in their language, with their own link. */
      sendCheckInLink: (id: string, propertyId: string) =>
        call<{ messageId: string; text: string }>(
          "POST",
          `/api/v1/reservations/${id}/check-in/link`,
          { propertyId },
        ),
      /** Gives out the door code without the rest of the check-in; `yes: false` takes it back. */
      letIn: (id: string, propertyId: string, yes = true) =>
        call<CheckIn>("POST", `/api/v1/reservations/${id}/check-in/let-in`, { propertyId, yes }),
    },
    /** Guests SIBA, SES.HOSPEDAJES, Alloggiati Web or a French police form want to hear of. */
    registrations: {
      list: () =>
        call<{
          late: number;
          ready: number;
          waitingForAnswers: number;
          units: RegistrationUnit[];
        }>("GET", "/api/v1/registrations"),
      /** Keeps the record; it reports nobody by itself. */
      markSent: (
        id: string,
        input: { propertyId: string; sent?: boolean; version?: string; fileNumber?: number },
      ) => call<CheckIn["registration"]>("POST", `/api/v1/reservations/${id}/registration`, input),
    },
    /** What guests asked to add to their stay and nobody answered yet. */
    extras: {
      requests: () => call<{ total: number; requests: ExtraRequest[] }>("GET", "/api/v1/extras"),
      answer: (requestId: string, propertyId: string, yes: boolean) =>
        call<StayExtra>("POST", `/api/v1/extras/${requestId}/answer`, { propertyId, yes }),
    },
    payments: {
      /** Links that guests were sent and did not pay yet, the longest waiting first. */
      waiting: () => call<{ payments: WaitingPayment[] }>("GET", "/api/v1/payment-requests"),
    },
    quotes: {
      /** Those that wait for an answer, the one that ends next first; `all` also shows the rest. */
      list: (q: { show?: "waiting" | "all"; propertyId?: string } = {}) =>
        call<{ quotes: StayQuote[] }>("GET", "/api/v1/quotes", undefined, strings(q)),
      /** A price for one guest. Refused with `taken` when a night is gone; the detail names free homes. */
      create: (input: StayQuoteInput) => call<MadeQuote>("POST", "/api/v1/quotes", input),
      /** More time, the same email again, taking it back, or booking it for the guest. */
      update: (
        id: string,
        propertyId: string,
        step:
          | { action: "extend"; days?: number }
          | { action: "send_again" | "withdraw" }
          | { action: "book"; confirmEmail?: boolean },
      ) =>
        call<{
          quoteId: string;
          state: string;
          goodUntil: string;
          datesKeptFree: boolean;
          reservationId: string | null;
        }>("POST", `/api/v1/quotes/${id}`, { propertyId, ...step }),
    },
    cleans: {
      /** What has to be cleaned, today and the six days after it unless you say otherwise. */
      list: (
        q: { from?: string; until?: string; propertyId?: string; show?: "all" | "nobody" } = {},
      ) =>
        call<{ from: string; until: string; cleans: Clean[] }>(
          "GET",
          "/api/v1/cleans",
          undefined,
          strings(q),
        ),
      /** Gives a clean to somebody or to `nobody`; whoever has it now and had it before is told. */
      assign: (id: string, propertyId: string, cleanerId: string, note?: string) =>
        call<{ clean: Clean }>("POST", `/api/v1/cleans/${id}`, {
          propertyId,
          cleanerId,
          ...(note === undefined ? {} : { note }),
        }),
      /** Everybody a clean can be given to, and who cleans which home as a rule. */
      cleaners: () =>
        call<{ cleaners: Cleaner[]; homes: CleanedHome[] }>("GET", "/api/v1/cleaners"),
    },
    conversations: {
      list: (q: { filter?: string; propertyId?: string; q?: string; limit?: number } = {}) =>
        call<{ filter: string; total: number; conversations: ConversationSummary[] }>(
          "GET",
          "/api/v1/conversations",
          undefined,
          strings(q),
        ),
      get: (id: string) => call<Conversation>("GET", `/api/v1/conversations/${id}`),
      /** Sent to the guest through the channel they wrote on, or by email for a direct booking. */
      send: (id: string, propertyId: string, text: string) =>
        call<{ messageId: string; delivery: string }>(
          "POST",
          `/api/v1/conversations/${id}/messages`,
          { propertyId, text },
        ),
      note: (id: string, propertyId: string, text: string) =>
        call<{ noteId: string }>("POST", `/api/v1/conversations/${id}/notes`, { propertyId, text }),
    },
    /** The inbox autopilot: answers guests from the host's own guide, and says why when it does not. */
    autopilot: {
      get: (q: { messages?: number } = {}) =>
        call<Autopilot>("GET", "/api/v1/autopilot", undefined, strings(q)),
      /** Every listing without a mode of its own, or one listing; `same` follows the others again. */
      set: (input: { mode: AutopilotMode | "same"; propertyId?: string }) =>
        call<{ mode: AutopilotMode; waitMinutes: number; listings: AutopilotListing[] }>(
          "PUT",
          "/api/v1/autopilot",
          input,
        ),
    },
    reviews: {
      list: (q: { filter?: "all" | "needs_reply"; propertyId?: string; maxRating?: number } = {}) =>
        call<{ total: number; reviews: Review[] }>("GET", "/api/v1/reviews", undefined, strings(q)),
      reply: (id: string, propertyId: string, text: string) =>
        call<{ responseId: string; delivery: string }>("POST", `/api/v1/reviews/${id}/reply`, {
          propertyId,
          text,
        }),
    },
    channels: {
      list: () => call<Array<Record<string, unknown>>>("GET", "/api/v1/channels"),
      /** Sites without a connection, linked by their iCal calendar. */
      calendars: (q: { propertyId?: string } = {}) =>
        call<{
          everyMinutes: number;
          links: CalendarLink[];
          listings: Array<{ propertyId: string; roomTypeId: string; listing: string }>;
        }>("GET", "/api/v1/channels/calendars", undefined, strings(q)),
      /** Reads the calendar at once; the answer has the address to paste on the other site. */
      linkCalendar: (input: CalendarLinkInput) =>
        call<CalendarLink & { note: string }>("POST", "/api/v1/channels/calendars", input),
    },
    syncHealth: () => call<Record<string, unknown>>("GET", "/api/v1/sync-health"),
    ari: {
      /** Night by night, both ends included, at most 62 nights. */
      calendar: (q: { propertyId?: string; firstNight: string; lastNight: string }) =>
        call<Calendar>("GET", "/api/v1/ari/calendar", undefined, q),
      /** The nightly price, in minor units, on every connected channel. */
      setPrices: (input: NightRange & { priceMinor: number }) =>
        call<NightsResult>("PUT", "/api/v1/ari/prices", input),
      /** Open (sell) or close (stop-sell) nights on every connected channel. */
      setAvailability: (input: NightRange & { open: boolean }) =>
        call<NightsResult>("PUT", "/api/v1/ari/availability", input),
      setMinStay: (input: NightRange & { minStay: number }) =>
        call<NightsResult>("PUT", "/api/v1/ari/min-stay", input),
      grid: (q: { from: string; to: string; propertyIds?: string[]; groupId?: string }) =>
        call<Grid>("GET", "/api/v1/ari/grid", undefined, {
          from: q.from,
          to: q.to,
          propertyId: q.propertyIds,
          groupId: q.groupId,
        }),
      editRates: (input: { propertyId: string; edits: Array<CellEdit<{ rate: number }>> }) =>
        call<EditResult>("PATCH", "/api/v1/ari/rates", input),
      editRestrictions: (input: {
        propertyId: string;
        edits: Array<CellEdit<Omit<RestrictionValues, "rate">>>;
      }) => call<EditResult>("PATCH", "/api/v1/ari/restrictions", input),
      bulk: (input: BulkRequest) => call<BulkResult>("POST", "/api/v1/ari/bulk", input),
      undo: (operationId: string, propertyId: string) =>
        call<{ cellCount: number; redoId: string }>(
          "POST",
          `/api/v1/ari/bulk/${operationId}/undo`,
          undefined,
          { propertyId },
        ),
    },
    /** Smart pricing: what it would change and why, applying it, and its main settings. */
    pricing: {
      suggestions: (q: { propertyId?: string; days?: number; limit?: number } = {}) =>
        call<PriceSuggestions>("GET", "/api/v1/pricing/suggestions", undefined, strings(q)),
      explain: (q: { propertyId: string; ratePlanId?: string; night: string }) =>
        call<PriceExplanation>("GET", "/api/v1/pricing/explain", undefined, q),
      /** Who or what changed a night, and what it was before. Kept for thirteen months. */
      history: (q: { propertyId: string; ratePlanId?: string; night: string }) =>
        call<PriceHistory>("GET", "/api/v1/ari/history", undefined, q),
      /** Omit `nights` for every suggested night; `undoId` goes to `ari.undo`. */
      apply: (input: { propertyId: string; ratePlanId?: string; nights?: string[] }) =>
        call<{
          listings: Array<
            PricedListing & {
              nightsChanged: number;
              nightsKeptAtHandTypedPrice: number;
              nightsHeldByPriceLimits: number;
              undoId: string | null;
            }
          >;
        }>("POST", "/api/v1/pricing/suggestions/apply", input),
      set: (input: SmartPricingInput) =>
        call<{
          listings: Array<
            PricedListing & {
              baseMinor: number | null;
              minMinor: number | null;
              maxMinor: number | null;
              nightsChanged: number;
              nightsToReview: number;
              undoId: string | null;
            }
          >;
        }>("PUT", "/api/v1/pricing/smart", input),
      /** What each channel keeps, what is added there, and what is left of a typical night. */
      channels: (q: { propertyId?: string } = {}) =>
        call<ChannelPrices>("GET", "/api/v1/pricing/channels", undefined, strings(q)),
      /** Percent added to every price of one listing on one channel; 0 adds nothing. */
      setChannelMarkup: (input: {
        propertyId: string;
        channel: PricedChannel;
        markupPercent: number;
      }) =>
        call<
          PriceOnChannel & {
            propertyId: string;
            listing: string;
            currency: string;
            typicalNightMinor: number | null;
            note: string;
          }
        >("PUT", "/api/v1/pricing/channels", input),
    },
    /** What is worth fixing today, with what each thing is worth, and the fix itself. */
    opportunities: {
      list: (q: { propertyId?: string; kind?: OpportunityKind; limit?: number } = {}) =>
        call<{ total: number; opportunities: Opportunity[] }>(
          "GET",
          "/api/v1/opportunities",
          undefined,
          strings(q),
        ),
      /** For the ones with `canApply`; each `undoIds` entry goes to `ari.undo`. */
      apply: (propertyId: string, keys: string[]) =>
        call<{ fixed: number; nightsChanged: number; alreadyGone: number; undoIds: string[] }>(
          "POST",
          "/api/v1/opportunities/apply",
          { propertyId, keys },
        ),
      /** Off the list for a week, or for good. Nothing in the calendar changes. */
      dismiss: (propertyId: string, keys: string[], forGood = false) =>
        call<{ aside: number }>("POST", "/api/v1/opportunities/dismiss", {
          propertyId,
          keys,
          forGood,
        }),
    },
    openapi: () => call<Record<string, unknown>>("GET", "/api/v1/openapi.json"),
  };
}

export type Client = ReturnType<typeof createClient>;

export {
  signPluginDelivery,
  verifyPluginDelivery,
  type PluginEvent,
  type PluginManifest,
  type PluginDeliveryHeaders,
} from "./plugins.js";
