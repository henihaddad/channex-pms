import type {
  BillingProvider,
  CalendarReader,
  Clock,
  ConnectivityProvider,
  Crypto,
  DomainEvent,
  LockProvider,
  Mailer,
  PaymentProvider,
  PayoutProvider,
  PushSender,
  RateImportProvider,
} from "@pms/core";
import { withIdMap } from "@pms/connectivity";
import { asSystem, DrizzlePropertyRepository, rawRows, sql, withoutTenant, type Db } from "@pms/db";
import { QUEUES, type Logger, type QueueName } from "@pms/runtime";
import type { CircuitBreaker, RateLimiter } from "@pms/sync";
import {
  computeAlertsForAll,
  freshRollups,
  nightlyRollups,
  reconcileStatements,
  sendScheduledReports,
  snapshotSource,
} from "../analytics.js";
import { overduePushes } from "../ari-events.js";
import { orgsWithAutopilot, runAutopilot } from "../autopilot.js";
import { sendBriefs } from "../brief.js";
import { forgetAnswers } from "../check-in.js";
import { expireHolds, sendAbandonmentMails } from "../booking-engine.js";
import { followBill } from "../instalments.js";
import { checkPaymentAttempts, followUpPaymentLinks } from "../payment-requests.js";
import { collectDuePayments } from "../payments.js";
import { pollChannelHealth } from "../channels.js";
import { pushChannelPrices } from "../channel-prices.js";
import {
  forgetOldCalendarEntries,
  judgeCalendarsAgain,
  readDueCalendars,
} from "../calendar-links.js";
import { watchAllDoubleBookings, watchDoubleBookings } from "../double-bookings.js";
import { eachOrg } from "../each-org.js";
import { extendHorizons } from "../horizon.js";
import { forgetPriceHistory, runScheduledRateImports } from "../pricing.js";
import { runAllSmartPricing, runSmartPricing } from "../smart-pricing.js";
import {
  closeThreadRemote,
  deliverOutbound,
  orgsWithAutomation,
  pollReviews,
  pollThreads,
  runAutomation,
  syncReviews,
  syncThreads,
  syncRequests,
  deliverRequestDecision,
  pollRequests,
} from "../messaging.js";
import { forgetCleanPhotos, tellOfTomorrow } from "../cleaning.js";
import { deliverNotice } from "../notifications.js";
import { forgetOldRings, ringPhones, tellOfBooking } from "../phone.js";
import {
  escalateTurnovers,
  purgeCardMetadata,
  replanEveryHome,
  replanForExtra,
  replanOperations,
  runDailyCloses,
} from "../operations.js";
import {
  autoSendStatements,
  carryOutLatePayouts,
  carryOutPayout,
  generateDueStatements,
  pollPayouts,
} from "../owners.js";
import {
  closeBillingPeriods,
  deliverPluginEvents,
  expireTrials,
  meterUsage,
  processJobRequests,
  purgeOffboardedTenants,
  runDunning,
  runExports,
} from "../platform.js";
import {
  markLiveIfSynced,
  propertiesToProvision,
  runProvisioning,
  type ProvisioningJob,
} from "../provisioning.js";
import { publishAri, type RealtimePublisher } from "../realtime.js";
import { deliverQuote, forgetOldQuotes, remindOfQuotes } from "../stay-quotes.js";
import { tellOfUnmappedBooking } from "../unmapped.js";
import { processAriPush, type AriPushJob, type JobControl } from "./ari-push.js";
import { verifyAllAuditChains } from "./audit-verify.js";
import { deriveAvailability } from "./availability-derive.js";
import {
  livePropertyIds,
  processAckSweep,
  processBookings,
  type BookingProcessJob,
} from "./booking-process.js";
import type { Lease } from "./lease.js";
import { runOtbSnapshots } from "./otb-snapshot.js";
import { reconcileProperty } from "./reconcile.js";
import { processWebhook } from "./webhook-ingest.js";

