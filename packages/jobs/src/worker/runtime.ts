import {
  TRIAGE_VERSION,
  type BillingProvider,
  type CalendarReader,
  type Clock,
  type ConnectivityProvider,
  type Crypto,
  type DomainEvent,
  type Mailer,
  type PaymentProvider,
  type PayoutProvider,
  type PushSender,
  type RateImportProvider,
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
  snapshotSource,
} from "../analytics.js";
import { refreshInboxReading } from "../answers.js";
import { orgsWithInboxWork, runInbox } from "../auto-answers.js";
import { moveBookingRules } from "../availability.js";
import { readDueCalendars } from "../calendar-links.js";
import { sendAbandonmentMails } from "../booking-engine.js";
import { expireHolds } from "../checkout.js";
import { collectDuePayments } from "../payments.js";
import { collectDeposits, settleDeposits } from "../deposits.js";
import { sweepPayments } from "../payments-sweep.js";
import { pollChannelHealth } from "../channels.js";
import { both, eachOrg } from "../each-org.js";
import { sendAccountMail } from "../account-mail.js";
import { sendConfirmation } from "../guest-mail.js";
import { extendHorizons } from "../horizon.js";
import { bookingEventsLeftBehind } from "../left-behind.js";
import { orgsWithAutomation, runAutomation } from "../journey.js";
import { listingsToCompare } from "../missing-bookings.js";
import { recountAvailability } from "../recount.js";
import { runScheduledRateImports } from "../pricing.js";
import { runSmartPricing, smartPricingWatches } from "../smart-pricing.js";
import {
  closeThreadRemote,
  deliverOutbound,
  pollReviews,
  pollThreads,
  syncReviews,
  syncThreads,
  syncRequests,
  deliverRequestDecision,
  pollRequests,
} from "../messaging.js";
import { orgsToTell, tellPeople } from "../notices.js";
import {
  escalateTurnovers,
  nightlyCleans,
  planAllPlaces,
  followAgreedTimes,
  followRoomChange,
  replanOperations,
  runDailyCloses,
} from "../operations.js";
import {
  autoSendStatements,
  executePayout,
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
import { sweepAri } from "../ari-events.js";
import { publishAri, type RealtimePublisher } from "../realtime.js";
import { findReturnedMoney } from "../money-back.js";
import { refundAsked, sweepRefunds } from "../refunds.js";
import { forgetWhatIsOver } from "../retention.js";
import { sendScheduledReports } from "../scheduled-reports.js";
import { sendChannelReport } from "../channel-reports.js";
import { sendListingFees } from "../listing-fees.js";
import { sendMarkup } from "../channel-markup.js";
import { fetchEarlier } from "../earlier-reservations.js";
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
import { processReconcile, untilMinuteEnds, type ReconcileJob } from "./reconcile.js";
import { processWebhook } from "./webhook-ingest.js";

/** Everything a worker process wires once at boot; the queue library is not part of it. */
export interface WorkerWiring {
  db: Db;
  provider: ConnectivityProvider;
  clock: Clock;
  crypto: Crypto;
  log: Logger;
  mailer: Mailer;
  /** Messages to people's phones and computers (spec 09 §9.11). */
  push: PushSender;
  payments: PaymentProvider;
  payouts: PayoutProvider;
  billing: BillingProvider;
  /** Asks other sites for their calendars (spec 06 §6.7a). */
  calendars: CalendarReader;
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
    // spec 08: the cleans, and the door code of every guest
    ops: base,
    calendars: { ...base, calendars: w.calendars },
    // spec 09: threads and reviews mirrored from the provider; direct threads go out over mail
    messaging: { ...base, provider: w.provider, mailer: w.mailer, appUrl: w.appUrl },
    // spec 09 §9.11: who has to hear of what, on their phone or by mail
    notices: { ...base, mailer: w.mailer, push: w.push, appUrl: w.appUrl },
    // spec 17: statements, PDFs and payouts
    owner: { ...base, payouts: w.payouts },
    // spec 11: rollups, alerts, reconciliation and scheduled reports
    analytics: { ...base, mailer: w.mailer, appUrl: w.appUrl, hosted: w.hosted },
    // spec 10: checkouts and payments; abandonment mails (consent, opt-in)
    engine: { ...base, mailer: w.mailer, payments: w.payments, appUrl: w.appUrl },
    // spec 12: metering, billing, dunning, plugins, exports, purge and operator-requested jobs
    platform: {
      ...base,
      billing: w.billing,
      hosted: w.hosted,
      sellerCountry: w.sellerCountry,
      ...(w.hosted ? { channelManager: w.provider } : {}),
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
        { orgId, propertyId, ...(ev.occurredAt ? { askedAt: ev.occurredAt } : {}) },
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
          // RES-4, OPS-1, OPS-3, INV-14: turnover tasks and access credentials follow the revision
          await replanOperations(d.ops, ev);
          // YR-1: a booking changes what the nights around it are worth. One run a minute per
          // property is enough, however many revisions a busy morning brings.
          const { propertyId } = ev.payload as { propertyId?: string };
          if (propertyId && (await smartPricingWatches(w.db, ev.orgId, propertyId)))
            await enqueue(
              QUEUES.system,
              "smart_pricing.property",
              { orgId: ev.orgId, propertyId },
              {
                jobId: `smart_pricing:${propertyId}:${String(Math.floor(Date.now() / 60_000))}`,
                delayMs: 60_000,
              },
            );
        } else if (ev.type === "booking.room_changed") {
          await followRoomChange(d.ops, ev);
        } else if (ev.type === "booking.times_agreed") {
          await followAgreedTimes(d.ops, ev);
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
      await processWebhook(w, data as DomainEvent);
      return;
    case QUEUES.reconcileAri: {
      // `ari.reconcile` after a webhook that reported a change, or a plain job: at night, "Verify now"
      const ev = data as DomainEvent | ReconcileJob;
      const job = "type" in ev ? { ...(ev.payload as ReconcileJob), askedAt: ev.occurredAt } : ev;
      if ("type" in ev) {
        const waitMs = untilMinuteEnds(ev.occurredAt, w.clock.now().epochMilliseconds);
        if (waitMs > 0) return ctl.delay(waitMs);
      }
      const provider = await mappedProvider(w, job.orgId, job.propertyId);
      await processReconcile({ ...d.ari, provider }, job, ctl);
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
          if (p.propertyId)
            await syncThreads(
              { ...d.messaging, provider: await mappedProvider(w, e.orgId, p.propertyId) },
              { orgId: e.orgId, propertyId: p.propertyId },
            );
          break;
        case "review.sync":
          if (p.propertyId)
            await syncReviews(
              { ...d.messaging, provider: await mappedProvider(w, e.orgId, p.propertyId) },
              { orgId: e.orgId, propertyId: p.propertyId },
            );
          break;
        case "requests.sync":
          if (p.propertyId)
            await syncRequests(
              { ...d.messaging, provider: await mappedProvider(w, e.orgId, p.propertyId) },
              { orgId: e.orgId, propertyId: p.propertyId },
            );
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
      // an answer the guide has ready comes before "we will answer you in the morning"
      const inbox = await runInbox(d.messaging, orgId);
      if (inbox.released + inbox.answered > 0) log.info({ orgId, ...inbox }, "inbox.run.done");
      const r = await runAutomation(d.messaging, orgId);
      if (r.sent + r.skipped + r.held > 0) log.info({ orgId, ...r }, "automation.run.done");
      return;
    }
    case QUEUES.notifyDeliver: {
      // an outbox event (something was written that may be news) or the minute tick
      const { orgId } = data as { orgId: string };
      const { nextMs, ...r } = await tellPeople(d.notices, orgId);
      if (r.told + r.pushed + r.mailed > 0) log.info({ orgId, ...r }, "notices.run");
      // a push that waits a few seconds is not left to the tick
      const wait = nextMs === null ? 0 : nextMs - w.clock.now().epochMilliseconds;
      if (nextMs !== null && wait > 0 && wait <= 120_000)
        await enqueue(
          QUEUES.notifyDeliver,
          "notify.due",
          { orgId },
          { jobId: `notify.due:${orgId}:${String(Math.ceil(nextMs / 1000))}`, delayMs: wait },
        );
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
  await eachOrg(
    w.log,
    "messages.deliver",
    orgs.map((o) => o.org_id),
    (orgId) => deliverOutbound(d.messaging, orgId),
  );
}

/** The jobs of the `system` queue, by name: the scheduled ones, and events that belong to no other queue. */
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
    case "bookings.compare": {
      // BK-11: every listing at night, and every hour those that share their reservations
      const hour = Math.floor(Date.now() / 3_600_000);
      for (const p of await listingsToCompare(db, hour % 24 === COMPARE_ALL_AT))
        await enqueue(
          QUEUES.bookingProcess,
          "booking.compare",
          { ...p, reason: "compare" } satisfies BookingProcessJob,
          { jobId: `booking.compare:${p.propertyId}:${String(hour)}` },
        );
      return;
    }
    case "reconcile.nightly": {
      const askedAt = new Date().toISOString();
      const night = String(Math.floor(Date.parse(askedAt) / 86_400_000));
      for (const p of await livePropertyIds(db))
        await enqueue(QUEUES.reconcileAri, "reconcile", { ...p, askedAt } satisfies ReconcileJob, {
          jobId: `reconcile:${p.propertyId}:${night}`,
        });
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
    case "booking_rules.saved":
    case "booking_rules.tick":
      await moveBookingRules({ db, clock: w.clock, log });
      return;
    case "availability.recount":
      await recountAvailability({ db, clock: w.clock, log });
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
    case "smart_pricing.nightly":
      await runSmartPricing({ db, clock: w.clock, log });
      return;
    case "smart_pricing.property":
      await runSmartPricing(
        { db, clock: w.clock, log },
        data as { orgId: string; propertyId: string },
      );
      return;
    case "calendar.sweep": {
      const r = await readDueCalendars(d.calendars);
      // a guest elsewhere leaves fewer nights for the rest, like one of ours (YR-1)
      for (const place of r.changed)
        if (await smartPricingWatches(db, place.orgId, place.propertyId))
          await enqueue(QUEUES.system, "smart_pricing.property", place, {
            jobId: `smart_pricing:${place.propertyId}:${String(Math.floor(Date.now() / 60_000))}`,
            delayMs: 60_000,
          });
      if (r.read > 0) log.debug({ read: r.read, changed: r.changed.length }, "calendar.sweep.run");
      return;
    }
    case "channel.health_poll":
      await pollChannelHealth(d.channel);
      return;
    case "ari.sweep": {
      const places = await sweepAri({ db, clock: w.clock });
      if (places > 0) log.warn({ places }, "ari.sweep.asked_again");
      return;
    }
    case "events.sweep": {
      const left = await bookingEventsLeftBehind(db, w.clock);
      const round = String(Math.floor(Date.now() / 900_000));
      for (const e of left)
        await enqueue(QUEUES.bookingProcess, e.type, e, {
          jobId: `${e.dedupeKey}:again:${round}`,
          attempts: 1, // the next sweep is the next try
        });
      if (left.length > 0) log.error({ events: left.length }, "events.left_behind");
      return;
    }
    case "ops.escalate":
      await escalateTurnovers(d.ops);
      return;
    case "cleaning.nightly": {
      const r = await nightlyCleans(d.ops);
      log.info(r, "cleaning.nightly.run");
      return;
    }
    case "cleaning.plan":
      await planAllPlaces(d.ops, (data as DomainEvent).orgId);
      return;
    case "daily_close":
      await runDailyCloses({ db, clock: w.clock, log });
      return;
    case "messages.poll": {
      const r = await pollThreads(d.messaging);
      if (r.newInbound > 0) log.info(r, "messages.poll.run");
      const read = await refreshInboxReading(d.messaging, TRIAGE_VERSION);
      if (read > 0) log.info({ read }, "messages.reread.run");
      await deliverOutbox(w, d);
      return;
    }
    case "notify.tick": {
      for (const orgId of await orgsToTell(db, w.clock.now().toString()))
        await enqueue(
          QUEUES.notifyDeliver,
          "notify.look",
          { orgId },
          { jobId: `notify.look:${orgId}:${String(Math.floor(Date.now() / 60_000))}` },
        );
      return;
    }
    case "automation.tick": {
      for (const orgId of new Set([
        ...(await orgsWithAutomation(db)),
        ...(await orgsWithInboxWork(db, w.clock.now().toString())),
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
      const e = data as DomainEvent;
      const { payoutId } = e.payload as { payoutId: string };
      log.info(
        { payoutId, ...(await executePayout(d.owner, e.orgId, payoutId, e.occurredAt)) },
        "payout.execute.run",
      );
      return;
    }
    case "payment.refund": {
      const r = await refundAsked(d.engine, data as DomainEvent);
      log.info({ dedupeKey: (data as DomainEvent).dedupeKey, ...r }, "payment.refund.run");
      return;
    }
    case "guest.confirmation":
      await sendConfirmation(d.engine, data as DomainEvent);
      return;
    case "account.mail":
      await sendAccountMail(d.engine, data as DomainEvent);
      return;
    case "channel.report": {
      const r = await sendChannelReport(d.channel, data as DomainEvent);
      log.info({ dedupeKey: (data as DomainEvent).dedupeKey, ...r }, "channel.report.run");
      return;
    }
    case "channel.markup": {
      const r = await sendMarkup(d.channel, data as DomainEvent);
      log.info({ dedupeKey: (data as DomainEvent).dedupeKey, ...r }, "channel.markup.run");
      return;
    }
    case "channel.earlier": {
      const r = await fetchEarlier(d.channel, data as DomainEvent);
      log.info({ dedupeKey: (data as DomainEvent).dedupeKey, ...r }, "channel.earlier.run");
      return;
    }
    case "listing.fees": {
      const r = await sendListingFees(d.channel, data as DomainEvent);
      log.info({ dedupeKey: (data as DomainEvent).dedupeKey, ...r }, "listing.fees.run");
      return;
    }
    case "payouts.poll": {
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
      if (r.places > 0) log.info(r, "rollups.fresh.run");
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
        sql`select distinct org_id as id from owner_statement where state in ('sent', 'paid')`,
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
      const [r, deposits] = await both(collectDuePayments(d.engine), collectDeposits(d.engine));
      if (r.charged + r.failed + r.cancelled > 0) log.info(r, "payments.collect.run");
      if (deposits.held + deposits.refused > 0) log.info(deposits, "deposits.collect.run");
      return;
    }
    case "payments.sweep": {
      const back = both(settleDeposits(d.engine), sweepRefunds(d.engine));
      const [r, [deposits, refunds]] = await both(sweepPayments(d.engine), back);
      if (r.paid + r.failed + r.dropped > 0) log.info(r, "payments.sweep.run");
      if (deposits.settled > 0) log.info(deposits, "deposits.settle.run");
      if (refunds.done + refunds.refused > 0) log.info(refunds, "refunds.sweep.run");
      return;
    }
    case "refunds.returned": {
      const r = await findReturnedMoney(d.engine);
      if (r.found > 0) log.warn(r, "refunds.returned.run");
      return;
    }
    case "holds.abandoned": {
      const orgs = await withoutTenant(db, (tx) =>
        rawRows<{ id: string }>(
          tx,
          sql`select distinct org_id as id from booking_engine_settings where abandonment_emails`,
        ),
      );
      const mails = await eachOrg(
        log,
        name,
        orgs.map((o) => o.id),
        (orgId) => sendAbandonmentMails(d.engine, orgId),
      );
      const sent = mails.reduce((n, k) => n + k, 0);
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
        // a host's "Verify now" on Sync health: reservations, prices and availability compared
        // with the channels as every night does, for their properties only
        "reconcile.org": async (orgId) => {
          const mine = (await livePropertyIds(db)).filter((p) => p.orgId === orgId);
          const minute = String(Math.floor(Date.now() / 60_000));
          for (const p of mine) {
            await enqueue(
              QUEUES.bookingProcess,
              "booking.compare",
              { ...p, reason: "compare" } satisfies BookingProcessJob,
              { jobId: `booking.compare:${p.propertyId}:now:${minute}` },
            );
            await enqueue(
              QUEUES.reconcileAri,
              "reconcile",
              { ...p, askedAt: new Date().toISOString() } satisfies ReconcileJob,
              { jobId: `reconcile:${p.propertyId}:now:${minute}` },
            );
          }
          return { queued: mine.length };
        },
        "rollups.nightly": async (orgId) => ({
          rollups: await nightlyRollups(d.analytics, orgId ?? undefined),
        }),
        daily_close: async () => ({ ...(await runDailyCloses({ db, clock: w.clock, log })) }),
        "retention.purge": async () => ({
          ...(await forgetWhatIsOver({ db, clock: w.clock, crypto: w.crypto, log })),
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
    case "retention.purge":
      await forgetWhatIsOver({ db, clock: w.clock, crypto: w.crypto, log });
      return;
    case "audit.verify": {
      for (const r of await verifyAllAuditChains(db, w.sha256Hex, log))
        if (!r.ok) log.error({ orgId: r.orgId, brokenAtSeq: r.brokenAtSeq }, "audit.chain.broken");
      return;
    }
    default:
      log.warn({ name }, "unrouted system job");
  }
}

/** The hour, in UTC, in which `bookings.compare` goes through every listing there is. */
const COMPARE_ALL_AT = 2;

/** The scheduler table (spec 04 §4.5). `every` in milliseconds, `pattern` a 5-field cron in UTC. */
export const SCHEDULE: ReadonlyArray<{ name: string; every?: number; pattern?: string }> = [
  { name: "heartbeat", every: 60_000 },
  { name: "provisioning.sweep", every: 30_000 },
  { name: "horizon.extend", pattern: "15 2 * * *" },
  // each place's own midnight, or the hour its host chose, closes a night and opens another
  { name: "booking_rules.tick", pattern: "*/5 * * * *" },
  // spec 06 §6.2a: before the nightly comparison with the channels, so that compares the truth
  { name: "availability.recount", pattern: "10 3 * * *" },
  // after the horizon is extended, so an engine's prices land on nights that exist
  { name: "rates.import", pattern: "40 2 * * *" },
  // after the imports, so a night an outside engine priced is not priced twice
  { name: "smart_pricing.nightly", pattern: "55 2 * * *" },
  // spec 11 §11.1: the nightly figures, then what they show (alerts), then the reports made of them
  { name: "rollups.nightly", pattern: "50 2 * * *" },
  // during the day the places where something happened, before the alerts that read them
  { name: "rollups.fresh", pattern: "4,19,34,49 * * * *" },
  { name: "alerts.compute", pattern: "7,22,37,52 * * * *" },
  // six in the morning where the places are: it is six somewhere every hour
  { name: "reports.scheduled", pattern: "0 * * * *" },
  // OPS-11: what an event missed, and the bookings the plan has just come near enough to
  { name: "cleaning.nightly", pattern: "20 3 * * *" },
  { name: "channel.health_poll", every: 300_000 },
  // LINK-1: each linked calendar every ten minutes; a sweep only takes those whose turn it is
  { name: "calendar.sweep", every: 120_000 },
  // nights whose push got lost, or that a channel shows differently
  { name: "ari.sweep", every: 300_000 },
  // bookings whose event got lost: their nights are still on sale
  { name: "events.sweep", every: 900_000 },
  { name: "ops.escalate", every: 60_000 },
  { name: "messages.poll", every: 120_000 },
  { name: "requests.poll", every: 120_000 },
  { name: "statements.sweep", pattern: "0 4 * * *" },
  { name: "statements.autosend", pattern: "30 4 * * *" },
  // STMT-4: what was sent is checked against the books once more
  { name: "statements.reconcile", pattern: "45 4 * * *" },
  { name: "payouts.poll", pattern: "10 * * * *" },
  { name: "automation.tick", every: 60_000 },
  { name: "notify.tick", every: 60_000 },
  { name: "reviews.sweep", pattern: "50 * * * *" },
  { name: "daily_close", pattern: "20 * * * *" },
  { name: "retention.purge", pattern: "40 4 * * *" },
  { name: "holds.expire", every: 60_000 },
  // each property's own day and hours decide what is due; most runs find nothing
  { name: "payments.collect", pattern: "*/15 * * * *" },
  // payments nobody has heard the end of
  { name: "payments.sweep", every: 60_000 },
  // PAY-9: money a bank sent back days or weeks after it had left
  { name: "refunds.returned", pattern: "20 5 * * *" },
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
  // spec 05 §5.6 (BK-11): what another program acknowledged before we saw it; the round through
  // every listing comes before the nights are counted again and compared
  { name: "bookings.compare", pattern: "50 * * * *" },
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
