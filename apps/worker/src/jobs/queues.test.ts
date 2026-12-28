import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CONSUMED_QUEUES, routeEvent, TRIES } from "@pms/jobs";
import { jobIdOf } from "./queues.js";

/** Every kind of event the code writes, one of each family. */
const EVENTS = [
  "ari.changed",
  "ari.reconcile",
  "booking.revision_applied",
  "booking.pull",
  "booking.room_changed",
  "booking_rules.saved",
  "webhook.received",
  "message.deliver",
  "thread.close",
  "review.sync",
  "request.resolve",
  "requests.sync",
  "notify.look",
  "automation.run",
  "payment.refund",
  "payout.execute",
  "guest.confirmation",
  "something.new",
];

describe("queues", () => {
  it("sends every event to a queue somebody reads", () => {
    for (const type of EVENTS) expect(CONSUMED_QUEUES, type).toContain(routeEvent(type).queue);
  });

  it("keeps the queues apart", () => {
    expect(routeEvent("ari.changed").queue).toBe("ari.push");
    expect(routeEvent("booking.revision_applied").queue).toBe("booking.process");
    expect(routeEvent("booking_rules.saved").queue).toBe("system");
    expect(routeEvent("requests.sync").queue).toBe("messages.sync");
    expect(routeEvent("notify.look").queue).toBe("notify.deliver");
    expect(routeEvent("whatever").queue).toBe("system");
  });

  it("tries again when a database or a bank does not answer, on both platforms alike", () => {
    for (const type of EVENTS) expect(routeEvent(type).attempts, type).toBeGreaterThan(1);
    expect(routeEvent("payment.refund")).toMatchObject({ attempts: 8, priority: 3 });
    // comments and trailing commas out: what is left is JSON
    const text = readFileSync(
      fileURLToPath(new URL("../../../worker-cf/wrangler.jsonc", import.meta.url)),
      "utf8",
    )
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/,(\s*[}\]])/g, "$1");
    const { queues } = JSON.parse(text) as {
      queues: {
        producers: Array<{ queue: string }>;
        consumers: Array<{ queue: string; max_retries: number }>;
      };
    };
    const name = (q: string): string => `otabridge-${q.replace(/[._]/g, "-")}`;
    expect(Object.fromEntries(queues.consumers.map((c) => [c.queue, c.max_retries]))).toEqual(
      Object.fromEntries(CONSUMED_QUEUES.map((q) => [name(q), TRIES[q]])),
    );
    for (const q of CONSUMED_QUEUES)
      expect(queues.producers.map((p) => p.queue)).toContain(name(q));
  });

  it("gives BullMQ ids it takes, the same one for the same key", () => {
    expect(jobIdOf("booking.revision_applied:01a2")).toBe("booking.revision_applied|01a2");
    expect(jobIdOf("reconcile:p:now:12")).toBe("reconcile|p|now|12");
  });
});
