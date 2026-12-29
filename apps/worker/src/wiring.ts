import { selectMoneyProviders, whopKeyFrom } from "@pms/connectivity";
import { selectProvider, type WorkerWiring } from "@pms/jobs";
import { isHosted, nodeCalendarReader, selectMailer, webPush } from "@pms/runtime";
import { MemoryCircuitBreaker, TokenBucket } from "@pms/sync";
import type { Container } from "./container.js";
import { redisLease } from "./lease.js";

export interface Wired {
  wiring: WorkerWiring;
  /** Who answers for the channels and for the money, for the log. */
  provider: "channex" | "fake";
  processor: "whop" | "stripe" | "fake" | "none";
}

/** What the jobs run with on this machine: the same choices as the web app and the Cloudflare worker make. */
export function wire(
  c: Pick<Container, "config" | "log" | "clock" | "crypto" | "sha256Hex" | "db" | "redis">,
  env: NodeJS.ProcessEnv,
): Wired {
  const { provider, kind } = selectProvider(c.config, env, c.log, {
    onResponse: ({ op, status, durationMs }) =>
      c.log.debug({ op, status, durationMs }, "provider.response"),
  });
  // ADR-0014: Whop before Stripe; in production never the fakes, which report as paid what nobody paid
  const money = selectMoneyProviders({
    whopKey: whopKeyFrom(env.WHOP_API_KEY),
    stripeKey: env.STRIPE_SECRET_KEY || null,
    allowFakes: c.config.PMS_ENV !== "production",
  });
  return {
    provider: kind,
    processor: money.processor,
    wiring: {
      db: c.db.db,
      provider,
      clock: c.clock,
      crypto: c.crypto,
      log: c.log,
      mailer: selectMailer(c.config, c.log),
      push: webPush({ appUrl: c.config.NEXT_PUBLIC_APP_URL }),
      payments: money.payments,
      payouts: money.payouts,
      billing: money.billing,
      calendars: nodeCalendarReader(),
      // Channex: 10 restriction and 10 availability calls a minute per property (docs: Rate Limits)
      limiter: new TokenBucket(c.clock, { baseRatePerSecond: 10 / 60, burst: 10 }),
      breaker: new MemoryCircuitBreaker(c.clock, { failureThreshold: 5, cooldownMs: 60_000 }),
      lease: redisLease(c.redis),
      sha256Hex: c.sha256Hex,
      appUrl: c.config.NEXT_PUBLIC_APP_URL,
      hosted: isHosted(c.config),
      sellerCountry: env.PMS_SELLER_COUNTRY ?? "PT",
      realtime: c.redis,
    },
  };
}