/** Everything a worker process wires once at boot; the queue library is not part of it. */
export interface WorkerWiring {
  db: Db;
  provider: ConnectivityProvider;
  clock: Clock;
  crypto: Crypto;
  log: Logger;
  mailer: Mailer;
  lock: LockProvider;
  payments: PaymentProvider;
  payouts: PayoutProvider;
  billing: BillingProvider;
  /** Reads the calendars of sites without a connection (spec 06 §6.7a). */
  calendars: CalendarReader;
  /** Rings the phones of the team (spec 09 §9.13). */
  push: PushSender;
  limiter: RateLimiter;
  breaker: CircuitBreaker;
  lease: Lease;
  sha256Hex: (s: string) => string;
  appUrl: string;
  /** Whether this installation sells plans (`isHosted`): trials end only there. */
  hosted: boolean;
  sellerCountry: string;
  /** Realtime fan-out to the console; null when there is none (the grid polls). */
  realtime: RealtimePublisher | null;
  /**
   * Rate-import adapters by name (spec 06 §6.5b). Empty on a stock deployment, so a
   * scheduled pull records "no adapter installed" rather than silently doing nothing.
   */
  rateImporters?: Readonly<Record<string, RateImportProvider>>;
}

export interface EnqueueOptions {
  jobId?: string;
  delayMs?: number;
  attempts?: number;
}

/** Producer side of whichever queue backs the worker. `jobId` deduplicates where the queue can. */
export type Enqueue = (
  queue: QueueName,
  name: string,
  data: unknown,
  opts?: EnqueueOptions,
) => Promise<void>;

export function buildWorkerDeps(w: WorkerWiring) {
  const alerts = {
    unmappedBooking: async (i: { bookingId: string; propertyId: string; mappingState: string }) => {
      w.log.error(i, "booking.unmapped.p1");
    },
    ackLagging: async (i: { revisionId: string; propertyId: string; ageMs: number }) => {
      w.log.error(i, "booking.ack.lagging");
    },
  };
  const base = { db: w.db, clock: w.clock, crypto: w.crypto, log: w.log };
  return {
    ari: {
      db: w.db,
      provider: w.provider,
      limiter: w.limiter,
      breaker: w.breaker,
      clock: w.clock,
      log: w.log,
      lease: w.lease,
    },
    booking: { ...base, provider: w.provider, alerts },
    provisioning: { ...base, provider: w.provider, callbackBase: w.appUrl },
    channel: { db: w.db, provider: w.provider, clock: w.clock, log: w.log, lease: w.lease },
    // Lock providers (spec 08 §8.4): manual door codes and the fake smart lock until a vendor adapter lands.
    ops: { ...base, lock: w.lock },
    calendars: { ...base, lock: w.lock, calendars: w.calendars },
    // spec 09: threads and reviews mirrored from the provider; direct threads go out over mail
    messaging: {
      ...base,
      provider: w.provider,
      mailer: w.mailer,
      appUrl: w.appUrl,
      payments: w.payments,
    },
    // the team hears about it by mail, in their own language
    notice: {
      db: w.db,
      clock: w.clock,
      crypto: w.crypto,
      log: w.log,
      mailer: w.mailer,
      appUrl: w.appUrl,
    },
    // and by a ring on the phone of whoever wants one
    phone: { ...base, push: w.push, appUrl: w.appUrl },
    // spec 17: statements, PDFs and payouts
    owner: { ...base, mailer: w.mailer, payouts: w.payouts, appUrl: w.appUrl },
    // spec 11: rollups, alerts, reconciliation and scheduled reports
    analytics: { ...base, mailer: w.mailer },
    // spec 10: holds expire every minute; abandonment mails (consent, opt-in) hourly
    engine: { ...base, mailer: w.mailer, payments: w.payments, lock: w.lock, appUrl: w.appUrl },
    // spec 12: metering, billing, dunning, plugins, exports, purge and operator-requested jobs
    platform: {
      ...base,
      mailer: w.mailer,
      billing: w.billing,
      hosted: w.hosted,
      sellerCountry: w.sellerCountry,
      appUrl: w.appUrl,
    },
  };
}
export type WorkerDeps = ReturnType<typeof buildWorkerDeps>;

/**
 * The provider addressed with this property's Channex ids (spec 07 mapping): every
 * per-property call goes out with remote ids and comes back with local ones.
 */
async function mappedProvider(
  w: WorkerWiring,
  orgId: string,
  propertyId: string,
): Promise<ConnectivityProvider> {
  const idMap = await asSystem(w.db, orgId, (tx) =>
    new DrizzlePropertyRepository(tx, orgId).idMap(propertyId),
  );
  return withIdMap(w.provider, idMap);
}

/** Something is new that may need somebody: not in a minute, with the next look around, but now. */
const ringNow = (enqueue: Enqueue, orgId: string): Promise<void> =>
  enqueue(QUEUES.system, "phone.ring", { orgId });

/**
 * One job from one queue (spec 04 §4.5). The same function serves BullMQ in
 * apps/worker and Cloudflare Queues in apps/worker-cf; only `ctl` differs.
 */
