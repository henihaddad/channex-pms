import { FakeClock, FakePayoutProvider, type DomainEvent } from "@pms/core";
import {
  AriStorePerCall,
  asSystem,
  DrizzlePropertyRepository,
  drainOutbox,
  rawRows,
  sql,
  withoutTenant,
  type Db,
} from "@pms/db";
import { withIdMap } from "@pms/connectivity";
import {
  checkPaymentAttempts,
  closeThreadRemote,
  collectDuePayments,
  deliverRequestDecision,
  computeAlerts,
  deliverNotice,
  deliverOutbound,
  deriveAvailability,
  carryOutPayout,
  followBill,
  followUpPaymentLinks,
  nightlyRollups,
  generateDueStatements,
  judgeCalendarsAgain,
  pollPayouts,
  escalateTurnovers,
  expireHolds,
  closeBillingPeriods,
  deliverPluginEvents,
  deliverQuote,
  meterUsage,
  runDunning,
  runExports,
  markLiveIfSynced,
  orgsWithAutomation,
  pollRequests,
  pollReviews,
  pollThreads,
  runAutomation,
  runAutopilot,
  pollChannelHealth,
  pushChannelPrices,
  propertiesToProvision,
  readDueCalendars,
  replanForExtra,
  replanOperations,
  ringPhones,
  runDailyCloses,
  runProvisioning,
  runSmartPricing,
  tellOfBooking,
  tellOfUnmappedBooking,
  watchDoubleBookings,
} from "@pms/jobs";
import { MemoryCircuitBreaker, pushProperty, TokenBucket } from "@pms/sync";
import { container } from "@/server/container";
import { notFound } from "@/server/errors";
import { publicRoute } from "@/server/public";
import { testHooksEnabled } from "@/server/test-hooks";

/** What the outbox holds now, handed over as the publisher would. */
async function drained(db: Db): Promise<DomainEvent[]> {
  const events: DomainEvent[] = [];
  await withoutTenant(db, (tx) =>
    drainOutbox(tx, { publish: async (e) => void events.push(e) }, 1000),
  );
  return events;
}

/**
 * PMS_TEST_HOOKS=1 only: run the worker's M2 jobs in-process against the shared
 * FakeProvider so end-to-end tests on PGlite (no Redis, no worker process) can
 * see provisioning finish, cells reach `synced` and health polls land.
 */
