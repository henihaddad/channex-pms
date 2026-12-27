import {
  bookingReference,
  accessRevealOpen,
  cancellationFee,
  chargeExtra,
  diffProjection,
  directBookingChange,
  directBookingRevision,
  holdExpiry,
  icsFor,
  Id,
  LocalDate,
  moneyIn,
  projectRevision,
  quote as buildQuote,
  searchOffers,
  type BookingRevisionPayload,
  type CancellationPolicy,
  type ChosenExtra,
  type Clock,
  type Crypto,
  type Id as IdT,
  type LockProvider,
  type Mailer,
  type Offer,
  type PaymentIntent,
  type PaymentProvider,
  type PaymentRule,
  type PricingDefaults,
  type PromoCode,
  type PromoProblem,
  type Quote,
  type SearchQuery,
  type StayTerms,
  type TaxRules,
  guestGuide,
  type GuestGuideSection,
} from "@pms/core";
import {
  asSystem,
  DrizzleAuditWriter,
  DrizzleBillingRepository,
  DrizzleBookingEngineRepository,
  DrizzleBookingRepository,
  DrizzleChannelRepository,
  DrizzleGuideRepository,
  DrizzleMessagingRepository,
  DrizzleOperationsRepository,
  DrizzlePaymentRuleRepository,
  DrizzlePaymentScheduleRepository,
  DrizzlePricingDefaultsRepository,
  DrizzleReservationRepository,
  DrizzleTermsRepository,
  rawRows,
  sql,
  withoutTenant,
  type Db,
  type EngineSettings,
  type HoldRow,
  type StorefrontProperty,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { amountText } from "./amount-text.js";
import { queueAriPush } from "./ari-events.js";
import { recomputeAvailability } from "./availability.js";
import {
  bookedExtras,
  directRules,
  followMoney,
  followPayments,
  stayCost,
  writeCharges,
} from "./booking-money.js";
import type { TxRunner } from "./channels.js";
import { issueCredential } from "./operations.js";
import { giveBack } from "./refunds.js";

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

/**
 * What turns an offer into the whole price a guest pays (BE-1): the property's fees, discounts
 * and taxes, its guarantee, the payment rules, and the day it is there today.
 */
export interface PriceSheet {
  pricing: Pick<PricingDefaults, "fees" | "discounts">;
  taxes: TaxRules;
  guarantee: EngineSettings["guarantee"];
  rules: PaymentRule[];
  bookedOn: string;
}

export interface PropertySearch {
  offers: Offer[];
  promo: PromoCode | null;
  /** The code the guest typed is not one of ours, or belongs to another property. */
  promoProblem: PromoProblem | null;
}

/** The price sheet of one property, for every direct price it gives. */
export async function priceSheet(
  deps: { crypto: Crypto; clock: Clock },
  tx: Tx,
  orgId: string,
  propertyId: string,
): Promise<PriceSheet> {
  const settings = await repoFor(deps, tx, orgId).settings(propertyId);
  const [p] = await rawRows<{ timezone: string }>(
    tx,
    sql`select timezone from property where id = ${propertyId}`,
  );
  return {
    pricing: await new DrizzlePricingDefaultsRepository(tx).get(propertyId),
    taxes: settings.taxes,
    guarantee: settings.guarantee,
    rules: directRules(await new DrizzlePaymentRuleRepository(tx, orgId).listRules(), propertyId),
    bookedOn: deps.clock.today(p?.timezone ?? "UTC").toString(),
  };
}

/** The itemised price of an offer for a party (BE-1). */
export function quoteOffer(
  sheet: PriceSheet,
  offer: Offer,
  q: Pick<SearchQuery, "arrivalDate" | "departureDate" | "adults" | "children" | "pets">,
  opts: { extras?: ChosenExtra[]; promo?: PromoCode | null; nowIso: string },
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
    rules: sheet.rules,
    nowIso: opts.nowIso,
    bookedOn: sheet.bookedOn,
    arrivalDate: q.arrivalDate,
    departureDate: q.departureDate,
  });
}

