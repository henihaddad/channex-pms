import { FakePayoutProvider, type DomainEvent } from "@pms/core";
import {
  AriStorePerCall,
  asSystem,
  DrizzlePropertyRepository,
  drainOutbox,
  rawRows,
  sql,
  withoutTenant,
} from "@pms/db";
import { withIdMap } from "@pms/connectivity";
import {
  closeThreadRemote,
  collectDeposits,
  collectDuePayments,
  deliverRequestDecision,
  computeAlerts,
  deliverOutbound,
  deriveAvailability,
  executePayout,
  nightlyRollups,
  generateDueStatements,
  pollPayouts,
  escalateTurnovers,
  expireHolds,
  followAgreedTimes,
  followRoomChange,
  closeBillingPeriods,
  deliverPluginEvents,
  meterUsage,
  moveBookingRules,
  runDunning,
  runExports,
  markLiveIfSynced,
  memoryLease,
  orgsWithAutomation,
  pollRequests,
  pollReviews,
  pollThreads,
  readDueCalendars,
  runAutomation,
  runInbox,
  pollChannelHealth,
  processBookings,
  propertiesToProvision,
  refundAsked,
  planAllPlaces,
  replanOperations,
  runDailyCloses,
  runProvisioning,
  sendChannelReport,
  sendListingFees,
  sendMarkup,
  fetchEarlier,
  sendAccountMail,
  sendConfirmation,
  settleDeposits,
  sweepPayments,
  sweepRefunds,
  tellPeople,
} from "@pms/jobs";
import { MemoryCircuitBreaker, pushProperty, TokenBucket } from "@pms/sync";
import { container } from "@/server/container";
import { notFound } from "@/server/errors";
import { publicRoute } from "@/server/public";
import { testHooksEnabled } from "@/server/test-hooks";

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
    /** Collect every amount that is due by now, as the worker does four times an hour (PAY-8). */
    collectDue?: boolean;
    /** Look at once for the end of payments nobody has heard the end of (spec 10 §10.4d). */
    paymentsNow?: boolean;
    /** spec 12: metering, billing close, dunning, plugin deliveries and exports for the org. */
    platform?: boolean;
    /** Send every push and mail of the bell now instead of after its wait (NOTIFY-5). */
    noticesNow?: boolean;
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
  const events: DomainEvent[] = [];
  const published = await withoutTenant(c.db.db, (tx) =>
    drainOutbox(
      tx,
      {
        publish: async (e) => {
          events.push(e);
        },
      },
      1000,
      // two tests at a time: what is another's is theirs to wait for
      body.orgId,
    ),
  );
  const opsDeps = { db: c.db.db, clock: c.clock, crypto: c.crypto, log };
  let replanned = 0;
  // the same consumers, in the same order, as the worker (packages/jobs worker/runtime.ts)
  for (const e of events)
    if (e.type === "booking.revision_applied") {
      await deriveAvailability(c.db.db, e, log, Date.now());
      await replanOperations(opsDeps, e);
      replanned++;
    } else if (e.type === "booking.room_changed") await followRoomChange(opsDeps, e);
    else if (e.type === "booking.times_agreed") await followAgreedTimes(opsDeps, e);
  // spec 06 §6.7a: the calendars of sites that have no connection
  if (body.calendarsNow && body.orgId)
    await asSystem(c.db.db, body.orgId, (tx) =>
      tx.execute(
        sql`update calendar_link set next_read_at = now() - interval '1 second' where state = 'active'`,
      ),
    );
  const calendars = body.calendarsNow
    ? await readDueCalendars({ ...opsDeps, calendars: c.calendars })
    : null;
  // spec 06 §6.4: rules saved for many places, and the lines the day has moved
  await moveBookingRules(opsDeps);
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
  };
  for (const e of events)
    if (e.type === "request.resolve") {
      const p = e.payload as { requestId: string };
      await deliverRequestDecision(messagingDeps, e.orgId, p.requestId);
    } else if (e.type === "thread.close") {
      const p = e.payload as { threadId: string; reason: string };
      await closeThreadRemote(
        messagingDeps,
        e.orgId,
        p.threadId,
        p.reason === "no_reply_needed" ? "no_reply_needed" : "resolved",
      );
    }
  const messages = await pollThreads(messagingDeps, body.orgId);
  const reviews = await pollReviews(messagingDeps, body.orgId);
  const requests = await pollRequests(messagingDeps, body.orgId);
  const automation = { sent: 0, held: 0, skipped: 0 };
  for (const orgId of await orgsWithAutomation(c.db.db)) {
    if (body.orgId && orgId !== body.orgId) continue;
    const r = await runAutomation(messagingDeps, orgId);
    automation.sent += r.sent;
    automation.held += r.held;
    automation.skipped += r.skipped;
  }
  const inbox = body.orgId ? await runInbox(messagingDeps, body.orgId) : null;
  const delivered = body.orgId ? await deliverOutbound(messagingDeps, body.orgId) : null;
  // spec 17: payouts queued by the console run here in tests; statements sweep on request
  const ownerDeps = {
    db: c.db.db,
    clock: c.clock,
    crypto: c.crypto,
    log,
    payouts: c.payouts,
  };
  let payouts = 0;
  for (const e of events)
    if (e.type === "payout.execute") {
      const { payoutId } = e.payload as { payoutId: string };
      await executePayout(ownerDeps, e.orgId, payoutId, e.occurredAt);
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
  const engine = {
    db: c.db.db,
    clock: c.clock,
    crypto: c.crypto,
    log,
    mailer: c.mailer,
    payments: c.payments,
    appUrl: c.config.NEXT_PUBLIC_APP_URL,
  };
  const holds = await expireHolds(engine, body.orgId);
  if (body.paymentsNow && body.orgId) {
    await asSystem(c.db.db, body.orgId, (tx) =>
      tx.execute(
        sql`update payment_attempt set created_at = created_at - interval '3 minutes' where state in ('open', 'left')`,
      ),
    );
    await sweepPayments(engine);
    await settleDeposits(engine);
    await sweepRefunds(engine);
  }
  // PAY-9: what a cancellation left to give back; PAY-8: what is due by now
  let refundedMinor = 0;
  for (const e of events)
    if (e.type === "payment.refund") refundedMinor += (await refundAsked(engine, e)).refundedMinor;
    else if (e.type === "guest.confirmation") await sendConfirmation(engine, e);
    else if (e.type === "account.mail") await sendAccountMail(engine, e);
  // spec 08 §8.4: what a channel is told about a booking, and the cancellation that comes of it
  let told = 0;
  for (const e of events)
    if (e.type === "channel.report") {
      await sendChannelReport({ db: c.db.db, provider: c.provider, clock: c.clock, log }, e);
      const [at] = await asSystem(c.db.db, e.orgId, (tx) =>
        rawRows<{ propertyId: string }>(
          tx,
          sql`select property_id as "propertyId" from booking where id = ${e.aggregate.id}`,
        ),
      );
      if (at) {
        const idMap = await asSystem(c.db.db, e.orgId, (tx) =>
          new DrizzlePropertyRepository(tx, e.orgId).idMap(at.propertyId),
        );
        await processBookings(
          { ...opsDeps, provider: withIdMap(c.provider, idMap) },
          { orgId: e.orgId, propertyId: at.propertyId, reason: "webhook" },
          e.dedupeKey,
        );
      }
      told++;
    }
  // the fees set here on their way to Airbnb (spec 10 §10.2b), and each channel's markup (06 §6.6)
  for (const e of events)
    if (e.type === "listing.fees")
      await sendListingFees({ db: c.db.db, provider: c.provider, clock: c.clock, log }, e);
    else if (e.type === "channel.markup")
      await sendMarkup(
        { db: c.db.db, provider: c.provider, clock: c.clock, log, lease: memoryLease() },
        e,
      );
    else if (e.type === "channel.earlier")
      await fetchEarlier({ db: c.db.db, provider: c.provider, clock: c.clock, log }, e);
    else if (e.type === "cleaning.plan") await planAllPlaces(opsDeps, e.orgId);
  // payments.collect: what is due by now, and the deposits whose day has come (08 §8.9b)
  const collected = body.collectDue ? await collectDuePayments(engine) : null;
  if (body.collectDue) await collectDeposits(engine);
  let platform: Record<string, unknown> | null = null;
  if (body.platform && body.orgId) {
    const platformDeps = {
      db: c.db.db,
      clock: c.clock,
      crypto: c.crypto,
      log,
      billing: c.billing,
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
  const health = await pollChannelHealth({
    db: c.db.db,
    provider: c.provider,
    clock: c.clock,
    log,
  });
  // spec 09 §9.11: whoever is to be told of all this
  const noticeDeps = { ...messagingDeps, push: c.push };
  let notices = body.orgId ? await tellPeople(noticeDeps, body.orgId) : null;
  if (body.orgId && body.noticesNow) {
    await asSystem(c.db.db, body.orgId, (tx) =>
      tx.execute(sql`update notification set push_at = case when push_at is null then null else now() end,
        mail_at = case when mail_at is null then null else now() end where org_id = ${body.orgId} and seen_at is null`),
    );
    notices = await tellPeople(noticeDeps, body.orgId);
  }
  return Response.json({
    provisioned,
    published,
    pushed,
    live,
    health,
    replanned,
    calendars,
    escalations,
    closes,
    messages,
    reviews,
    requests,
    automation,
    inbox,
    delivered,
    payouts,
    payoutPoll,
    statements,
    rollups,
    alerts,
    holds,
    refundedMinor,
    told,
    collected,
    platform,
    notices,
  });
});
