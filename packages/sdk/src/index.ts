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
  /** In minor units of the property's currency. */
  rate?: number;
  /** Fewest nights; null takes the minimum away. */
  minStay?: number | null;
  minStayArrival?: number | null;
  minStayThrough?: number | null;
  /** Most nights; null takes the maximum away and reads back as 0. */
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
  /** null takes it away, and so does a maximum of 0 */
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
  /** The last night there may be a change on; left out, the last one the property has. */
  horizonEnd?: string;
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

export type FeeKind = "cleaning" | "linen" | "pet" | "extra_guest" | "other";

/** Something every direct stay pays on top of its nights. */
export interface Fee {
  /** Omit for a new fee. */
  id?: string;
  kind: FeeKind;
  /** Only for `other`: what the guest reads. */
  name?: string;
  amountMinor: number;
  /** A pet fee is for each pet, an extra-guest fee for each guest above `includedGuests`. */
  per?: "stay" | "night" | "guest" | "guest_night";
  includedGuests?: number;
  minNights?: number | null;
  maxNights?: number | null;
}

/** A stay gets one discount: the largest it has earned. */
export interface StayDiscounts {
  weeklyPercent: number | null;
  monthlyPercent: number | null;
  earlyBirdPercent: number | null;
  earlyBirdDays: number;
  lastMinutePercent: number | null;
  lastMinuteDays: number;
}

export interface StayTaxes {
  vatPercent: number | null;
  vatIncluded: boolean;
  cityTaxPerAdultNightMinor: number | null;
  cityTaxMaxNights: number | null;
}

export type SalesChannel = "airbnb" | "booking_com" | "vrbo" | "expedia";

/** What a channel adds to the nightly prices for its own guests. */
export interface ChannelMarkup {
  channel: SalesChannel;
  markupPercent: number;
  /** `not_sent`: set here, but the channel was never told; `when_activated`: it goes along with the first prices. */
  status: "not_connected" | "when_activated" | "not_sent" | "sending" | "in_force" | "refused";
  error?: string;
  /** What guests there pay on top now, while the channel goes by another figure. */
  addsNowPercent?: number;
  /** The share of its bookings the channel kept over the last 12 months, once there are a few. */
  keepsPercent?: number;
  /** The markup that leaves the host the calendar's whole price after that share. */
  coveringPercent?: number;
}

/** What a direct stay costs besides its nights at one property. */
export interface PlaceCharges {
  propertyId: string;
  property: string;
  currency: string;
  fees: Fee[];
  discounts: StayDiscounts;
  taxes: StayTaxes;
  /** `own`: Airbnb keeps the fees set there. Null when the property has no Airbnb listing. */
  airbnb: {
    listingActive: boolean;
    charges: "own" | "sending" | "same" | "refused";
    error?: string;
  } | null;
  channels: ChannelMarkup[];
}

