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
export type SyncState = "pending" | "in_flight" | "synced" | "failed" | "conflicted";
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
  /** @deprecated Ignored: the server knows how far the calendar goes. */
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
  /** Every room of it is a no-show. */
  nobodyCame: boolean;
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
  totalMinor: number;
  balanceMinor: number;
  unit: string | null;
}
/** What somebody told Booking.com about a stay, and what came of it. */
export interface ToldToChannel {
  /** `waiting`: it was busy, and is told again by itself. `late`: it never answered in time. */
  state: "waiting" | "told" | "refused" | "late";
  toldAt: string | null;
  /** Why it said no, in its own words. */
  answer: string | null;
}
export interface Reservation {
  id: string;
  code: string | null;
  propertyId: string;
  property: string;
  channel: string | null;
  status: string;
  /** Every room of it is a no-show. */
  nobodyCame: boolean;
  /** Null for a channel that cannot be told anything. */
  channelKnows: {
    noShow: (ToldToChannel & { feeWaived: boolean }) | null;
    /** While nobody came and it does not know; until then no commission has to be paid. */
    noShowCanBeToldUntil: string | null;
    /** The card does not work, and the guest was asked for another one. */
    badCard: (ToldToChannel & { guestHasUntil: string | null; anotherCame: boolean }) | null;
    /** It was asked to cancel because no card that works came. */
    endedForCard: ToldToChannel | null;
  } | null;
  /** First night. */
  arrival: string;
  /** Check-out day. */
  departure: string;
  /** Who it is; more in `guests.get`. */
  guest: {
    id: string;
    /** What the team wrote about them, at whichever stay. */
    notes: string[];
    /** Set when the host does not want them back, or when they look like somebody who is not. */
    doNotHostAgain: {
      why: string;
      since: string;
      /** The guest who is not wanted back. */
      guestId: string;
      /** `guest`: it is them. Anything else: only that is alike. */
      sameBy: SameBy;
    } | null;
  } | null;
  /** "HH:MM" on the property's clock, as the guest, the channel or the team said it last. */
  expectedAt: string | null;
  checkInFrom: string;
  askedFor: string[];
  currency: string;
  totalMinor: number;
  commissionMinor: number | null;
  paymentCollect: string | null;
  /** In the channel's own words. */
  soldWith: {
    meals: string[];
    promotions: string[];
    /** What the guest pays there for cancelling, from which day on. */
    cancelling: Array<{ from: string; amountMinor: number }>;
    aboutPayment: string[];
  };
  /** Null for a key that may not see the money. */
  money: {
    billMinor: number;
    paidMinor: number;
    /** `ota`: the channel collects. `due`: open. `back`: the host owes the guest. */
    state: string;
    openMinor: number;
    toGiveBackMinor: number;
    dueNowMinor: number;
    dueSince: string | null;
    dueLater: Array<{ on: string; amountMinor: number }>;
    dueOnArrivalMinor: number;
    cardKept: boolean;
    timesAsked: number;
    cardIsChargedOn: string | null;
    guestIsAskedOn: string | null;
    deposit: {
      state: string;
      amountMinor: number;
      returnOn: string | null;
      damageMinor: number | null;
    } | null;
  } | null;
  /** The guest is in another place than the one the channel sold. */
  moved: Record<string, unknown> | null;
  rooms: Array<{
    roomTypeId: string | null;
    roomType: string | null;
    ratePlanId: string | null;
    ratePlan: string | null;
    guests: string[];
    adults: number;
    children: number;
    unit: string | null;
    stayState: string;
    nights: Array<{ date: string; amountMinor: number }>;
  }>;
  history: Array<{ at: string; type: string; what: string }>;
}
export interface ReservationQuery {
  view?: string;
  propertyId?: string;
  dateType?: "arrival" | "departure" | "stay" | "booked";
  from?: string;
  to?: string;
  status?: "new" | "modified" | "cancelled" | "active" | "no_show";
  q?: string;
  limit?: number;
  offset?: number;
}
/** What two guests have in common. */
export type SameBy = "guest" | "email" | "phone" | "name";
export interface GuestQuery {
  /** A name or the start of one, an address, a number or a booking code. */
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
  /** The guest on file who books again. */
  guestId?: string;
  /** They are marked as not wanted back, and the host wants this booking anyway. */
  evenIfNotWanted?: boolean;
  language?: string;
  /** Overrides the rate plan's price, minor units. */
  totalMinor?: number;
  /** When the guest arrives, "HH:MM" on the property's clock. */
  expectedAt?: string;
  /** What the guest asked for, a wish per line. */
  askedFor?: string;
  note?: string;
  /** `plan`: the property's payment plan applies and the guest gets a link to pay what is due. */
  payment?: "plan" | "later";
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
  messages: Array<{
    id: string;
    at: string;
    from: "guest" | "staff" | "automation" | "system" | "note";
    author: string | null;
    /** Empty when somebody sent nothing but a file. */
    text: string;
    /** Photos and documents sent along; `url` is a path of this API and takes the same key. */
    files?: Array<{ name: string; type: string; url: string }>;
    delivery?: string;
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
  };
}

