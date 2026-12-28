import { PRIORITY, QUEUES, type QueueName } from "@pms/runtime";

/** Calls to a processor, a bank, a mail server or a channel that somebody is waiting for: tried again when it cannot be reached. */
const TRY_AGAIN = new Set([
  "payment.refund",
  "payout.execute",
  "guest.confirmation",
  "account.mail",
  "channel.report",
  "listing.fees",
  "channel.markup",
]);

/** Which queue an event type lands on. Unrouted events go to `system` so nothing is silently dropped. */
export function routeEvent(type: string): {
  queue: QueueName;
  priority: number;
  /** Tries before the job is given up, for a queue that does not retry by itself. */
  attempts?: number;
} {
  if (TRY_AGAIN.has(type)) return { queue: QUEUES.system, priority: PRIORITY.high, attempts: 8 };
  if (type.startsWith("ari.")) return { queue: QUEUES.ariPush, priority: PRIORITY.critical };
  if (type.startsWith("booking."))
    return { queue: QUEUES.bookingProcess, priority: PRIORITY.critical };
  if (type.startsWith("webhook.")) return { queue: QUEUES.webhookIngest, priority: PRIORITY.high };
  if (
    type.startsWith("message.") ||
    type.startsWith("thread.") ||
    type.startsWith("review.") ||
    type.startsWith("request")
  )
    return { queue: QUEUES.messagesSync, priority: PRIORITY.normal };
  if (type.startsWith("notify.")) return { queue: QUEUES.notifyDeliver, priority: PRIORITY.high };
  if (type.startsWith("automation."))
    return { queue: QUEUES.automationRun, priority: PRIORITY.normal };
  return { queue: QUEUES.system, priority: PRIORITY.low };
}
