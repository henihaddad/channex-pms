import { describe, expect, it, vi } from "vitest";
import type { DomainEvent, Id } from "@pms/core";
import { QUEUES, type Logger } from "@pms/runtime";
import { logRefused, routeEvent } from "./route.js";

describe("which queue an event goes to (spec 04 §4.5)", () => {
  it("a comparison of a year does not stand in the way of a push", () => {
    expect(routeEvent("ari.changed").queue).toBe(QUEUES.ariPush);
    expect(routeEvent("ari.reconcile").queue).toBe(QUEUES.reconcileAri);
  });

  it("nothing is dropped: what nobody knows goes to the system queue", () => {
    expect(routeEvent("booking.revision_applied").queue).toBe(QUEUES.bookingProcess);
    expect(routeEvent("webhook.received").queue).toBe(QUEUES.webhookIngest);
    expect(routeEvent("something.new").queue).toBe(QUEUES.system);
  });
});

describe("an event that the queue does not take", () => {
  it("is said the first time, the tenth and the hundredth, without what is in it", () => {
    const error = vi.fn();
    const say = logRefused({ error } as unknown as Logger);
    const event: DomainEvent = {
      ...{ id: "e1" as Id, orgId: "o1" as Id, type: "message.deliver", dedupeKey: "k" },
      ...{ aggregate: { kind: "message", id: "m1" as Id }, payload: { body: "Hello Ana" } },
      occurredAt: "2026-09-01T12:00:00.000Z",
    };
    for (let attempt = 1; attempt <= 120; attempt += 1) say(event, new Error("no"), attempt);
    expect(error.mock.calls.map(([line]) => (line as { attempt: number }).attempt)).toEqual([
      1, 10, 100,
    ]);
    expect(JSON.stringify(error.mock.calls)).not.toContain("Ana");
  });
});
