import { PRIORITY, QUEUES, type QueueName } from "@pms/runtime";

/**
 * The queues a worker consumes (spec 04 §4.5), on every platform. `booking.ack_sweep` and
 * `reports.build` are names kept for later: that work runs as jobs of `system`.
 */
export const CONSUMED_QUEUES: readonly QueueName[] = [
  QUEUES.ariPush,
  QUEUES.bookingProcess,
  QUEUES.webhookIngest,
  QUEUES.reconcileAri,
  QUEUES.messagesSync,
  QUEUES.automationRun,
  QUEUES.notifyDeliver,
  QUEUES.system,
];

/**
 * Tries before an event is given up, each after twice the wait of the last one: a database that
 * restarts or a channel that does not answer costs no booking. Cloudflare Queues count the same
 * (`max_retries` in apps/worker-cf/wrangler.jsonc).
 */
export const TRIES: Readonly<Partial<Record<QueueName, number>>> = {
  [QUEUES.ariPush]: 10,
  [QUEUES.bookingProcess]: 10,
  [QUEUES.webhookIngest]: 5,
  [QUEUES.reconcileAri]: 3,
  [QUEUES.messagesSync]: 5,
  [QUEUES.automationRun]: 3,
  [QUEUES.notifyDeliver]: 5,
  [QUEUES.system]: 8,
};

/** Calls to a processor, a bank, a mail server or a channel that somebody is waiting for. */
const ASKED_FOR = new Set([
  "payment.refund",
  "payout.execute",
  "guest.confirmation",
  "account.mail",
  "channel.report",
  "listing.fees",
  "channel.markup",
  "channel.earlier",
  "cleaning.plan",
]);

const queueOf = (type: string): QueueName => {
  const [family] = type.split(".");
  // a comparison reads a whole year: it must not stand in the way of a push
  if (type === "ari.reconcile") return QUEUES.reconcileAri;
  if (family === "ari") return QUEUES.ariPush;
  if (family === "booking") return QUEUES.bookingProcess;
  if (family === "webhook") return QUEUES.webhookIngest;
  if (/^(message|thread|review|request)/.test(type)) return QUEUES.messagesSync;
  if (family === "notify") return QUEUES.notifyDeliver;
  if (family === "automation") return QUEUES.automationRun;
  return QUEUES.system;
};

const RANK: Readonly<Partial<Record<QueueName, number>>> = {
  [QUEUES.ariPush]: PRIORITY.critical,
  [QUEUES.bookingProcess]: PRIORITY.critical,
  [QUEUES.webhookIngest]: PRIORITY.high,
  [QUEUES.reconcileAri]: PRIORITY.normal,
  [QUEUES.messagesSync]: PRIORITY.normal,
  [QUEUES.notifyDeliver]: PRIORITY.high,
  [QUEUES.automationRun]: PRIORITY.normal,
};

/** Which queue an event type lands on. Unrouted events go to `system` so nothing is silently dropped. */
export function routeEvent(type: string): {
  queue: QueueName;
  priority: number;
  attempts: number;
  /** Before the second try; the waits double from there. */
  firstWaitMs: number;
} {
  const queue = queueOf(type);
  const asked = ASKED_FOR.has(type);
  return {
    queue,
    priority: asked ? PRIORITY.high : (RANK[queue] ?? PRIORITY.low),
    attempts: TRIES[queue] ?? 1,
    // a bank or a mail server that is down stays down for minutes: half an hour of tries
    firstWaitMs: asked ? 15_000 : 5_000,
  };
}