/** Local search over our own ARI: no provider round trip, every restriction honoured. */
export async function searchProperty(
  deps: { crypto: Crypto },
  tx: Tx,
  orgId: string,
  propertyId: string,
  q: SearchQuery,
): Promise<PropertySearch> {
  const repo = repoFor(deps, tx, orgId);
  const roomTypes = await repo.searchable(propertyId, q.arrivalDate, q.departureDate);
  const offers = searchOffers(propertyId, roomTypes, q);
  const { promo, promoProblem } = await resolvePromo(repo, q, propertyId);
  return { offers, promo, promoProblem };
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
  const rules = q ? await new DrizzlePaymentRuleRepository(tx, orgId).listRules() : [];
  const nowIso = deps.clock.now().toString();
  const out: StorefrontResult[] = [];
  for (const property of properties) {
    let from: Offer | null = null;
    let quote: Quote | null = null;
    if (q) {
      const roomTypes = await repo.searchable(property.id, q.arrivalDate, q.departureDate);
      const offers = searchOffers(property.id, roomTypes, q);
      from = offers.reduce<Offer | null>(
        (best, o) => (best === null || o.roomMinor < best.roomMinor ? o : best),
        null,
      );
      if (!from) continue;
      quote = quoteOffer(
        {
          pricing: property.pricing,
          taxes: property.settings.taxes,
          guarantee: property.settings.guarantee,
          rules: directRules(rules, property.id),
          bookedOn: deps.clock.today(property.timezone).toString(),
        },
        from,
        q,
        { nowIso },
      );
    }
    out.push({ property, from, quote });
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
  deps: { crypto: Crypto; clock: Clock },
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
  const quote = quoteOffer(sheet, offer, q, {
    extras,
    promo,
    nowIso: deps.clock.now().toString(),
  });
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
      rules: sheet.rules,
      askGuest: true,
    },
  };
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
  const { offer, quote, settings, terms } = await priceHold(deps, tx, orgId, input);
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
    input.propertyId,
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
  for (const org of orgs) {
    const expired = await asSystem(deps.db, org, (tx) =>
      repoFor(deps, tx, org).expiredHolds(nowIso),
    );
    // A guest who paid on a hosted checkout and never came back still gets the booking: the
    // payment is read before the room is given back (never silently lose a booking). One still
    // being paid keeps its room for a grace period. The provider call runs outside a transaction.
    const outcomes = new Map<string, PaymentIntent>();
    for (const h of expired) {
      if (!h.paymentIntentId) continue;
      try {
        outcomes.set(h.id, await deps.payments.confirmIntent(h.paymentIntentId));
      } catch (e) {
        deps.log.warn(
          { holdId: h.id, err: e instanceof Error ? e.message : String(e) },
          "booking_engine.hold_payment_unreadable",
        );
        outcomes.set(h.id, { intentId: h.paymentIntentId, status: "requires_action" });
      }
    }
    const mails: Array<Mail | null> = [];
    released += await asSystem(deps.db, org, async (tx) => {
      const repo = repoFor(deps, tx, org);
      let n = 0;
      for (const h of expired) {
        const paid = outcomes.get(h.id);
        if (paid?.status === "succeeded") {
          const claim = await repo.claimHold(h.id, `sweep:${h.id}`);
          const hold = claim.claimed ? await repo.hold(h.id) : null;
          if (!hold) continue;
          try {
            // not released yet, the hold still owns its room: convert it at the price it quoted
            const owned = { ...hold, expiresAt: new Date(Date.parse(nowIso) + 1000).toISOString() };
            mails.push((await finalize(deps, tx, org, owned, paid, nowIso)).mail);
          } catch (e) {
            // the money is taken: keep the room and say so loudly rather than release it
            deps.log.error(
              {
                holdId: h.id,
                payment: paid.intentId,
                err: e instanceof Error ? e.message : String(e),
              },
              "booking_engine.paid_hold_not_converted",
            );
          }
          continue;
        }
        if (
          paid?.status === "requires_action" &&
          Date.parse(nowIso) - Date.parse(h.expiresAt) < PAYMENT_GRACE_MS
        )
          continue;
        await repo.releaseHold(h.id, "expired");
        await recomputeAvailability(
          tx,
          org,
          h.propertyId,
          h.roomTypeId,
          h.arrivalDate,
          lastNight(h.departureDate),
          Date.parse(nowIso),
          "direct_hold_expired",
        );
        n++;
      }
      return n;
    });
    for (const m of mails) await sendQuietly(deps, m);
  }
  return released;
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
                returnUrl: `${(deps.appUrl ?? "").replace(/\/+$/, "")}/book/${hold.propertyId}/checkout/${hold.id}?paid=1`,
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

  // phase 3: the booking, on the one booking path (spec 08 §8.11), then the mail: a mail server
  // that is down must not undo a booking the guest has paid for
  const made = await run(async (tx) => finalize(deps, tx, orgId, hold, intent, nowIso));
  await sendQuietly(deps, made.mail);
  return made.result;
}