export async function handleQueueJob(
  w: WorkerWiring,
  d: WorkerDeps,
  queue: QueueName,
  name: string,
  data: unknown,
  ctl: JobControl,
  enqueue: Enqueue,
): Promise<void> {
  const log = w.log;
  switch (queue) {
    case QUEUES.ariPush: {
      // an outbox event (`ari.changed`: orgId on the envelope, propertyId in the payload) or a plain job
      const ev = data as Partial<DomainEvent> & Partial<AriPushJob>;
      const payload = (ev.payload ?? {}) as Partial<AriPushJob>;
      const orgId = ev.orgId ?? payload.orgId;
      const propertyId = ev.propertyId ?? payload.propertyId ?? ev.aggregate?.id;
      if (!orgId || !propertyId) {
        log.error({ name, dedupeKey: ev.dedupeKey }, "ari.push.unaddressed");
        return;
      }
      await processAriPush(
        { ...d.ari, provider: await mappedProvider(w, orgId, propertyId) },
        { orgId, propertyId },
        ctl,
      );
      if (await markLiveIfSynced(w.db, orgId, propertyId))
        log.info({ orgId, propertyId }, "property.live");
      await publishAri(w.realtime, {
        type: "ari.synced",
        orgId,
        propertyId,
        at: w.clock.now().toString(),
      });
      return;
    }
    case QUEUES.bookingProcess: {
      // events from the outbox: booking.revision_applied → availability; booking.pull → feed; explicit jobs → feed
      const ev = data as DomainEvent | BookingProcessJob;
      if ("type" in ev) {
        if (ev.type === "booking.revision_applied") {
          const r = await deriveAvailability(w.db, ev, log, Date.now());
          log.debug({ ...r, dedupeKey: ev.dedupeKey }, "availability.derived");
          // RING-1: whoever wants to hear about bookings hears about it
          if ((await tellOfBooking(d.phone, ev)) > 0) await ringNow(enqueue, ev.orgId);
          // RES-4, OPS-1, OPS-3, INV-14: turnover tasks and access credentials follow the revision
          await replanOperations(d.ops, ev);
          // LINK-4, DBL-1: what other sites' calendars say about these nights may mean
          // something else now, and two guests for one bed are told about at once
          await judgeCalendarsAgain(d.calendars, ev);
          await watchDoubleBookings(d.ops, ev.orgId);
          // §10.4b: what the guest still has to pay, and when, follows the stay
          await followBill(d.ops, ev);
          // YR-1: a booking or a cancellation changes demand and opens or closes gaps
          const { propertyId } = ev.payload as { propertyId?: string };
          if (propertyId)
            await enqueue(
              QUEUES.system,
              "smart_pricing.property",
              { orgId: ev.orgId, propertyId },
              { jobId: `smart_pricing:${ev.dedupeKey}` },
            );
        } else if (ev.type === "booking.unmapped") {
          await tellOfUnmappedBooking(d.ops, ev);
        } else if (ev.type === "booking.extra_agreed") {
          // UP-4: hours agreed with a guest move the clean, and its cleaner is told
          await replanForExtra(d.ops, ev);
        } else if (ev.type === "booking.pull") {
          const pull = ev.payload as BookingProcessJob;
          await processBookings(
            { ...d.booking, provider: await mappedProvider(w, pull.orgId, pull.propertyId) },
            pull,
            ctl.id,
          );
        }
        return;
      }
      await processBookings(
        { ...d.booking, provider: await mappedProvider(w, ev.orgId, ev.propertyId) },
        ev,
        ctl.id,
      );
      return;
    }
    case QUEUES.webhookIngest:
      await processWebhook(w.db, data as DomainEvent, log);
      return;
    case QUEUES.reconcileAri: {
      const ev = data as DomainEvent | { orgId: string; propertyId: string };
      const payload = "type" in ev ? (ev.payload as { orgId: string; propertyId: string }) : ev;
      const [prop] = await rawRows<{ timezone: string }>(
        w.db,
        sql`select timezone from property where id = ${payload.propertyId}`,
      );
      await reconcileProperty(
        { ...d.ari, provider: await mappedProvider(w, payload.orgId, payload.propertyId) },
        payload.orgId,
        payload.propertyId,
        prop?.timezone ?? "UTC",
        ctl.id,
      );
      return;
    }
    case QUEUES.messagesSync: {
      // message.sync / review.sync from webhooks; message.deliver and thread.close from the console
      const e = data as DomainEvent;
      const p = e.payload as {
        propertyId?: string;
        threadId?: string;
        requestId?: string;
        reason?: string;
      };
      switch (e.type) {
        case "message.sync":
          if (p.propertyId) {
            const { newInbound } = await syncThreads(
              { ...d.messaging, provider: await mappedProvider(w, e.orgId, p.propertyId) },
              { orgId: e.orgId, propertyId: p.propertyId },
            );
            if (newInbound > 0) await ringNow(enqueue, e.orgId);
          }
          break;
        case "review.sync":
          if (p.propertyId)
            await syncReviews(
              { ...d.messaging, provider: await mappedProvider(w, e.orgId, p.propertyId) },
              { orgId: e.orgId, propertyId: p.propertyId },
            );
          break;
        case "requests.sync":
          if (p.propertyId) {
            const { created } = await syncRequests(
              { ...d.messaging, provider: await mappedProvider(w, e.orgId, p.propertyId) },
              { orgId: e.orgId, propertyId: p.propertyId },
            );
            if (created > 0) await ringNow(enqueue, e.orgId);
          }
          break;
        case "message.deliver":
          await deliverOutbound(d.messaging, e.orgId);
          break;
        case "request.resolve":
          if (p.requestId)
            await deliverRequestDecision(
              { ...d.messaging, provider: await mappedProvider(w, e.orgId, p.propertyId ?? "") },
              e.orgId,
              p.requestId,
            );
          break;
        case "thread.close":
          if (p.threadId)
            await closeThreadRemote(
              d.messaging,
              e.orgId,
              p.threadId,
              p.reason === "no_reply_needed" ? "no_reply_needed" : "resolved",
            );
          break;
        default:
          log.warn({ type: e.type }, "unrouted messaging event");
      }
      return;
    }
    case QUEUES.automationRun: {
      const orgId = (data as { orgId: string }).orgId;
      const r = await runAutomation(d.messaging, orgId);
      if (r.sent + r.skipped + r.failed > 0) log.info({ orgId, ...r }, "automation.run.done");
      // AP-1: what guests wrote, answered in the host's own words or passed on with a reason
      const a = await runAutopilot(d.messaging, orgId);
      if (a.read + a.sent > 0) log.info({ orgId, ...a }, "autopilot.run.done");
      if (a.read > 0) await ringNow(enqueue, orgId);
      return;
    }
    case QUEUES.notifyDeliver: {
      const notice = data as DomainEvent;
      await deliverNotice(d.notice, notice);
      await ringNow(enqueue, notice.orgId);
      return;
    }
    case QUEUES.system:
      await runSystemJob(w, d, name, data, ctl, enqueue);
      return;
    default:
      log.warn({ queue, name }, "unrouted queue job");
  }
}