export interface Opportunity {
  /** What `opportunities.take` takes. It changes when the calendar does. */
  opportunityId: string;
  kind: string;
  propertyId: string;
  property: string | null;
  roomType: string | null;
  nights: string[];
  currency: string;
  /** At most, never a forecast. Per month for a channel. */
  amountMinor: number;
  /** How many such nights went on to sell in the past, in percent. */
  stillSellPercent: number | null;
  /** `take_opportunity` when `opportunities.take` does it; null when a person decides at `link`. */
  doneWith: "take_opportunity" | null;
  link: string;
  [fact: string]: unknown;
}
export interface Opportunities {
  total: number;
  freeNightsAreWorthAtMost: Array<{ currency: string; amountMinor: number }>;
  /** What each kind in the list means. */
  about: Record<string, string>;
  opportunities: Opportunity[];
}

export interface DoubleBooking {
  /** More guests than rooms, or a guest on nights the rooms are closed. */
  kind: "too_many_guests" | "rooms_closed";
  nights: string[];
  tooMany: number;
  hostSaidItIsFine: boolean;
  stays: Array<{
    reservationId: string;
    roomStayId: string;
    guest: string | null;
    channel: string;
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
}

/** A guest who owes money, or gets some back. */
export interface GuestMoney {
  reservationId: string;
  code: string;
  propertyId: string;
  property: string;
  guest: string | null;
  /** Null for a stay booked with the host. */
  channel: string | null;
  arrival: string;
  departure: string;
  currency: string;
  amountMinor: number;
  /** The reservation, where a person takes, records or gives back money. */
  link: string;
}
export interface MoneyDue {
  /** A person's turn first, then the longest overdue. */
  guestsOwe: Array<
    GuestMoney & {
      dueSince: string | null;
      timesAsked: number;
      /** `host`: nothing more happens by itself. The others happen on `nextOn`. */
      whoseTurn: "card_is_charged" | "guest_is_asked" | "host";
      nextOn: string | null;
    }
  >;
  /** `deposit_in_cash`: its day has come. `deposit_refused`: the card processor did not return it. */
  toGiveBack: Array<GuestMoney & { why: "paid_too_much" | "deposit_in_cash" | "deposit_refused" }>;
  /** How many there are of both, when the lists are cut at `limit`. */
  inAll: { guestsOwe: number; toGiveBack: number };
}

/** A report `reports.run` can read. */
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
      /** Say which listings are the same rooms. Changes nothing unless `dryRun` is false. */
      combine: (input: CombineInput) => call<Combined>("POST", "/api/v1/combined-listings", input),
    },
    today: () => call<Today>("GET", "/api/v1/today"),
    opportunities: {
      /** What is worth doing next, most useful first. */
      list: (q: { propertyId?: string; kind?: string; limit?: number } = {}) =>
        call<Opportunities>(
          "GET",
          "/api/v1/opportunities",
          undefined,
          Object.fromEntries(
            Object.entries(q).map(([k, v]) => [k, v === undefined ? undefined : String(v)]),
          ),
        ),
      /** Do one. `undoId` goes to `ari.undo`. A 409 body (`code: "opportunity_changed"`) means list again. */
      take: (propertyId: string, opportunityId: string) =>
        call<
          | { done: true; kind: string; nights: string[]; cells: number; undoId: string }
          | (Problem & { done?: undefined })
        >("POST", "/api/v1/opportunities/take", { propertyId, opportunityId }),
    },
    /** Guests who should have paid by now, and guests who get money back. */
    moneyDue: (q: { propertyId?: string; limit?: number } = {}) =>
      call<MoneyDue>(
        "GET",
        "/api/v1/money-due",
        undefined,
        Object.fromEntries(
          Object.entries(q).map(([k, v]) => [k, v === undefined ? undefined : String(v)]),
        ),
      ),
    reports: {
      /** Every report this key may read. */
      list: () => call<{ reports: ReportInfo[]; periods: string[] }>("GET", "/api/v1/reports"),
      /** Its rows and totals. As a file: `GET /api/v1/reports/<report>.xlsx` (or `.csv`, `.pdf`). */
      run: (report: string, q: ReportQuery = {}) =>
        call<Report>(
          "GET",
          `/api/v1/reports/${report}/rows`,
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
      get: (id: string) => call<Reservation>("GET", `/api/v1/reservations/${id}`),
      /**
       * A 409 body (`code: "guest_not_wanted"`) says why the host does not want this guest back:
       * send it again with `evenIfNotWanted` once they read it and still want the booking.
       */
      create: (input: DirectReservationInput) =>
        call<{ reservationId: string; status: string } | (Problem & { reservationId?: undefined })>(
          "POST",
          "/api/v1/reservations",
          input,
        ),
      /** Note when the guest arrives, "HH:MM"; null when nobody knows any more. */
      expectAt: (id: string, propertyId: string, expectedAt: string | null) =>
        call<{ reservationId: string; expectedAt: string | null }>(
          "PUT",
          `/api/v1/reservations/${id}/arrival-time`,
          { propertyId, expectedAt },
        ),
      /** Leave a note the cleaners see on their task before and after this stay. */
      tellCleaners: (id: string, propertyId: string, text: string) =>
        call<{ reservationId: string; status: string }>(
          "POST",
          `/api/v1/reservations/${id}/cleaner-notes`,
          { propertyId, text },
        ),
      /** The fee is the cancellation policy's, unless `feeMinor` says another one (0: none). */
      cancel: (id: string, propertyId: string, terms: { feeMinor?: number } = {}) =>
        call<{ reservationId: string; status: string; cancellationFeeMinor: number }>(
          "POST",
          `/api/v1/reservations/${id}/cancel`,
          { propertyId, ...terms },
        ),
      /**
       * Write to the guest with a link to pay what is due. A 409 body says why nobody was asked:
       * nothing is due, no address, or a channel that collects the money itself.
       */
      askToPay: (id: string, propertyId: string) =>
        call<
          | { messageId: string; currency: string; amountMinor: number; timesAsked: number }
          | (Problem & { messageId?: undefined })
        >("POST", `/api/v1/reservations/${id}/ask-to-pay`, { propertyId }),
      /** Guests who have the same rooms on the same nights, from today on. */
      doubleBookings: () =>
        call<{ total: number; doubleBookings: DoubleBooking[] }>("GET", "/api/v1/double-bookings"),
      /** Where a stay could go instead, the best match first. */
      places: (id: string, q: { roomStayId?: string } = {}) =>
        call<OtherPlaces>("GET", `/api/v1/reservations/${id}/places`, undefined, q),
      /** Move a stay. A 409 body (`code: "move.not_free"`) means somebody else has it by now. */
      move: (id: string, input: MoveInput) =>
        call<Moved | (Problem & { moved?: undefined })>(
          "POST",
          `/api/v1/reservations/${id}/move`,
          input,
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
        call<{ guestId: string; status: string } | (Problem & { guestId?: undefined })>(
          "POST",
          `/api/v1/guests/${id}/notes`,
          { text },
        ),
      /** Mark a guest the host does not want back, with the reason; null takes it back. */
      doNotHostAgain: (id: string, why: string | null) =>
        call<
          | { guestId: string; doNotHostAgain: NotWantedBack | null; staysToCome: GuestStay[] }
          | (Problem & { guestId?: undefined })
        >("PUT", `/api/v1/guests/${id}/do-not-host-again`, {
          doNotHostAgain: why !== null,
          ...(why === null ? {} : { why }),
        }),
    },
    conversations: {
      /** The conversation of a reservation, opened when the guest has not written yet. */
      start: (reservationId: string, propertyId: string) =>
        call<{ conversationId: string; propertyId: string }>(
          "POST",
          `/api/v1/reservations/${reservationId}/conversation`,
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
    channels: { list: () => call<Array<Record<string, unknown>>>("GET", "/api/v1/channels") },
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
