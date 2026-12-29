import {
  bookingReference,
  cancelBill,
  chargeExtra,
  diffProjection,
  directBookingChange,
  directBookingRevision,
  holdExpiry,
  hourAt,
  Id,
  letterheadParams,
  LocalDate,
  moneyIn,
  parsePolicy,
  planFor,
  rulesOf,
  soldHere,
  NO_BOOKING_RULES,
  openDirect,
  openNights,
  projectRevision,
  quote as buildQuote,
  REDUCTION_ENDED,
  otherStays,
  OTHER_DATES_WITHIN,
  searchOffers,
  type BookingRevisionPayload,
  type BookingRules,
  type CancellationPolicy,
  type ChosenExtra,
  type Clock,
  type Crypto,
  type Id as IdT,
  type Mailer,
  type Offer,
  type OpenNights,
  type OtherStay,
  type PaymentIntent,
  type PaymentProvider,
  type QuotedPlan,
  type PricingDefaults,
  type PromoCode,
  type PromoProblem,
  type Quote,
  type SearchableRoomType,
  type SearchQuery,
  type Spot,
  type StayTerms,
  type TaxRules,
  guestGuide,
  type GuestGuideSection,
  withoutEnding,
} from "@pms/core";
import {
  asSystem,
  DrizzleAuditWriter,
  DrizzleBillingRepository,
  DrizzleBookingEngineRepository,
  DrizzleBookingRepository,
  DrizzleBookingRulesRepository,
  DrizzleChannelRepository,
  DrizzleGuideRepository,
  DrizzleLetterheadRepository,
  DrizzleMessagingRepository,
  DrizzleOperationsRepository,
  DrizzlePaymentPlanRepository,
  DrizzlePaymentScheduleRepository,
  DrizzlePricingDefaultsRepository,
  DrizzleReservationRepository,
  DrizzleTermsRepository,
  lockInventory,
  lockPlaces,
  lockStay,
  rawRows,
  sql,
  withoutTenant,
  type Db,
  type EngineSettings,
  type HoldRow,
  type ReservationDetail,
  type StorefrontProperty,
  type Tx,
  DrizzleAccessRepository,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { guestAccess, isOff, planAccess, type GuestAccess } from "./access.js";
import { freeForGuest, offerNow, recomputeAvailability, recomputeNights } from "./availability.js";
import {
  bookedExtras,
  followMoney,
  followPayments,
  stayCost,
  writeCharges,
} from "./booking-money.js";
import type { TxRunner } from "./channels.js";
import { eachOrg } from "./each-org.js";
import { askConfirmation, confirmationMail, countAsAsked, guestPageLink } from "./guest-mail.js";
import { takesPayments, wordsInstead } from "./asking.js";
import { askRefund } from "./refunds.js";

export interface EngineDeps {
  db: Db;
  clock: Clock;
  crypto: Crypto;
  log: Logger;
  mailer: Mailer;
  payments: PaymentProvider;
  /** Public base URL for portal links in mails. */
  appUrl?: string;
}

/** Errors the funnel shows the guest verbatim (recoverable, spec 10 §10.4); everything else is a 500. */
export class EngineError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const repoFor = (deps: { crypto: Crypto }, tx: Tx, orgId: string) =>
  new DrizzleBookingEngineRepository(tx, orgId, deps.crypto);
const lastNight = (departureDate: string): string =>
  LocalDate.parse(departureDate).plusDays(-1).toString();

// ---- the direct channel (spec 10 §10.1) --------------------------------------------------------------

/**
 * The direct channel is a ChannelConnection with adapter_code "direct": rates and
 * availability flow through the same pipeline, channel mix reports it without a special case.
 */
export async function enableDirectChannel(
  deps: { crypto: Crypto },
  tx: Tx,
  orgId: string,
  propertyId: string,
  enabled: boolean,
): Promise<string> {
  const repo = repoFor(deps, tx, orgId);
  const settings = await repo.settings(propertyId);
  let connectionId = settings.connectionId;
  const channels = new DrizzleChannelRepository(tx, orgId);
  if (!connectionId) {
    connectionId = Id.next();
    await channels.insertConnection({
      id: connectionId,
      propertyId,
      adapterCode: "direct",
      settings: { kind: "booking_engine" },
    });
  }
  await channels.updateConnection(connectionId, {
    state: enabled ? "active" : "paused",
    isActive: enabled,
  });
  await repo.saveSettings(propertyId, { enabled, connectionId });
  return connectionId;
}

// ---- search (BE-1, BE-2, BE-4) ------------------------------------------------------------------------

/** What a stay costs at a property today, and how its guest pays (BE-1). */
export interface PlacePrices {
  pricing: Pick<PricingDefaults, "fees" | "discounts">;
  taxes: TaxRules;
  guarantee: EngineSettings["guarantee"];
  /** The payment plan of whoever books here directly; without one the guarantee decides. */
  plan: QuotedPlan | null;
  /** The day it is there today. */
  bookedOn: string;
}

/** What turns an offer into the whole price a guest pays on the website. */
export interface PriceSheet extends PlacePrices {
  /** Cards can be charged here; without that the guest settles what is due with the host. */
  canCharge: boolean;
}

export interface PropertySearch {
  offers: Offer[];
  promo: PromoCode | null;
  /** The code the guest typed is not one of ours, or belongs to another property. */
  promoProblem: PromoProblem | null;
  /** What is free instead when nothing is on the dates asked for, each with its whole price. */
  others: OtherDates[];
}

export interface OtherDates extends OtherStay {
  quote: Quote;
}

/** The nights around the ones asked for, where other dates are looked for. */
const around = (q: SearchQuery): [from: string, to: string] => [
  LocalDate.parse(q.arrivalDate).minusDays(OTHER_DATES_WITHIN).toString(),
  LocalDate.parse(q.departureDate).plusDays(OTHER_DATES_WITHIN).toString(),
];

/** The nearest dates that can be booked, priced as if the guest had asked for them. */
const otherDates = (
  sheet: PriceSheet,
  propertyId: string,
  roomTypes: SearchableRoomType[],
  q: SearchQuery,
): OtherDates[] =>
  otherStays(propertyId, roomTypes, q, sheet.bookedOn).map((s) => ({
    ...s,
    quote: quoteOffer(sheet, s.offer, { ...q, ...s }),
  }));

/** The prices of one property as they are today, for every stay that is sold here. */
export async function placePrices(
  deps: { crypto: Crypto; clock: Clock },
  tx: Tx,
  orgId: string,
  propertyId: string,
): Promise<PlacePrices> {
  const settings = await repoFor(deps, tx, orgId).settings(propertyId);
  const [p] = await rawRows<{ timezone: string }>(
    tx,
    sql`select timezone from property where id = ${propertyId}`,
  );
  return {
    pricing: await new DrizzlePricingDefaultsRepository(tx).get(propertyId),
    taxes: settings.taxes,
    guarantee: settings.guarantee,
    plan: await new DrizzlePaymentPlanRepository(tx, orgId).direct(propertyId),
    bookedOn: deps.clock.today(p?.timezone ?? "UTC").toString(),
  };
}

type SaleDeps = Pick<EngineDeps, "crypto" | "clock" | "payments">;

/** The price sheet of one property, for every price its booking page gives. */
export async function priceSheet(
  deps: SaleDeps,
  tx: Tx,
  orgId: string,
  propertyId: string,
): Promise<PriceSheet> {
  return {
    ...(await placePrices(deps, tx, orgId, propertyId)),
    canCharge: takesPayments(deps.payments),
  };
}

/** The itemised price of an offer for a party (BE-1). */
export function quoteOffer(
  sheet: PriceSheet,
  offer: Offer,
  q: Pick<SearchQuery, "arrivalDate" | "departureDate" | "adults" | "children" | "pets">,
  opts: { extras?: ChosenExtra[]; promo?: PromoCode | null } = {},
): Quote {
  return buildQuote({
    offer,
    adults: q.adults,
    children: q.children,
    pets: q.pets ?? 0,
    extras: opts.extras ?? [],
    promo: opts.promo ?? null,
    taxes: sheet.taxes,
    guarantee: sheet.guarantee,
    fees: sheet.pricing.fees,
    discounts: sheet.pricing.discounts,
    plan: sheet.plan,
    canCharge: sheet.canCharge,
    bookedOn: sheet.bookedOn,
    arrivalDate: q.arrivalDate,
    departureDate: q.departureDate,
  });
}

/** When guests can arrive and how far ahead they can book, by the host's rules (spec 06 §6.4). */
export interface BookingDays {
  rules: BookingRules;
  open: OpenNights;
}

export async function bookingDays(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  propertyId: string,
): Promise<BookingDays> {
  const place = await new DrizzleBookingRulesRepository(tx, orgId).forPlace(propertyId);
  const rules = place?.rules ?? NO_BOOKING_RULES;
  const now = hourAt(deps.clock.now().epochMilliseconds, place?.timezone ?? "UTC");
  return { rules, open: openNights(rules, now) };
}

/** Local search over our own ARI: no provider round trip, every restriction honoured. */
export async function searchProperty(
  deps: SaleDeps,
  tx: Tx,
  orgId: string,
  propertyId: string,
  q: SearchQuery,
): Promise<PropertySearch> {
  const repo = repoFor(deps, tx, orgId);
  const sheet = await priceSheet(deps, tx, orgId, propertyId);
  const roomTypes = await repo.searchable(propertyId, q.arrivalDate, q.departureDate);
  const offers = q.arrivalDate < sheet.bookedOn ? [] : searchOffers(propertyId, roomTypes, q);
  const { promo, promoProblem } = await resolvePromo(repo, q, propertyId);
  const others =
    offers.length === 0
      ? otherDates(sheet, propertyId, await repo.searchable(propertyId, ...around(q)), q)
      : [];
  return { offers, promo, promoProblem, others };
}

async function resolvePromo(
  repo: DrizzleBookingEngineRepository,
  q: SearchQuery,
  propertyId: string,
): Promise<{ promo: PromoCode | null; promoProblem: PromoProblem | null }> {
  const code = q.promoCode?.trim();
  if (!code) return { promo: null, promoProblem: null };
  const promo = await repo.promo(code);
  if (!promo || !promo.active) return { promo: null, promoProblem: { kind: "unknown" } };
  if (promo.propertyId && promo.propertyId !== propertyId)
    return { promo: null, promoProblem: { kind: "other_property" } };
  return { promo, promoProblem: null };
}

export interface StorefrontResult {
  property: StorefrontProperty;
  /** Cheapest offer for the query, or null when nothing is sellable for these dates. */
  from: Offer | null;
  /** What that offer costs the party altogether: fees, discount and taxes included (BE-1). */
  quote: Quote | null;
  /** The dates of the offer when they are not the ones asked for, because nothing was free then. */
  instead: { arrivalDate: string; departureDate: string } | null;
}

/** With nothing free at all, how many places are looked at again for other dates. */
const PLACES_LOOKED_AT_AGAIN = 12;

/** How many days lie between the arrival asked for and this one, whichever comes first. */
const daysAway = (q: SearchQuery, arrivalDate: string): number =>
  Math.abs(LocalDate.parse(q.arrivalDate).daysUntil(LocalDate.parse(arrivalDate)));

/** The other stay to show when there is room for one: enough nights, else the nearest, else a part. */
const closest = (stays: OtherDates[], q: SearchQuery): OtherDates | undefined =>
  stays.find((s) => s.how === "longer") ??
  stays
    .filter((s) => s.how !== "shorter")
    .sort((a, b) => daysAway(q, a.arrivalDate) - daysAway(q, b.arrivalDate))[0] ??
  stays[0];

/** Portfolio-first storefront (spec 10 §10.3): every enabled property with its best price for the dates. */
export async function searchPortfolio(
  deps: SaleDeps,
  tx: Tx,
  orgId: string,
  q: SearchQuery | null,
  filter: { attributes?: string[] } = {},
): Promise<StorefrontResult[]> {
  const repo = repoFor(deps, tx, orgId);
  const properties = await repo.storefront(filter);
  if (!q)
    return properties.map((property) => ({ property, from: null, quote: null, instead: null }));
  const plans = await new DrizzlePaymentPlanRepository(tx, orgId).list();
  const sheetOf = (property: StorefrontProperty): PriceSheet => ({
    pricing: property.pricing,
    taxes: property.settings.taxes,
    guarantee: property.settings.guarantee,
    plan: planFor(plans, {
      propertyId: property.id,
      channel: "direct",
      currency: property.currency,
    }),
    canCharge: takesPayments(deps.payments),
    bookedOn: deps.clock.today(property.timezone).toString(),
  });
  /** The rooms of these places, asked for once and not once for each. */
  const roomsOf = (of: StorefrontProperty[], ...nights: [from: string, to: string]) =>
    repo.searchableOf(
      of.map((p) => p.id),
      ...nights,
    );
  const out: StorefrontResult[] = [];
  const rooms = await roomsOf(properties, q.arrivalDate, q.departureDate);
  for (const property of properties) {
    const sheet = sheetOf(property);
    if (q.arrivalDate < sheet.bookedOn) continue;
    // the cheapest comes first
    const [from] = searchOffers(property.id, rooms.get(property.id) ?? [], q);
    if (from) out.push({ property, from, quote: quoteOffer(sheet, from, q), instead: null });
  }
  if (out.length > 0) return out;
  // nothing at all: the nearest dates of each place are worth more to a guest than an empty page
  const again = properties.slice(0, PLACES_LOOKED_AT_AGAIN);
  const near = await roomsOf(again, ...around(q));
  for (const property of again) {
    const other = closest(
      otherDates(sheetOf(property), property.id, near.get(property.id) ?? [], q),
      q,
    );
    if (!other) continue;
    const { arrivalDate, departureDate, offer: from, quote } = other;
    out.push({ property, from, quote, instead: { arrivalDate, departureDate } });
  }
  const away = (r: StorefrontResult) => daysAway(q, r.instead?.arrivalDate ?? q.arrivalDate);
  return out.sort((a, b) => away(a) - away(b));
}

// ---- holds (BE-5) -----------------------------------------------------------------------------------

export interface HoldInput {
  propertyId: string;
  roomTypeId: string;
  ratePlanId: string;
  arrivalDate: string;
  departureDate: string;
  adults: number;
  children: number;
  childAges: number[];
  pets?: number;
  extras: Array<{ id: string; quantity: number }>;
  promoCode: string | null;
  locale: string;
}

export interface HoldResult {
  holdId: string;
  offer: Offer;
  quote: Quote;
  expiresAt: string;
  settings: EngineSettings;
}

async function priceHold(
  deps: SaleDeps,
  tx: Tx,
  orgId: string,
  input: HoldInput,
): Promise<{ offer: Offer; quote: Quote; settings: EngineSettings; terms: StayTerms }> {
  const repo = repoFor(deps, tx, orgId);
  const q: SearchQuery = {
    arrivalDate: input.arrivalDate,
    departureDate: input.departureDate,
    adults: input.adults,
    children: input.children,
    childAges: input.childAges,
    pets: input.pets ?? 0,
    promoCode: input.promoCode,
  };
  const roomTypes = await repo.searchable(input.propertyId, q.arrivalDate, q.departureDate);
  const offer = searchOffers(input.propertyId, roomTypes, q).find(
    (o) => o.roomTypeId === input.roomTypeId && o.ratePlanId === input.ratePlanId,
  );
  if (!offer)
    throw new EngineError("not_available", "These dates are no longer available for that room");
  const settings = await repo.settings(input.propertyId);
  const catalogue = await repo.extras(input.propertyId);
  const extras: ChosenExtra[] = [];
  for (const e of input.extras) {
    const found = catalogue.find((c) => c.id === e.id && c.active);
    if (found && e.quantity > 0) extras.push({ extra: found, quantity: e.quantity });
  }
  const { promo, promoProblem } = await resolvePromo(repo, q, input.propertyId);
  if (promoProblem) throw new EngineError("promo_invalid", `This code: ${promoProblem.kind}`);
  const sheet = await priceSheet(deps, tx, orgId, input.propertyId);
  // the day at the place, not on the server: a page left open overnight asks for yesterday
  if (input.arrivalDate < sheet.bookedOn)
    throw new EngineError("not_available", "That arrival day is over");
  const quote = quoteOffer(sheet, offer, q, { extras, promo });
  return {
    offer,
    quote,
    settings,
    terms: {
      pets: input.pets ?? 0,
      fees: sheet.pricing.fees,
      waived: [],
      extras: bookedExtras(extras),
      taxes: sheet.taxes,
      discount: quote.discount,
      rules: rulesOf(sheet.plan),
      cancellation: await cancellationPolicy(tx, input.propertyId),
      askGuest: true,
    },
  };
}

/** BE-5: a hold takes the rooms out of availability (OTAs included) for 15 minutes. */
export async function createHold(
  deps: SaleDeps,
  tx: Tx,
  orgId: string,
  input: HoldInput,
): Promise<HoldResult> {
  const repo = repoFor(deps, tx, orgId);
  const nowIso = deps.clock.now().toString();
  // two guests pressing "Book" at once wait for each other: the second one sees the room gone
  await lockPlaces(tx, [input.propertyId]);
  const { offer, quote, settings, terms } = await priceHold(deps, tx, orgId, input);
  // counted now as well: the calendar may be a few seconds behind what a channel has just sold
  const nights = await offerNow(tx, orgId, {
    propertyId: input.propertyId,
    roomTypeId: input.roomTypeId,
    from: input.arrivalDate,
    to: lastNight(input.departureDate),
    nowMs: Date.parse(nowIso),
  });
  if (offer.available < 1 || nights.length === 0 || nights.some((n) => openDirect(n) < 1))
    throw new EngineError("not_available", "The last room was just taken");
  const expiresAt = holdExpiry(nowIso);
  const holdId = await repo.createHold({
    propertyId: input.propertyId,
    roomTypeId: input.roomTypeId,
    ratePlanId: input.ratePlanId,
    arrivalDate: input.arrivalDate,
    departureDate: input.departureDate,
    adults: input.adults,
    children: input.children,
    childAges: input.childAges,
    pets: terms.pets,
    quote,
    terms,
    promoCode: quote.promoCode,
    extras: input.extras,
    locale: input.locale,
    expiresAt,
  });
  await recomputeAvailability(
    tx,
    orgId,
    input.roomTypeId,
    input.arrivalDate,
    lastNight(input.departureDate),
    Date.parse(nowIso),
    "direct_hold",
  );
  await audit(
    deps,
    tx,
    orgId,
    holdId,
    "booking_engine:hold",
    { kind: "hold", id: holdId },
    {
      propertyId: input.propertyId,
      roomTypeId: input.roomTypeId,
      arrivalDate: input.arrivalDate,
      departureDate: input.departureDate,
      totalMinor: quote.totalMinor,
    },
  );
  return { holdId, offer, quote, expiresAt, settings };
}

/** So long the room is kept for a guest who pays, also when their time runs out meanwhile. */
const PAYING_MS = 10 * 60_000;

/**
 * Right before the payment: the guest keeps the room until `until`, also when their time ran out
 * and nobody else came. False when somebody did: nobody is charged for a room that is gone.
 */
async function keepHold(
  deps: { crypto: Crypto },
  tx: Tx,
  orgId: string,
  hold: HoldRow,
  nowIso: string,
  until: string,
): Promise<boolean> {
  const repo = repoFor(deps, tx, orgId);
  if (hold.expiresAt > nowIso) {
    if (hold.expiresAt < until) await repo.updateHold(hold.id, { expiresAt: until });
    return true;
  }
  // its time is over, so it no longer counts: is the room still nobody's? Asked as in `createHold`,
  // one guest after the other; how late strangers may book is not this guest's question
  await lockPlaces(tx, [hold.propertyId]);
  const nowMs = Date.parse(nowIso);
  const { propertyId, roomTypeId, arrivalDate: from } = hold;
  const to = lastNight(hold.departureDate);
  const nights = await freeForGuest(
    tx,
    orgId,
    { propertyId, roomTypeId, from, to, nowMs },
    new Set(),
  );
  if (nights.length === 0 || nights.some((n) => openDirect(n) < hold.rooms)) return false;
  await repo.updateHold(hold.id, { expiresAt: until });
  await recomputeAvailability(tx, orgId, roomTypeId, from, to, nowMs, "direct_hold");
  return true;
}

/** The guest-details step; the hold keeps the sealed details for the confirm step and, with consent, recovery. */
export async function saveHoldGuest(
  deps: { crypto: Crypto },
  tx: Tx,
  orgId: string,
  holdId: string,
  guest: NonNullable<HoldRow["guest"]>,
  consentMarketing: boolean,
): Promise<void> {
  const repo = repoFor(deps, tx, orgId);
  const hold = await repo.hold(holdId);
  if (!hold || hold.state !== "held") throw new EngineError("hold_gone", "Your hold has expired");
  await repo.updateHold(holdId, { guest, consentMarketing });
}

/** How long a hold whose guest is on a hosted checkout outlives its expiry. */
const PAYMENT_GRACE_MS = 30 * 60_000;

/** Expired holds give the rooms back; scheduled every minute (BE-5). */
export async function expireHolds(deps: EngineDeps, orgId?: string): Promise<number> {
  const nowIso = deps.clock.now().toString();
  const orgs = orgId
    ? [orgId]
    : (
        await withoutTenant(deps.db, (tx) =>
          rawRows<{ org_id: string }>(
            tx,
            sql`select distinct org_id from booking_hold where state = 'held' and expires_at <= ${nowIso}`,
          ),
        )
      ).map((r) => r.org_id);
  let released = 0;
  await eachOrg(deps.log, "holds.expire", orgs, async (org) => {
    const expired = await asSystem(deps.db, org, (tx) =>
      repoFor(deps, tx, org).expiredHolds(nowIso),
    );
    // each by itself: a hold that cannot be settled keeps no other guest from a room or a booking
    for (const h of expired) {
      const paid = h.paymentIntentId ? await readPayment(deps, h.id, h.paymentIntentId) : null;
      try {
        const done = await asSystem(deps.db, org, (tx) =>
          settleHold(deps, tx, org, h, paid, nowIso),
        );
        if (done.released) released++;
        await sendQuietly(deps, done.mail);
      } catch (err) {
        // when the money is taken the room is kept, and this says so loudly
        deps.log.error(
          { orgId: org, holdId: h.id, ...(paid ? { payment: paid.intentId } : {}), err },
          paid?.status === "succeeded"
            ? "booking_engine.paid_hold_not_converted"
            : "booking_engine.hold_not_settled",
        );
      }
    }
  });
  return released;
}

/** What became of the payment of a hold; one that cannot be read counts as still under way. */
async function readPayment(
  deps: EngineDeps,
  holdId: string,
  intentId: string,
): Promise<PaymentIntent> {
  try {
    return await deps.payments.confirmIntent(intentId);
  } catch (e) {
    deps.log.warn(
      { holdId, err: e instanceof Error ? e.message : String(e) },
      "booking_engine.hold_payment_unreadable",
    );
    return { intentId, status: "requires_action" };
  }
}

type ExpiredHold = Awaited<ReturnType<DrizzleBookingEngineRepository["expiredHolds"]>>[number];

/**
 * A hold whose time is over. A guest who paid on a hosted checkout and never came back still gets
 * the booking (never silently lose a booking), one who is still paying keeps the room for a grace
 * period, and every other room goes back.
 */
async function settleHold(
  deps: EngineDeps,
  tx: Tx,
  orgId: string,
  h: ExpiredHold,
  paid: PaymentIntent | null,
  nowIso: string,
): Promise<{ released: boolean; mail: Mail | null }> {
  const repo = repoFor(deps, tx, orgId);
  if (paid?.status === "succeeded") {
    const claim = await repo.claimHold(h.id, `sweep:${h.id}`);
    const hold = claim.claimed ? await repo.hold(h.id) : null;
    if (!hold) return { released: false, mail: null };
    // not released yet, the hold still owns its room: convert it at the price it quoted
    const owned = { ...hold, expiresAt: new Date(Date.parse(nowIso) + 1000).toISOString() };
    return { released: false, mail: (await finalize(deps, tx, orgId, owned, paid, nowIso)).mail };
  }
  if (
    paid?.status === "requires_action" &&
    Date.parse(nowIso) - Date.parse(h.expiresAt) < PAYMENT_GRACE_MS
  )
    return { released: false, mail: null };
  if (!(await repo.expireHold(h.id, nowIso))) return { released: false, mail: null };
  await recomputeAvailability(
    tx,
    orgId,
    h.roomTypeId,
    h.arrivalDate,
    lastNight(h.departureDate),
    Date.parse(nowIso),
    "direct_hold_expired",
  );
  return { released: true, mail: null };
}

/** Spec 10 §10.5 abandonment recovery: off by default, consent required, exactly one mail per checkout. */
export async function sendAbandonmentMails(deps: EngineDeps, orgId: string): Promise<number> {
  const since = new Date(Date.parse(deps.clock.now().toString()) - 48 * 3_600_000).toISOString();
  const candidates = await asSystem(deps.db, orgId, async (tx) => {
    const repo = repoFor(deps, tx, orgId);
    const out = [];
    for (const h of await repo.abandoned(since)) {
      const settings = await repo.settings(h.propertyId);
      if (!settings.abandonmentEmails) continue;
      const head = await new DrizzleLetterheadRepository(tx, orgId).forProperty(h.propertyId);
      if (head) out.push({ ...h, letterhead: letterheadParams(head) });
    }
    return out;
  });
  let sent = 0;
  for (const h of candidates) {
    await deps.mailer.send({
      to: h.guest.email,
      template: "booking_abandoned",
      locale: h.locale,
      params: {
        ...h.letterhead,
        name: h.guest.name,
        arrival: h.arrivalDate,
        departure: h.departureDate,
        url: `${withoutEnding(deps.appUrl ?? "", "/")}/book/${h.propertyId}?arrival=${h.arrivalDate}&departure=${h.departureDate}`,
      },
    });
    await asSystem(deps.db, orgId, (tx) => repoFor(deps, tx, orgId).markRecoveryMailed(h.id));
    sent++;
  }
  return sent;
}

// ---- confirm (BE-6, BE-7, BE-8) ---------------------------------------------------------------------

export interface ConfirmInput {
  holdId: string;
  /** From the confirm button; a retry with the same key returns the same booking. */
  idempotencyKey: string;
  /** A provider token from hosted fields; never a PAN. */
  paymentMethodToken: string | null;
}

export type ConfirmResult =
  | { state: "confirmed"; bookingId: string; reference: string; portalToken: string | null }
  | { state: "requires_action"; holdId: string; nextAction: string }
  | { state: "declined"; holdId: string; reason: string };

/**
 * The confirm step in three phases so the card call never runs inside a tenant
 * transaction: claim the hold, talk to the payment provider, then make the booking.
 */
export async function confirmBooking(
  deps: EngineDeps,
  orgId: string,
  input: ConfirmInput,
  run: TxRunner,
): Promise<ConfirmResult> {
  const nowIso = deps.clock.now().toString();
  const until = new Date(Date.parse(nowIso) + PAYING_MS).toISOString();
  const claim = await run(async (tx) => {
    const repo = repoFor(deps, tx, orgId);
    const hold = await repo.hold(input.holdId);
    if (!hold) throw new EngineError("hold_gone", "Your hold has expired");
    const c = await repo.claimHold(input.holdId, input.idempotencyKey);
    // a room that went to somebody else is not charged for; whoever comes back from the payment
    // page may have paid already, and is asked about that first
    if (c.claimed && !hold.paymentIntentId)
      if (!(await keepHold(deps, tx, orgId, hold, nowIso, until)))
        return { hold, claimed: false, bookingId: null, state: "taken" };
    return { hold, ...c };
  });
  if (!claim.claimed) {
    if (claim.state === "converted" && claim.bookingId) {
      const b = await run((tx) => bookingRef(tx, claim.bookingId!));
      return { state: "confirmed", bookingId: claim.bookingId, reference: b, portalToken: null };
    }
    throw new EngineError("hold_gone", "Your hold has expired; please search again");
  }
  const hold = claim.hold;
  if (!hold.guest) throw new EngineError("guest_required", "Guest details are missing");

  // phase 2: the payment, outside any transaction
  const dueNow = hold.quote.dueNowMinor;
  const keepFor = keepsCard(deps.payments, hold.quote)
    ? { name: `${hold.guest.name} ${hold.guest.surname}`.trim(), email: hold.guest.email }
    : null;
  let intent: PaymentIntent | null = null;
  if (dueNow > 0 || keepFor) {
    const redirect = deps.payments.checkout === "redirect";
    if (hold.paymentIntentId) intent = await deps.payments.confirmIntent(hold.paymentIntentId);
    else {
      if (!input.paymentMethodToken && !redirect)
        throw new EngineError("payment_required", "A payment method is required");
      const once = {
        // one intent per confirm attempt: a retry after a decline is a new attempt, a double click is not
        idempotencyKey: `hold:${hold.id}:${input.idempotencyKey}`,
        metadata: { hold_id: hold.id, property_id: hold.propertyId },
      };
      if (dueNow === 0 && keepFor)
        intent = await deps.payments.keepCard!({
          ...once,
          paymentMethodToken: input.paymentMethodToken ?? "",
          keepFor,
        });
      else
        intent = await deps.payments.createIntent({
          amountMinor: dueNow,
          currency: hold.quote.currency,
          paymentMethodToken: input.paymentMethodToken ?? "",
          capture: "automatic",
          // a hosted checkout (Whop) brings the guest back to this checkout, which confirms again
          ...(redirect
            ? {
                returnUrl: `${withoutEnding(deps.appUrl ?? "", "/")}/book/${hold.propertyId}/checkout/${hold.id}?paid=1`,
              }
            : {}),
          description: `Stay ${hold.arrivalDate} → ${hold.departureDate}`,
          ...once,
          ...(keepFor ? { keepFor } : {}),
        });
    }
    if (intent.status === "requires_action") {
      const next = intent.nextAction ?? "";
      await run((tx) =>
        repoFor(deps, tx, orgId).updateHold(hold.id, { paymentIntentId: intent!.intentId }),
      );
      return { state: "requires_action", holdId: hold.id, nextAction: next };
    }
    if (intent.status === "failed") {
      await run((tx) => repoFor(deps, tx, orgId).updateHold(hold.id, { paymentIntentId: null }));
      return {
        state: "declined",
        holdId: hold.id,
        reason: intent.failureReason ?? "Payment was not accepted",
      };
    }
  }

  // phase 3: the booking, on the one booking path (spec 08 §8.11), in the room that was kept for
  // them; then the mail: a mail server that is down must not undo a booking the guest has paid for
  const owned = { ...hold, expiresAt: until };
  const made = await run(async (tx) => finalize(deps, tx, orgId, owned, intent, nowIso));
  const { mail } = made;
  if (mail && (await sendQuietly(deps, mail)) && made.result.state === "confirmed") {
    const { bookingId } = made.result;
    await run((tx) => countAsAsked(deps, tx, orgId, bookingId, mail));
  }
  return made.result;
}

/** Whether this booking asks the guest to leave a card for what comes later (PAY-8). */
export const keepsCard = (payments: PaymentProvider, quote: Quote): boolean =>
  payments.keepsCards === true && payments.keepCard !== undefined && quote.keepCard;

type Mail = Parameters<Mailer["send"]>[0];

/** Mail that follows from something already done: a failure is logged, and undoes nothing. */
export async function sendQuietly(
  deps: Pick<EngineDeps, "mailer" | "log">,
  mail: Mail | null,
): Promise<boolean> {
  if (!mail) return false;
  try {
    await deps.mailer.send(mail);
    return true;
  } catch (e) {
    deps.log.error(
      { template: mail.template, err: e instanceof Error ? e.message : String(e) },
      "mail.after_commit_failed",
    );
    return false;
  }
}

async function bookingRef(tx: Tx, bookingId: string): Promise<string> {
  const [r] = await rawRows<{ code: string | null }>(
    tx,
    sql`select ota_reservation_code as code from booking where id = ${bookingId}`,
  );
  return r?.code ?? bookingReference(bookingId);
}

interface Finalized {
  result: ConfirmResult;
  mail: Mail | null;
}

async function finalize(
  deps: EngineDeps,
  tx: Tx,
  orgId: string,
  hold: HoldRow,
  intent: PaymentIntent | null,
  nowIso: string,
): Promise<Finalized> {
  const repo = repoFor(deps, tx, orgId);
  // two confirmations at the same moment: the second waits here and finds the booking made (BE-6)
  const already = await repo.lockedHoldBooking(hold.id);
  if (already)
    return {
      result: {
        state: "confirmed",
        bookingId: already,
        reference: await bookingRef(tx, already),
        portalToken: null,
      },
      mail: null,
    };
  const guest = hold.guest!;
  // a live hold owns its room; one that ran out converts only if the room is still free
  const repriced =
    hold.expiresAt > nowIso && hold.terms
      ? null
      : await priceHold(deps, tx, orgId, {
          propertyId: hold.propertyId,
          roomTypeId: hold.roomTypeId,
          ratePlanId: hold.ratePlanId,
          arrivalDate: hold.arrivalDate,
          departureDate: hold.departureDate,
          adults: hold.adults,
          children: hold.children,
          childAges: hold.childAges,
          pets: hold.pets,
          extras: hold.extras,
          promoCode: hold.promoCode,
          locale: hold.locale,
        }).catch((e: unknown) => {
          if (e instanceof EngineError && hold.expiresAt > nowIso) return null;
          throw e;
        });
  // BE-1: the price shown is the price charged. The quote on the hold is what the guest saw,
  // and the terms it was worked out from are what the booking is made on.
  const quoteNow = hold.quote;
  const terms: StayTerms = hold.terms ?? {
    pets: 0,
    fees: [],
    waived: [],
    extras: repriced?.terms.extras ?? [],
    taxes: repriced?.terms.taxes ?? (await repo.settings(hold.propertyId)).taxes,
    discount: quoteNow.discount,
    rules: repriced?.terms.rules ?? [],
    cancellation: await cancellationPolicy(tx, hold.propertyId),
    askGuest: true,
  };
  const nightly = quoteNow.nightly ?? nightlyFrom(hold);
  const discounted = applyDiscount(nightly, quoteNow.discountMinor);
  const [prop] = await rawRows<{
    title: string;
    currency: string;
    timezone: string;
  }>(tx, sql`select title, currency, timezone from property where id = ${hold.propertyId}`);
  const rev = directBookingRevision(
    {
      bookingId: Id.next(),
      propertyId: hold.propertyId,
      roomTypeId: hold.roomTypeId,
      ratePlanId: hold.ratePlanId,
      arrivalDate: hold.arrivalDate,
      departureDate: hold.departureDate,
      currency: quoteNow.currency || prop?.currency || "EUR",
      occupancy: {
        adults: hold.adults,
        children: hold.children,
        infants: 0,
        ...(hold.childAges.length ? { ages: hold.childAges } : {}),
      },
      customer: {
        name: guest.name,
        surname: guest.surname,
        email: guest.email,
        ...(guest.phone ? { phone: guest.phone } : {}),
        language: guest.language,
      },
      source: "direct",
      nowIso,
    },
    {
      ok: true,
      reasons: [],
      totalMinor: Object.values(discounted).reduce((a, b) => a + b, 0),
      nightly: discounted,
    },
  );
  if (!rev.ok) throw new EngineError("booking_invalid", rev.error.message);
  const bookingId = await applyDirectRevision(deps, tx, orgId, rev.value, "direct_booking", {
    holdId: hold.id,
  });
  if (quoteNow.promoCode) await repo.usePromo(quoteNow.promoCode);

  // folio: fees, extras and taxes as lines of their own, the payment as captured (spec 10 §10.5),
  // then what the rules still expect after today's payment (§10.4b)
  await new DrizzleTermsRepository(tx, orgId).save(bookingId, terms);
  await writeCharges(tx, orgId, bookingId);
  if (intent && quoteNow.dueNowMinor > 0) {
    const billing = new DrizzleBillingRepository(tx, orgId);
    await billing.addPayment(await billing.ensureFolio(bookingId), {
      method: "card",
      amountMinor: quoteNow.dueNowMinor,
      state: intent.status === "requires_capture" ? "held" : "captured",
      providerRef: intent.intentId,
    });
  }
  if (intent?.savedCard)
    await new DrizzlePaymentScheduleRepository(tx, orgId).keepCard(
      bookingId,
      await deps.crypto.seal(intent.savedCard),
    );
  await followPayments(deps, tx, orgId, bookingId);

  // the direct thread (spec 10 §10.6), the door code (spec 15 M7 exit), the portal link, the mail (BE-7)
  const [b] = await rawRows<{ code: string | null }>(
    tx,
    sql`select ota_reservation_code as code from booking where id = ${bookingId}`,
  );
  await new DrizzleMessagingRepository(tx, orgId, deps.crypto).ensureThreadForBooking(bookingId);
  await planAccess(deps, tx, orgId, { propertyId: hold.propertyId, bookingIds: [bookingId] });
  const page = await guestPageLink(deps, tx, orgId, bookingId, hold.departureDate);
  await audit(
    deps,
    tx,
    orgId,
    hold.id,
    "booking:create",
    { kind: "booking", id: bookingId },
    { holdId: hold.id, totalMinor: quoteNow.totalMinor, paid: quoteNow.dueNowMinor },
  );
  return {
    result: {
      state: "confirmed",
      bookingId,
      reference: b?.code ?? bookingReference(bookingId),
      portalToken: page.token,
    },
    mail: await confirmationMail(deps, tx, orgId, bookingId, page.url),
  };
}

function nightlyFrom(hold: HoldRow): Record<string, number> {
  // a quote stored without its nights: even split, remainder on the last night
  const out: Record<string, number> = {};
  const nights = hold.quote.nights;
  const each = Math.floor(hold.quote.roomMinor / nights);
  let d = LocalDate.parse(hold.arrivalDate);
  for (let i = 0; i < nights; i++, d = d.plusDays(1))
    out[d.toString()] = i === nights - 1 ? hold.quote.roomMinor - each * (nights - 1) : each;
  return out;
}

/** A discount lowers what the owner statement sees: spread over the nights, remainder on the last. */
export function applyDiscount(
  nightly: Record<string, number>,
  discountMinor: number,
): Record<string, number> {
  if (discountMinor <= 0) return nightly;
  const dates = Object.keys(nightly).sort();
  const total = dates.reduce((a, d) => a + nightly[d]!, 0);
  const out: Record<string, number> = {};
  let given = 0;
  dates.forEach((d, i) => {
    const share =
      i === dates.length - 1
        ? discountMinor - given
        : Math.floor((discountMinor * nightly[d]!) / Math.max(1, total));
    given += share;
    out[d] = nightly[d]! - share;
  });
  return out;
}

/**
 * Staff, phone, walk-in and direct bookings are revisions like any other (spec 08 §8.11):
 * projection, diff, outbox event, availability and push, exactly as an OTA revision.
 */
export async function applyDirectRevision(
  deps: { clock: Clock; crypto: Crypto },
  tx: Tx,
  orgId: string,
  rev: BookingRevisionPayload,
  source: string,
  o: { holdId?: string } = {},
): Promise<string> {
  const bookings = new DrizzleBookingRepository(tx, orgId, deps.crypto);
  const before = await bookings.loadProjection(rev.bookingId);
  // the rooms first, then the booking: everybody who changes both takes them in this order
  const types = [...(before?.rooms ?? []), ...rev.rooms].flatMap((r) =>
    r.roomTypeId ? [r.roomTypeId] : [],
  );
  await lockInventory(tx, types);
  const prev = before && (await bookings.loadProjection(rev.bookingId, { forUpdate: true }));
  const next = projectRevision(rev, prev?.bookingId ?? Id.next(), prev);
  const diff = diffProjection(prev, next);
  const now = deps.clock.now().toString();
  const event = {
    type: "booking.revision_applied",
    orgId: orgId as IdT,
    aggregate: { kind: "booking", id: next.bookingId as IdT },
    payload: {
      propertyId: next.propertyId,
      bookingId: next.bookingId,
      diff,
      revisionId: rev.revisionId,
    },
    occurredAt: now,
    dedupeKey: `booking.revision_applied:${rev.systemId}`,
  };
  await bookings.applyRevision({ revision: rev, projection: next, diff, events: [event], now });
  // the room a guest held while they paid is the booking's from here on
  if (o.holdId) await repoFor(deps, tx, orgId).convertHold(o.holdId, next.bookingId);
  // the nights it takes and the nights it gives back: a stay moved to May frees April at once
  await recomputeNights(
    tx,
    orgId,
    [...diff.nightsAdded, ...diff.nightsRemoved],
    Date.parse(now),
    source,
  );
  // fees, taxes and instalments follow a changed or cancelled stay; a new one has its terms written first
  if (prev) await followMoney(deps, tx, orgId, next.bookingId);
  return next.bookingId;
}

async function audit(
  deps: { crypto: Crypto; clock: Clock },
  tx: Tx,
  orgId: string,
  guestRef: string,
  action: string,
  subject: { kind: string; id: string },
  after: unknown,
): Promise<void> {
  // BE-8: every step from hold to confirmation is an audit entry with actor_type guest
  await new DrizzleAuditWriter(tx, (s) => deps.crypto.sha256Hex(s)).append({
    orgId: orgId as IdT,
    actor: { type: "guest", id: guestRef },
    action,
    subject,
    after,
    surface: "booking_engine",
    occurredAt: deps.clock.now().toString(),
  });
}

// ---- guest portal (spec 10 §10.6) ------------------------------------------------------------------

export interface GuestPortal {
  bookingId: string;
  reference: string;
  status: string;
  property: {
    id: string;
    title: string;
    address: Record<string, string>;
    /** The exact spot, when the host marked it: an address in the country is often found wrong. */
    spot: Spot | null;
    timezone: string;
    checkInTime: string;
    checkOutTime: string;
    houseManual: string | null;
  };
  /** The number guests can call, as the host wrote it. */
  hostPhone: string | null;
  arrivalDate: string;
  departureDate: string;
  nights: number;
  guestName: string;
  /** The nights, any discount already off. */
  totalMinor: number;
  currency: string;
  folio: {
    /** Fees, extras and taxes. */
    lines: Array<{ kind: string; description: string; amountMinor: number }>;
    /** Everything the stay costs, and what is left of it to pay; below zero it is owed back. */
    totalMinor: number;
    balanceMinor: number;
    /** The channel that took the price of the stay, by name: only what is added here is paid here. */
    paidThrough: string | null;
    payments: Array<{ at: string; method: string; amountMinor: number }>;
  };
  /** Amounts still open that the guest can pay on a page of their own. */
  toPay: Array<{ id: string; note: string | null; dueOn: string; amountMinor: number }>;
  /** A card the guest left is charged on those days. */
  cardKept: boolean;
  /** How to pay, in the host's own words, where no card can be charged. */
  howToPay: string | null;
  access: GuestAccess;
  preCheckin: {
    arrivalTime: string | null;
    preferences: string | null;
    guests: Array<{ name: string; surname: string }>;
    completedAt: string | null;
  };
  /** What can still be added, with what it costs for this stay and party. */
  extras: Array<{ id: string; name: string; priceMinor: number; per: string; amountMinor: number }>;
  /**
   * The guest guide in the guest's language (spec 10 §10.6b); empty until it is published, and for
   * a stay that is off.
   */
  guide: readonly GuestGuideSection[];
  messages: Array<{ direction: string; body: string; sentAt: string }>;
  cancellation: {
    policy: CancellationPolicy;
    feeNowMinor: number;
    /** What would go back to the guest's card if they cancelled now. */
    backMinor: number;
    /** They can cancel on their page: a stay that was sold here, until the day of arrival. */
    allowed: boolean;
    /** The channel that sold the stay, by name: that is where it is cancelled (GUIDE-3). */
    channel: string | null;
  };
}

export async function guestPortal(
  deps: { crypto: Crypto; clock: Clock; payments: PaymentProvider },
  tx: Tx,
  orgId: string,
  bookingId: string,
  /** What the reader's own device asks for, the best first; the booking's language comes after. */
  reads: readonly string[] = [],
): Promise<GuestPortal | null> {
  const nowIso = deps.clock.now().toString();
  const detail = await new DrizzleReservationRepository(tx, orgId, deps.crypto).detail(bookingId);
  if (!detail) return null;
  const languages = [...reads, detail.guest?.language ?? ""];
  const repo = repoFor(deps, tx, orgId);
  const settings = await repo.settings(detail.propertyId);
  const [prop] = await rawRows<{ address: Record<string, string> }>(
    tx,
    sql`select address from property where id = ${detail.propertyId}`,
  );
  const ops = new DrizzleOperationsRepository(tx, orgId);
  const times = await ops.stayTimes(detail.propertyId, bookingId);
  const { access, guideOpen } = await guestAccess(deps, tx, orgId, bookingId, languages);
  if (access.state === "revealed" && access.codes.length > 0)
    await new DrizzleAccessRepository(tx, orgId, deps.crypto).markTold(bookingId);
  const pre = await repo.preCheckin(bookingId);
  const folios = await new DrizzleBillingRepository(tx, orgId).foliosForBooking(bookingId);
  // room nights post to the folio at daily close; the booking's own total stands for them
  const lines = folios.flatMap((f) =>
    f.lines
      .filter((l) => l.kind !== "room")
      .map((l) => ({ kind: l.kind, description: l.description, amountMinor: l.amountMinor })),
  );
  const stay = await new DrizzleTermsRepository(tx, orgId).stay(bookingId);
  const costMinor = stay ? stayCost(stay) : 0;
  const schedule = new DrizzlePaymentScheduleRepository(tx, orgId);
  const messaging = new DrizzleMessagingRepository(tx, orgId, deps.crypto);
  const thread = await messaging.threadForBooking(bookingId);
  const td = thread ? await messaging.detail(thread.id, nowIso) : null;
  // MSG-6 the other way round: internal notes never reach the guest
  const messages = (td?.messages ?? [])
    .filter((m) => m.kind === "guest_message")
    .map((m) => ({ direction: m.direction ?? "outbound", body: m.body, sentAt: m.sentAt }));
  const cancel = (await cancelFeeNow(deps, tx, orgId, bookingId, detail))!;
  const ours = soldHere(detail.otaName);
  const room = detail.rooms[0];
  // hosts write key box codes into the guide as well: a stay that is off reads none of it (GUIDE-2)
  const off = isOff(access);
  const guide = off
    ? []
    : guestGuide(
        await new DrizzleGuideRepository(tx, orgId).forProperty(detail.propertyId),
        languages,
        { accessOpen: guideOpen },
      );
  const guestNames = room?.guestNames[0];
  const nights = LocalDate.parse(detail.arrivalDate).daysUntil(
    LocalDate.parse(detail.departureDate),
  );
  return {
    bookingId,
    reference: detail.otaReservationCode ?? bookingReference(bookingId),
    status: detail.status,
    property: {
      id: detail.propertyId,
      title: detail.propertyTitle,
      address: prop?.address ?? {},
      spot:
        settings.lat !== null && settings.lng !== null
          ? { lat: settings.lat, lng: settings.lng }
          : null,
      timezone: detail.timezone,
      checkInTime: times.checkIn,
      checkOutTime: times.checkOut,
      houseManual: off ? null : settings.houseManual,
    },
    hostPhone: (await new DrizzleLetterheadRepository(tx, orgId).contact()).phone,
    arrivalDate: detail.arrivalDate,
    departureDate: detail.departureDate,
    nights,
    guestName: guestNames ? `${guestNames.name} ${guestNames.surname}`.trim() : "Guest",
    totalMinor: detail.totalAmountMinor,
    currency: detail.currency,
    folio: {
      lines,
      totalMinor: costMinor,
      balanceMinor: costMinor - (stay?.receivedMinor ?? 0),
      paidThrough: detail.paymentCollect === "ota" ? detail.otaName : null,
      payments: folios.flatMap((f) =>
        f.payments
          .map((p) => ({ at: p.receivedAt, method: p.method, amountMinor: moneyIn(p) }))
          .filter((p) => p.amountMinor !== 0),
      ),
    },
    toPay: (await schedule.list(bookingId))
      .filter((p) => p.state === "scheduled")
      .map((p) => ({ id: p.id, note: p.note, dueOn: p.dueOn, amountMinor: p.amountMinor })),
    cardKept: (await schedule.savedCard(bookingId)) !== null,
    howToPay: await wordsInstead(deps, tx, orgId),
    access,
    preCheckin: {
      arrivalTime: pre?.arrivalTime ?? null,
      preferences: pre?.preferences ?? null,
      guests: pre?.guests ?? [],
      completedAt: pre?.completedAt ?? null,
    },
    extras: (await repo.extras(detail.propertyId))
      .filter((e) => e.active)
      .map((e) => ({
        id: e.id,
        name: e.name,
        priceMinor: e.priceMinor,
        per: e.per,
        amountMinor: chargeExtra(
          { extra: e, quantity: 1 },
          { adults: Math.max(1, stay?.adults ?? 1), children: stay?.children ?? 0 },
          nights,
        ).amountMinor,
      })),
    guide,
    messages,
    cancellation: {
      policy: cancel.policy,
      feeNowMinor: cancel.feeMinor,
      backMinor: cancel.backMinor,
      allowed: ours && detail.status !== "cancelled" && cancel.today < detail.arrivalDate,
      channel: ours ? null : detail.otaName,
    },
  };
}

/** What cancelling, or never coming, costs who books at this property now. */
export async function cancellationPolicy(tx: Tx, propertyId: string): Promise<CancellationPolicy> {
  const [pol] = await rawRows<{ cancellation: unknown }>(
    tx,
    sql`select cancellation from policy where property_id = ${propertyId} order by id limit 1`,
  );
  return parsePolicy(pol?.cancellation);
}

/**
 * What it costs the guest of this stay: the policy they accepted when they booked. A stay that was
 * not sold here has none of its own and goes by the one the place has now.
 */
export async function policyOfStay(
  tx: Tx,
  orgId: string,
  stay: { bookingId: string; soldAt: string },
): Promise<CancellationPolicy> {
  const terms = await new DrizzleTermsRepository(tx, orgId).get(stay.bookingId);
  return terms?.cancellation ?? (await cancellationPolicy(tx, stay.soldAt));
}

/** A guest message from the portal is an inbound message on the direct thread; the inbox sees it like any other. */
export async function guestMessage(
  deps: { crypto: Crypto; clock: Clock },
  tx: Tx,
  orgId: string,
  bookingId: string,
  body: string,
): Promise<string> {
  const messaging = new DrizzleMessagingRepository(tx, orgId, deps.crypto);
  const threadId = await messaging.ensureThreadForBooking(bookingId);
  const id = await messaging.addInboundGuestMessage(threadId, body, deps.clock.now().toString());
  await audit(
    deps,
    tx,
    orgId,
    bookingId,
    "message:send",
    { kind: "thread", id: threadId },
    {
      bookingId,
    },
  );
  return id;
}

export interface CancelCost {
  policy: CancellationPolicy;
  /** By the policy the guest accepted, on the property's own day. */
  feeMinor: number;
  /** What was taken off the price of nights that are now cancelled, and goes with them. */
  goneMinor: number;
  today: string;
  /** What goes back to the guest with that fee kept, and with nothing kept. */
  backMinor: number;
  backWaivedMinor: number;
}

/** What cancelling a direct booking today means for the money (spec 08 §8.4), before anybody does it. */
export async function cancelFeeNow(
  deps: { crypto: Crypto; clock: Clock },
  tx: Tx,
  orgId: string,
  bookingId: string,
  known?: ReservationDetail,
): Promise<CancelCost | null> {
  const d =
    known ?? (await new DrizzleReservationRepository(tx, orgId, deps.crypto).detail(bookingId));
  const terms = new DrizzleTermsRepository(tx, orgId);
  const stay = await terms.stay(bookingId);
  if (!d || !stay) return null;
  const policy = await policyOfStay(tx, orgId, stay);
  const today = deps.clock.today(d.timezone).toString();
  // a room nobody came to has had its fee already; the policy is about the rest of the party
  const absent = await terms.absentRooms(stay);
  const theirs = (k: "nightsMinor" | "postedMinor" | "feeMinor"): number =>
    absent.reduce((n, r) => n + r[k], 0);
  // the stay's own fees, extras and taxes come off with it; what was charged by hand stays owed
  const byHand = await new DrizzleBillingRepository(tx, orgId).byHand(bookingId);
  const { feeMinor, usedMinor, goneMinor } = cancelBill(
    policy,
    {
      arrivalDate: d.arrivalDate,
      nightsMinor: stay.nightsMinor - theirs("nightsMinor"),
      firstNightMinor: d.rooms
        .filter((r) => !absent.some((a) => a.bookingRoomId === r.id))
        .reduce((n, r) => n + Number(r.days[0]?.amountMinor ?? 0), 0),
      sleptMinor: stay.roomChargesMinor - theirs("postedMinor"),
      chargedMinor: byHand.chargedMinor + theirs("feeMinor"),
      reducedMinor: byHand.reducedMinor,
    },
    today,
  );
  const back = (kept: number): number => Math.max(0, stay.receivedMinor - usedMinor - kept);
  return {
    policy,
    feeMinor,
    goneMinor,
    today,
    backMinor: back(feeMinor),
    backWaivedMinor: back(0),
  };
}

/**
 * Cancel a direct booking (RES-3): the rooms go back on sale, the stay's own fees, extras and
 * taxes come off its folio, nothing more is asked of the guest, and the fee is what they owe.
 * What they have paid beyond that goes back once this is committed (PAY-9). Whoever calls this
 * has read the stay under `lockStay`: the guest and the host may press at the same moment.
 */
export async function cancelStay(
  deps: { crypto: Crypto; clock: Clock },
  tx: Tx,
  orgId: string,
  bookingId: string,
  c: Pick<CancelCost, "feeMinor" | "goneMinor" | "today"> & { reason: string; createdBy?: string },
): Promise<{ backMinor: number }> {
  const [last] = await rawRows<{ normalised: BookingRevisionPayload; n: number }>(
    tx,
    sql`select normalised, (select count(*)::int from booking_revision where booking_id = ${bookingId}) as n
        from booking_revision where booking_id = ${bookingId} order by inserted_at desc limit 1`,
  );
  if (!last) throw new EngineError("not_found", "Booking not found");
  await applyDirectRevision(
    deps,
    tx,
    orgId,
    directBookingChange(
      { ...last.normalised, raw: {} },
      { status: "cancelled", nowIso: deps.clock.now().toString(), sequence: last.n + 1 },
    ),
    "direct_cancel",
  );
  const billing = new DrizzleBillingRepository(tx, orgId);
  for (const l of [
    { kind: "cancellation_fee", description: "Cancellation fee", amountMinor: c.feeMinor },
    { kind: "adjustment", description: REDUCTION_ENDED, amountMinor: c.goneMinor },
  ] as const)
    if (l.amountMinor > 0)
      await billing.addLine(
        await billing.ensureFolio(bookingId),
        { ...l, date: c.today },
        c.createdBy,
      );
  const stay = await new DrizzleTermsRepository(tx, orgId).stay(bookingId);
  const backMinor = stay ? Math.max(0, stay.receivedMinor - stayCost(stay)) : 0;
  await askRefund(deps, tx, orgId, {
    bookingId,
    amountMinor: backMinor,
    reason: c.reason,
    ...(c.createdBy ? { createdBy: c.createdBy } : {}),
  });
  return { backMinor };
}

/** Self-service cancellation where the policy allows it (spec 10 §10.6): fee posted, the rest goes back. */
export async function guestCancel(
  deps: EngineDeps,
  tx: Tx,
  orgId: string,
  bookingId: string,
  /** The figures they were shown and agreed to; a page can stay open past midnight. */
  shown?: { feeMinor: number; backMinor: number },
): Promise<{ feeMinor: number; backMinor: number }> {
  await lockStay(tx, bookingId);
  const portal = await guestPortal(deps, tx, orgId, bookingId);
  if (!portal) throw new EngineError("not_found", "Booking not found");
  const { channel, allowed, feeNowMinor } = portal.cancellation;
  if (channel)
    throw new EngineError("not_cancellable", `This booking is cancelled with ${channel}`);
  if (!allowed)
    throw new EngineError("not_cancellable", "This booking can no longer be cancelled online");
  if (
    shown &&
    (shown.feeMinor !== feeNowMinor || shown.backMinor !== portal.cancellation.backMinor)
  )
    throw new EngineError("cost_changed", "What cancelling costs has changed");
  const cost = (await cancelFeeNow(deps, tx, orgId, bookingId))!;
  const { feeMinor } = cost;
  const { backMinor } = await cancelStay(deps, tx, orgId, bookingId, {
    ...cost,
    reason: "Cancelled by the guest",
  });
  await audit(
    deps,
    tx,
    orgId,
    bookingId,
    "booking:cancel",
    { kind: "booking", id: bookingId },
    { feeMinor, backMinor },
  );
  await askConfirmation(deps, tx, orgId, bookingId, { cancelled: { feeMinor, backMinor } });
  return { feeMinor, backMinor };
}