export const POST = publicRoute("test_hook", async (req) => {
  if (!testHooksEnabled()) throw notFound();
  const c = await container();
  const body = (await req.json().catch(() => ({}))) as {
    orgId?: string;
    dailyClose?: boolean;
    statements?: boolean;
    rollups?: boolean;
    /** Test-only: expire every live hold now instead of in 15 minutes (BE-5 without waiting). */
    expireHoldsNow?: boolean;
    /** Test-only: read every linked calendar now instead of within ten minutes (LINK-1). */
    calendarsNow?: boolean;
    /** Test-only: ask for what is due, and remind, as on this day at noon (spec 10 §10.4c). */
    paymentsOn?: string;
    /** spec 12: metering, billing close, dunning, plugin deliveries and exports for the org. */
    platform?: boolean;
  };
  const log = c.log.child({ hook: "drain" });
  let provisioned = 0;
  for (const p of await propertiesToProvision(c.db.db)) {
    if (body.orgId && p.orgId !== body.orgId) continue;
    try {
      await runProvisioning(
        {
          db: c.db.db,
          provider: c.provider,
          clock: c.clock,
          crypto: c.crypto,
          log,
          callbackBase: c.config.NEXT_PUBLIC_APP_URL,
        },
        p,
      );
      provisioned++;
    } catch (e) {
      log.warn({ err: e instanceof Error ? e.message : String(e) }, "drain.provisioning.failed");
    }
  }
  const events = await drained(c.db.db);
  const published = events.length;
  const opsDeps = { db: c.db.db, clock: c.clock, crypto: c.crypto, lock: c.lock, log };
  const calendarDeps = { ...opsDeps, calendars: c.calendars };
  let replanned = 0;
  for (const e of events)
    if (e.type === "booking.revision_applied") {
      await deriveAvailability(c.db.db, e, log, Date.now());
      await replanOperations(opsDeps, e);
      await judgeCalendarsAgain(calendarDeps, e);
      await followBill(opsDeps, e);
      await tellOfBooking(opsDeps, e);
      replanned++;
    } else if (e.type === "booking.unmapped") await tellOfUnmappedBooking(opsDeps, e);
    else if (e.type === "booking.extra_agreed") await replanForExtra(opsDeps, e);
  // spec 06 §6.7a, spec 08 §8.11a: the calendars of other sites, and who is booked twice
  if (body.calendarsNow && body.orgId)
    await asSystem(c.db.db, body.orgId, (tx) =>
      tx.execute(
        sql`update calendar_link set next_read_at = now() - interval '1 second' where state = 'active'`,
      ),
    );
  const calendars = await readDueCalendars(calendarDeps);
  const doubleBookings = body.orgId ? await watchDoubleBookings(opsDeps, body.orgId) : null;
  // spec 06 §6.5: automatic listings are priced again, as they are after every booking
  const smartPricing = body.orgId
    ? await runSmartPricing({ db: c.db.db, clock: c.clock, crypto: c.crypto, log }, body.orgId)
    : [];
  const escalations = await escalateTurnovers(opsDeps);
  // spec 09: mirror threads and reviews, run automation, deliver what the console queued
  const messagingDeps = {
    db: c.db.db,
    provider: c.provider,
    clock: c.clock,
    crypto: c.crypto,
    log,
    mailer: c.mailer,
    appUrl: c.config.NEXT_PUBLIC_APP_URL,
    payments: c.payments,
  };
  const closeRemote = async (e: DomainEvent) => {
    if (e.type !== "thread.close") return;
    const p = e.payload as { threadId: string; reason: string };
    await closeThreadRemote(
      messagingDeps,
      e.orgId,
      p.threadId,
      p.reason === "no_reply_needed" ? "no_reply_needed" : "resolved",
    );
  };
  for (const e of events)
    if (e.type === "request.resolve") {
      const p = e.payload as { requestId: string };
      await deliverRequestDecision(messagingDeps, e.orgId, p.requestId);
    } else await closeRemote(e);
  const messages = await pollThreads(messagingDeps, body.orgId);
  const reviews = await pollReviews(messagingDeps, body.orgId);
  const requests = await pollRequests(messagingDeps, body.orgId);
  // spec 10 §10.4c: payments begun elsewhere, instalments whose day has come, one reminder
  const onDay = {
    ...messagingDeps,
    clock: body.paymentsOn ? new FakeClock(`${body.paymentsOn}T12:00:00Z`) : c.clock,
  };
  const payments = {
    checked: await checkPaymentAttempts(messagingDeps),
    ...(body.paymentsOn
      ? { collected: await collectDuePayments(onDay), links: await followUpPaymentLinks(onDay) }
      : {}),
  };
  const automation = { sent: 0, skipped: 0, failed: 0 };
  for (const orgId of await orgsWithAutomation(c.db.db)) {
    if (body.orgId && orgId !== body.orgId) continue;
    const r = await runAutomation(messagingDeps, orgId);
    automation.sent += r.sent;
    automation.skipped += r.skipped;
    automation.failed += r.failed;
  }
  // spec 09 §9.11: the autopilot reads what came in, then the team's notices go out
  const autopilot = body.orgId ? await runAutopilot(messagingDeps, body.orgId) : null;
  const later = await drained(c.db.db);
  for (const e of later) await closeRemote(e);
  for (const e of [...events, ...later])
    if (e.type.startsWith("notify.")) await deliverNotice(messagingDeps, e);
    else if (e.type === "quote.send") await deliverQuote(messagingDeps, e);
  // spec 09 §9.13: and whoever wants to hear it on their phone does
  const phones = body.orgId
    ? await ringPhones({ ...messagingDeps, push: c.push }, body.orgId)
    : null;
  const delivered = body.orgId ? await deliverOutbound(messagingDeps, body.orgId) : null;
  // spec 17: payouts queued by the console run here in tests; statements sweep on request
  const ownerDeps = {
    db: c.db.db,
    clock: c.clock,
    crypto: c.crypto,
    log,
    mailer: c.mailer,
    payouts: c.payouts,
  };
  let payouts = 0;
  for (const e of events)
    if (e.type === "payout.execute") {
      await carryOutPayout(ownerDeps, e.orgId, (e.payload as { payoutId: string }).payoutId);
      payouts++;
    }
  if (c.payouts instanceof FakePayoutProvider) c.payouts.settle();
  const payoutPoll = await pollPayouts(ownerDeps, body.orgId);
  const statements = body.statements ? await generateDueStatements(ownerDeps, body.orgId) : null;
  // spec 11: rollups and alerts on request so dashboards can be asserted without the nightly job
  const analyticsDeps = { db: c.db.db, clock: c.clock, crypto: c.crypto, log, mailer: c.mailer };
  const rollups =
    body.rollups && body.orgId ? await nightlyRollups(analyticsDeps, body.orgId) : null;
  const alerts = body.rollups && body.orgId ? await computeAlerts(analyticsDeps, body.orgId) : null;
  // spec 10: holds expire on request so the funnel's BE-5 path can be asserted without the worker
  if (body.expireHoldsNow && body.orgId)
    await asSystem(c.db.db, body.orgId, (tx) =>
      tx.execute(
        sql`update booking_hold set expires_at = now() - interval '1 second' where state = 'held'`,
      ),
    );
  const holds = await expireHolds(
    {
      db: c.db.db,
      clock: c.clock,
      crypto: c.crypto,
      log,
      mailer: c.mailer,
      payments: c.payments,
      lock: c.lock,
      appUrl: c.config.NEXT_PUBLIC_APP_URL,
    },
    body.orgId,
  );
  let platform: Record<string, unknown> | null = null;
  if (body.platform && body.orgId) {
    const platformDeps = {
      db: c.db.db,
      clock: c.clock,
      crypto: c.crypto,
      log,
      mailer: c.mailer,
      billing: c.billing,
      appUrl: c.config.NEXT_PUBLIC_APP_URL,
    };
    platform = {
      metered: await meterUsage(platformDeps, body.orgId),
      billing: await closeBillingPeriods(platformDeps, body.orgId),
      dunning: await runDunning(platformDeps, body.orgId),
      plugins: await deliverPluginEvents(platformDeps, body.orgId),
      exports: await runExports(platformDeps, body.orgId),
    };
  }
  const closes = body.dailyClose
    ? await runDailyCloses({ db: c.db.db, clock: c.clock, log })
    : { closed: 0 };
  const targets = await withoutTenant(c.db.db, (tx) =>
    rawRows<{ org_id: string; id: string }>(
      tx,
      sql`select distinct p.org_id, p.id from property p where p.archived_at is null and p.state in ('syncing','live') ${body.orgId ? sql`and p.org_id = ${body.orgId}` : sql``}`,
    ),
  );
  let pushed = 0;
  let live = 0;
  for (const t of targets) {
    const idMap = await asSystem(c.db.db, t.org_id, (tx) =>
      new DrizzlePropertyRepository(tx, t.org_id).idMap(t.id),
    );
    const summary = await pushProperty({
      orgId: t.org_id,
      propertyId: t.id,
      provider: withIdMap(c.provider, idMap),
      store: new AriStorePerCall(c.db.db, t.org_id),
      limiter: new TokenBucket(c.clock, { baseRatePerSecond: 1000, burst: 1000 }),
      breaker: new MemoryCircuitBreaker(c.clock, { failureThreshold: 50, cooldownMs: 100 }),
      clock: c.clock,
      meta: { dedupeKey: `drain:${t.id}:${String(Date.now())}`, requestId: "drain" },
      verifySampleRate: 0,
      log,
    });
    if (!summary.skipped) pushed++;
    if (await markLiveIfSynced(c.db.db, t.org_id, t.id)) live++;
  }
  const channelDeps = { db: c.db.db, provider: c.provider, clock: c.clock, log };
  // spec 06 §6.6a: markups the host changed reach the channels
  const channelPrices = await pushChannelPrices(channelDeps, body.orgId);
  const health = await pollChannelHealth(channelDeps);
  return Response.json({
    provisioned,
    published,
    pushed,
    live,
    health,
    replanned,
    escalations,
    closes,
    messages,
    reviews,
    requests,
    payments,
    automation,
    autopilot,
    phones,
    delivered,
    payouts,
    payoutPoll,
    statements,
    rollups,
    alerts,
    holds,
    platform,
    smartPricing,
    channelPrices,
    calendars,
    doubleBookings,
  });
});
