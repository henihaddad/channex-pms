import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_AUTOPILOT, type InboxView } from "@pms/core";
import { sql } from "@pms/db";
import { runAutopilot } from "./autopilot.js";
import { openTestHouse, type TestHouse } from "./house.fixtures.js";
import { runAutomation, syncThreads } from "./messaging.js";
import { issueCredential } from "./operations.js";

/**
 * AUTO-3c: what a rule sends at its hour answers nobody. The door code goes out on the day before,
 * also while a question waits, and the question stays where a person sees it.
 */
let h: TestHouse;
beforeAll(async () => {
  h = await openTestHouse("answers");
});
afterAll(() => h.close());
beforeEach(async () => {
  h.clock.set("2026-10-01T09:00:00Z");
  await h.newListing({
    address: { street: "Rua Garrett 12", postcode: "1200-203", city: "Lisboa", country: "PT" },
  });
  await h.run((tx) => tx.execute(sql`update message_thread set state = 'closed'`));
  await h.autopilot((r) =>
    r.saveSettings(null, { ...DEFAULT_AUTOPILOT, mode: "send", waitMinutes: 10 }, h.MANAGER),
  );
});

const nowIso = () => h.clock.now().toString();
const list = (view: InboxView) =>
  h.inbox((r) =>
    r.list({ view, userId: h.MANAGER, nowIso: nowIso(), today: nowIso().slice(0, 10) }),
  );
const waiting = async () => (await h.inbox((r) => r.counts(h.MANAGER, nowIso()))).needsReply;
const read = () => runAutopilot(h.messagingDeps(), h.ORG);
const lastDecision = async (thread: string) =>
  (await h.autopilot((r) => r.forThread(thread))).at(-1);

describe("a guest who waits for an answer", () => {
  it("still waits after a rule has sent its message, and until somebody answers", async () => {
    const stay = await h.channel("2026-10-02", "2026-10-05");
    await h.run((tx) =>
      issueCredential(h.deps(), tx, h.ORG, {
        propertyId: h.at.propertyId,
        bookingId: stay.id,
        unitId: h.at.unitId,
        type: "smart_lock",
        arrivalDate: "2026-10-02",
        departureDate: "2026-10-05",
        issuedBy: "test",
      }),
    );
    await h.rule({ trigger: "access_window", body: "Your code is {{access.code}}." });
    const question = "Could a friend of ours park a boat trailer in the yard?";
    const thread = await h.writes(stay.remote, question, "airbnb");
    await read();
    expect(await lastDecision(thread)).toMatchObject({ state: "held" });

    // the code goes out in the afternoon before, whatever the guest has just asked (AUTO-3a)
    h.clock.set("2026-10-01T16:00:00Z");
    expect(await runAutomation(h.messagingDeps(), h.ORG)).toMatchObject({ sent: 1 });
    const still = async () => {
      expect(await waiting()).toBe(1);
      const [row] = await list("needs_reply");
      expect(row).toMatchObject({
        id: thread,
        preview: question,
        previewFrom: "guest",
        lastOutboundAt: null,
        sla: { needsReply: true, breached: true },
      });
      await read();
      expect(await lastDecision(thread)).toMatchObject({ state: "held" });
    };
    await still();
    // the channel sends our own message back: no answer either
    h.clock.advance({ minutes: 5 });
    await syncThreads(h.messagingDeps(), { orgId: h.ORG, propertyId: h.at.propertyId });
    await still();

    h.clock.advance({ minutes: 5 });
    await h.inbox((r) =>
      r.queueGuestMessage(thread, {
        authorType: "staff",
        authorId: h.MANAGER,
        body: "Yes, there is room next to the shed.",
        sentAt: nowIso(),
      }),
    );
    expect(await waiting()).toBe(0);
    expect(await list("all")).toContainEqual(
      expect.objectContaining({ id: thread, previewFrom: "team" }),
    );
    // nobody waits any more: now the last line is the last line
    h.clock.advance({ minutes: 5 });
    const rule = await h.rule({ trigger: "checked_in", body: "Welcome!" });
    await h.inbox((r) =>
      r.queueGuestMessage(thread, {
        authorType: "automation",
        authorId: null,
        body: "Welcome!",
        sentAt: nowIso(),
        automation: { ruleId: rule, version: 1, name: "Welcome" },
      }),
    );
    expect(await list("all")).toContainEqual(
      expect.objectContaining({ id: thread, preview: "Welcome!", previewFrom: "automation" }),
    );
  });

  it("is answered by the autopilot, whatever a rule sent in between", async () => {
    const stay = await h.channel("2026-10-20", "2026-10-23");
    const thread = await h.writes(stay.remote, "What is the address?", "airbnb");
    const rule = await h.rule({ trigger: "checked_in", body: "Welcome!" });
    h.clock.advance({ minutes: 1 });
    await h.inbox((r) =>
      r.queueGuestMessage(thread, {
        authorType: "automation",
        authorId: null,
        body: "Please check in online.",
        sentAt: nowIso(),
        automation: { ruleId: rule, version: 1, name: "Check-in" },
      }),
    );
    await read();
    expect(await lastDecision(thread)).toMatchObject({ state: "waiting", topics: ["address"] });
    h.clock.advance({ minutes: 10 });
    expect(await read()).toMatchObject({ sent: 1 });
    expect(await waiting()).toBe(0);
  });
});

describe("what somebody closed without an answer", () => {
  it("is not dug up with the next question, unless it is opened again", async () => {
    const stay = await h.channel("2026-10-20", "2026-10-23");
    const thread = await h.writes(
      stay.remote,
      "We come with a caravan from the Alentejo coast",
      "airbnb",
    );
    await read();
    expect(await lastDecision(thread)).toMatchObject({ state: "held" });
    h.clock.advance({ minutes: 1 });
    await h.inbox((r) => r.setState(thread, "closed", null, nowIso()));
    h.clock.advance({ hours: 3 });
    await h.writes(stay.remote, "What is the address?", "airbnb");
    await read();
    expect(await lastDecision(thread)).toMatchObject({ state: "waiting", reasons: [] });

    // closed by mistake: both are open again
    await h.inbox((r) => r.setState(thread, "closed", null, nowIso()));
    await h.inbox((r) => r.setState(thread, "open", null, nowIso()));
    h.clock.advance({ minutes: 1 });
    await h.writes(stay.remote, "And the postcode?", "airbnb");
    await read();
    expect(await lastDecision(thread)).toMatchObject({ state: "held" });
  });
});
