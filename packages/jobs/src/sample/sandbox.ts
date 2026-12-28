import type {
  ConnectivityProvider,
  KeptCardCharge,
  PaymentIntent,
  PaymentIntentRequest,
  PaymentProvider,
  PayoutOutcome,
  PayoutProvider,
  PayoutRequest,
} from "@pms/core";
import { asSystem, DrizzlePropertyRepository, rawRows, sql, type Db, type Tx } from "@pms/db";
import { SampleProvider } from "./provider.js";

/** A card with this in its name is refused, however often it is tried. */
export const REFUSED_CARD = "decline";

/**
 * The walls of a sample portfolio (spec 12 §12.3b). Its organization is flagged
 * `settings.sample`; everything that reaches outside asks one of the functions below which
 * counterpart to talk to, so a job never needs to know it is running on made-up data:
 *
 * - `connectivityFor` channels and guests on them (Channex)
 * - `paymentsFor`     guests' cards
 * - `payoutsFor`      owners' bank accounts
 *
 * Mail needs no wall here: every address in the sample is in a reserved domain, which the mail
 * transport refuses to send to for any organization (`isReservedAddress` in @pms/runtime).
 */

/** Whether an organization is a sample portfolio. Works inside or outside a transaction. */
export async function isSampleOrg(q: Db | Tx, orgId: string): Promise<boolean> {
  const [r] = await rawRows<{ sample: boolean }>(
    q,
    sql`select coalesce((settings->>'sample')::boolean, false) as sample from organization where id = ${orgId}`,
  );
  return r?.sample === true;
}

/** Cards are accepted, but for one that shows what a refusal looks like. Nothing is ever charged. */
class SamplePaymentProvider implements PaymentProvider {
  readonly kind = "sample";
  readonly checkout = "fields" as const;
  createIntent(req: PaymentIntentRequest): Promise<PaymentIntent> {
    const intentId = `sample:${req.idempotencyKey}`;
    if (req.paymentMethodToken.includes(REFUSED_CARD))
      return Promise.resolve({ intentId, status: "failed", failureReason: "card_declined" });
    return Promise.resolve({
      intentId,
      status: req.capture === "manual" ? "requires_capture" : "succeeded",
      ...(req.keepFor
        ? {
            kept: {
              customerRef: req.keepFor.customerRef ?? `sample:customer:${req.idempotencyKey}`,
              methodRef: `sample:card:${req.idempotencyKey}`,
              brand: "visa",
              last4: "4242",
              expiry: "12/34",
            },
          }
        : {}),
    });
  }
  confirmIntent(intentId: string): Promise<PaymentIntent> {
    return Promise.resolve({ intentId, status: "succeeded" });
  }
  read(intentId: string): Promise<PaymentIntent> {
    return Promise.resolve({ intentId, status: "succeeded" });
  }
  capture(intentId: string): Promise<PaymentIntent> {
    return Promise.resolve({ intentId, status: "succeeded" });
  }
  release(): Promise<{ released: boolean }> {
    return Promise.resolve({ released: true });
  }
  chargeKept(req: KeptCardCharge): Promise<PaymentIntent> {
    const intentId = `sample:${req.idempotencyKey}`;
    return Promise.resolve(
      req.methodRef.includes(REFUSED_CARD)
        ? { intentId, status: "failed", failureReason: "insufficient_funds" }
        : { intentId, status: "succeeded" },
    );
  }
  refund(
    _intentId: string,
    _amountMinor: number,
    idempotencyKey: string,
  ): Promise<{ refundId: string; status: "succeeded" | "failed" }> {
    return Promise.resolve({ refundId: `sample:${idempotencyKey}`, status: "succeeded" });
  }
}

/** Transfers arrive at once and move nothing. */
class SamplePayoutProvider implements PayoutProvider {
  readonly kind = "sample";
  createTransfer(req: PayoutRequest): Promise<PayoutOutcome> {
    return Promise.resolve({ providerRef: `sample:${req.idempotencyKey}`, state: "paid" });
  }
  getTransfer(providerRef: string): Promise<PayoutOutcome> {
    return Promise.resolve({ providerRef, state: "paid" });
  }
}

const sampleConnectivity = new SampleProvider();
export const samplePayments: PaymentProvider = new SamplePaymentProvider();
export const samplePayouts: PayoutProvider = new SamplePayoutProvider();

export async function connectivityFor(
  q: Db | Tx,
  orgId: string,
  real: ConnectivityProvider,
): Promise<ConnectivityProvider> {
  return (await isSampleOrg(q, orgId)) ? sampleConnectivity : real;
}

export async function paymentsFor(
  q: Db | Tx,
  orgId: string,
  real: PaymentProvider,
): Promise<PaymentProvider> {
  return (await isSampleOrg(q, orgId)) ? samplePayments : real;
}

export async function payoutsFor(
  q: Db | Tx,
  orgId: string,
  real: PayoutProvider,
): Promise<PayoutProvider> {
  return (await isSampleOrg(q, orgId)) ? samplePayouts : real;
}

/**
 * What a push does for a sample property: every edited night is confirmed as the channel would
 * confirm it, so the calendar's "saved" and "synced" read exactly as in a real portfolio.
 */
export async function settleSampleAri(db: Db, orgId: string, propertyId: string): Promise<number> {
  return asSystem(db, orgId, async (tx) => {
    const [r] = await rawRows<{ n: number }>(
      tx,
      sql`with rates as (
            update rate_day set sync_state = 'synced', synced_values = values, synced_at = now(), last_error = null, attempts = 0
            where property_id = ${propertyId} and sync_state <> 'synced' returning 1),
          rooms as (
            update availability_day set sync_state = 'synced', synced_available = available, synced_at = now(), last_error = null, attempts = 0
            where property_id = ${propertyId} and sync_state <> 'synced' returning 1)
          select ((select count(*) from rates) + (select count(*) from rooms))::int as n`,
    );
    return r?.n ?? 0;
  });
}

/** What setup does for a listing added to a sample portfolio: it is live straight away. */
export async function settleSampleProperty(
  db: Db,
  orgId: string,
  propertyId: string,
): Promise<void> {
  await settleSampleAri(db, orgId, propertyId);
  await asSystem(db, orgId, async (tx) => {
    const repo = new DrizzlePropertyRepository(tx, orgId);
    await repo.setPropertyState(propertyId, "live");
    await repo.saveProvisioning(propertyId, {
      step: "live",
      refs: {},
      attempts: 0,
      lastError: null,
    });
  });
}

/** "Verify now" and the nightly check: there is no channel's copy to differ from. */
export async function settleSampleVerification(
  db: Db,
  orgId: string,
  propertyId: string,
  nowIso: string,
): Promise<void> {
  await asSystem(db, orgId, (tx) =>
    rawRows(
      tx,
      sql`update property set settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('lastVerifiedAt', ${nowIso}::text, 'lastDrift', 0) where id = ${propertyId}`,
    ),
  );
}