/** Retry queued guest messages that a transient failure left behind (CXMSG-4). */
async function deliverOutbox(w: WorkerWiring, d: WorkerDeps): Promise<void> {
  const orgs = await rawRows<{ org_id: string }>(
    w.db,
    sql`select distinct org_id from message where delivery_state = 'queued' union select distinct org_id from review_response where delivery_state = 'queued'`,
  );
  for (const o of orgs) await deliverOutbound(d.messaging, o.org_id);
}

/** The scheduled jobs of the `system` queue, by name. */
export async function runSystemJob(
  w: WorkerWiring,
  d: WorkerDeps,
  name: string,
  data: unknown,
  ctl: JobControl,
  enqueue: Enqueue,
): Promise<void> {
  const log = w.log;
  const db = w.db;
  switch (name) {
    case "heartbeat":
      return;
    case "booking.ack_sweep":
      await processAckSweep(d.booking, ctl.id);
      return;
    case "booking.poll": {
      // HOOK-6: correctness never depends on webhook arrival
      for (const p of await livePropertyIds(db))
        await enqueue(
          QUEUES.bookingProcess,
          "booking.poll",
          { ...p, reason: "poll" } satisfies BookingProcessJob,
          { jobId: `booking.poll:${p.propertyId}:${String(Math.floor(Date.now() / 60_000))}` },
        );
      return;
    }
    case "reconcile.nightly": {
      for (const p of await livePropertyIds(db))
        await enqueue(
          QUEUES.reconcileAri,
          "reconcile",
          { ...p },
          { jobId: `reconcile:${p.propertyId}:${String(Math.floor(Date.now() / 86_400_000))}` },
        );
      return;
    }
    case "otb.snapshot": {
      // spec 11 §11.5: the snapshot source is live inventory and bookings since M6
      const n = await runOtbSnapshots(db, w.clock, snapshotSource(), log);
      log.info({ rows: n }, "otb.snapshot.run");
      return;
    }
    case "provisioning.sweep": {
      for (const p of await propertiesToProvision(db))
        await enqueue(QUEUES.system, "provisioning.run", p satisfies ProvisioningJob, {
          jobId: `provisioning.run:${p.propertyId}:${String(Math.floor(Date.now() / 30_000))}`,
          attempts: 5,
        });
      return;
    }
    case "provisioning.run": {
      const st = await runProvisioning(d.provisioning, data as ProvisioningJob);
      log.info({ ...(data as ProvisioningJob), step: st.step }, "provisioning.run.done");
      return;
    }
    case "horizon.extend":
      await extendHorizons({ db, clock: w.clock, log });
      return;
    case "rates.import": {
      const runs = await runScheduledRateImports({
        db,
        clock: w.clock,
        log,
        providers: w.rateImporters ?? {},
      });
      if (runs.length > 0) log.info({ runs: runs.length }, "rate_import.swept");
      return;
    }
    case "smart_pricing.nightly": {
      const runs = await runAllSmartPricing({ db, clock: w.clock, crypto: w.crypto, log });
      if (runs.length > 0)
        log.info(
          { plans: runs.length, nights: runs.reduce((n, r) => n + r.changed, 0) },
          "smart_pricing.swept",
        );
      return;
    }
    case "smart_pricing.property": {
      const p = data as { orgId: string; propertyId: string };
      await runSmartPricing({ db, clock: w.clock, crypto: w.crypto, log }, p.orgId, p.propertyId);
      return;
    }
    case "calendar.sweep": {
      const r = await readDueCalendars(d.calendars);
      for (const { orgId, propertyId } of r.changed)
        await enqueue(
          QUEUES.system,
          "smart_pricing.property",
          { orgId, propertyId },
          { jobId: `smart_pricing:${propertyId}:${String(Math.floor(Date.now() / 60_000))}` },
        );
      if (r.read > 0) log.debug({ read: r.read, changed: r.changed.length }, "calendar.swept");
      return;
    }
    case "double_booking.watch":
      await watchAllDoubleBookings(d.ops);
      return;
    case "ari.sweep": {
      const overdue = await overduePushes(db);
      const turn = String(Math.floor(Date.now() / 300_000));
      for (const p of overdue)
        await enqueue(QUEUES.ariPush, "ari.changed", p, {
          jobId: `ari.sweep:${p.propertyId}:${turn}`,
        });
      if (overdue.length > 0) log.warn({ properties: overdue.length }, "ari.push.overdue");
      return;
    }
    case "channel.health_poll":
      await pollChannelHealth(d.channel);
      return;
    case "channel.prices":
      // spec 06 §6.6a: after a change (the event names the organization) and on the sweep (all of them)
      await pushChannelPrices(d.channel, (data as Partial<DomainEvent>).orgId);
      return;
    case "ops.escalate":
      await escalateTurnovers(d.ops);
      return;
    case "ops.replan_nightly":
      await replanEveryHome(d.ops);
      return;
    case "brief.morning": {
      const r = await sendBriefs({ db, clock: w.clock, crypto: w.crypto, log });
      if (r.sent + r.quiet > 0) log.info(r, "brief.morning.run");
      return;
    }
    case "ops.tomorrow": {
      const told = await tellOfTomorrow({ db, clock: w.clock, crypto: w.crypto, log });
      if (told > 0) log.info({ told }, "ops.tomorrow.run");
      return;
    }
    case "phone.ring": {
      // after something happened (one organization), and every minute (all of them)
      const r = await ringPhones(d.phone, (data as { orgId?: string }).orgId);
      if (r.rung + r.dropped > 0) log.info(r, "phone.ring.run");
      return;
    }
    case "daily_close":
      await runDailyCloses({ db, clock: w.clock, log });
      return;
    case "messages.poll": {
      const r = await pollThreads(d.messaging);
      if (r.newInbound > 0) log.info(r, "messages.poll.run");
      await deliverOutbox(w, d);
      return;
    }
    case "automation.tick": {
      for (const orgId of new Set([
        ...(await orgsWithAutomation(db)),
        ...(await orgsWithAutopilot(db)),
      ]))
        await enqueue(
          QUEUES.automationRun,
          "automation.run",
          { orgId },
          { jobId: `automation.run:${orgId}:${String(Math.floor(Date.now() / 60_000))}` },
        );
      return;
    }
    case "requests.poll": {
      const r = await pollRequests(d.messaging);
      if (r.created > 0) log.info(r, "requests.poll.run");
      return;
    }
    case "reviews.sweep": {
      const n = await pollReviews(d.messaging);
      log.info({ created: n }, "reviews.sweep.run");
      return;
    }
    case "statements.sweep": {
      const r = await generateDueStatements(d.owner);
      log.info(r, "statements.sweep.run");
      return;
    }
    case "statements.autosend": {
      const n = await autoSendStatements(d.owner);
      if (n > 0) log.info({ sent: n }, "statements.autosend.run");
      return;
    }
    case "payout.execute": {
      // spec 17 §17.4: somebody pressed "Pay", or a second person agreed to it
      const ev = data as DomainEvent;
      await carryOutPayout(d.owner, ev.orgId, (ev.payload as { payoutId: string }).payoutId);
      return;
    }
    case "payouts.poll": {
      const late = await carryOutLatePayouts(d.owner);
      if (late > 0) log.warn({ payouts: late }, "payouts.late");
      const r = await pollPayouts(d.owner);
      if (r.paid + r.failed > 0) log.info(r, "payouts.poll.run");
      return;
    }
    case "rollups.nightly": {
      const r = await nightlyRollups(d.analytics);
      log.info(r, "rollups.nightly.run");
      return;
    }
    case "rollups.fresh": {
      const r = await freshRollups(d.analytics);
      if (r.listings > 0) log.info(r, "rollups.fresh.run");
      return;
    }
    case "alerts.compute": {
      const r = await computeAlertsForAll(d.analytics);
      if (r.raised + r.resolved > 0) log.info(r, "alerts.compute.run");
      return;
    }
    case "statements.reconcile": {
      const orgs = await rawRows<{ id: string }>(
        db,
        sql`select distinct org_id as id from owner_statement where state in ('sent', 'paid') order by 1`,
      );
      await eachOrg(
        log,
        name,
        orgs.map((o) => o.id),
        async (orgId) => {
          const r = await reconcileStatements(d.analytics, orgId);
          if (r.mismatches > 0) log.error({ orgId, ...r }, "statements.reconcile.mismatch");
        },
      );
      return;
    }
    case "reports.scheduled": {
      const n = await sendScheduledReports(d.analytics);
      if (n > 0) log.info({ sent: n }, "reports.scheduled.run");
      return;
    }
    case "holds.expire": {
      const n = await expireHolds(d.engine);
      if (n > 0) log.info({ released: n }, "holds.expire.run");
      return;
    }
    case "payments.collect": {
      const r = {
        ...(await collectDuePayments(d.engine)),
        ...(await followUpPaymentLinks(d.engine)),
      };
      if (Object.values(r).some((n) => n > 0)) log.info(r, "payments.collect.run");
      return;
    }
    case "payments.check": {
      const r = await checkPaymentAttempts(d.engine);
      if (r.paid > 0) log.info(r, "payments.check.run");
      return;
    }
    case "quote.send":
      await deliverQuote(d.engine, data as DomainEvent);
      return;
    case "quotes.remind": {
      const n = await remindOfQuotes(d.engine);
      if (n > 0) log.info({ sent: n }, "quotes.remind.run");
      return;
    }
    case "holds.abandoned": {
      let sent = 0;
      for (const o of await withoutTenant(db, (tx) =>
        rawRows<{ org_id: string }>(
          tx,
          sql`select distinct org_id from booking_engine_settings where abandonment_emails`,
        ),
      ))
        sent += await sendAbandonmentMails(d.engine, o.org_id);
      if (sent > 0) log.info({ sent }, "holds.abandoned.run");
      return;
    }
    case "usage.meter":
      log.info({ orgs: await meterUsage(d.platform) }, "usage.meter.run");
      return;
    case "billing.close": {
      const r = await closeBillingPeriods(d.platform);
      if (r.invoiced + r.failed > 0) log.info(r, "billing.close.run");
      return;
    }
    case "dunning.run": {
      const r = await runDunning(d.platform);
      if (r.retried + r.suspended > 0) log.info(r, "dunning.run");
      const expired = await expireTrials(d.platform);
      if (expired > 0) log.info({ expired }, "trials.expire.run");
      return;
    }
    case "plugins.deliver": {
      const r = await deliverPluginEvents(d.platform);
      if (r.delivered + r.failed > 0) log.info(r, "plugins.deliver.run");
      return;
    }
    case "exports.run": {
      const n = await runExports(d.platform);
      if (n > 0) log.info({ exports: n }, "exports.run");
      return;
    }
    case "tenants.purge": {
      const n = await purgeOffboardedTenants(d.platform);
      if (n > 0) log.info({ purged: n }, "tenants.purge.run");
      return;
    }
    case "ops.jobs": {
      // operator console requests (spec 12 §12.1 "Jobs"), each a job the worker already knows
      const n = await processJobRequests(d.platform, {
        "reconcile.nightly": async () => {
          await enqueue(QUEUES.system, "reconcile.nightly", { name: "reconcile.nightly" });
          return { queued: true };
        },
        // a host's "Verify now" on Sync health: the same drift check, for their properties only
        "reconcile.org": async (orgId) => {
          const mine = (await livePropertyIds(db)).filter((p) => p.orgId === orgId);
          for (const p of mine)
            await enqueue(
              QUEUES.reconcileAri,
              "reconcile",
              { ...p },
              { jobId: `reconcile:${p.propertyId}:now:${String(Math.floor(Date.now() / 60_000))}` },
            );
          return { queued: mine.length };
        },
        "rollups.nightly": async (orgId) => ({
          rollups: await nightlyRollups(d.analytics, orgId ?? undefined),
        }),
        daily_close: async () => ({ ...(await runDailyCloses({ db, clock: w.clock, log })) }),
        "retention.purge": async () => ({
          ...(await purgeCardMetadata({ db, clock: w.clock, log })),
          ...(await forgetAnswers({ db, clock: w.clock, crypto: w.crypto, log })),
          quotes: await forgetOldQuotes({ db, clock: w.clock }),
          photos: await forgetCleanPhotos({ db, clock: w.clock }),
          priceChanges: await forgetPriceHistory({ db, clock: w.clock }),
          rings: await forgetOldRings({ db, clock: w.clock }),
        }),
        "statements.sweep": async (orgId) => ({
          ...(await generateDueStatements(d.owner, orgId ?? undefined)),
        }),
        "usage.meter": async (orgId) => ({
          orgs: await meterUsage(d.platform, orgId ?? undefined),
        }),
      });
      if (n > 0) log.info({ handled: n }, "ops.jobs.run");
      return;
    }
    case "retention.purge": {
      const r = await purgeCardMetadata({ db, clock: w.clock, log });
      const answers = await forgetAnswers({ db, clock: w.clock, crypto: w.crypto, log });
      const calendarEntries = await forgetOldCalendarEntries(d.calendars);
      const quotes = await forgetOldQuotes({ db, clock: w.clock });
      const photos = await forgetCleanPhotos({ db, clock: w.clock });
      const priceChanges = await forgetPriceHistory({ db, clock: w.clock });
      const rings = await forgetOldRings({ db, clock: w.clock });
      log.info(
        { ...r, ...answers, calendarEntries, quotes, photos, priceChanges, rings },
        "retention.purge.run",
      );
      return;
    }
    case "audit.verify": {
      for (const r of await verifyAllAuditChains(db, w.sha256Hex))
        if (!r.ok) log.error({ orgId: r.orgId, brokenAtSeq: r.brokenAtSeq }, "audit.chain.broken");
      return;
    }
    default:
      log.warn({ name }, "unrouted system job");
  }
}