/** Whether this booking asks the guest to leave a card for what comes later (PAY-8). */
export const keepsCard = (payments: PaymentProvider, quote: Quote): boolean =>
  payments.keepsCards === true &&
  payments.keepCard !== undefined &&
  (quote.later.length > 0 || quote.dueNow === "card_on_file");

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
    askGuest: true,
  };
  const nightly = quoteNow.nightly ?? nightlyFrom(hold);
  const discounted = applyDiscount(nightly, quoteNow.discountMinor);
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
  const bookingId = await applyDirectRevision(deps, tx, orgId, rev.value, "direct_booking");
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
  await issueCredential(
    { db: deps.db, clock: deps.clock, crypto: deps.crypto, lock: deps.lock, log: deps.log },
    tx,
    orgId,
    {
      propertyId: hold.propertyId,
      bookingId,
      unitId: null,
      type: "door_code",
      timezone: prop?.timezone ?? "UTC",
      arrivalDate: hold.arrivalDate,
      departureDate: hold.departureDate,
      issuedBy: "booking_engine",
    },
  );
  const portalToken = deps.crypto.randomToken(32);
  await repo.createGuestSession(
    bookingId,
    deps.crypto.sha256Hex(portalToken),
    new Date(Date.parse(`${hold.departureDate}T00:00:00Z`) + 30 * 86_400_000).toISOString(),
  );
  const reference = b?.code ?? bookingReference(bookingId);
  const portalUrl = `${deps.appUrl ?? ""}/guest?token=${portalToken}`;
  const address = Object.values(prop?.address ?? {}).join(", ");
  const checkIn = (prop?.check_in ?? "15:00").slice(0, 5);
  const checkOut = (prop?.check_out ?? "11:00").slice(0, 5);
  await audit(
    deps,
    tx,
    orgId,
    hold.id,
    "booking:create",
    { kind: "booking", id: bookingId },
    { holdId: hold.id, totalMinor: quoteNow.totalMinor, paid: quoteNow.dueNowMinor },
  );
  const price = (minor: number): string => amountText(minor, quoteNow.currency, hold.locale);
  const next = quoteNow.later[0];
  return {
    result: { state: "confirmed", bookingId, reference, portalToken },
    mail: {
      to: guest.email,
      template: "booking_confirmation",
      locale: hold.locale,
      params: {
        name: guest.name,
        property: prop?.title ?? "",
        address,
        arrival: hold.arrivalDate,
        departure: hold.departureDate,
        checkIn,
        checkOut,
        reference,
        total: price(quoteNow.totalMinor),
        ...(quoteNow.dueNowMinor > 0 ? { paid: price(quoteNow.dueNowMinor) } : {}),
        ...(next ? { nextAmount: price(next.amountMinor), nextDate: next.dueOn } : {}),
        ...(intent?.savedCard ? { cardKept: "1" } : {}),
        ...(quoteNow.onSiteMinor > 0 ? { onSite: price(quoteNow.onSiteMinor) } : {}),
        portalUrl,
        ics: icsFor({
          uid: `${bookingId}@channex-pms`,
          propertyTitle: prop?.title ?? "",
          address,
          arrivalDate: hold.arrivalDate,
          departureDate: hold.departureDate,
          checkInTime: checkIn,
          checkOutTime: checkOut,
          reference,
          portalUrl,
        }),
      },
    },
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
    },
    occurredAt: now,
    dedupeKey: `booking.revision_applied:${rev.systemId}`,
  };
  await bookings.applyRevision({ revision: rev, projection: next, diff, events: [event], now });
  // the nights it takes and the nights it gives back: a stay moved to May frees April at once
  const ranges = new Map(
    [...(prev?.rooms ?? []), ...next.rooms].flatMap((r) =>
      r.roomTypeId
        ? [[`${r.roomTypeId}|${r.checkinDate}|${r.checkoutDate}`, { ...r, id: r.roomTypeId }]]
        : [],
    ),
  );
  for (const r of ranges.values())
    await recomputeAvailability(
      tx,
      orgId,
      rev.propertyId,
      r.id,
      r.checkinDate,
      lastNight(r.checkoutDate),
      Date.parse(now),
      source,
    );
  await queueAriPush(tx, orgId, rev.propertyId, Date.parse(now), source);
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
    timezone: string;
    checkInTime: string;
    checkOutTime: string;
    houseManual: string | null;
  };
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
  access:
    | { state: "none" }
    | { state: "hidden"; opensAt: string }
    | { state: "revealed"; code: string; validFrom: string; validTo: string };
  preCheckin: {
    arrivalTime: string | null;
    preferences: string | null;
    guests: Array<{ name: string; surname: string }>;
    completedAt: string | null;
  };
  /** What can still be added, with what it costs for this stay and party. */
  extras: Array<{ id: string; name: string; priceMinor: number; per: string; amountMinor: number }>;
  /** The guest guide in the guest's language (spec 10 §10.6b); empty until it is published. */
  guide: readonly GuestGuideSection[];
  messages: Array<{ direction: string; body: string; sentAt: string }>;
  cancellation: {
    policy: CancellationPolicy;
    feeNowMinor: number;
    /** What would go back to the guest's card if they cancelled now. */
    backMinor: number;
    allowed: boolean;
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
    cancellation: Record<string, unknown> | null;
  }>(
    tx,
    sql`select p.address, pol.cancellation
        from property p left join policy pol on pol.property_id = p.id where p.id = ${detail.propertyId} limit 1`,
  );
  const ops = new DrizzleOperationsRepository(tx, orgId);
  const times = await ops.stayTimes(detail.propertyId, bookingId);
  const cred = (await ops.activeCredentials(bookingId))[0] ?? null;
  let access: GuestPortal["access"] = { state: "none" };
  if (cred) {
    if (accessRevealOpen(nowIso, cred.validFrom, cred.validTo, settings.accessRevealHours)) {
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
        state: "hidden",
        opensAt: new Date(
          Date.parse(cred.validFrom) - settings.accessRevealHours * 3_600_000,
        ).toISOString(),
      };
  }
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
  const policy = parsePolicy(prop?.cancellation ?? null);
  const room = detail.rooms[0];
  const today = deps.clock.today(detail.timezone).toString();
  /**
   * GUIDE-2's window. A door code has its own: the guide follows it exactly. A stay with
   * no code still needs the Wi-Fi, so the guide falls back to the stay's own window,
   * opening `accessRevealHours` (in whole days, as nights are dates) before arrival and
   * closing at departure.
   */
  const guideWindowOpen =
    access.state === "revealed" ||
    (access.state === "none" &&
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
  const feeNowMinor = cancellationFee(
    policy,
    {
      arrivalDate: detail.arrivalDate,
      totalMinor: detail.totalAmountMinor,
      firstNightMinor: room?.days[0]?.amountMinor ?? 0,
    },
    today,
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
      timezone: detail.timezone,
      checkInTime: times.checkIn,
      checkOutTime: times.checkOut,
      houseManual: settings.houseManual,
    },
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
      policy,
      feeNowMinor,
      backMinor: Math.max(0, (stay?.receivedMinor ?? 0) - feeNowMinor),
      allowed: detail.status !== "cancelled" && today < detail.arrivalDate,
    },
  };
}

