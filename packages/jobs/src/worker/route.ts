import type { DomainEvent } from "@pms/core";
import { PRIORITY, QUEUES, type Logger, type QueueName } from "@pms/runtime";

/** Which queue an event type lands on. Unrouted events go to `system` so nothing is silently dropped. */
export function routeEvent(type: string): { queue: QueueName; priority: number } {
  // a comparison reads a whole year: it must not stand in the way of a push
  if (type === "ari.reconcile") return { queue: QUEUES.reconcileAri, priority: PRIORITY.normal };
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

/**
 * An event that the queue does not take is offered again with every round, so it is worth a line the
 * first time, the tenth, the hundredth: enough to find it, not enough to fill the disk.
 */
export const logRefused =
  (log: Logger) =>
  (event: DomainEvent, error: unknown, attempt: number): void => {
    if (!/^10*$/.test(String(attempt))) return;
    log.error(
      {
        ...{ id: event.id, type: event.type, orgId: event.orgId, attempt },
        err: error instanceof Error ? error.message : String(error),
      },
      "outbox.publish.refused",
    );
  };