/** The scheduler table (spec 04 §4.5). `every` in milliseconds, `pattern` a 5-field cron in UTC. */
export const SCHEDULE: ReadonlyArray<{ name: string; every?: number; pattern?: string }> = [
  { name: "heartbeat", every: 60_000 },
  { name: "provisioning.sweep", every: 30_000 },
  { name: "horizon.extend", pattern: "15 2 * * *" },
  // after the horizon is extended, so an engine's prices land on nights that exist
  { name: "rates.import", pattern: "40 2 * * *" },
  // a new day moves every last-minute price, so this runs whether or not anything was booked
  { name: "smart_pricing.nightly", pattern: "50 2 * * *" },
  // spec 11 §11.5: every night the whole window, during the day the listings where something happened
  { name: "rollups.nightly", pattern: "45 2 * * *" },
  { name: "rollups.fresh", every: 900_000 },
  // spec 11 §11.4: rules that look at days and weeks; what is urgent is told when it happens
  { name: "alerts.compute", pattern: "40 * * * *" },
  // every hour, because it is morning somewhere
  { name: "reports.scheduled", pattern: "30 * * * *" },
  // spec 05 §5.4.1: a price or a free night that waited too long to be sent
  { name: "ari.sweep", every: 300_000 },
  { name: "channel.health_poll", every: 300_000 },
  { name: "channel.prices", every: 600_000 },
  // LINK-1: each calendar every ten minutes; the sweep only looks whose turn it is
  { name: "calendar.sweep", every: 120_000 },
  { name: "double_booking.watch", pattern: "35 * * * *" },
  { name: "ops.escalate", every: 60_000 },
  // after the night's reconciliation, so the cleans follow the bookings it found
  { name: "ops.replan_nightly", pattern: "50 3 * * *" },
  // CLN-3: it is evening somewhere every hour; who cleans tomorrow hears it once
  { name: "ops.tomorrow", pattern: "20 * * * *" },
  // DAY-2: every quarter of an hour, because some clocks are half an hour or three quarters off
  { name: "brief.morning", every: 900_000 },
  // RING-2: a guest whose message was fetched by the poll, quiet hours that end, a second attempt
  { name: "phone.ring", every: 60_000 },
  { name: "messages.poll", every: 120_000 },
  { name: "requests.poll", every: 120_000 },
  { name: "statements.sweep", pattern: "0 4 * * *" },
  { name: "statements.autosend", pattern: "30 4 * * *" },
  // after the statements of the night have gone out
  { name: "statements.reconcile", pattern: "50 4 * * *" },
  { name: "payouts.poll", pattern: "10 * * * *" },
  { name: "automation.tick", every: 60_000 },
  { name: "reviews.sweep", pattern: "50 * * * *" },
  { name: "daily_close", pattern: "20 * * * *" },
  { name: "retention.purge", pattern: "40 4 * * *" },
  { name: "holds.expire", every: 60_000 },
  // every hour, because it is morning somewhere: each listing is served in its own daytime
  { name: "payments.collect", pattern: "5 * * * *" },
  { name: "payments.check", every: 300_000 },
  { name: "quotes.remind", pattern: "15 * * * *" },
  { name: "usage.meter", pattern: "45 2 * * *" },
  { name: "billing.close", pattern: "0 5 * * *" },
  { name: "dunning.run", pattern: "30 5 * * *" },
  { name: "plugins.deliver", every: 30_000 },
  { name: "exports.run", every: 60_000 },
  { name: "tenants.purge", pattern: "15 3 * * *" },
  { name: "ops.jobs", every: 30_000 },
  { name: "holds.abandoned", pattern: "25 * * * *" },
  { name: "booking.ack_sweep", every: 60_000 },
  { name: "booking.poll", every: 60_000 },
  { name: "reconcile.nightly", pattern: "30 3 * * *" },
  { name: "otb.snapshot", pattern: "5 * * * *" },
  { name: "audit.verify", pattern: "0 3 * * 0" },
];

