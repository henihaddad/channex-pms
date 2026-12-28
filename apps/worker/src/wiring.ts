import { FakeLockProvider } from "@pms/core";
import { selectMoneyProviders, whopKeyFrom } from "@pms/connectivity";
import { selectProvider, type WorkerWiring } from "@pms/jobs";
import { isHosted, nodeCalendarReader, selectMailer, selectPushSender } from "@pms/runtime";
import { MemoryCircuitBreaker, TokenBucket } from "@pms/sync";
import type { Container } from "./container.js";
import { redisLease } from "./lease.js";

/** What every job works with, wired once at boot from the same settings as the web app. */
export function workerWiring(
  c: Pick<Container, "config" | "log" | "db" | "clock" | "crypto" | "sha256Hex" | "redis">,
  env: NodeJS.ProcessEnv,
): { wiring: WorkerWiring; provider: string; processor: string } {
  const { config, log } = c;
  const { provider, kind } = selectProvider(config, env, log, {
    onResponse: ({ op, status, durationMs }) =>
      log.debug({ op, status, durationMs }, "provider.response"),
  });
  // ADR-0014: the processor the app takes payments with; the fakes, which say "paid" to
  // everything, never in production
  const money = selectMoneyProviders({
    whopKey: whopKeyFrom(env.WHOP_API_KEY),
    stripeKey: env.STRIPE_SECRET_KEY ?? null,
    allowFakes: config.PMS_ENV !== "production",
  });
  return {
    provider: kind,
    processor: money.processor,
    wiring: {
      db: c.db.db,
      provider,
      clock: c.clock,
      crypto: c.crypto,
      log,
      mailer: selectMailer(config, log),
      lock: new FakeLockProvider(),
      payments: money.payments,
      payouts: money.payouts,
      billing: money.billing,
      calendars: nodeCalendarReader(),
      push: selectPushSender(config, log),
      // Channex: 10 restriction and 10 availability calls a minute per property (docs: Rate Limits)
      limiter: new TokenBucket(c.clock, { baseRatePerSecond: 10 / 60, burst: 10 }),
      breaker: new MemoryCircuitBreaker(c.clock, { failureThreshold: 5, cooldownMs: 60_000 }),
      lease: redisLease(c.redis),
      sha256Hex: c.sha256Hex,
      appUrl: config.NEXT_PUBLIC_APP_URL,
      hosted: isHosted(config),
      sellerCountry: env.PMS_SELLER_COUNTRY ?? "PT",
      realtime: c.redis,
    },
  };
}
