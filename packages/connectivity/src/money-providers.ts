import {
  FakeBillingProvider,
  FakePaymentProvider,
  FakePayoutProvider,
  UnconfiguredBillingProvider,
  UnconfiguredPaymentProvider,
  UnconfiguredPayoutProvider,
  type BillingProvider,
  type PaymentProvider,
  type PayoutProvider,
} from "@pms/core";
import { StripeBillingProvider } from "./stripe/billing.js";
import { StripePaymentProvider } from "./stripe/payments.js";
import { StripeConnectPayoutProvider, stripeTransport } from "./stripe/payout.js";
import { WhopClient, whopTransport } from "./whop/client.js";
import { WhopBillingProvider } from "./whop/billing.js";
import { WhopPaymentProvider } from "./whop/payments.js";

export interface MoneyProviders {
  billing: BillingProvider;
  payments: PaymentProvider;
  payouts: PayoutProvider;
  /** Which processor took the money side, for logs and the support diagnostics. */
  processor: "whop" | "stripe" | "fake" | "none";
}

/**
 * The processors behind billing, guest payments and owner payouts (ADR-0014). Whop when its key
 * is there, otherwise Stripe, otherwise the in-memory fakes, which only development and tests
 * may use: in production with no processor, payments are declined, cards cannot be added and
 * payouts are left to bank transfer, so nothing is ever reported paid without money moving.
 * Whop has no transfer to a bank account the owner holds, so owner payouts stay with Stripe
 * Connect when it is configured and are manual otherwise.
 */
export function selectMoneyProviders(opts: {
  /** Resolves the Whop company key; null when there is none. */
  whopKey: (() => Promise<string>) | null;
  stripeKey: string | null;
  allowFakes: boolean;
}): MoneyProviders {
  const stripe = opts.stripeKey;
  const payouts: PayoutProvider = stripe
    ? new StripeConnectPayoutProvider(stripeTransport(), stripe)
    : opts.allowFakes
      ? new FakePayoutProvider()
      : new UnconfiguredPayoutProvider();
  if (opts.whopKey) {
    const whop = new WhopClient(whopTransport(), opts.whopKey);
    return {
      billing: new WhopBillingProvider(whop),
      payments: new WhopPaymentProvider(whop),
      payouts,
      processor: "whop",
    };
  }
  if (stripe)
    return {
      billing: new StripeBillingProvider(stripeTransport(), stripe),
      payments: new StripePaymentProvider(stripeTransport(), stripe),
      payouts,
      processor: "stripe",
    };
  if (opts.allowFakes)
    return {
      billing: new FakeBillingProvider(),
      payments: new FakePaymentProvider(),
      payouts,
      processor: "fake",
    };
  return {
    billing: new UnconfiguredBillingProvider(),
    payments: new UnconfiguredPaymentProvider(),
    payouts,
    processor: "none",
  };
}

/**
 * The Whop key from wherever the runtime keeps it: a Cloudflare Secrets Store binding (an
 * object whose `get()` resolves the value) or a plain environment variable.
 */
export function whopKeyFrom(source: unknown): (() => Promise<string>) | null {
  if (typeof source === "string") return source ? () => Promise.resolve(source) : null;
  if (source && typeof (source as { get?: unknown }).get === "function") {
    const binding = source as { get(): Promise<string> };
    return () => binding.get();
  }
  return null;
}
