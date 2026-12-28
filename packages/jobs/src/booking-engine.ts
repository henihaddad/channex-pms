import {
  addressLine,
  arrivalDays,
  baseUrl,
  bestDirectDiscount,
  billLines,
  bookingReference,
  accessRevealOpen,
  bookingBalance,
  byCharacter,
  channelKey,
  channelTitle,
  dayIn,
  departureDays,
  diffProjection,
  directBookingRevision,
  holdExpiry,
  icsFor,
  Id,
  LocalDate,
  lookAgainAt,
  nearestStays,
  nightlyPrices,
  paidOf,
  planPayments,
  projectRevision,
  quote as buildQuote,
  searchOffers,
  type BookingRevisionPayload,
  type CancellationPolicy,
  type Clock,
  type Crypto,
  type DirectDiscount,
  type Extra,
  type Id as IdT,
  type LockProvider,
  type Mailer,
  type Offer,
  type PaymentIntent,
  type PaymentProvider,
  type PricingDiscounts,
  type PromoCode,
  type Quote,
  type SearchQuery,
  type StayOffer,
  planAfterCheckout,
  guestGuide,
  type GuestGuideSection,
} from "@pms/core";
import {
  agreedTimesFor,
  asSystem,
  DrizzleAuditWriter,
  DrizzleBillingRepository,
  DrizzleBookingEngineRepository,
  DrizzleBookingRepository,
  DrizzleChannelRepository,
  DrizzleGuideRepository,
  DrizzleMessagingRepository,
  DrizzleOperationsRepository,
  DrizzleReservationRepository,
  rawRows,
  sql,
  withoutTenant,
  type Db,
  type EngineSettings,
  type HeldRoom,
  type HoldRow,
  type StayExtraRow,
  type StorefrontProperty,
  type Tx,
  DrizzlePaymentRuleRepository,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { queueAriPush } from "./ari-events.js";
import { fullNights, recomputeAvailability } from "./availability.js";
import type { TxRunner } from "./channels.js";
import { checkInFor, type StayCheckIn } from "./check-in.js";
import { eachOrg } from "./each-org.js";
import { guestMoney } from "./guest-format.js";
import { acceptQuote, paidTooLate } from "./hold-notices.js";
import { issueCredential } from "./operations.js";
import { previewCancellation } from "./refunds.js";
import { guestLanguageOf } from "./stay-extra-phrases.js";
import { extrasOpen, extraTotal, onAirbnb, stayExtras } from "./stay-offers.js";

export interface EngineDeps {
  db: Db;
  clock: Clock;
  crypto: Crypto;
  log: Logger;
  mailer: Mailer;
  payments: PaymentProvider;
  lock: LockProvider;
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
export const lastNight = (departureDate: string): string =>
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

export interface PropertySearch {
  offers: Offer[];
  promo: PromoCode | null;
  promoProblem: string | null;
  /** What this stay gets off for being booked direct (BE-12); the same for every offer. */
  direct: DirectDiscount | null;
}

/** The discount a stay earns, its days counted in the listing's own calendar. */
export function directDiscountFor(
  pricing: { discounts: PricingDiscounts; timezone: string },
  stay: { arrivalDate: string; departureDate: string },
  nowIso: string,
): DirectDiscount | null {
  const arrival = LocalDate.parse(stay.arrivalDate);
  return bestDirectDiscount(
    {
      nights: arrival.daysUntil(LocalDate.parse(stay.departureDate)),
      daysAhead: LocalDate.parse(dayIn(nowIso, pricing.timezone)).daysUntil(arrival),
    },
    pricing.discounts,
  );
}

/** Local search over our own ARI: no provider round trip, every restriction honoured. */
export async function searchProperty(
  deps: { crypto: Crypto; clock: Clock },
  tx: Tx,
  orgId: string,
  propertyId: string,
  q: SearchQuery,
): Promise<PropertySearch> {
  const repo = repoFor(deps, tx, orgId);
  const roomTypes = await repo.searchable(propertyId, q.arrivalDate, q.departureDate);
  const offers = searchOffers(propertyId, roomTypes, q);
  const { promo, promoProblem } = await resolvePromo(repo, q, propertyId);
  const direct = directDiscountFor(
    await repo.directPricing(propertyId),
    q,
    deps.clock.now().toString(),
  );
  return { offers, promo, promoProblem, direct };
}

export interface StayCalendar {
  /** The first day of the month that is shown. */
  month: string;
  /** That month and the week or so behind it, so that a stay across its end can be picked. */
  days: Array<{
    date: string;
    /** The lowest price of the night, or null when nobody can sleep there. */
    priceMinor: number | null;
    /** A stay can begin here. */
    arrive: boolean;
    /** The stay that begins on the chosen day can end here. */
    leave: boolean;
  }>;
  /** The nearest day on which the stay that begins on the chosen day can end, in whatever month. */
  firstLeave: string | null;
}

/** A guest looks a season ahead at most; a minimum stay is never longer than this. */
const LOOK_AHEAD_DAYS = 61;

/**
 * The calendar on which a guest picks a stay with two taps (spec 10 §10.3): what a night costs,
 * where a stay can begin, and, once a day of arrival is chosen, where it can end. The rules are
 * those of the search itself, so that whatever can be tapped can also be booked.
 */
export async function stayCalendar(
  deps: { crypto: Crypto; clock: Clock },
  tx: Tx,
  orgId: string,
  propertyId: string,
  q: {
    /** Any day of the month to show. */
    month: string;
    today: string;
    arrivalDate: string | null;
    party: { adults: number; children: number };
  },
): Promise<StayCalendar> {
  const month = LocalDate.parse(`${q.month.slice(0, 7)}-01`);
  const next = LocalDate.parse(`${month.plusDays(31).toString().slice(0, 7)}-01`);
  // the rest of the week in which the month ends, and one more
  const end = next.plusDays(((8 - next.dayOfWeek) % 7) + 7);
  const dates: string[] = [];
  for (let d = month; d.isBefore(end); d = d.plusDays(1)) dates.push(d.toString());
  const arrival = q.arrivalDate !== null && q.arrivalDate >= q.today ? q.arrivalDate : null;
  const span = { from: month, to: end.plusDays(LOOK_AHEAD_DAYS) };
  if (arrival !== null) {
    const chosen = LocalDate.parse(arrival);
    if (chosen.isBefore(span.from)) span.from = chosen;
    if (span.to.isBefore(chosen.plusDays(LOOK_AHEAD_DAYS)))
      span.to = chosen.plusDays(LOOK_AHEAD_DAYS);
  }
  const roomTypes = await repoFor(deps, tx, orgId).searchable(
    propertyId,
    span.from.toString(),
    span.to.toString(),
  );
  const ahead = dates.filter((d) => d >= q.today);
  const prices = nightlyPrices(roomTypes, ahead, q.party.adults + q.party.children);
  const arrivals = arrivalDays(roomTypes, ahead, q.party);
  const leaves = arrival === null ? [] : departureDays(roomTypes, arrival, q.party);
  const leave = new Set(leaves);
  return {
    month: month.toString(),
    days: dates.map((date) => ({
      date,
      priceMinor: prices.get(date) ?? null,
      arrive: arrivals.has(date),
      leave: leave.has(date),
    })),
    firstLeave: leaves[0] ?? null,
  };
}

/** Dates that are gone: the nearest free stays of the same length before and after them. */
export async function freeInstead(
  deps: { crypto: Crypto; clock: Clock },
  tx: Tx,
  orgId: string,
  propertyId: string,
  q: SearchQuery & { today: string },
): Promise<Array<{ arrivalDate: string; departureDate: string }>> {
  const from = LocalDate.parse(q.arrivalDate).minusDays(LOOK_AHEAD_DAYS).toString();
  const roomTypes = await repoFor(deps, tx, orgId).searchable(
    propertyId,
    from < q.today ? q.today : from,
    LocalDate.parse(q.departureDate).plusDays(LOOK_AHEAD_DAYS).toString(),
  );
  return nearestStays(roomTypes, q, q.today);
}

async function resolvePromo(
  repo: DrizzleBookingEngineRepository,
  q: SearchQuery,
  propertyId: string,
): Promise<{ promo: PromoCode | null; promoProblem: string | null }> {
  const code = q.promoCode?.trim();
  if (!code) return { promo: null, promoProblem: null };
  const promo = await repo.promo(code);
  if (!promo || !promo.active) return { promo: null, promoProblem: "unknown promo code" };
  if (promo.propertyId && promo.propertyId !== propertyId)
    return { promo: null, promoProblem: "promo code is for another property" };
  return { promo, promoProblem: null };
}

export interface StorefrontResult {
  property: StorefrontProperty;
  /** Cheapest offer for the query, or null when nothing is sellable for these dates. */
  from: Offer | null;
  /** What these dates get off for being booked direct, or null. */
  direct: DirectDiscount | null;
}

/** Portfolio-first storefront (spec 10 §10.3): every enabled property with its best price for the dates. */
export async function searchPortfolio(
  deps: { crypto: Crypto; clock: Clock },
  tx: Tx,
  orgId: string,
  q: SearchQuery | null,
  filter: { attributes?: string[] } = {},
): Promise<StorefrontResult[]> {
  const repo = repoFor(deps, tx, orgId);
  const properties = await repo.storefront(filter);
  const roomTypesOf = q
    ? await repo.searchableOf(
        properties.map((p) => p.id),
        q.arrivalDate,
        q.departureDate,
      )
    : new Map<string, never[]>();
  const out: StorefrontResult[] = [];
  const nowIso = deps.clock.now().toString();
  for (const property of properties) {
    let from: Offer | null = null;
    let direct: DirectDiscount | null = null;
    if (q) {
      const offers = searchOffers(property.id, roomTypesOf.get(property.id) ?? [], q);
      from = offers.reduce<Offer | null>(
        (best, o) => (best === null || o.roomMinor < best.roomMinor ? o : best),
        null,
      );
      if (!from) continue;
      direct = directDiscountFor(
        { discounts: property.pricing.discounts, timezone: property.timezone },
        q,
        nowIso,
      );
    }
    out.push({ property, from, direct });
  }
  return out;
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
  repo: DrizzleBookingEngineRepository,
  input: HoldInput,
  nowIso: string,
): Promise<{ offer: Offer; quote: Quote; settings: EngineSettings; promo: PromoCode | null }> {
  const q: SearchQuery = {
    arrivalDate: input.arrivalDate,
    departureDate: input.departureDate,
    adults: input.adults,
    children: input.children,
    childAges: input.childAges,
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
  const extras: Array<{ extra: Extra; quantity: number }> = [];
  for (const e of input.extras) {
    // what the host confirms first is asked for on the page of the stay, never sold here
    const found = catalogue.find((c) => c.id === e.id && c.active && !c.needsConfirmation);
    if (found && e.quantity > 0) extras.push({ extra: found, quantity: e.quantity });
  }
  const { promo, promoProblem } = await resolvePromo(repo, q, input.propertyId);
  if (promoProblem) throw new EngineError("promo_invalid", promoProblem);
  const pricing = await repo.directPricing(input.propertyId);
  const quote = buildQuote({
    offer,
    adults: input.adults,
    children: input.children,
    extras,
    promo,
    direct: directDiscountFor(pricing, input, nowIso),
    taxes: settings.taxes,
    guarantee: settings.guarantee,
    today: dayIn(nowIso, pricing.timezone),
    arrivalDate: input.arrivalDate,
    departureDate: input.departureDate,
  });
  return { offer, quote, settings, promo };
}

/** BE-5: a hold takes the rooms out of availability (OTAs included) for 15 minutes. */
export async function createHold(
  deps: { crypto: Crypto; clock: Clock },
  tx: Tx,
  orgId: string,
  input: HoldInput,
): Promise<HoldResult> {
  const repo = repoFor(deps, tx, orgId);
  const nowIso = deps.clock.now().toString();
  const { offer, quote, settings } = await priceHold(repo, input, nowIso);
  if (offer.available < 1) throw new EngineError("not_available", "The last room was just taken");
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
    quote,
    promoCode: quote.promoCode,
    extras: input.extras,
    locale: input.locale,
    expiresAt,
  });
  await takeNights(tx, orgId, input, nowIso, "direct_hold");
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

type HeldNights = Pick<HoldRow, "propertyId" | "roomTypeId" | "arrivalDate" | "departureDate">;

/** Works the calendar out again for the nights of a hold that was made, moved or given up. */
export async function recountNights(
  tx: Tx,
  orgId: string,
  h: HeldNights,
  nowIso: string,
  source: string,
): Promise<{ overbookedHere: number }> {
  return recomputeAvailability(
    tx,
    orgId,
    h.propertyId,
    h.roomTypeId,
    h.arrivalDate,
    lastNight(h.departureDate),
    Date.parse(nowIso),
    source,
  );
}

/**
 * After a hold was written: whoever counts, counts alone, so of two guests who pressed at the
 * same moment the second one finds the last room taken and gets nothing written.
 */
export async function takeNights(
  tx: Tx,
  orgId: string,
  h: HeldNights,
  nowIso: string,
  source: string,
): Promise<void> {
  const { overbookedHere } = await recountNights(tx, orgId, h, nowIso, source);
  if (overbookedHere > 0) throw new EngineError("not_available", "The last room was just taken");
}

/** Whether every night of a stay has a room, not counting the ones kept free for its own offer. */
export async function nightsAreFree(
  tx: Tx,
  h: HeldNights & { stayQuoteId?: string | null },
  nowIso: string,
): Promise<boolean> {
  const full = await fullNights(tx, h.roomTypeId, {
    from: h.arrivalDate,
    to: lastNight(h.departureDate),
    nowIso,
    ...(h.stayQuoteId ? { exceptQuoteId: h.stayQuoteId } : {}),
  });
  return full.size === 0;
}

/**
 * A guest at the checkout keeps the room at least until `until`, also when their time ran out and
 * nobody else came: false when somebody did. Nobody is charged for a room that is gone.
 */
export async function keepHold(
  deps: { crypto: Crypto },
  tx: Tx,
  orgId: string,
  hold: HoldRow,
  nowIso: string,
  until: string,
): Promise<boolean> {
  const repo = repoFor(deps, tx, orgId);
  if (hold.state === "held" && hold.expiresAt > nowIso) {
    if (hold.expiresAt < until) await repo.updateHold(hold.id, { expiresAt: until });
    return true;
  }
  if (!(await nightsAreFree(tx, hold, nowIso))) return false;
  await repo.updateHold(hold.id, { state: "held", expiresAt: until });
  await takeNights(tx, orgId, hold, nowIso, "direct_hold");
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

/**
 * Expired holds give the rooms back; scheduled every minute (BE-5). A guest who paid on a hosted
 * checkout and never came back still gets the booking: the payment is read before the room is
 * given back, and again for a week after, because a page that was opened can still be paid (never
 * silently lose a booking). The provider is asked outside a transaction.
 */
export async function expireHolds(deps: EngineDeps, orgId?: string): Promise<number> {
  const nowIso = deps.clock.now().toString();
  const orgs = orgId
    ? [orgId]
    : (
        await withoutTenant(deps.db, (tx) =>
          rawRows<{ org_id: string }>(
            tx,
            sql`select org_id from booking_hold where state = 'held' and expires_at <= ${nowIso}
                union select org_id from booking_hold where payment_check_at <= ${nowIso}`,
          ),
        )
      ).map((r) => r.org_id);
  let released = 0;
  await eachOrg(deps.log, "holds.expire", orgs, async (org) => {
    const { expired, open } = await asSystem(deps.db, org, async (tx) => {
      const repo = repoFor(deps, tx, org);
      return { expired: await repo.expiredHolds(nowIso), open: await repo.paymentsToCheck(nowIso) };
    });
    // a hold that cannot be settled keeps no other guest from a room or from their booking
    for (const h of [...expired, ...open]) {
      const paid = h.paymentIntentId ? await readPayment(deps, h.id, h.paymentIntentId) : null;
      try {
        const step = await asSystem(deps.db, org, (tx) =>
          settleHold(deps, tx, org, h, paid, nowIso),
        );
        if (step === "released") released++;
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

/** What becomes of a hold whose time is up, or whose guest went to pay some time ago. */
async function settleHold(
  deps: EngineDeps,
  tx: Tx,
  orgId: string,
  h: HeldRoom,
  paid: PaymentIntent | null,
  nowIso: string,
): Promise<"released" | "booked" | "kept"> {
  const repo = repoFor(deps, tx, orgId);
  const nowMs = Date.parse(nowIso);
  if (paid?.status === "succeeded") {
    const hold = await repo.hold(h.id);
    if (!hold?.guest || hold.state === "converted") return "kept";
    const soon = new Date(nowMs + 60_000).toISOString();
    // not released yet, the hold still owns its room; one that was can have it back while it is free
    const kept =
      hold.state === "held"
        ? { ...hold, expiresAt: soon }
        : (await reclaim(deps, tx, orgId, hold, nowIso, soon))
          ? hold
          : null;
    if (kept && (await repo.claimHold(h.id, `sweep:${h.id}`)).claimed) {
      await finalize(deps, tx, orgId, kept, paid, nowIso);
      return "booked";
    }
    await repo.updateHold(h.id, { paymentCheckAt: null });
    await paidTooLate(deps, tx, orgId, hold, paid.intentId);
    return "kept";
  }
  if (h.paymentIntentId && paid)
    await repo.updateHold(
      h.id,
      paid.status === "failed"
        ? { paymentIntentId: null, paymentCheckAt: null }
        : { paymentCheckAt: checkAgainAt(h.paymentStartedAt, nowIso) },
    );
  if (h.state !== "held" || h.expiresAt > nowIso) return "kept";
  if (paid?.status === "requires_action" && nowMs - Date.parse(h.expiresAt) < PAYMENT_GRACE_MS)
    return "kept";
  await repo.releaseHold(h.id, "expired");
  await recountNights(tx, orgId, h, nowIso, "direct_hold_expired");
  return "released";
}

/** When to ask again about a payment that was begun: often at first, and not after a week. */
const checkAgainAt = (startedAt: string | null, nowIso: string): string | null => {
  const at = lookAgainAt(Date.parse(startedAt ?? nowIso), Date.parse(nowIso));
  return at === null ? null : new Date(at).toISOString();
};

/**
 * The room of a hold that was given back, for a guest who paid after all. An offer that was
 * changed meanwhile keeps the nights under another hold, which makes room for the one that was
 * paid; one that was answered already has its booking.
 */
async function reclaim(
  deps: EngineDeps,
  tx: Tx,
  orgId: string,
  hold: HoldRow,
  nowIso: string,
  until: string,
): Promise<boolean> {
  if (hold.stayQuoteId) {
    const [q] = await rawRows<{ state: string }>(
      tx,
      sql`select state from stay_quote where id = ${hold.stayQuoteId} for update`,
    );
    if (q?.state === "accepted" || !(await nightsAreFree(tx, hold, nowIso))) return false;
    const others = await rawRows<{ id: string }>(
      tx,
      sql`select id from booking_hold where stay_quote_id = ${hold.stayQuoteId} and state = 'held'`,
    );
    const repo = repoFor(deps, tx, orgId);
    for (const o of others) {
      const other = await repo.hold(o.id);
      await repo.releaseHold(o.id);
      if (other) await recountNights(tx, orgId, other, nowIso, "direct_hold");
    }
  }
  return keepHold(deps, tx, orgId, hold, nowIso, until);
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
      const [p] = await rawRows<{ title: string }>(
        tx,
        sql`select title from property where id = ${h.propertyId}`,
      );
      out.push({ ...h, propertyTitle: p?.title ?? "" });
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
        name: h.guest.name,
        property: h.propertyTitle,
        arrival: h.arrivalDate,
        url: `${deps.appUrl ?? ""}/book/${h.propertyId}?arrival=${h.arrivalDate}`,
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
  const claim = await run(async (tx) => {
    const repo = repoFor(deps, tx, orgId);
    const hold = await repo.hold(input.holdId);
    if (!hold) throw new EngineError("hold_gone", "Your hold has expired");
    const c = await repo.claimHold(input.holdId, input.idempotencyKey);
    // time enough for the payment; a room that went to somebody else is not charged for
    const until = new Date(Date.parse(nowIso) + 10 * 60_000).toISOString();
    if (c.claimed && !(await keepHold(deps, tx, orgId, hold, nowIso, until)))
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
  let intent: PaymentIntent | null = null;
  if (dueNow > 0) {
    const redirect = deps.payments.checkout === "redirect";
    if (hold.paymentIntentId) intent = await deps.payments.confirmIntent(hold.paymentIntentId);
    else {
      if (!input.paymentMethodToken && !redirect)
        throw new EngineError("payment_required", "A payment method is required");
      intent = await deps.payments.createIntent({
        amountMinor: dueNow,
        currency: hold.quote.currency,
        paymentMethodToken: input.paymentMethodToken ?? "",
        capture: "automatic",
        // a hosted checkout (Whop) brings the guest back to this checkout, which confirms again
        ...(redirect
          ? {
              returnUrl: `${baseUrl(deps.appUrl ?? "")}/book/${hold.propertyId}/checkout/${hold.id}?paid=1`,
            }
          : {}),
        description: `Stay ${hold.arrivalDate} → ${hold.departureDate}`,
        // one intent per confirm attempt: a retry after a decline is a new attempt, a double click is not
        idempotencyKey: `hold:${hold.id}:${input.idempotencyKey}`,
        metadata: { hold_id: hold.id, property_id: hold.propertyId },
      });
    }
    if (intent.status === "requires_action") {
      const next = intent.nextAction ?? "";
      await run((tx) => openPayment(deps, tx, orgId, hold.id, intent!.intentId, nowIso));
      return { state: "requires_action", holdId: hold.id, nextAction: next };
    }
    if (intent.status === "failed") {
      await run((tx) =>
        repoFor(deps, tx, orgId).updateHold(hold.id, {
          paymentIntentId: null,
          paymentCheckAt: null,
        }),
      );
      return {
        state: "declined",
        holdId: hold.id,
        reason: intent.failureReason ?? "Payment was not accepted",
      };
    }
  }

  // phase 3: the booking, on the one booking path (spec 08 §8.11)
  try {
    return await run(async (tx) => finalize(deps, tx, orgId, hold, intent, nowIso));
  } catch (e) {
    // the money is taken: the sweep makes the booking if this guest does not press again
    if (intent) {
      const { intentId } = intent;
      await run((tx) => openPayment(deps, tx, orgId, hold.id, intentId, nowIso));
    }
    throw e;
  }
}

/** Remembers a payment under way, so that it is asked about whether the guest comes back or not. */
const openPayment = (
  deps: { crypto: Crypto },
  tx: Tx,
  orgId: string,
  holdId: string,
  intentId: string,
  nowIso: string,
): Promise<void> =>
  repoFor(deps, tx, orgId).updateHold(holdId, {
    paymentIntentId: intentId,
    paymentStartedAt: nowIso,
    paymentCheckAt: checkAgainAt(nowIso, nowIso),
  });

async function bookingRef(tx: Tx, bookingId: string): Promise<string> {
  const [r] = await rawRows<{ code: string | null }>(
    tx,
    sql`select ota_reservation_code as code from booking where id = ${bookingId}`,
  );
  return r?.code ?? bookingReference(bookingId);
}

/** A colleague books what a guest said yes to: nothing was paid, and the guest may have no email. */
export interface ByTeam {
  /** Whether the guest gets the confirmation mail. */
  mail: boolean;
  /** Who books: they need not be told. */
  by: string | null;
}

/** Makes the booking of a hold that owns its room, at the price that the guest saw. */
export async function finalize(
  deps: EngineDeps,
  tx: Tx,
  orgId: string,
  hold: HoldRow,
  intent: PaymentIntent | null,
  nowIso: string,
  team: ByTeam | null = null,
): Promise<Extract<ConfirmResult, { state: "confirmed" }>> {
  const repo = repoFor(deps, tx, orgId);
  const guest = hold.guest!;
  // BE-1: the price shown is the price charged, night by night, whatever the rates say by now
  const quoteNow = hold.quote;
  const paidNow = intent ? quoteNow.dueNowMinor : 0;
  const discounted = applyDiscount(quoteNow.nightly ?? nightlyFrom(hold), quoteNow.discountMinor);
  const [prop] = await rawRows<{
    title: string;
    currency: string;
    timezone: string;
    address: Record<string, string>;
    check_in: string | null;
    check_out: string | null;
  }>(
    tx,
    sql`select p.title, p.currency, p.timezone, p.address, pol.check_in_time as check_in, pol.check_out_time as check_out
        from property p left join policy pol on pol.property_id = p.id where p.id = ${hold.propertyId} limit 1`,
  );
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
        ...(guest.email ? { email: guest.email } : {}),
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
  const bookingId = await applyDirectRevision(
    deps,
    tx,
    orgId,
    rev.value,
    "direct_booking",
    team?.by,
  );
  await repo.convertHold(hold.id, bookingId);
  await recomputeAvailability(
    tx,
    orgId,
    hold.propertyId,
    hold.roomTypeId,
    hold.arrivalDate,
    lastNight(hold.departureDate),
    Date.parse(nowIso),
    "direct_booking",
  );
  if (quoteNow.promoCode) await repo.usePromo(quoteNow.promoCode);

  // folio: extras and taxes as lines, the payment as captured (spec 10 §10.5)
  const billing = new DrizzleBillingRepository(tx, orgId);
  const folioId = await billing.ensureFolio(bookingId);
  for (const x of quoteNow.extras)
    await billing.addLine(folioId, {
      kind: "extra",
      description: `${x.name} × ${String(x.quantity)}`,
      date: hold.arrivalDate,
      amountMinor: x.amountMinor,
    });
  if (quoteNow.vatMinor > 0)
    await billing.addLine(folioId, {
      kind: "tax",
      description: "VAT",
      date: hold.arrivalDate,
      amountMinor: quoteNow.vatMinor,
    });
  if (quoteNow.cityTaxMinor > 0)
    await billing.addLine(folioId, {
      kind: "tourist_tax",
      description: "City tax",
      date: hold.arrivalDate,
      amountMinor: quoteNow.cityTaxMinor,
    });
  if (intent && paidNow > 0)
    await billing.addPayment(folioId, {
      method: "card",
      amountMinor: paidNow,
      state: intent.status === "requires_capture" ? "held" : "captured",
      providerRef: intent.intentId,
    });

  // what the rules still expect to collect after today's payment (spec 10 §10.4b); a booking of
  // the team had no checkout, so the rules "at booking confirmation" have not had their turn yet
  const rules = new DrizzlePaymentRuleRepository(tx, orgId);
  const plan = {
    rules: await rules.listRules(),
    totalMinor: quoteNow.totalMinor,
    currency: quoteNow.currency,
    propertyId: hold.propertyId,
    channel: "direct",
    arrival: hold.arrivalDate,
    bookedOn: deps.clock.today(prop?.timezone ?? "UTC").toString(),
  };
  await rules.saveSchedule(
    bookingId,
    quoteNow.currency,
    team ? planPayments(plan) : planAfterCheckout({ ...plan, paidMinor: paidNow }),
  );

  // the direct thread (spec 10 §10.6), the door code (spec 15 M7 exit), the portal link, the mail (BE-7)
  const [b] = await rawRows<{ guest_id: string | null; code: string | null }>(
    tx,
    sql`select guest_id, ota_reservation_code as code from booking where id = ${bookingId}`,
  );
  await new DrizzleMessagingRepository(tx, orgId, deps.crypto).ensureThreadForBooking({
    bookingId,
    propertyId: hold.propertyId,
    provider: "direct",
    arrivalDate: hold.arrivalDate,
    departureDate: hold.departureDate,
    status: "new",
    timezone: prop?.timezone ?? "UTC",
    channexBookingId: rev.value.bookingId,
    guestId: b?.guest_id ?? null,
    createdAt: nowIso,
    updatedAt: nowIso,
    propertyTitle: prop?.title ?? "",
  });
  await issueCredential(deps, tx, orgId, {
    propertyId: hold.propertyId,
    bookingId,
    unitId: null,
    type: "door_code",
    arrivalDate: hold.arrivalDate,
    departureDate: hold.departureDate,
    issuedBy: "booking_engine",
  });
  const portalToken = deps.crypto.randomToken(32);
  await repo.createGuestSession(
    bookingId,
    deps.crypto.sha256Hex(portalToken),
    new Date(Date.parse(`${hold.departureDate}T00:00:00Z`) + 30 * 86_400_000).toISOString(),
  );
  const reference = b?.code ?? bookingReference(bookingId);
  const portalUrl = `${deps.appUrl ?? ""}/guest?token=${portalToken}`;
  const address = addressLine(prop?.address);
  const language = guestLanguageOf(hold.locale);
  if (guest.email && (team === null || team.mail))
    await deps.mailer.send({
      to: guest.email,
      template: "booking_confirmation",
      locale: hold.locale,
      params: {
        name: guest.name,
        property: prop?.title ?? "",
        arrival: hold.arrivalDate,
        departure: hold.departureDate,
        reference,
        total: guestMoney(language, quoteNow.totalMinor, quoteNow.currency),
        ...(team ? {} : { dueNow: guestMoney(language, paidNow, quoteNow.currency) }),
        portalUrl,
        ics: icsFor({
          uid: `${bookingId}@channex-pms`,
          propertyTitle: prop?.title ?? "",
          address,
          arrivalDate: hold.arrivalDate,
          departureDate: hold.departureDate,
          checkInTime: prop?.check_in ?? "15:00",
          checkOutTime: prop?.check_out ?? "11:00",
          reference,
          portalUrl,
        }),
      },
    });
  if (hold.stayQuoteId)
    await acceptQuote(deps, tx, orgId, {
      quoteId: hold.stayQuoteId,
      bookingId,
      reference,
      byGuest: team === null,
    });
  // what a colleague does is in the log already, under their own name
  if (team === null)
    await audit(
      deps,
      tx,
      orgId,
      hold.id,
      "booking:create",
      { kind: "booking", id: bookingId },
      { holdId: hold.id, totalMinor: quoteNow.totalMinor, paid: paidNow },
    );
  return { state: "confirmed", bookingId, reference, portalToken };
}

function nightlyFrom(hold: HoldRow): Record<string, number> {
  // a quote from before the nights were kept with it: even split, remainder on the last night
  const out: Record<string, number> = {};
  const nights = hold.quote.nights;
  const each = Math.floor(hold.quote.roomMinor / nights);
  let d = LocalDate.parse(hold.arrivalDate);
  for (let i = 0; i < nights; i++, d = d.plusDays(1))
    out[d.toString()] = i === nights - 1 ? hold.quote.roomMinor - each * (nights - 1) : each;
  return out;
}

/** A promo discount lowers what the owner statement sees: spread over the nights, remainder on the last. */
function applyDiscount(
  nightly: Record<string, number>,
  discountMinor: number,
): Record<string, number> {
  if (discountMinor <= 0) return nightly;
  const dates = Object.keys(nightly).sort(byCharacter);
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
 * projection, diff, outbox event, availability and push, exactly as an OTA revision. `by` is the
 * colleague who did it, so that everybody else can be told (spec 09 §9.13).
 */
export async function applyDirectRevision(
  deps: { clock: Clock; crypto: Crypto },
  tx: Tx,
  orgId: string,
  rev: BookingRevisionPayload,
  source: string,
  by: string | null = null,
): Promise<string> {
  const bookings = new DrizzleBookingRepository(tx, orgId, deps.crypto);
  const prev = await bookings.loadProjection(rev.bookingId);
  const next = projectRevision(rev, prev?.bookingId ?? Id.next());
  const diff = diffProjection(prev, next);
  const now = deps.clock.now().toString();
  const event = {
    type: "booking.revision_applied",
    orgId: orgId as IdT,
    aggregate: { kind: "booking", id: next.bookingId as IdT },
    payload: {
      propertyId: rev.propertyId,
      bookingId: next.bookingId,
      diff,
      revisionId: rev.revisionId,
      ...(by ? { by } : {}),
    },
    occurredAt: now,
    dedupeKey: `booking.revision_applied:${rev.systemId}`,
  };
  await bookings.applyRevision({ revision: rev, projection: next, diff, events: [event], now });
  const room = rev.rooms[0];
  if (room?.roomTypeId)
    await recomputeAvailability(
      tx,
      orgId,
      rev.propertyId,
      room.roomTypeId,
      rev.arrivalDate,
      lastNight(rev.departureDate),
      Date.parse(now),
      source,
    );
  await queueAriPush(tx, orgId, rev.propertyId, Date.parse(now), source);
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
    timezone: string;
    checkInTime: string;
    checkOutTime: string;
    houseManual: string | null;
  };
  arrivalDate: string;
  departureDate: string;
  nights: number;
  guestName: string;
  totalMinor: number;
  currency: string;
  folio: {
    lines: Array<{ kind: string; description: string; amountMinor: number }>;
    /** What the guest paid here, before anything went back. */
    paidMinor: number;
    /** What went back to them. */
    refundedMinor: number;
    /** What is left to pay; 0 when nothing is. */
    balanceMinor: number;
    /** What we owe them: a cancelled stay that was paid and has not been given back yet. */
    creditMinor: number;
    /** The channel that has their money for the nights, by name. What it pays us is not their price. */
    collectedBy: string | null;
  };
  access:
    | { state: "none" }
    | { state: "hidden"; opensAt: string }
    /** Waits for the online check-in, and opens then or at `opensAt`, whichever is later. */
    | { state: "held"; opensAt: string }
    | { state: "revealed"; code: string; validFrom: string; validTo: string };
  /** What this guest is asked before they come, and how far they are (spec 10 §10.6a). */
  checkIn: StayCheckIn;
  /** What can be added right now (spec 10 §10.5a), or why not. */
  offers: readonly StayOffer[];
  /** What was asked for and agreed, newest first. */
  orders: readonly StayExtraRow[];
  /** The host's own extras; `totalMinor` is what this stay pays, taxes included. */
  extras: Array<{
    id: string;
    name: string;
    description: string | null;
    totalMinor: number;
    /** What the total is for: "for 8 guests", "for 5 nights", or the stay as a whole. */
    per: Extra["per"];
    times: number;
    needsConfirmation: boolean;
  }>;
  /** The channel that asks for the money of an extra, by name; `null` puts it on the bill. */
  paidOn: string | null;
  /** The guest guide in the guest's language (spec 10 §10.6b); empty until it is published. */
  guide: readonly GuestGuideSection[];
  messages: Array<{ direction: string; body: string; sentAt: string }>;
  cancellation: {
    policy: CancellationPolicy;
    feeNowMinor: number;
    /** What would go back to the guest today, and how much of it to the card they paid with. */
    backMinor: number;
    onlineMinor: number;
    /** What they would still owe: a fee larger than what they paid so far. */
    dueMinor: number;
    allowed: boolean;
    /** Booked on a channel, by name: only there can it be cancelled. */
    onChannel: string | null;
  };
}

export async function guestPortal(
  deps: { crypto: Crypto; clock: Clock },
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<GuestPortal | null> {
  const nowIso = deps.clock.now().toString();
  const detail = await new DrizzleReservationRepository(tx, orgId, deps.crypto).detail(bookingId);
  if (!detail) return null;
  const repo = repoFor(deps, tx, orgId);
  const settings = await repo.settings(detail.propertyId);
  const [prop] = await rawRows<{
    address: Record<string, string>;
    check_in: string | null;
    check_out: string | null;
  }>(
    tx,
    sql`select p.address, pol.check_in_time as check_in, pol.check_out_time as check_out
        from property p left join policy pol on pol.property_id = p.id where p.id = ${detail.propertyId} order by pol.id limit 1`,
  );
  const checkIn = await checkInFor(deps, tx, orgId, bookingId);
  if (!checkIn) return null;
  const { held } = checkIn.view;
  const ops = new DrizzleOperationsRepository(tx, orgId);
  const cred = (await ops.activeCredentials(bookingId))[0] ?? null;
  let access: GuestPortal["access"] = { state: "none" };
  if (cred) {
    if (
      !held &&
      accessRevealOpen(nowIso, cred.validFrom, cred.validTo, settings.accessRevealHours)
    ) {
      const sealed = await ops.credentialSecret(cred.id);
      access = {
        state: "revealed",
        code: sealed ? await deps.crypto.open(sealed) : cred.valueMasked,
        validFrom: cred.validFrom,
        validTo: cred.validTo,
      };
      if (cred.deliveryState !== "delivered")
        await new DrizzleMessagingRepository(tx, orgId, deps.crypto).markCredentialDelivered(
          cred.id,
        );
    } else
      access = {
        state: held ? "held" : "hidden",
        opensAt: new Date(
          Date.parse(cred.validFrom) - settings.accessRevealHours * 3_600_000,
        ).toISOString(),
      };
  }
  const folios = await new DrizzleBillingRepository(tx, orgId).foliosForBooking(bookingId);
  const lines = billLines(
    folios.flatMap((f) =>
      f.lines.map((l) => ({
        kind: l.kind,
        description: l.description,
        amountMinor: l.amountMinor,
      })),
    ),
  );
  const payments = folios.flatMap((f) => f.payments);
  const sumOf = (rows: readonly { amountMinor: number }[]): number =>
    rows.reduce((a, r) => a + r.amountMinor, 0);
  const balance = bookingBalance({
    status: detail.status,
    paymentCollect: detail.paymentCollect,
    totalMinor: detail.totalAmountMinor,
    roomChargesMinor: sumOf(lines.filter((l) => l.kind === "room")),
    otherChargesMinor: sumOf(lines.filter((l) => l.kind !== "room")),
    paidMinor: paidOf(payments, detail.paymentCollect),
  });
  const here = payments.filter((p) => paidOf([p], detail.paymentCollect) !== 0);
  const messaging = new DrizzleMessagingRepository(tx, orgId, deps.crypto);
  const thread = await messaging.threadForBooking(bookingId);
  const td = thread ? await messaging.detail(thread.id, nowIso) : null;
  // MSG-6 the other way round: internal notes never reach the guest
  const messages = (td?.messages ?? [])
    .filter((m) => m.kind === "guest_message")
    .map((m) => ({ direction: m.direction ?? "outbound", body: m.body, sentAt: m.sentAt }));
  const terms = (await previewCancellation(deps, tx, orgId, bookingId))!;
  const direct = channelKey(detail.otaName) === "direct";
  const room = detail.rooms[0];
  const today = deps.clock.today(detail.timezone).toString();
  /**
   * GUIDE-2's window. A door code has its own: the guide follows it exactly. A stay with
   * no code still needs the Wi-Fi, so the guide falls back to the stay's own window,
   * opening `accessRevealHours` (in whole days, as nights are dates) before arrival and
   * closing at departure. Neither opens before a check-in the host waits for (CHK-5).
   */
  const guideWindowOpen =
    access.state === "revealed" ||
    (access.state === "none" &&
      !held &&
      today >=
        LocalDate.parse(detail.arrivalDate)
          .minusDays(Math.ceil(settings.accessRevealHours / 24))
          .toString() &&
      today <= detail.departureDate);
  const guide = guestGuide(
    await new DrizzleGuideRepository(tx, orgId).forProperty(detail.propertyId),
    detail.guest?.language,
    { accessOpen: guideWindowOpen },
  );
  const guestNames = room?.guestNames[0];
  const agreed = await agreedTimesFor(tx, bookingId);
  const more = await stayExtras(deps, tx, orgId, bookingId);
  const channel = more?.row.stay.channel ?? null;
  return {
    bookingId,
    reference: detail.otaReservationCode ?? bookingReference(bookingId),
    status: detail.status,
    property: {
      id: detail.propertyId,
      title: detail.propertyTitle,
      address: prop?.address ?? {},
      timezone: detail.timezone,
      checkInTime: agreed.checkIn ?? prop?.check_in ?? "15:00",
      checkOutTime: agreed.checkOut ?? prop?.check_out ?? "11:00",
      houseManual: settings.houseManual,
    },
    arrivalDate: detail.arrivalDate,
    departureDate: detail.departureDate,
    nights: LocalDate.parse(detail.arrivalDate).daysUntil(LocalDate.parse(detail.departureDate)),
    guestName: guestNames ? `${guestNames.name} ${guestNames.surname}`.trim() : "Guest",
    totalMinor: detail.totalAmountMinor,
    currency: detail.currency,
    folio: {
      lines,
      paidMinor: sumOf(here.filter((p) => p.amountMinor > 0)),
      refundedMinor: -sumOf(here.filter((p) => p.amountMinor < 0)),
      balanceMinor: balance.kind === "due" ? balance.dueMinor : 0,
      creditMinor: balance.kind === "credit" ? balance.creditMinor : 0,
      collectedBy: detail.paymentCollect === "ota" ? channelTitle(detail.otaName) : null,
    },
    access,
    checkIn,
    offers: more?.offers ?? [],
    orders: more?.extras ?? [],
    extras:
      more && extrasOpen(more)
        ? (await repo.extras(detail.propertyId))
            .filter((e) => e.active)
            .map((e) => ({
              id: e.id,
              name: e.name,
              description: e.description,
              totalMinor: extraTotal(e, more.row, 1).minor,
              per: e.per,
              times:
                e.per === "person" ? more.row.persons : e.per === "night" ? more.row.nights : 1,
              needsConfirmation: e.needsConfirmation,
            }))
        : [],
    paidOn: channel !== null && onAirbnb(channel) ? channelTitle(channel) : null,
    guide,
    messages,
    cancellation: {
      policy: terms.policy,
      feeNowMinor: terms.feeMinor,
      backMinor: terms.backMinor,
      onlineMinor: terms.onlineMinor,
      dueMinor: terms.dueMinor,
      allowed: direct && detail.status !== "cancelled" && today < detail.arrivalDate,
      onChannel: direct ? null : channelTitle(detail.otaName),
    },
  };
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
  let thread = await messaging.threadForBooking(bookingId);
  if (!thread) {
    const [b] = await rawRows<{
      property_id: string;
      channex_booking_id: string;
      guest_id: string | null;
      arrival_date: string;
      departure_date: string;
      status: "new" | "modified" | "cancelled";
      timezone: string;
      title: string;
    }>(
      tx,
      sql`select b.property_id, b.channex_booking_id, b.guest_id, b.arrival_date::text, b.departure_date::text, b.status, p.timezone, p.title
          from booking b join property p on p.id = b.property_id where b.id = ${bookingId}`,
    );
    if (!b) throw new EngineError("not_found", "Booking not found");
    const now = deps.clock.now().toString();
    const id = await messaging.ensureThreadForBooking({
      bookingId,
      propertyId: b.property_id,
      provider: "direct",
      arrivalDate: b.arrival_date,
      departureDate: b.departure_date,
      status: b.status,
      timezone: b.timezone,
      channexBookingId: b.channex_booking_id,
      guestId: b.guest_id,
      createdAt: now,
      updatedAt: now,
      propertyTitle: b.title,
    });
    thread = { id, providerThreadId: "", automationHandover: false, state: "open" };
  }
  const id = await messaging.addInboundGuestMessage(thread.id, body, deps.clock.now().toString());
  await audit(
    deps,
    tx,
    orgId,
    bookingId,
    "message:send",
    { kind: "thread", id: thread.id },
    {
      bookingId,
    },
  );
  return id;
}