function fieldMatches(field: string, value: number): boolean {
  return field.split(",").some((part) => {
    const [range, stepStr] = part.split("/");
    const step = stepStr ? Number(stepStr) : 1;
    if (range === "*" || range === undefined) return value % step === 0;
    const [lo, hi] = range.split("-").map(Number);
    if (hi === undefined) return value === lo;
    return value >= lo! && value <= hi && (value - lo!) % step === 0;
  });
}

/** Minimal 5-field cron matcher (minute hour day-of-month month day-of-week), UTC. */
export function cronMatches(pattern: string, at: Date): boolean {
  const [min, hour, dom, mon, dow] = pattern.trim().split(/\s+/);
  if (!min || !hour || !dom || !mon || !dow) throw new Error(`bad cron pattern: ${pattern}`);
  return (
    fieldMatches(min, at.getUTCMinutes()) &&
    fieldMatches(hour, at.getUTCHours()) &&
    fieldMatches(dom, at.getUTCDate()) &&
    fieldMatches(mon, at.getUTCMonth() + 1) &&
    fieldMatches(dow, at.getUTCDay())
  );
}

/**
 * Jobs due on a one-minute scheduler tick. Anything scheduled more often than
 * a minute runs every tick (Cloudflare Cron Triggers have minute granularity).
 */
export function dueJobs(at: Date, schedule = SCHEDULE): string[] {
  const minuteOfDay = at.getUTCHours() * 60 + at.getUTCMinutes();
  return schedule
    .filter((s) => {
      if (s.pattern) return cronMatches(s.pattern, at);
      const minutes = Math.max(1, Math.round((s.every ?? 60_000) / 60_000));
      return minuteOfDay % minutes === 0;
    })
    .map((s) => s.name);
}
