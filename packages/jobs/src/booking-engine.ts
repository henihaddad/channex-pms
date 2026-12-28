import {
  addressLine,
  baseUrl,
  bookingReference,
  channelName,
  chargesThatCount,
  confirmationMail,
  unfinishedBookingMail,
  accessRevealOpen,
  diffProjection,
  directBookingChange,
  directBookingRevision,
  holdExpiry,
  extraMinor,
  icsFor,
  Id,
  LocalDate,
  Money,
  nobodyCame,
  OUR_CHARGES,
  ownBooking,
  projectRevision,
  promoDiscount,
  quote as buildQuote,
  searchOffers,
  type BookingRevisionPayload,
  type CancellationPolicy,
  type Charge,
  type Clock,
  type Crypto,
  type Extra,
  type Id as IdT,
  type LockProvider,
  type Mailer,
  type Offer,
  type PaymentIntent,
  type PaymentProvider,
  type PromoCode,
  type PromoProblem,
  type Quote,
  type SearchQuery,
  guestGuide,
  type GuestGuideSection,
  wishLines,
} from "@pms/core";
import {
  asSystem,
  DrizzleAuditWriter,
  DrizzleBillingRepository,
  DrizzleBookingEngineRepository,
  DrizzleBookingRepository,
  DrizzleChannelRepository,
  DrizzleGuestRepository,
  DrizzleGuideRepository,
  DrizzleMessagingRepository,
  DrizzleOperationsRepository,
  DrizzleReservationRepository,
  lockInventory,
  rawRows,
  sql,
  withoutTenant,
  type Db,
  type EngineSettings,
  type HoldRow,
  type StorefrontProperty,
  type Tx,
  DrizzlePaymentPlanRepository,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { queueAriPush } from "./ari-events.js";
import { freeNights, recomputeAvailability, recomputeNights } from "./availability.js";
import { takesGuest } from "./barred-guests.js";
import type { TxRunner } from "./channels.js";
import { finishCancellation, writeCancellation } from "./guest-money/agreement.js";
import { cancellationToday } from "./guest-money/ending.js";
import { guestLink, moneyRepo, twice } from "./guest-money/shared.js";
import { guestMoneyView, type GuestMoneyView } from "./guest-money/view.js";
import { issueCredential } from "./operations.js";
import { paymentsFor } from "./sample/sandbox.js";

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

export interface PropertySearch {
  offers: Offer[];
  promo: PromoCode | null;
  /** Why the code they typed takes nothing off; null when it does, or when they typed none. */
  promoProblem: PromoProblem | null;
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
  const nowIso = deps.clock.now().toString();
  return {
    offers,
    promo,
    promoProblem:
      promoProblem ??
      (promo && offers[0] ? promoDiscount(promo, offers[0], q, nowIso).problem : null),
  };
}

async function resolvePromo(
  repo: DrizzleBookingEngineRepository,
  q: SearchQuery,
  propertyId: string,
): Promise<{ promo: PromoCode | null; promoProblem: PromoProblem | null }> {
  const code = q.promoCode?.trim();
  if (!code) return { promo: null, promoProblem: null };
  const promo = await repo.promo(code);
  if (!promo || !promo.active) return { promo: null, promoProblem: "unknown" };
  if (promo.propertyId && promo.propertyId !== propertyId)
    return { promo: null, promoProblem: "other_place" };
  return { promo, promoProblem: null };
}

export interface StorefrontResult {
  property: StorefrontProperty;
  /** Cheapest offer for the query, or null when nothing is sellable for these dates. */
  from: Offer | null;
}

/** Portfolio-first storefront (spec 10 §10.3): every enabled property with its best price for the dates. */
export async function searchPortfolio(
  deps: { crypto: Crypto },
  tx: Tx,
  orgId: string,
  q: SearchQuery | null,
  filter: { attributes?: string[] } = {},
): Promise<StorefrontResult[]> {
  const repo = repoFor(deps, tx, orgId);
  const properties = await repo.storefront(filter);
  const out: StorefrontResult[] = [];
  for (const property of properties) {
    let from: Offer | null = null;
    if (q) {
      const roomTypes = await repo.searchable(property.id, q.arrivalDate, q.departureDate);
      const offers = searchOffers(property.id, roomTypes, q);
      from = offers.reduce<Offer | null>(
        (best, o) => (best === null || o.roomMinor < best.roomMinor ? o : best),
        null,
      );
      if (!from) continue;
    }
    out.push({ property, from });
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

/**
 * How a guest who books here pays (spec 10 §10.4c): the plan for direct bookings of this property,
 * whether a card can be charged at all and kept for later, and today's date where the property is.
 */
export async function directTerms(
  deps: Pick<EngineDeps, "payments">,
  tx: Tx,
  orgId: string,
  propertyId: string,
  nowIso: string,
): Promise<
  Pick<Parameters<typeof buildQuote>[0], "plan"> & {
    canCharge: boolean;
    canKeep: boolean;
    today: string;
  }
> {
  const [p] = await rawRows<{ today: string; currency: string }>(
    tx,
    sql`select (${nowIso}::timestamptz at time zone timezone)::date::text as today, currency
        from property where id = ${propertyId}`,
  );
  const payments = await paymentsFor(tx, orgId, deps.payments);
  const plans = new DrizzlePaymentPlanRepository(tx, orgId);
  return {
    plan: p ? await plans.for({ propertyId, channel: "direct", currency: p.currency }) : null,
    canCharge: payments.kind !== "unconfigured",
    canKeep: Boolean(payments.chargeKept),
    today: p?.today ?? nowIso.slice(0, 10),
  };
}

async function priceHold(
  deps: Pick<EngineDeps, "crypto" | "payments">,
  tx: Tx,
  orgId: string,
  input: HoldInput,
  nowIso: string,
): Promise<{ offer: Offer; quote: Quote; settings: EngineSettings; promo: PromoCode | null }> {
  const repo = repoFor(deps, tx, orgId);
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
    const found = catalogue.find((c) => c.id === e.id && c.active);
    if (found && e.quantity > 0) extras.push({ extra: found, quantity: e.quantity });
  }
  const { promo, promoProblem } = await resolvePromo(repo, q, input.propertyId);
  if (promoProblem) throw new EngineError("promo_invalid", promoProblem);
  const quote = buildQuote({
    offer,
    adults: input.adults,
    children: input.children,
    extras,
    promo,
    taxes: settings.taxes,
    guarantee: settings.guarantee,
    ...(await directTerms(deps, tx, orgId, input.propertyId, nowIso)),
    nowIso,
    arrivalDate: input.arrivalDate,
    departureDate: input.departureDate,
  });
  return { offer, quote, settings, promo };
}

/** BE-5: a hold takes the rooms out of availability (OTAs included) for 15 minutes. */
export async function createHold(
  deps: Pick<EngineDeps, "crypto" | "clock" | "payments">,
  tx: Tx,
  orgId: string,
  input: HoldInput,
): Promise<HoldResult> {
  const repo = repoFor(deps, tx, orgId);
  const nowIso = deps.clock.now().toString();
  // one guest at a time for the same rooms, counted now: the calendar may be a few seconds behind
  await lockInventory(tx, [input.roomTypeId]);
  const { offer, quote, settings } = await priceHold(deps, tx, orgId, input, nowIso);
  const left = await freeNights(
    tx,
    input.roomTypeId,
    input.arrivalDate,
    input.departureDate,
    nowIso,
  );
  if (Math.min(offer.available, ...left.values()) < 1)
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
    quote,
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

/**
 * The guest-details step; the hold keeps the sealed details for the confirm step and, with consent,
 * recovery. A guest the host does not want back is not taken (GST-5): false, before anything is paid,
 * and the nights are free again. It is no error: the host's alert has to be committed.
 */
export async function saveHoldGuest(
  deps: { clock: Clock; crypto: Crypto },
  tx: Tx,
  orgId: string,
  holdId: string,
  guest: NonNullable<HoldRow["guest"]>,
  consentMarketing: boolean,
): Promise<boolean> {
  const repo = repoFor(deps, tx, orgId);
  const hold = await repo.hold(holdId);
  if (!hold || hold.state !== "held") throw new EngineError("hold_gone", "Your hold has expired");
  if (!(await takesGuest(tx, orgId, deps, guest, hold))) {
    await releaseHold(deps, tx, orgId, hold);
    return false;
  }
  await repo.updateHold(holdId, { guest, consentMarketing });
  return true;
}

/** The hold ends, and its nights are on sale again. */
async function releaseHold(
  deps: { clock: Clock; crypto: Crypto },
  tx: Tx,
  orgId: string,
  hold: HoldRow,
): Promise<void> {
  await repoFor(deps, tx, orgId).releaseHold(hold.id);
  await recomputeAvailability(
    tx,
    orgId,
    hold.roomTypeId,
    hold.arrivalDate,
    lastNight(hold.departureDate),
    deps.clock.now().epochMilliseconds,
    "direct_hold_released",
  );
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
    const payments = await paymentsFor(deps.db, org, deps.payments);
    for (const h of expired) {
      // the guest pressed "Pay" and the answer never reached us: the processor knows
      const lost = !h.paymentIntentId && h.idempotencyKey && payments.find;
      if (!h.paymentIntentId && !lost) continue;
      try {
        const found = h.paymentIntentId
          ? await payments.confirmIntent(h.paymentIntentId)
          : await payments.find!(holdAttempt(h.id, h.idempotencyKey!), h.createdAt);
        if (found) outcomes.set(h.id, found);
      } catch (e) {
        deps.log.warn(
          { holdId: h.id, err: e instanceof Error ? e.message : String(e) },
          "booking_engine.hold_payment_unreadable",
        );
        outcomes.set(h.id, { intentId: h.paymentIntentId ?? "", status: "requires_action" });
      }
    }
    released += await asSystem(deps.db, org, async (tx) => {
      const repo = repoFor(deps, tx, org);
      let n = 0;
      await lockInventory(
        tx,
        expired.map((h) => h.roomTypeId),
      );
      for (const h of expired) {
        const paid = outcomes.get(h.id);
        if (paid?.status === "succeeded") {
          const claim = await repo.claimHold(h.id, `sweep:${h.id}`);
          const hold = claim.claimed ? await repo.hold(h.id) : null;
          if (!hold) continue;
          try {
            // not released yet, the hold still owns its room: convert it at the price it quoted
            const owned = { ...hold, expiresAt: new Date(Date.parse(nowIso) + 1000).toISOString() };
            await finalize(deps, tx, org, owned, paid, nowIso);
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
    const url = `${deps.appUrl ?? ""}/book/${h.propertyId}?arrival=${h.arrivalDate}&departure=${h.departureDate}&adults=${String(h.adults)}&children=${String(h.children)}`;
    await deps.mailer.send({
      to: h.guest.email,
      template: "booking_abandoned",
      locale: h.locale,
      params: {
        name: h.guest.name,
        property: h.propertyTitle,
        arrival: h.arrivalDate,
        url,
        ...unfinishedBookingMail({
          language: h.locale,
          firstName: h.guest.name,
          place: h.propertyTitle,
          arrivalDate: h.arrivalDate,
          departureDate: h.departureDate,
          link: url,
        }),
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

/** The name a try to pay for a hold has at the card processor: one press on "Pay". */
const holdAttempt = (holdId: string, idempotencyKey: string): string =>
  `${holdId}:${idempotencyKey}`;

/**
 * The confirm step in three phases so the card call never runs inside a tenant
 * transaction: claim the hold, talk to the payment provider, then make the booking. Money that is
 * taken is written on the hold before anything else, so that it always ends in a booking or goes
 * back: whatever breaks in between, the sweep of expired holds finds it.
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
  let intent: PaymentIntent | null = null;
  const payments = await run((tx) => paymentsFor(tx, orgId, deps.payments));
  // with nothing due now the card is still checked and kept, where the page said so
  const keeps = Boolean(hold.quote.keepCard && payments.chargeKept);
  if (dueNow > 0 || keeps) {
    const redirect = payments.checkout === "redirect";
    if (hold.paymentIntentId) intent = await payments.confirmIntent(hold.paymentIntentId);
    else {
      if (!input.paymentMethodToken && !redirect)
        throw new EngineError("payment_required", "A payment method is required");
      intent = await payments.createIntent({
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
        metadata: {
          hold_id: hold.id,
          property_id: hold.propertyId,
          attempt_id: holdAttempt(hold.id, input.idempotencyKey),
        },
        // the later payments come from the same card, as the page says next to the button
        ...(keeps
          ? {
              keepFor: {
                customerRef: null,
                name: `${hold.guest.name} ${hold.guest.surname}`.trim(),
                email: hold.guest.email,
              },
            }
          : {}),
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
    const paid = intent.intentId;
    await run((tx) => repoFor(deps, tx, orgId).updateHold(hold.id, { paymentIntentId: paid }));
  }

  // phase 3: the booking, on the one booking path (spec 08 §8.11)
  try {
    return await run(async (tx) => finalize(deps, tx, orgId, hold, intent, nowIso));
  } catch (e) {
    if (!intent) throw e;
    if (dueNow === 0) {
      // only a card was kept and nothing taken: the guest reads that it failed, so nothing may
      // turn this into a booking behind their back
      await run((tx) => repoFor(deps, tx, orgId).updateHold(hold.id, { paymentIntentId: null }));
      throw e;
    }
    deps.log.error(
      {
        holdId: hold.id,
        payment: intent.intentId,
        err: e instanceof Error ? e.message : String(e),
      },
      "booking_engine.paid_hold_not_converted",
    );
    // the room is really gone: the money goes back now, not when somebody notices
    if (e instanceof EngineError && (await payBack(deps, orgId, hold, intent.intentId, run)))
      throw new EngineError("paid_back", "The room is gone; the payment is on its way back");
    throw new EngineError("paid_waiting", "Paid; the booking follows in a few minutes");
  }
}

/** Give the payment of a checkout back that cannot become a booking, and let the hold end. */
async function payBack(
  deps: EngineDeps,
  orgId: string,
  hold: HoldRow,
  intentId: string,
  run: TxRunner,
): Promise<boolean> {
  try {
    const payments = await run((tx) => paymentsFor(tx, orgId, deps.payments));
    const r = await twice(() =>
      payments.refund(intentId, hold.quote.dueNowMinor, `hold:${hold.id}:back`),
    );
    if (r.status !== "succeeded") return false;
    // ended here: the sweep must not find the payment again and make a booking nobody has paid
    await run((tx) => releaseHold(deps, tx, orgId, hold));
    return true;
  } catch {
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

async function finalize(
  deps: EngineDeps,
  tx: Tx,
  orgId: string,
  hold: HoldRow,
  intent: PaymentIntent | null,
  nowIso: string,
): Promise<ConfirmResult> {
  const repo = repoFor(deps, tx, orgId);
  const guest = hold.guest!;
  const priced = await priceHold(
    deps,
    tx,
    orgId,
    {
      propertyId: hold.propertyId,
      roomTypeId: hold.roomTypeId,
      ratePlanId: hold.ratePlanId,
      arrivalDate: hold.arrivalDate,
      departureDate: hold.departureDate,
      adults: hold.adults,
      children: hold.children,
      childAges: hold.childAges,
      extras: hold.extras,
      promoCode: hold.promoCode,
      locale: hold.locale,
    },
    nowIso,
  ).catch((e: unknown) => {
    // the hold itself keeps the room; an expired hold that is still sellable converts, one that is not does not
    if (e instanceof EngineError && hold.expiresAt > nowIso) return null;
    throw e;
  });
  // BE-1: the price shown is the price charged. The quote on the hold is what the guest saw.
  const quoteNow = hold.quote;
  const offer = priced?.offer ?? null;
  const nightly = offer ? offer.nightly : nightlyFrom(hold);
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
  const wishes = wishLines(guest.requests);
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
      ...(wishes.length > 0 ? { told: { wishes } } : {}),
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
      description: x.quantity > 1 ? `${x.name} × ${String(x.quantity)}` : x.name,
      date: hold.arrivalDate,
      amountMinor: x.amountMinor,
    });
  if (quoteNow.vatMinor > 0)
    await billing.addLine(folioId, {
      kind: "tax",
      description: OUR_CHARGES.tax,
      date: hold.arrivalDate,
      amountMinor: quoteNow.vatMinor,
    });
  if (quoteNow.cityTaxMinor > 0)
    await billing.addLine(folioId, {
      kind: "tourist_tax",
      description: OUR_CHARGES.tourist_tax,
      date: hold.arrivalDate,
      amountMinor: quoteNow.cityTaxMinor,
    });
  if (intent && quoteNow.dueNowMinor > 0)
    await billing.addPayment(folioId, {
      method: "card",
      amountMinor: quoteNow.dueNowMinor,
      state: "captured",
      providerRef: intent.intentId,
      receivedAt: nowIso,
    });

  // what the guest agreed to on the page: every payment and its day, the card for the later ones,
  // and the deposit (spec 10 §10.4c)
  const agreement = moneyRepo(tx, orgId);
  await agreement.saveAgreement(bookingId, quoteNow.currency, quoteNow.plan ?? []);
  if (intent?.kept)
    await agreement.keepCard(
      bookingId,
      (await paymentsFor(tx, orgId, deps.payments)).kind,
      intent.kept,
      nowIso,
    );
  if (quoteNow.deposit)
    await agreement.addDeposit({
      bookingId,
      currency: quoteNow.currency,
      createdBy: null,
      createdAt: nowIso,
      ...quoteNow.deposit,
    });
  await agreement.refreshAgreement(bookingId, nowIso);

  // the direct thread (spec 10 §10.6), the door code (spec 15 M7 exit), the portal link, the mail (BE-7)
  const [b] = await rawRows<{ guest_id: string | null; code: string | null }>(
    tx,
    sql`select guest_id, ota_reservation_code as code from booking where id = ${bookingId}`,
  );
  await new DrizzleMessagingRepository(tx, orgId, deps.crypto).ensureThreadForBooking({
    bookingId,
    propertyId: hold.propertyId,
    provider: "direct",
    channexBookingId: rev.value.bookingId,
    guestId: b?.guest_id ?? null,
  });
  if (hold.consentMarketing && b?.guest_id)
    await new DrizzleGuestRepository(tx, orgId, deps.crypto).wantsNews(b.guest_id, nowIso);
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
  const portalUrl = await guestLink(deps, tx, orgId, {
    bookingId,
    departure: hold.departureDate,
  });
  const portalToken = new URL(portalUrl, "http://localhost").searchParams.get("token");
  const reference = b?.code ?? bookingReference(bookingId);
  const address = addressLine(prop?.address) ?? "";
  // what they asked for on the way is their first message: somebody reads it, and can answer
  if (guest.requests?.trim()) await guestMessage(deps, tx, orgId, bookingId, guest.requests.trim());
  const m = (await guestMoneyView(deps, tx, orgId, bookingId))!;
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
      total: Money.of(quoteNow.totalMinor, quoteNow.currency).toString(),
      dueNow: Money.of(quoteNow.dueNowMinor, quoteNow.currency).toString(),
      portalUrl,
      ...confirmationMail({
        language: hold.locale,
        firstName: guest.name,
        place: prop?.title ?? "",
        reference,
        arrivalDate: hold.arrivalDate,
        departureDate: hold.departureDate,
        checkIn: (prop?.check_in ?? "15:00").slice(0, 5),
        checkOut: (prop?.check_out ?? "11:00").slice(0, 5),
        address: address || null,
        currency: m.currency,
        billMinor: m.billMinor,
        paidMinor: m.paidMinor,
        lines: m.owed.lines,
        onArrivalMinor: m.owed.onArrivalMinor,
        card: m.card?.label ?? null,
        online: m.online !== null,
        howToPay: m.howToPay,
        deposit: m.deposit && {
          amountMinor: m.deposit.amountMinor,
          opensOn: m.deposit.opensOn > m.today ? m.deposit.opensOn : m.today,
        },
        link: portalUrl,
      }),
    },
    // the stay for the guest's own calendar
    files: [
      {
        name: "stay.ics",
        type: "text/calendar",
        content: icsFor({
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
    ],
  });
  await audit(
    deps,
    tx,
    orgId,
    hold.id,
    "booking:create",
    { kind: "booking", id: bookingId },
    { holdId: hold.id, totalMinor: quoteNow.totalMinor, paid: quoteNow.dueNowMinor },
  );
  return { state: "confirmed", bookingId, reference, portalToken };
}

function nightlyFrom(hold: HoldRow): Record<string, number> {
  // an expired-but-still-converting hold prices from its quote: even split, remainder on the last night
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
  await recomputeNights(
    tx,
    orgId,
    [...diff.nightsAdded, ...diff.nightsRemoved],
    Date.parse(now),
    source,
  );
  await queueAriPush(tx, orgId, next.propertyId, Date.parse(now), source);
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
  /** Why nobody is expected any more; null while somebody is, and after they have been. */
  off: "cancelled" | "no_show" | null;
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
  currency: string;
  /** The price as it was booked: the nights, and what was booked with them, by name. */
  price: { nightsMinor: number; services: Array<{ name: string; amountMinor: number }> };
  /** What was charged here since, and taxes the price does not hold. */
  charges: Charge[];
  /** What is due and when, what was paid, the card they let us keep, their deposit. */
  money: GuestMoneyView;
  access:
    | { state: "none" }
    | { state: "hidden"; opensAt: string }
    | { state: "revealed"; code: string; validFrom: string; validTo: string };
  preCheckin: {
    arrivalTime: string | null;
    preferences: string | null;
    guests: Array<{ name: string; surname: string }>;
    completedAt: string | null;
    /** What they asked for when booking, so that nobody has to say it twice. */
    askedBefore: string[];
  };
  /** `totalMinor`: what it comes to for this party and these nights. */
  extras: Array<{ id: string; name: string; priceMinor: number; per: string; totalMinor: number }>;
  /** The guest guide in the guest's language (spec 10 §10.6b); empty until it is published. */
  guide: readonly GuestGuideSection[];
  messages: Array<{ direction: string; body: string; sentAt: string }>;
  cancellation: {
    policy: CancellationPolicy;
    feeNowMinor: number;
    /** What comes back to them of what they have paid, the fee taken off. */
    backMinor: number;
    allowed: boolean;
    /** The channel that sold the stay, as it calls itself: that is where it is cancelled. */
    channel: string | null;
  };
}

const whyOff = (d: {
  status: string;
  rooms: ReadonlyArray<{ stayState: string }>;
}): GuestPortal["off"] =>
  d.status === "cancelled"
    ? "cancelled"
    : nobodyCame(d.rooms.map((r) => r.stayState))
      ? "no_show"
      : null;

/** The nights and the people an extra is multiplied by, as the quote counts them. */
const partyOf = (d: {
  arrivalDate: string;
  departureDate: string;
  rooms: ReadonlyArray<{ occupancy: { adults: number; children: number } }>;
}): { nights: number; persons: number } => ({
  nights: LocalDate.parse(d.arrivalDate).daysUntil(LocalDate.parse(d.departureDate)),
  persons: d.rooms.reduce((n, r) => n + r.occupancy.adults + r.occupancy.children, 0) || 1,
});

/**
 * The guest adds an extra from their own page (spec 10 §10.5): it costs what the same extra costs
 * at the checkout, for every night or person where it is priced so, and goes on their bill.
 */
export async function addGuestExtra(
  deps: Pick<EngineDeps, "crypto" | "clock">,
  tx: Tx,
  orgId: string,
  input: { bookingId: string; extraId: string },
): Promise<{ name: string; amountMinor: number }> {
  const stay = await new DrizzleReservationRepository(tx, orgId, deps.crypto).detail(
    input.bookingId,
  );
  if (!stay) throw new EngineError("not_found", "Booking not found");
  const today = deps.clock.today(stay.timezone).toString();
  if (whyOff(stay) || today >= stay.departureDate)
    throw new EngineError("not_available", "This stay is over");
  const extra = (await repoFor(deps, tx, orgId).extras(stay.propertyId)).find(
    (e) => e.id === input.extraId && e.active,
  );
  if (!extra) throw new EngineError("not_found", "Extra not found");
  const amountMinor = extraMinor(extra, partyOf(stay));
  const billing = new DrizzleBillingRepository(tx, orgId);
  await billing.addLine(
    await billing.ensureFolio(stay.id),
    { kind: "extra", description: extra.name, date: today, amountMinor },
    stay.id,
  );
  return { name: extra.name, amountMinor };
}

export async function guestPortal(
  deps: Omit<EngineDeps, "mailer" | "lock">,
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
        from property p left join policy pol on pol.property_id = p.id where p.id = ${detail.propertyId} limit 1`,
  );
  const ops = new DrizzleOperationsRepository(tx, orgId);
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
  const { makeup } = detail.financials;
  // whatever the price holds beside the nights, by its own name
  const services = [...makeup.services, ...makeup.taxes];
  const messaging = new DrizzleMessagingRepository(tx, orgId, deps.crypto);
  const thread = await messaging.threadForBooking(bookingId);
  const td = thread ? await messaging.detail(thread.id, nowIso) : null;
  // MSG-6 the other way round: internal notes never reach the guest
  const messages = (td?.messages ?? [])
    .filter((m) => m.kind === "guest_message")
    .map((m) => ({ direction: m.direction ?? "outbound", body: m.body, sentAt: m.sentAt }));
  const room = detail.rooms[0];
  const today = deps.clock.today(detail.timezone).toString();
  const off = whyOff(detail);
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
  // GUIDE-3: how to get in is not for somebody who is not coming; another guest may be there by now
  const guide = off
    ? []
    : guestGuide(
        await new DrizzleGuideRepository(tx, orgId).forProperty(detail.propertyId),
        detail.guest?.language,
        { accessOpen: guideWindowOpen },
      );
  const ending = (await cancellationToday(deps, tx, orgId, bookingId))!;
  const guestNames = room?.guestNames[0];
  const party = partyOf(detail);
  const moneyView = (await guestMoneyView(deps, tx, orgId, bookingId))!;
  const own = ownBooking(detail.otaName);
  return {
    bookingId,
    reference: detail.otaReservationCode ?? bookingReference(bookingId),
    status: detail.status,
    off,
    property: {
      id: detail.propertyId,
      title: detail.propertyTitle,
      address: prop?.address ?? {},
      timezone: detail.timezone,
      checkInTime: prop?.check_in ?? "15:00",
      checkOutTime: prop?.check_out ?? "11:00",
      houseManual: off ? null : settings.houseManual,
    },
    arrivalDate: detail.arrivalDate,
    departureDate: detail.departureDate,
    nights: party.nights,
    guestName: guestNames ? `${guestNames.name} ${guestNames.surname}`.trim() : "Guest",
    currency: detail.currency,
    price: {
      nightsMinor: detail.totalAmountMinor - services.reduce((n, x) => n + x.amountMinor, 0),
      services,
    },
    charges: chargesThatCount(folios.flatMap((f) => f.lines)),
    money: moneyView,
    access,
    preCheckin: {
      arrivalTime: pre?.arrivalTime ?? null,
      preferences: pre?.preferences ?? null,
      guests: pre?.guests ?? [],
      completedAt: pre?.completedAt ?? null,
      askedBefore: detail.wishes.booking,
    },
    extras: (await repo.extras(detail.propertyId))
      .filter((e) => e.active)
      .map((e) => ({
        id: e.id,
        name: e.name,
        priceMinor: e.priceMinor,
        per: e.per,
        totalMinor: extraMinor(e, party),
      })),
    guide,
    messages,
    cancellation: {
      policy: ending.policy,
      feeNowMinor: ending.feeMinor,
      backMinor: Math.max(0, moneyView.paidMinor - ending.feeMinor - ending.restMinor),
      allowed: own && !off && today < detail.arrivalDate,
      channel: own ? null : channelName(detail.otaName),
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
    const [b] = await rawRows<{ property_id: string; code: string; guest_id: string | null }>(
      tx,
      sql`select property_id, channex_booking_id as code, guest_id from booking where id = ${bookingId}`,
    );
    if (!b) throw new EngineError("not_found", "Booking not found");
    const id = await messaging.ensureThreadForBooking({
      bookingId,
      propertyId: b.property_id,
      provider: "direct",
      channexBookingId: b.code,
      guestId: b.guest_id,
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

/**
 * Self-service cancellation where the policy allows it (spec 10 §10.6): the fee goes on the bill,
 * what the guest never had comes off it, and the rest of what they paid goes back to their card.
 * A stay that a channel sold is cancelled there, never here: the channel would not hear of it.
 */
export async function guestCancel(
  deps: EngineDeps,
  orgId: string,
  bookingId: string,
  run: TxRunner,
): Promise<{ feeMinor: number; refundedMinor: number }> {
  const nowIso = deps.clock.now().toString();
  const guest = { type: "guest", id: bookingId } as const;
  const { feeMinor, written } = await run(async (tx) => {
    const portal = await guestPortal(deps, tx, orgId, bookingId);
    if (!portal) throw new EngineError("not_found", "Booking not found");
    if (!portal.cancellation.allowed)
      throw new EngineError("not_cancellable", "This booking can no longer be cancelled online");
    const last = await new DrizzleBookingRepository(tx, orgId, deps.crypto).lastRevision(bookingId);
    const cancel = directBookingChange(last!.revision, {
      status: "cancelled",
      nowIso,
      sequence: last!.count + 1,
    });
    await applyDirectRevision(deps, tx, orgId, cancel, "direct_cancel");
    const fee = portal.cancellation.feeNowMinor;
    await audit(
      deps,
      tx,
      orgId,
      bookingId,
      "booking:cancel",
      { kind: "booking", id: bookingId },
      { feeMinor: fee },
    );
    return {
      feeMinor: fee,
      written: await writeCancellation(deps, tx, orgId, { bookingId, feeMinor: fee, by: guest }),
    };
  });
  const r = await finishCancellation(deps, orgId, written, guest, run);
  return { feeMinor, refundedMinor: r.toCardMinor };
}