/** How late and how far ahead guests may book a property, and what stays free for the host. */
export interface BookingRules {
  /** Whole days between booking and arrival; 0 is the same day. */
  noticeDays: number;
  /** The hour at the property from which today no longer counts; `null` is midnight. */
  noticeUntil: number | null;
  /** How many months ahead a night can be booked; `null` is without a limit. */
  windowMonths: number | null;
  /** Nights that stay free between two stays. */
  gapNights: number;
  /** Rooms of each type that no channel gets; a type always leaves one to them. */
  keepRooms: number;
  /** This many days before the night the channels get those rooms too; `null` is never. */
  releaseDays: number | null;
}
export interface PlaceBookingRules {
  propertyId: string;
  property: string;
  rules: BookingRules;
  /** What a guest can book right now. */
  firstNight: string;
  lastNight: string | null;
  roomsOfLargestType: number;
}
/** Saved only with `confirm`; without it the answer says what the rules would do. */
export interface BookingRulesResult extends PlaceBookingRules {
  saved: boolean;
  /** What was in force: send it again to take a change back. */
  before: BookingRules;
  effect: {
    /** Free room nights guests can no longer book. */
    nightsClosed: { tooLate: number; tooFarAhead: number; betweenStays: number };
    betweenStaysPricedAtMinor: number;
    currency: string;
    nightsOpened: number;
    nightsOffTheChannels: number;
  };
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
      /** Rooms a guest can still book, by night. */
      available: Record<string, number>;
      /** Free rooms the booking rules keep from guests, and why; the host can still book them. */
      heldBack?: Record<
        string,
        { rooms: number; why: "too_late" | "too_far_ahead" | "between_stays" }
      >;
      /** Rooms offered on the host's own site and on no channel. */
      directOnly?: Record<string, number>;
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
    /** The same rooms under other names: selling this closes them, and the other way round. */
    madeOf: Array<{ roomTypeId: string; units: number }>;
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
  /** Empty when no name is on file. */
  guest: string;
  /** For `guests.get`: the same person whichever channel each of their stays came through. */
  guestId: string | null;
  adults: number;
  children: number;
  currency: string;
  /** Everything the guest pays for the stay, fees and taxes inside, whoever collects it. */
  totalMinor: number;
  /** What the guest still has to pay the host; below 0 it is to be given back. */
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
/** What two guests have in common. */
export type SameBy = "guest" | "email" | "phone" | "name";
export interface GuestQuery {
  /** A name or the start of one, an address, a number, a country or a booking code. */
  q?: string;
  /**
   * `returning`: came back at least once. `news`: agreed to offers by e-mail. `noted`: the team
   * wrote something about them. `barred`: the host does not want to host them again.
   */
  show?: "all" | "returning" | "news" | "noted" | "barred";
  sort?: "latest" | "stays" | "nights";
  limit?: number;
  offset?: number;
}
/** One person, whichever channel each of their stays came through. */
export interface GuestSummary {
  id: string;
  /** Empty when no name is on file, or when their data was erased. */
  name: string;
  /** ISO 3166-1 alpha-2. */
  country: string | null;
  language: string | null;
  /** Without cancelled ones and no-shows; stays to come are in it. */
  stays: number;
  staysToCome: number;
  nights: number;
  cancelled: number;
  noShows: number;
  /** One amount per currency: two are never added up. */
  worth: Array<{ currency: string; amountMinor: number }>;
  bookedVia: string[];
  firstArrival: string | null;
  lastLeft: string | null;
  nextArrival: string | null;
  hereNow: boolean;
  properties: string[];
  latestReservationId: string | null;
  /** Out of ten. */
  latestRating: number | null;
  /** The latest one; `guests.get` has them all. */
  note: string | null;
  doNotHostAgain: boolean;
  wantsNews: boolean;
}
export interface GuestStay {
  reservationId: string;
  code: string | null;
  propertyId: string;
  property: string;
  channel: string | null;
  status: string;
  arrival: string;
  departure: string;
  currency: string;
  /** Everything the guest pays for the stay, fees and taxes inside, whoever collects it. */
  totalMinor: number;
  askedFor: string[];
}
/** Why somebody is not wanted back, and how the channels keep them away: a person asks there. */
export interface NotWantedBack {
  since: string;
  by: string | null;
  why: string;
  canBeBlockedOn: Array<{
    reservationId: string;
    code: string;
    channel: string;
    how: string;
    /** Booking.com takes it from the check-in day to a week after check-out. */
    firstDay?: string;
    lastDay?: string;
    possibleNow?: boolean;
  }>;
}
export interface Guest extends Omit<GuestSummary, "doNotHostAgain"> {
  today: string;
  /** Their data was erased then: only the stays are left. */
  erasedAt: string | null;
  doNotHostAgain: NotWantedBack | null;
  notes: Array<{ at: string; by: string | null; text: string; reservationId: string | null }>;
  allStays: GuestStay[];
  /** Missing for a key that may not read reviews. */
  reviews?: Array<{
    at: string;
    channel: string;
    /** Out of ten. */
    rating: number;
    text: string;
    answer: string | null;
    reservationId: string | null;
  }>;
  /** Missing for a key that may not read messages. */
  conversations?: Array<{
    conversationId: string;
    channel: string;
    property: string;
    lastMessageAt: string | null;
    open: boolean;
    unread: number;
  }>;
  agreedToNewsOn: string | null;
  refusedNewsOn: string | null;
  /** Others on file who may be the same person; somebody confirms it on the page at `link`. */
  mayBeTheSameAs: Array<{ id: string; name: string; sameBy: SameBy }>;
  /** The day the host's own rule forgets them, when there is one. */
  keptUntil: string | null;
  link: string;
}
export interface GuestContact {
  guestId: string;
  /** Their own first. One that a channel lent for a stay stops working after it. */
  emails: Array<{ value: string; lentByChannel: boolean }>;
  phones: Array<{ value: string; lentByChannel: boolean }>;
}
export interface DirectStayInput {
  propertyId: string;
  roomTypeId: string;
  ratePlanId: string;
  /** First night. */
  arrivalDate: string;
  /** Check-out day. */
  departureDate: string;
  adults: number;
  children?: number;
  pets?: number;
  /** Everything the guest pays, fees and taxes inside, minor units; omit to follow the price list. */
  totalMinor?: number;
  /** Ids of the charges this guest does not pay (`charges` of a quote), separated by commas. */
  leaveOff?: string;
}
export interface DirectReservationInput extends DirectStayInput {
  /** First name and surname. */
  guestName: string;
  email?: string;
  phone?: string;
  /** The guest on file who books again. */
  guestId?: string;
  /** They are marked as not wanted back, and the host wants this booking anyway. */
  evenIfNotWanted?: boolean;
  language?: string;
  /** Book although it breaks the property's own rules (`ownRules` of a quote). */
  setRulesAside?: boolean;
  /** Email the guest the confirmation and the link to their booking page. */
  sendConfirmation?: boolean;
  /** Email the guest a payment link on the day each amount is due. */
  askForPayments?: boolean;
  /** When the guest is expected, "HH:MM" on the property's clock. */
  expectedAt?: string;
  /** What the guest asked for, a wish per line. */
  askedFor?: string;
  note?: string;
}
/** What a direct stay costs, what the total is made of, and when each amount is due. */
export interface StayPrice {
  currency: string;
  nights: number;
  /** null when the stay cannot be priced. */
  totalMinor: number | null;
  /** The nights before the discount. */
  nightsMinor: number | null;
  discountMinor: number;
  charges: Array<{ id: string; name: string; amountMinor: number; leftOff: boolean }>;
  vatMinor: number;
  /** The prices already contain the VAT. */
  vatIncluded: boolean;
  payments: Array<{ dueOn: string; amountMinor: number; for: string }>;
}
export interface StayQuote extends StayPrice {
  bookable: boolean;
  /** Why it cannot be booked. */
  blocked: string[];
  /** The property's own rules it breaks, which the host may set aside. */
  ownRules: string[];
  /** The linked calendar with a guest on exactly these nights: a reservation for them is that guest's. */
  guestOfLinkedCalendar: { linkedCalendarId: string; site: string } | null;
  /** What the room sleeps, when the party is larger. */
  tooManyGuestsFor: number | null;
}
export interface ConversationSummary extends ConversationReading {
  id: string;
  propertyId: string;
  property: string;
  channel: string;
  /** Empty when no name is on file. */
  guest: string;
  language: string | null;
  kind: "booking" | "inquiry";
  state: string;
  unread: number;
  lastMessage: string;
  lastMessageAt: string | null;
  replyDueAt: string | null;
  reservationId: string | null;
  arrival: string | null;
  departure: string | null;
}
/** What reading the guest's messages says: `asks` names a request ("early_checkin") or a problem ("no_hot_water"). */
export interface ConversationReading {
  needsAnswer: boolean;
  asks: string[];
  urgency: "now" | "today" | "normal";
  mood: "pleased" | "neutral" | "upset";
  /** When a reply that is already written goes out. */
  replyScheduledAt: string | null;
  /** When an answer goes out by itself, unless somebody answers first. */
  automaticAnswerAt: string | null;
}
export interface OpenQuestions {
  /** This guest's hours, "HH:MM": agreed with them, or the house times. */
  hours: { checkIn: string; checkOut: string; house: { checkIn: string; checkOut: string } } | null;
  asks: Array<{
    kind: string;
    quote: string;
    time?: string;
    problem?: string;
    /** Why the answer is what it is: "nobody_arrives", "night_free", "in_guide"… */
    fact: string;
    details: { time?: string; date?: string; priceMinor?: number; n?: number; channel?: string };
    hostDecides: boolean;
    answers: Array<{
      key: string;
      recommended: boolean;
      /** In the guest's language, ready to send. */
      text: string;
      /** Pass these to `reservations.agreeHours` when this answer is sent. */
      agreeHours?: { checkIn?: string; checkOut?: string };
    }>;
  }>;
  suggestedReply: { language: string; text: string } | null;
  /** Null when the property does not answer by itself, or that is not decided yet. */
  automatic:
    | { becomes: "goes out by itself"; at: string; waitsWhileSomebodyWrites?: true }
    | { becomes: "held back"; by: string | null }
    | { becomes: "left to a person"; because: string[] }
    | null;
}
export interface Conversation extends ConversationReading {
  id: string;
  propertyId: string;
  property: string;
  channel: string;
  /** Empty when no name is on file. */
  guest: string;
  language: string | null;
  state: string;
  reservation: Record<string, unknown> | null;
  open: OpenQuestions;
  messages: Array<{
    id: string;
    at: string;
    from: "guest" | "staff" | "automation" | "system" | "note";
    author: string | null;
    /** Empty when somebody sent nothing but a file. */
    text: string;
    /** From the guide, without a person. */
    answeredByItself?: true;
    /** Photos and documents sent along; `url` is a path of this API and takes the same key. */
    files?: Array<{ name: string; type: string; url: string }>;
    delivery?: string;
    /** For a reply that waits. */
    sendAt?: string;
  }>;
}

/** What a guest may ask, as the host sorts it: any of these can be left to people. */
export type QuestionKind =
  | "wifi"
  | "way_in"
  | "hours"
  | "address"
  | "parking"
  | "place"
  | "rules"
  | "leaving"
  | "nearby"
  | "booking";
/** Welcome, included, there, possible: one answer for every guest. */
export type StandingAnswers = Partial<
  Record<"pets" | "breakfast" | "children" | "luggage", "yes" | "no">
>;
export interface AnswerSettings {
  propertyId: string;
  property: string;
  answersByItself: boolean;
  afterMinutes: number;
  /** "HH:MM" on the property's clock; null at any time. */
  onlyBetween: { from: string; to: string } | null;
  leftToPeople: QuestionKind[];
  standingAnswers: StandingAnswers;
  /** Without a published guide only the standing answers can be given. */
  guidePublished: boolean;
  /** The property's own switch for everything that goes out without a person. */
  automaticSendingStopped?: true;
}
interface AnswerCounts {
  /** Times a guest waited for an answer. */
  questions: number;
  ofThoseAtNight: number;
  teamWasQuicker: number;
  leftToPeople: number;
  because: Array<{ why: string; times: number }>;
}
/** Questions of the last 30 days, played again with what is written down today. */
export interface PlayedMonth extends AnswerCounts {
  withoutAPerson: number;
  /** The middle one of the times these guests waited for a person. */
  peopleTookMinutes: number | null;
  examples: Array<{ guestAsked: string; answer: string; inEnglish?: string }>;
}
/** A line nobody has written, and the page where somebody writes it. */
export interface WrittenNowhere {
  what: string;
  /** The `section` that `properties.writeInGuide` takes. */
  guideSection?: GuideSectionKind;
  writeItAt: string;
}
export interface AutomaticAnswers {
  days: number;
  places: AnswerSettings[];
  /** Null where no property has ever answered by itself. */
  record:
    (AnswerCounts & { answeredByItself: number; markedWrong: number; heldBack: number }) | null;
  /** What the record knows nothing of, played again; null when nobody wrote. */
  lastMonth: PlayedMonth | null;
  writtenNowhere: Array<
    WrittenNowhere & {
      timesAsked: number;
      lastAskedAs: string;
      places: Array<{ propertyId: string; property: string; timesAsked: number }>;
    }
  >;
  questions: Array<{
    conversationId: string;
    property: string;
    guest: string | null;
    at: string;
    asked: string;
    became: string;
    because?: string[];
    by?: string;
    answer?: string;
    markedWrong?: true;
  }>;
}
export interface AnswerSettingsInput {
  propertyId: string;
  on?: boolean;
  /** 1 to 120: somebody on the team can be quicker. */
  afterMinutes?: number;
  onlyBetween?: { from: string; to: string } | null;
  /** The whole list: a kind left out is allowed. */
  leaveToPeople?: QuestionKind[];
  /** Null takes an answer away. */
  standingAnswers?: { [K in keyof StandingAnswers]?: "yes" | "no" | null };
  /** Without it nothing is saved: the answer says what these rules would have done last month. */
  confirm?: boolean;
}
export interface AnswerSettingsChange extends AnswerSettings {
  saved: boolean;
  before: AnswerSettings;
  days?: number;
  lastMonth?: PlayedMonth | null;
}
export interface TriedAnswer {
  propertyId: string;
  property: string;
  becomes: "answered by itself" | "left to a person" | "nobody waits for an answer to this";
  goesOutAt?: string;
  /** Whether the host has let this property. */
  answersByItself: boolean;
  because: string[];
  answer: { language: string; text: string } | null;
  inEnglish?: string;
  writtenNowhere: WrittenNowhere[];
}
export type GuideSectionKind =
  | "arrival"
  | "parking"
  | "wifi"
  | "house_rules"
  | "amenities"
  | "heating"
  | "local_tips"
  | "departure"
  | "emergency";
export interface GuideLineInput {
  section: GuideSectionKind;
  text?: string;
  /** In place of the section's whole text. */
  instead?: boolean;
  /** For the section `wifi`. */
  wifi?: { name?: string; password?: string };
  /** For the section `emergency`. */
  emergencyPhone?: string;
  /** "en", "fr", "es", "pt", "it", "de", "nl" or "ar". */
  language?: string;
  /** Without it nothing is saved: the answer shows how the section would read. */
  confirm?: boolean;
}
export interface GuideLine {
  saved: boolean;
  propertyId: string;
  property: string;
  section: GuideSectionKind;
  language: string;
  now: { text: string; fields?: Record<string, string> };
  then: { text: string; fields?: Record<string, string> };
  /** Until the host publishes it, no guest reads it and no answer quotes it. */
  published: boolean;
  /** Written guides that do not say it yet. */
  otherLanguages: string[];
  link: string;
}

/** One step of a suggested price: the reason and the money it moved. */
export interface PriceReason {
  reason: string;
  fromMinor: number;
  toMinor: number;
  [detail: string]: unknown;
}
export interface PriceSuggestions {
  places: Array<{
    propertyId: string;
    property: string;
    roomType: string;
    ratePlanId: string;
    mode: "off" | "suggest" | "autopilot";
    strategy: "fill" | "balanced" | "earn";
    minMinor: number | null;
    maxMinor: number | null;
    currency: string;
    nightsWaiting: number;
  }>;
  nights: Array<{
    propertyId: string;
    ratePlanId: string;
    date: string;
    currency?: string;
    nowMinor: number;
    suggestedMinor: number;
    minStay?: number;
    reasons: PriceReason[];
  }>;
  /** True when `limit` cut the list. */
  more: boolean;
}
/** What a change moved: a price in minor units, a stay rule (a `maxStay` of 0 is none) or `stopSell`. */
export interface NightMove {
  what: string;
  /** `null` for a price: there was none. */
  from: unknown;
  to: unknown;
}
export interface PriceChange {
  changeId: string;
  at: string;
  /** `manual`, `bulk`, `undo`, `put_back`, `smart_pricing`, `derived`… */
  how: string;
  /** A person, or an API key by its name; `null` when the product did it by itself. */
  by: string | null;
  changes: NightMove[];
  /** Nights the same change moved, this one among them. */
  nights: number;
  firstNight: string;
  lastNight: string;
  canPutBack: boolean;
  /** Other nights of the change that nobody has changed since. */
  otherNightsToPutBack: number;
}
export interface PriceExplained {
  date: string;
  currency: string;
  priceMinor: number | null;
  minStay: number | null;
  closed: boolean;
  /** The rate this one's prices follow; they are changed and put back there. */
  follows: string | null;
  version: number;
  lastWritten: { how: string; by: string | null; at: string } | null;
  /** The last change first, for 13 months. */
  history: PriceChange[];
  smart: {
    state: string;
    suggestedMinor: number;
    stoppedBy: string | null;
    reasons: PriceReason[];
  } | null;
}
export interface PutBackInput {
  propertyId: string;
  /** From `explain`. */
  changeId: string;
  /** Only this night, whatever has been done to it since; without it the whole change. */
  night?: string;
  /** With `night`: refuse (409) when the night is no longer in the state `explain` gave. */
  version?: number;
  confirm?: boolean;
}
export interface PutBackResult {
  applied: boolean;
  propertyId: string;
  ratePlanId: string;
  nights: Array<{ date: string; changes: NightMove[] }>;
  /** Nights of the change that stay, because somebody has changed them since. */
  changedSince: number;
  /** Nights of the change that are over. */
  over: number;
  undoId: string | null;
}
export interface SmartPricingInput {
  propertyId: string;
  ratePlanId: string;
  mode?: "off" | "suggest" | "autopilot";
  strategy?: "fill" | "balanced" | "earn";
  /** Price of an average night; null learns it from the calendar. */
  baseMinor?: number | null;
  minMinor?: number | null;
  maxMinor?: number | null;
}
/** Something worth doing next, found in the calendar and the bookings as they are now. */
export type OpportunityKind = "gap" | "late_stay" | "closed" | "extend" | "channel_missing";
export interface Opportunity {
  /** What `opportunities.take` takes. It changes when the calendar does. */
  opportunityId: string;
  kind: OpportunityKind;
  propertyId: string;
  property: string;
  roomType: string | null;
  nights: string[];
  currency: string;
  /** At most, never a forecast; for a channel, what each of the others makes there per month. */
  amountMinor: number;
  /** How many nights this close to today went on to sell in the past, in percent. */
  stillSellPercent: number | null;
  /** `take_opportunity` when `opportunities.take` does it; null when a person does it. */
  doneWith: "take_opportunity" | null;
  /** `gap`: free nights in a row. */
  length?: number;
  /** `late_stay`: how long guests who book late stay. */
  usual?: number;
  /** `gap` and `late_stay`: the shortest stay these nights take now. */
  minStay?: number;
  /** `extend`: the stay of the guest who could stay on. */
  reservationId?: string;
  guest?: string | null;
  arrival?: string;
  departure?: string;
  /** In the guest's language; null when no message would reach them. */
  suggestedMessage?: string | null;
  /** `channel_missing`: the channel, and how many other places earn there. */
  channel?: string;
  earners?: number;
  /** Where a person sees it or does it. */
  link: string;
}
export interface Opportunities {
  total: number;
  freeNightsAreWorthAtMost: Array<{ currency: string; amountMinor: number }>;
  /** What each kind in the list means, and how it is done. */
  about: Partial<Record<OpportunityKind, string>>;
  opportunities: Opportunity[];
}
export interface OpportunityTaken {
  done: true;
  kind: OpportunityKind;
  propertyId: string;
  nights: number;
  undoId: string;
  note: string;
}
/** What happens next with money a guest owes: `host` means nothing more happens by itself. */
export type WhoseTurn = "card_is_charged" | "guest_is_asked" | "guest_is_paying" | "host";
export interface GuestOwes {
  reservationId: string;
  code: string;
  propertyId: string;
  property: string;
  guest: string | null;
  channel: string | null;
  arrival: string;
  departure: string;
  currency: string;
  amountMinor: number;
  /** The first day on which some of it was due. */
  dueSince: string;
  timesAsked: number;
  /** Why the bank refused the card they left: `funds`, `expired`, `details`, `check`, `later`, `other`. */
  cardRefused: string | null;
  whoseTurn: WhoseTurn;
  nextOn: string | null;
  /** Why it is the host's turn; `reasons` puts it in words. */
  why: string | null;
  /** Whether `reservations.askToPay` works for this guest. */
  canAsk: boolean;
  link: string;
}
export interface MoneyToGiveBack {
  /** None for a payment that never became a booking. */
  reservationId: string | null;
  propertyId: string;
  property: string;
  guest: string | null;
  currency: string;
  amountMinor: number;
  why: "paid_too_much" | "deposit_to_return" | "refund_not_arrived";
  link: string;
}
export interface MoneyDue {
  guestsOwe: GuestOwes[];
  toGiveBack: MoneyToGiveBack[];
  reasons: Record<string, string>;
  /** All of it, also what `limit` left out. */
  inAll: Record<
    "guestsOwe" | "toGiveBack",
    { guests: number; amounts: Array<{ currency: string; amountMinor: number }> }
  >;
}
export interface AskedToPay {
  reservationId: string;
  currency: string;
  amountMinor: number;
  timesAsked: number;
  /** The page they pay on; null where the host is paid another way. */
  payLink: string | null;
}
export interface StayDatesInput {
  propertyId: string;
  arrivalDate: string;
  departureDate: string;
  room?: string;
  /** Everything the guest pays, fees and taxes included; omit for the quoted price. */
  totalMinor?: number;
  /** false (default) quotes and changes nothing. */
  confirm?: boolean;
  /** With `confirm`: email the guest the new dates, price and payment dates. */
  sendConfirmation?: boolean;
}
/** What a direct stay comes to on some dates, part by part. */
export interface StayDatesSide {
  from: string;
  to: string;
  nights: number;
  /** Everything the guest pays. */
  totalMinor: number;
  nightsMinor: number;
  feesMinor: number;
  extrasMinor: number;
  /** 0 when the prices contain it. */
  vatOnTopMinor: number;
  cityTaxMinor: number;
  /** Added to the bill or taken off it by hand. */
  byHandMinor: number;
}
export type StayDatesResult =
  | {
      changed: false;
      reservationId: string;
      currency: string;
      before: StayDatesSide;
      after: StayDatesSide;
      /** Nights that keep the agreed price, and new ones at today's. */
      nightsKept: number;
      nightsAdded: number;
      nightsWithoutPrice: string[];
      discountOnAddedNights: { kind: string; percent: number } | null;
      /** The same stay booked today; null when a night has no price. */
      asNewBookingMinor: number | null;
      /** The least `totalMinor` can be: the fees and taxes. */
      leastTotalMinor: number;
      paidMinor: number;
      payments: Array<{ dueOn: string; amountMinor: number; for: string }>;
      rulesBroken: string[];
      room: { before: string | null; after: string | null } | null;
    }
  | {
      changed: true;
      reservationId: string;
      arrivalDate: string;
      departureDate: string;
      currency: string;
      totalMinor: number;
      needsRoom: boolean;
      confirmationSent: boolean;
    };
export interface DoubleBooking {
  /** More guests than rooms, or a guest on nights the rooms are closed. */
  kind: "too_many_guests" | "rooms_closed";
  nights: string[];
  tooMany: number;
  hostSaidItIsFine: boolean;
  /** Who booked first comes first. */
  stays: Array<{
    /** Null for the guest of a site that is linked by calendar only: just that site can let them go. */
    reservationId: string | null;
    roomStayId: string | null;
    linkedCalendarId: string | null;
    guest: string | null;
    /** The channel, or the name of the linked calendar. */
    channel: string;
    /** For a guest in a linked calendar, when they were first seen in it. */
    bookedAt: string;
    propertyId: string;
    property: string;
    roomType: string;
    arrival: string;
    departure: string;
    /** Moving this one alone ends the double booking. */
    movingThisOneSolvesIt: boolean;
  }>;
}
/** The calendar (iCal) of a site that has no connection. */
export interface CalendarLink {
  id: string;
  propertyId: string;
  roomTypeId: string;
  listing: string;
  site: string;
  /** In words: working, paused by the host, cannot be read, suddenly empty. */
  status: string;
  /** Why it cannot be read, and what the host can do about it. */
  problem?: string;
  /** When their bookings last closed nights here. */
  weLastReadTheirs: string | null;
  /** Null until `ourAddress` is pasted on that site: it cannot know about bookings from here. */
  theyLastReadOurs: string | null;
  ourAddress: string | null;
  staysAhead: number;
  closedAhead: number;
  /** How many of their guests are booked twice; `reservations.doubleBookings()` says who. */
  doubleBooked: number;
  /** Google, Outlook or Apple: nobody books there, so it needs none of our calendar. */
  hostsOwnCalendar?: true;
  /** The site brings its bookings through a real connection: the link adds nothing. */
  alsoConnectedAsChannel?: true;
}
export interface CalendarLinkInput {
  propertyId: string;
  /** Needed when the property has more than one listing. */
  roomTypeId?: string;
  /** The address of the calendar, as the other site gives it. */
  address: string;
  name?: string;
  /** Also close nights the host closed there without a guest. True unless said otherwise. */
  takeClosed?: boolean;
  /** Without it nothing is saved, and the answer says what linking it would do. */
  confirm?: boolean;
}
export type CalendarLinked =
  | {
      saved: false;
      listing: string;
      site: string;
      /** The whole calendar in a few sentences. */
      inShort: string[];
      /** The first 40 ranges of nights, both ends included: what the site says, and what it does here. */
      nights: Array<{ firstNight: string; lastNight: string; there: string; here: string }>;
      alsoConnectedAsChannel?: true;
      note: string;
    }
  | { saved: true; link: CalendarLink; note: string };
/** A room type that is free on every night a stay has left. */
export interface OtherPlace {
  propertyId: string;
  property: string;
  roomTypeId: string;
  roomType: string;
  city: string | null;
  sleeps: number;
  sleepsEverybody: boolean;
  left: number;
  currency: string;
  /** What its own calendar asks; the guest keeps paying what they booked. */
  ownPriceMinor: number | null;
}
export interface OtherPlaces {
  reservationId: string;
  roomStayId: string;
  guest: string | null;
  guests: number;
  channel: string;
  propertyId: string;
  property: string;
  roomTypeId: string | null;
  roomType: string;
  arrival: string;
  departure: string;
  /** The first night that would move: tonight, for a guest who is in the house. */
  movesFrom: string | null;
  currency: string;
  guestPaysMinor: number;
  /** Why the stay cannot move, in words; null when it can. */
  cannotMove: string | null;
  rooms: Array<{ roomStayId: string; title: string }>;
  doubleBooking: DoubleBooking | null;
  /** The best match first. */
  places: OtherPlace[];
}
export type MoveInput = {
  /** The property the guest is in now. */
  propertyId: string;
  /** Which room, for a reservation of several. */
  roomStayId?: string;
  /** Something is broken there: nobody else gets the old place on these nights. */
  keepOldPlaceClosed?: boolean;
} & ({ roomTypeId: string; back?: false } | { back: true; roomTypeId?: undefined });
export interface Moved {
  moved: true;
  reservationId: string;
  propertyId: string;
  property: string;
  roomTypeId: string;
  roomType: string;
  arrival: string;
  departure: string;
  /** The place the channel still shows its guest; null once the stay is back there. */
  channelStillShows: string | null;
  /** The message for the guest, in their language, and where to send it. */
  tellTheGuest: { conversationId: string | null; suggestedMessage: string } | null;
  note: string;
}
export interface CombineInput {
  /** The property of the whole. */
  propertyId: string;
  /** The whole: a villa, a house. */
  roomTypeId: string;
  /** What it is made of. Empty: it is sold on its own again. */
  madeOf: Array<{ roomTypeId: string; units?: number }>;
  /** True by default: nothing is saved, the answer says what would change. */
  dryRun?: boolean;
}
export interface Combined {
  saved: boolean;
  changes: Array<{
    propertyId: string;
    property: string;
    roomTypeId: string;
    roomType: string;
    /** Nights nobody can book any more, because another listing sold the rooms. */
    closes: string[];
    opens: string[];
    fewerLeft: string[];
    moreLeft: string[];
  }>;
  /** Guests who turn out to have the same rooms. */
  doubleBookings: Array<{ nights: string[]; reservationIds: string[] }>;
  note: string;
}
export interface Review {
  id: string;
  propertyId: string;
  property: string;
  channel: string;
  /** Out of 10. */
  rating: number;
  /** Empty when no name is on file. */
  guest: string;
  /** Empty when the guest gave a rating only, or when their data was erased. */
  text: string;
  receivedAt: string;
  canReply: boolean;
  replyDueAt: string | null;
  reply: { body: string; deliveryState: string; sentAt: string | null } | null;
  reservationId: string | null;
}
export type CleanKind =
  "changeover" | "departure" | "mid_stay" | "deep" | "inspection" | "linen" | "extra";
/** One clean: a room, a day, its hours, and who has it. */
export interface Clean {
  cleanId: string;
  propertyId: string;
  place: string;
  date: string;
  type: CleanKind;
  /** "HH:MM", property time: the room is free from then. */
  from: string;
  /** Null when nothing presses that day. */
  readyBy: string | null;
  guestsArriveThatDay: boolean;
  state: "planned" | "assigned" | "accepted" | "on_site" | "done" | "inspected";
  cleaner: { cleanerId: string; name: string | null } | null;
  reservationLeaving?: string;
  reservationArriving?: string;
  /** Who sleeps there next, from that day on; `expectedAt` ("HH:MM") once they said when they come. */
  nextGuests?: { arrive: string; expectedAt: string | null };
  note?: string;
  /** What the team wrote for the cleaner about the stays before and after (`tellCleaners`). */
  toldToCleaner?: string[];
  addedByHand: boolean;
}
/** A photo of a clean: a JPEG at its `url`, which opens with the same key. */
export interface CleanPhoto {
  takenAt: string;
  url: string;
}
/** One clean in full: how far it is, what was photographed, and what was found broken there. */
export interface CleanDetail extends Clean {
  steps: Array<{ step: string; done: boolean; needsPhoto?: true; photos: CleanPhoto[] }>;
  photosOfTheHome: CleanPhoto[];
  foundBroken: Array<{
    repairId: string;
    description: string;
    state: string;
    photos: CleanPhoto[];
  }>;
  /** They were asked, and said that they cannot; `because` when they said why. */
  cannot?: Array<{ cleanerId: string; name: string | null; because: string | null }>;
  saidYesAt: string | null;
  beganAt: string | null;
  finishedAt: string | null;
  inspectedAt: string | null;
  /** When no clean was needed after all. */
  takenOffAt: string | null;
}
/** An Airbnb guest who asks before booking. */
export interface BookingRequest {
  requestId: string;
  propertyId: string;
  place: string;
  kind: "inquiry" | "reservation_request" | "alteration_request";
  /** `waiting`, `deciding` (on its way to Airbnb), or how it ended. */
  state: string;
  guest: string | null;
  arrival: string | null;
  departure: string | null;
  /** A change of a stay: the nights it has now. */
  stayNow?: { arrival: string; departure: string };
  guests: number | null;
  children: number;
  infants: number;
  pets: number;
  currency: string;
  /** What the host gets, for an inquiry; otherwise `priceMinor`, the price of the stay. */
  payoutMinor?: number | null;
  priceMinor?: number | null;
  /** The calendar's own prices for the same nights. */
  calendarMinor?: number | null;
  nightsFree?: boolean | null;
  takenBy?: string;
  closeToAnotherStay?: true;
  lastMessage?: string | null;
  minutesLeft?: number | null;
  lastAnswerRefused?: string;
  answeredAt?: string;
  answeredBy?: string | null;
  conversationId?: string;
  reservationId?: string;
}
/** The cleans of some days; one that nobody has says who should take it, or why nobody fits. */
export interface CleanPlan {
  today: string;
  firstDay: string;
  lastDay: string;
  total: number;
  cleans: Array<
    Clean & {
      suggested?: { cleanerId: string; name: string | null; because: string };
      nobodyFits?: string;
      /** They were asked, and said that they cannot. */
      cannot?: Array<{ cleanerId: string; name: string | null }>;
    }
  >;
  cleaners: Array<{
    cleanerId: string;
    name: string;
    crews: string[];
    towns: string[];
    /** The properties whose new cleans are theirs by themselves (`setRegular`). */
    regularlyAt: string[];
  }>;
}
export type RepairSeverity = "low" | "normal" | "high" | "urgent";
export interface Repair {
  repairId: string;
  propertyId: string;
  place: string;
  description: string;
  severity: RepairSeverity;
  state: string;
  reportedAt: string;
  reportedBy: string;
  assignedTo: { personId: string; name: string | null } | null;
  contractor: string | null;
  outcome: string | null;
  costMinor: number | null;
  currency: string;
  ownerPays: boolean;
  roomOffSaleUntil: string | null;
  /** The stays of the coming days in that room, while it is not fixed. */
  guests?: Array<{ arrives: string; leaves: string; checkIn: string; checkOut: string }>;
  conversationId?: string;
}
/** A report that `reports.run` can read. */
export interface ReportInfo {
  report: string;
  name: string;
  /** What it answers. */
  about: string;
  group: "commercial" | "financial" | "operational" | "guest";
  /** The period it covers when nothing is asked for. */
  usualPeriod: string;
  columns: string[];
}
export interface ReportQuery {
  /** A stretch seen from today, such as `last_month`; `reports.list` names them all. */
  period?: string;
  /** Instead of `period`: two days, both included. */
  firstDay?: string;
  lastDay?: string;
  propertyId?: string;
  /** A column and a direction: `revenue.desc`. */
  sort?: string;
  /** 100 unless you say otherwise, 1,000 at most. */
  limit?: number;
}
/** One row: a value for each column, and what the row is about. */
export type ReportLine = Record<string, string | number | null | undefined> & {
  /** Of the amounts in this row. */
  currency?: string;
  reservationId?: string;
  propertyId?: string;
  statementId?: string;
};
export interface Report {
  report: string;
  name: string;
  /** What is in the numbers and what is not. */
  countedAs: string;
  firstDay: string;
  lastDay: string;
  days: string;
  property: { id: string; title: string } | null;
  columns: Array<{
    column: string;
    name: string;
    /** `minor_units`: integers in the currency of the row. `basis_points`: 8330 is 83.3%. */
    unit:
      | "text"
      | "day"
      | "month"
      | "country_code"
      | "number"
      | "minutes"
      | "minor_units"
      | "basis_points";
  }>;
  rows: ReportLine[];
  /** How many there are, when `rows` was cut at `limit`. */
  rowsInAll: number;
  /** One line for each currency: two currencies are never added up. */
  totals: ReportLine[];
  facts: Array<{ name: string; unit: string; value: number | null }>;
  /** This key may not read who the guests are. */
  namesHidden: boolean;
  link: string;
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
    /** Rooms two guests have on the same nights: `reservations.doubleBookings` says who. */
    doubleBookings: number;
    conversationsWaiting: number;
    conversationsPastDue: number;
    reservationsChanged: number;
    reservationsUnmapped: number;
    nightsRefusedByChannel: number;
  };
}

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
    // a 409 with outcomes is an edit's own report of the cells that moved; a refusal is a Problem
    const refused = res.status !== 409 || (data as Problem | null)?.title !== undefined;
    if (!res.ok && refused)
      throw new ApiError(res.status, (data as Problem | null) ?? { status: res.status });
    return data as T;
  }
  return {
    properties: {
      list: () => call<PropertySummary[]>("GET", "/api/v1/properties"),
      create: (input: PropertyInput) => call<PropertySummary>("POST", "/api/v1/properties", input),
      /** Every property with its room types and rate plans: the ids the other calls take. */
      inventory: () => call<InventoryProperty[]>("GET", "/api/v1/properties/inventory"),
      /** Say which listings are the same rooms. Saves nothing unless `dryRun` is false. */
      combine: (input: CombineInput) => call<Combined>("POST", "/api/v1/combined-listings", input),
      /** A line in the guest guide, which guests read and answers quote. `confirm: true` saves it. */
      writeInGuide: (id: string, input: GuideLineInput) =>
        call<GuideLine>("PUT", `/api/v1/properties/${id}/guide`, input),
    },
    today: () => call<Today>("GET", "/api/v1/today"),
    reports: {
      /** Every report this key may read. */
      list: () => call<{ reports: ReportInfo[]; periods: string[] }>("GET", "/api/v1/reports"),
      /** Its rows and totals. As a file: `GET /api/v1/reports/<report>.xlsx` (or `.csv`, `.pdf`). */
      run: (id: string, q: ReportQuery = {}) =>
        call<Report>(
          "GET",
          `/api/v1/reports/${id}/rows`,
          undefined,
          Object.fromEntries(
            Object.entries(q).map(([k, v]) => [k, v === undefined ? undefined : String(v)]),
          ),
        ),
    },
    reservations: {
      list: (q: ReservationQuery = {}) =>
        call<{ today: string; total: number; reservations: ReservationSummary[] }>(
          "GET",
          "/api/v1/reservations",
          undefined,
          Object.fromEntries(
            Object.entries(q).map(([k, v]) => [k, v === undefined ? undefined : String(v)]),
          ),
        ),
      get: (id: string) => call<Record<string, unknown>>("GET", `/api/v1/reservations/${id}`),
      /**
       * An `ApiError` with status 409 (`code: "guest_not_wanted"`) says in `detail` why the host does
       * not want this guest back: send it again with `evenIfNotWanted` once they read it and still
       * want the booking.
       */
      create: (input: DirectReservationInput) =>
        call<StayPrice & { reservationId: string; status: string }>(
          "POST",
          "/api/v1/reservations",
          input,
        ),
      /**
       * The policy's fee stays owed unless `waiveFee`; what was paid beyond it goes back. The guest
       * is written to only with `sendConfirmation`.
       */
      cancel: (
        id: string,
        propertyId: string,
        opts: { waiveFee?: boolean; sendConfirmation?: boolean } = {},
      ) =>
        call<{
          reservationId: string;
          status: string;
          currency: string;
          cancellationFeeMinor: number;
          refundMinor: number;
        }>("POST", `/api/v1/reservations/${id}/cancel`, { propertyId, ...opts }),
      /**
       * Write to the guest about all that is due, or about the next payment while nothing is. An
       * `ApiError` with status 409 says in `detail` why they are not asked; the same day a second
       * call is one of the reasons (`code: "asked_today"`).
       */
      askToPay: (id: string, propertyId: string) =>
        call<AskedToPay>("POST", `/api/v1/reservations/${id}/ask-to-pay`, { propertyId }),
      /** Guests who have the same rooms on the same nights, from today on. */
      doubleBookings: () =>
        call<{ total: number; doubleBookings: DoubleBooking[] }>("GET", "/api/v1/double-bookings"),
      /** Where a stay could go instead, the best match first. */
      places: (id: string, q: { roomStayId?: string } = {}) =>
        call<OtherPlaces>("GET", `/api/v1/reservations/${id}/places`, undefined, q),
      /**
       * To another room type or property, or `back` to where it was. An `ApiError` with status 409
       * means somebody else has the place on these nights by now.
       */
      move: (id: string, input: MoveInput) =>
        call<Moved>("POST", `/api/v1/reservations/${id}/move`, input),
      /** Another room of the same type, by its name. */
      assignRoom: (id: string, propertyId: string, room: string) =>
        call<{ reservationId: string; room: string; moved: boolean }>(
          "POST",
          `/api/v1/reservations/${id}/room`,
          { propertyId, room },
        ),
      /** Direct reservations only. Quotes the change; `confirm: true` makes it. */
      changeDates: (id: string, input: StayDatesInput) =>
        call<StayDatesResult>("POST", `/api/v1/reservations/${id}/dates`, input),
      /** "HH:MM"; null goes back to the house time, an hour left out stays as it is. */
      agreeHours: (
        id: string,
        propertyId: string,
        hours: { checkIn?: string | null; checkOut?: string | null },
      ) =>
        call<{ reservationId: string; checkIn: string | null; checkOut: string | null }>(
          "POST",
          `/api/v1/reservations/${id}/hours`,
          { propertyId, ...hours },
        ),
      /** When the guest is expected, "HH:MM" on the property's clock; null when nobody knows. */
      expectAt: (id: string, propertyId: string, expectedAt: string | null) =>
        call<{ reservationId: string; expectedAt: string | null }>(
          "PUT",
          `/api/v1/reservations/${id}/arrival-time`,
          { propertyId, expectedAt },
        ),
      /** A note the cleaners see on their task before and after this stay. */
      tellCleaners: (id: string, propertyId: string, text: string) =>
        call<{ reservationId: string; status: string }>(
          "POST",
          `/api/v1/reservations/${id}/cleaner-notes`,
          { propertyId, text },
        ),
    },
    guests: {
      /** Whoever booked last first. */
      find: (q: GuestQuery = {}) =>
        call<{ today: string; total: number; guests: GuestSummary[] }>(
          "GET",
          "/api/v1/guests",
          undefined,
          Object.fromEntries(
            Object.entries(q).map(([k, v]) => [k, v === undefined ? undefined : String(v)]),
          ),
        ),
      get: (id: string) => call<Guest>("GET", `/api/v1/guests/${id}`),
      /** Recorded in the host's activity log at every call. */
      contact: (id: string) => call<GuestContact>("GET", `/api/v1/guests/${id}/contact`),
      /** What the team should know at every later stay. The guest does not see it. */
      note: (id: string, text: string) =>
        call<{ guestId: string; status: string }>("POST", `/api/v1/guests/${id}/notes`, { text }),
      /** Mark a guest the host does not want back, with the reason; null takes it back. */
      doNotHostAgain: (id: string, why: string | null) =>
        call<{ guestId: string; doNotHostAgain: NotWantedBack | null; staysToCome: GuestStay[] }>(
          "PUT",
          `/api/v1/guests/${id}/do-not-host-again`,
          { doNotHostAgain: why !== null, ...(why === null ? {} : { why }) },
        ),
    },
    conversations: {
      /** The conversation of a reservation (its id), opened when the guest has not written yet. */
      start: (id: string, propertyId: string) =>
        call<{ conversationId: string; propertyId: string }>(
          "POST",
          `/api/v1/reservations/${id}/conversation`,
          { propertyId },
        ),
      list: (q: { filter?: string; propertyId?: string; q?: string; limit?: number } = {}) =>
        call<{ filter: string; total: number; conversations: ConversationSummary[] }>(
          "GET",
          "/api/v1/conversations",
          undefined,
          Object.fromEntries(
            Object.entries(q).map(([k, v]) => [k, v === undefined ? undefined : String(v)]),
          ),
        ),
      get: (id: string) => call<Conversation>("GET", `/api/v1/conversations/${id}`),
      /**
       * Sent to the guest through the channel they booked on, or by email when they booked directly or
       * their channel has no messages; with `sendAt` at that moment, unless the guest writes first (`holdIfGuestWrites: false` sends anyway).
       */
      send: (
        id: string,
        propertyId: string,
        text: string,
        when: { sendAt?: string; holdIfGuestWrites?: boolean } = {},
      ) =>
        call<{ messageId: string; delivery: "queued" | "scheduled"; sendAt?: string }>(
          "POST",
          `/api/v1/conversations/${id}/messages`,
          { propertyId, text, ...when },
        ),
      /** Take back a reply that is still waiting for its time. */
      cancelMessage: (id: string, conversationId: string, propertyId: string) =>
        call<{ messageId: string; cancelled: boolean; text: string }>(
          "POST",
          `/api/v1/messages/${id}/cancel`,
          { conversationId, propertyId },
        ),
      /** What a guest reported becomes a repair that knows the room, the stay and the conversation. */
      reportProblem: (
        id: string,
        input: {
          propertyId: string;
          category: string;
          description: string;
          severity?: "low" | "normal" | "high" | "urgent";
        },
      ) =>
        call<{ problemId: string; severity: string; state: string }>(
          "POST",
          `/api/v1/conversations/${id}/problems`,
          input,
        ),
      note: (id: string, propertyId: string, text: string) =>
        call<{ noteId: string }>("POST", `/api/v1/conversations/${id}/notes`, { propertyId, text }),
      /**
       * `stop` keeps back the answer that is about to go out by itself and `resume` lets it go;
       * with `by_hand` people answer in this conversation, until `by_itself`. An `ApiError` with
       * status 409: it has gone out, or somebody has answered.
       */
      automaticAnswer: (
        id: string,
        propertyId: string,
        what: "stop" | "resume" | "by_hand" | "by_itself",
      ) =>
        call<{ conversationId: string; done: string }>(
          "POST",
          `/api/v1/conversations/${id}/automatic-answer`,
          { propertyId, what },
        ),
    },
    answers: {
      /** What each property answers by itself, how that goes, and what guests ask that is written nowhere. */
      get: (q: { propertyId?: string; questions?: number } = {}) =>
        call<AutomaticAnswers>(
          "GET",
          "/api/v1/answers",
          undefined,
          Object.fromEntries(
            Object.entries(q).map(([k, v]) => [k, v === undefined ? undefined : String(v)]),
          ),
        ),
      /** Says what these rules would have done last month; `confirm: true` saves them. */
      set: (input: AnswerSettingsInput) =>
        call<AnswerSettingsChange>("PUT", "/api/v1/answers", input),
      /** What a guest who writes this now would get. Nothing is sent, nothing is kept. */
      try: (propertyId: string, text: string, asker?: "asking" | "coming" | "there") =>
        call<TriedAnswer>("GET", "/api/v1/answers/try", undefined, { propertyId, text, asker }),
    },
    reviews: {
      list: (q: { filter?: "all" | "needs_reply"; propertyId?: string; maxRating?: number } = {}) =>
        call<{ total: number; reviews: Review[] }>(
          "GET",
          "/api/v1/reviews",
          undefined,
          Object.fromEntries(
            Object.entries(q).map(([k, v]) => [k, v === undefined ? undefined : String(v)]),
          ),
        ),
      reply: (id: string, propertyId: string, text: string) =>
        call<{ responseId: string; delivery: string }>("POST", `/api/v1/reviews/${id}/reply`, {
          propertyId,
          text,
        }),
    },
    requests: {
      /** Airbnb guests who ask before they book, the one whose time ends first on top. */
      list: (q: { filter?: "waiting" | "answered" } = {}) =>
        call<{ total: number; requests: BookingRequest[] }>(
          "GET",
          "/api/v1/requests",
          undefined,
          q,
        ),
      /**
       * An answer is final on Airbnb: nothing is sent without `confirm: true`, and the answer says
       * what stands against it.
       */
      answer: (
        id: string,
        input: {
          propertyId: string;
          answer: "accept" | "decline" | "preapprove" | "offer" | "withdraw";
          /** With `preapprove`: nobody else can book the nights on Airbnb meanwhile. */
          hold?: boolean;
          /** With `offer`: the whole stay with every fee, in whole units of the currency. */
          totalMinor?: number;
          reason?:
            | "dates_not_available"
            | "not_a_good_fit"
            | "waiting_for_better_reservation"
            | "not_comfortable";
          message?: string;
          confirm?: boolean;
        },
      ) =>
        call<{
          sent: boolean;
          possible?: boolean;
          against?: string;
          request: BookingRequest;
          note?: string;
        }>("POST", `/api/v1/requests/${id}/answer`, input),
    },
    cleans: {
      /** A week from today unless said otherwise, at most 31 days; `open` are the ones nobody has. */
      list: (
        q: {
          firstDay?: string;
          lastDay?: string;
          propertyId?: string;
          filter?: "all" | "open";
        } = {},
      ) => call<CleanPlan>("GET", "/api/v1/cleans", undefined, q),
      /** One of them in full: what is ticked, the photos, what is broken there. */
      get: (id: string) => call<CleanDetail>("GET", `/api/v1/cleans/${id}`),
      /** To somebody, or `null` for nobody. The answer says who had it `before`. */
      assign: (id: string, propertyId: string, cleanerId: string | null) =>
        call<Clean & { before: string | null }>("POST", `/api/v1/cleans/${id}/assign`, {
          propertyId,
          cleanerId,
        }),
      /** One more than the bookings ask for. Without hours it gets the ones that suit the day. */
      add: (input: {
        propertyId: string;
        /** The room's name, where the property has several. */
        room?: string;
        date: string;
        kind?: "clean" | "deep" | "inspection" | "linen";
        from?: string;
        to?: string;
        /** Left out: whoever cleans there regularly; `null`: nobody yet. */
        cleanerId?: string | null;
        note?: string;
      }) => call<Clean>("POST", "/api/v1/cleans", input),
      /** "No clean needed"; `needed: true` puts it back. */
      skip: (id: string, propertyId: string, needed = false) =>
        call<{ cleanId: string; needed: boolean }>("POST", `/api/v1/cleans/${id}/skip`, {
          propertyId,
          needed,
        }),
      /**
       * Whoever cleans a property (`id`) regularly has its new cleans by themselves, and those to
       * come that nobody has; `null` for nobody. The answer says who it was `before`.
       */
      setRegular: (id: string, cleanerId: string | null) =>
        call<{
          propertyId: string;
          place: string;
          cleaner: { cleanerId: string; name: string | null } | null;
          before: { cleanerId: string; name: string | null } | null;
          cleansFollowed: number;
          cleansStayed: number;
        }>("PUT", `/api/v1/properties/${id}/regular-cleaner`, { cleanerId }),
    },
    repairs: {
      /** What is broken, the pressing first; `all` adds what was fixed in the last 30 days. */
      list: (q: { propertyId?: string; filter?: "open" | "all" } = {}) =>
        call<{
          today: string;
          total: number;
          repairs: Repair[];
          people: Array<{ personId: string; name: string }>;
        }>("GET", "/api/v1/repairs", undefined, q),
      open: (input: {
        propertyId: string;
        room?: string;
        description: string;
        severity?: RepairSeverity;
        assignTo?: string;
        /** Nights to keep the room free of guests, both included. */
        offSale?: { firstNight: string; lastNight: string };
      }) => call<Repair>("POST", "/api/v1/repairs", input),
      /** Only what is given changes; `fixed: true` closes it. */
      update: (
        id: string,
        propertyId: string,
        input: {
          assignTo?: string | null;
          contractor?: string | null;
          outcome?: string | null;
          costMinor?: number | null;
          ownerPays?: boolean;
          fixed?: boolean;
          backOnSale?: boolean;
        },
      ) => call<Repair>("POST", `/api/v1/repairs/${id}`, { propertyId, ...input }),
    },
    pricing: {
      /** Nights whose price could be better, each with its reasons. */
      suggestions: (
        q: { propertyId?: string; firstNight?: string; lastNight?: string; limit?: number } = {},
      ) =>
        call<PriceSuggestions>("GET", "/api/v1/pricing/suggestions", undefined, {
          ...q,
          limit: q.limit === undefined ? undefined : String(q.limit),
        }),
      /** Why a night costs what it costs, and who or what changed it when. */
      explain: (q: { propertyId: string; ratePlanId: string; date: string }) =>
        call<PriceExplained>("GET", "/api/v1/pricing/explain", undefined, q),
      /** Says what taking a change back would do; `confirm: true` does it, on every channel. */
      putBack: (input: PutBackInput) =>
        call<PutBackResult>("POST", "/api/v1/pricing/put-back", input),
      /** What a direct stay would cost, fees and taxes included, and whether it can be booked. */
      quote: (input: DirectStayInput) =>
        call<StayQuote>(
          "GET",
          "/api/v1/pricing/quote",
          undefined,
          Object.fromEntries(
            Object.entries(input).map(([k, v]) => [k, v === undefined ? undefined : String(v)]),
          ),
        ),
      apply: (input: {
        propertyId: string;
        ratePlanIds?: string[];
        firstNight?: string;
        lastNight?: string;
        dates?: string[];
      }) =>
        call<{ nightsChanged: number; undoIds: string[] }>("POST", "/api/v1/pricing/apply", input),
      configure: (input: SmartPricingInput) =>
        call<Record<string, unknown>>("PUT", "/api/v1/pricing/settings", input),
      /** Fees, discounts and taxes on direct stays, and whether Airbnb charges the same. */
      fees: (q: { propertyId?: string } = {}) =>
        call<{ places: PlaceCharges[] }>("GET", "/api/v1/pricing/fees", undefined, q),
      /**
       * `fees` is the whole list: one left out is removed. Discounts and taxes change where given.
       * The answer carries what was set `before`, so a change can be taken back.
       */
      setFees: (input: {
        propertyId: string;
        fees?: Fee[];
        discounts?: Partial<StayDiscounts>;
        taxes?: Partial<StayTaxes>;
        sameOnAirbnb?: boolean;
        /** A channel named here is told at once; `null` takes its markup away. */
        channelMarkups?: Partial<Record<SalesChannel, number | null>>;
      }) => call<PlaceCharges & { before: PlaceCharges }>("PUT", "/api/v1/pricing/fees", input),
    },
    channels: {
      list: () => call<Array<Record<string, unknown>>>("GET", "/api/v1/channels"),
      /** Sites without a connection, linked by their calendar, and the listings one can be linked to. */
      calendars: (q: { propertyId?: string } = {}) =>
        call<{
          everyMinutes: number;
          links: CalendarLink[];
          listings: Array<{ propertyId: string; roomTypeId: string; listing: string }>;
        }>("GET", "/api/v1/channels/calendars", undefined, q),
      /** Says what the calendar would close here; `confirm: true` links it. */
      linkCalendar: (input: CalendarLinkInput) =>
        call<CalendarLinked>("POST", "/api/v1/channels/calendars", input),
      activate: (id: string, propertyId: string) =>
        call<Record<string, unknown>>("POST", `/api/v1/channels/${id}/activate`, { propertyId }),
      pause: (id: string, propertyId: string) =>
        call<Record<string, unknown>>("POST", `/api/v1/channels/${id}/pause`, { propertyId }),
      resume: (id: string, propertyId: string) =>
        call<Record<string, unknown>>("POST", `/api/v1/channels/${id}/resume`, { propertyId }),
      /** Ask it (again) for the reservations it had before it was connected, or took during a pause. */
      loadEarlierReservations: (id: string, propertyId: string) =>
        call<{ asked: true; connectionId: string }>(
          "POST",
          `/api/v1/channels/${id}/earlier-reservations`,
          { propertyId },
        ),
      airbnb: {
        /** A link the host opens to approve the connection on airbnb.com. */
        connectLink: (q: { propertyId?: string } = {}) =>
          call<Record<string, unknown>>(
            "GET",
            "/api/v1/channels/airbnb/connect-link",
            undefined,
            q,
          ),
        listings: (q: { connectionId?: string } = {}) =>
          call<Record<string, unknown>>("GET", "/api/v1/channels/airbnb/listings", undefined, q),
        /** Without `propertyId` the listing becomes a new property. */
        importListing: (input: { listingId: string; propertyId?: string; connectionId?: string }) =>
          call<Record<string, unknown>>("POST", "/api/v1/channels/airbnb/import", input),
      },
    },
    syncHealth: () => call<Record<string, unknown>>("GET", "/api/v1/sync-health"),
    /** Guests who should have paid by now, whose turn it is, and money that is to go back. */
    moneyDue: (q: { propertyId?: string; limit?: number } = {}) =>
      call<MoneyDue>("GET", "/api/v1/money-due", undefined, {
        ...q,
        limit: q.limit === undefined ? undefined : String(q.limit),
      }),
    opportunities: {
      /** Free nights nobody can book, guests who could stay longer, channels to add. Most useful first. */
      list: (q: { propertyId?: string; kind?: OpportunityKind; limit?: number } = {}) =>
        call<Opportunities>("GET", "/api/v1/opportunities", undefined, {
          ...q,
          limit: q.limit === undefined ? undefined : String(q.limit),
        }),
      /** Do one. `undoId` goes to `ari.undo`. A 409 body (`code: "opportunity_changed"`) means list again. */
      take: (input: { propertyId: string; opportunityId: string }) =>
        call<OpportunityTaken>("POST", "/api/v1/opportunities/take", input),
    },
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
      /** How late and how far ahead guests may book, and the nights kept free between stays. */
      bookingRules: (q: { propertyId?: string } = {}) =>
        call<{ places: PlaceBookingRules[] }>("GET", "/api/v1/ari/booking-rules", undefined, q),
      /** Only the rules given change. Says what they would do; `confirm: true` saves them. */
      setBookingRules: (input: Partial<BookingRules> & { propertyId: string; confirm?: boolean }) =>
        call<BookingRulesResult>("PUT", "/api/v1/ari/booking-rules", input),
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
      /**
       * Take one change back, by the `undoId` it returned; `redoId` undoes the undo. `kept` counts
       * nights of an opportunity that somebody has decided about since, which stay as they are.
       */
      undo: (id: string, propertyId: string) =>
        call<{ cellCount: number; kept: number; redoId: string }>(
          "POST",
          `/api/v1/ari/bulk/${id}/undo`,
          undefined,
          { propertyId },
        ),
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