/** The policy record is free-form JSON from the property editor; unknown shapes fall back to flexible/3 days/100 %. */
export function parsePolicy(raw: Record<string, unknown> | null): CancellationPolicy {
  const type = typeof raw?.type === "string" ? raw.type : "flexible";
  if (type === "non_refundable") return { type: "non_refundable" };
  if (type === "first_night") return { type: "first_night" };
  return {
    type: "flexible",
    freeUntilDaysBefore: Number(raw?.freeUntilDaysBefore ?? 3),
    lateFeePercent: Number(raw?.lateFeePercent ?? 100),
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

/** What cancelling a direct booking today costs, by its property's own policy (spec 08 §8.4). */
export async function cancelFeeNow(
  deps: { crypto: Crypto; clock: Clock },
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<{ policy: CancellationPolicy; feeMinor: number; today: string } | null> {
  const d = await new DrizzleReservationRepository(tx, orgId, deps.crypto).detail(bookingId);
  if (!d) return null;
  const [pol] = await rawRows<{ cancellation: Record<string, unknown> | null }>(
    tx,
    sql`select cancellation from policy where property_id = ${d.propertyId} order by id limit 1`,
  );
  const policy = parsePolicy(pol?.cancellation ?? null);
  const today = deps.clock.today(d.timezone).toString();
  const feeMinor = cancellationFee(
    policy,
    {
      arrivalDate: d.arrivalDate,
      totalMinor: d.totalAmountMinor,
      firstNightMinor: d.rooms[0]?.days[0]?.amountMinor ?? 0,
    },
    today,
  );
  return { policy, feeMinor, today };
}

/**
 * Cancel a direct booking (RES-3): the rooms go back on sale, the stay's own fees, extras and
 * taxes come off its folio, nothing more is asked of the guest, and the fee is what they owe.
 * Says what is then to be given back; giving it back talks to the processor and comes after.
 */
export async function cancelStay(
  deps: { crypto: Crypto; clock: Clock },
  tx: Tx,
  orgId: string,
  bookingId: string,
  fee: { feeMinor: number; today: string; createdBy?: string },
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
  if (fee.feeMinor > 0) {
    const billing = new DrizzleBillingRepository(tx, orgId);
    await billing.addLine(
      await billing.ensureFolio(bookingId),
      {
        kind: "cancellation_fee",
        description: "Cancellation fee",
        date: fee.today,
        amountMinor: fee.feeMinor,
      },
      fee.createdBy,
    );
  }
  const stay = await new DrizzleTermsRepository(tx, orgId).stay(bookingId);
  return { backMinor: stay ? Math.max(0, stay.receivedMinor - stayCost(stay)) : 0 };
}

/** Self-service cancellation where the policy allows it (spec 10 §10.6): fee posted, the rest refunded. */
export async function guestCancel(
  deps: EngineDeps,
  orgId: string,
  bookingId: string,
  run: TxRunner,
): Promise<{ feeMinor: number; refundedMinor: number }> {
  const r = await run(async (tx) => {
    const portal = await guestPortal(deps, tx, orgId, bookingId);
    if (!portal) throw new EngineError("not_found", "Booking not found");
    if (!portal.cancellation.allowed)
      throw new EngineError("not_cancellable", "This booking can no longer be cancelled online");
    const feeMinor = portal.cancellation.feeNowMinor;
    const { backMinor } = await cancelStay(deps, tx, orgId, bookingId, {
      feeMinor,
      today: deps.clock.today(portal.property.timezone).toString(),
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
    return { feeMinor, backMinor };
  });
  return {
    feeMinor: r.feeMinor,
    refundedMinor: await giveBackAfterCancel(deps, orgId, bookingId, r.backMinor, run),
  };
}

/**
 * The refund that follows a cancellation. The booking is cancelled either way: a processor that
 * cannot be reached leaves a credit on the folio, which the host is shown and gives back later.
 */
export async function giveBackAfterCancel(
  deps: Pick<EngineDeps, "payments" | "clock" | "log">,
  orgId: string,
  bookingId: string,
  amountMinor: number,
  run: TxRunner,
  by: { reason?: string; createdBy?: string } = {},
): Promise<number> {
  if (amountMinor <= 0) return 0;
  try {
    const r = await giveBack(
      deps,
      orgId,
      {
        bookingId,
        amountMinor,
        reason: by.reason ?? "Cancelled by the guest",
        ...(by.createdBy ? { createdBy: by.createdBy } : {}),
      },
      run,
    );
    return r.refundedMinor;
  } catch (e) {
    deps.log.error(
      { bookingId, err: e instanceof Error ? e.message : String(e) },
      "booking.refund_after_cancel_failed",
    );
    return 0;
  }
}
