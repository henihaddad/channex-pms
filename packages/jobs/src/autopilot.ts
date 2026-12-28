import {
  askedIn,
  channelCapabilities,
  decide,
  factsAt,
  Id,
  type AutopilotDecision,
  type AutopilotSettings,
} from "@pms/core";
import {
  asSystem,
  DrizzleAutopilotRepository,
  DrizzleMessagingRepository,
  DrizzleOperationsRepository,
  enqueueOutbox,
  rawRows,
  sql,
  withoutTenant,
  type AutopilotPropertyRow,
  type AutopilotState,
  type AutopilotThreadRow,
  type Db,
  type Tx,
} from "@pms/db";
import { autopilotPhrases } from "./autopilot-phrases.js";
import { deliverOutbound, type MessagingDeps } from "./messaging.js";
import { notifyTeam } from "./notifications.js";
import { checkInFor, checkInLink, checkInStates, keepsCodes, saveArrival } from "./check-in.js";
import { autopilotOffers } from "./stay-offers.js";

/** An older message is for a person: an answer a day late looks like a machine woke up. */
export const FRESH_HOURS = 24;

export interface AutopilotRun {
  /** Messages it formed an opinion about. */
  read: number;
  sent: number;
  closed: number;
  held: number;
  acknowledged: number;
}

/** Orgs where it is on somewhere: the automation tick visits these too. */
export async function orgsWithAutopilot(db: Db): Promise<string[]> {
  const rows = await withoutTenant(db, (tx) =>
    rawRows<{ org_id: string }>(
      tx,
      sql`select distinct org_id from autopilot_settings where mode <> 'off'`,
    ),
  );
  return rows.map((r) => r.org_id);
}

/** Can write to this guest at all: Airbnb, Booking.com, Expedia and our own mail. An owner is no guest. */
const reachable = (t: Pick<AutopilotThreadRow, "provider">): boolean =>
  t.provider !== "owner" && channelCapabilities(t.provider).messaging;

/** Where a fresh decision starts its life. */
function firstState(decision: AutopilotDecision): AutopilotState {
  if (decision.action === "hold") return "held";
  if (!decision.send) return "ready";
  return decision.action === "close" ? "closed" : "waiting";
}

/**
 * One pass of the inbox autopilot over an organization (spec 09 §9.11, AP-1..9): it reads
 * every message nobody has answered, writes down what it makes of each, and sends the
 * answers whose waiting time is over. No provider is called inside the transaction.
 */
export async function runAutopilot(deps: MessagingDeps, orgId: string): Promise<AutopilotRun> {
  const nowIso = deps.clock.now().toString();
  const out: AutopilotRun = { read: 0, sent: 0, closed: 0, held: 0, acknowledged: 0 };
  await asSystem(deps.db, orgId, async (tx) => {
    const repo = new DrizzleAutopilotRepository(tx, orgId, deps.crypto);
    const scope = await repo.settings();
    const settingsOf = (propertyId: string): AutopilotSettings =>
      scope.own.get(propertyId) ?? scope.portfolio;
    const properties = await repo.properties();
    const on = [...properties.values()].filter(
      (p) => settingsOf(p.id).mode !== "off" && !p.killSwitch,
    );
    await repo.settleOvertaken(nowIso);
    const since = new Date(Date.parse(nowIso) - FRESH_HOURS * 3_600_000).toISOString();
    const ids = await repo.threadsToRead(
      since,
      on.map((p) => p.id),
    );
    for (const thread of await waiting(deps, tx, orgId, await repo.threads(ids))) {
      if (!reachable(thread)) continue;
      const property = properties.get(thread.propertyId)!;
      await read(deps, tx, orgId, repo, thread, property, settingsOf(property.id), nowIso, out);
    }
    await sendDue(deps, tx, orgId, repo, properties, settingsOf, nowIso, out);
  });
  if (out.sent + out.acknowledged > 0) await deliverOutbound(deps, orgId);
  return out;
}

/** Marks the stays whose door code waits for the online check-in (spec 10 §10.6a). */
async function waiting(
  deps: MessagingDeps,
  tx: Tx,
  orgId: string,
  threads: AutopilotThreadRow[],
): Promise<AutopilotThreadRow[]> {
  if (threads.length === 0 || !(await keepsCodes(deps, tx, orgId))) return threads;
  const states = await checkInStates(
    deps,
    tx,
    orgId,
    threads.flatMap((t) => (t.bookingId ? [t.bookingId] : [])),
  );
  return Promise.all(
    threads.map(async (t) => {
      if (!t.bookingId || !states.get(t.bookingId)?.held) return t;
      const checkIn = await checkInFor(deps, tx, orgId, t.bookingId);
      return { ...t, waits: { link: checkIn && (await checkInLink(deps, tx, orgId, checkIn)) } };
    }),
  );
}

/**
 * What it makes of a conversation. The calendar is asked only when the guest is: most
 * messages are about the Wi-Fi (spec 10 §10.5a).
 */
async function decideOn(
  deps: MessagingDeps,
  tx: Tx,
  orgId: string,
  thread: AutopilotThreadRow,
  property: AutopilotPropertyRow,
  settings: AutopilotSettings,
  nowIso: string,
): Promise<{ messageId: string; decision: AutopilotDecision } | null> {
  const at = factsAt(thread, property, nowIso);
  if (!at) return null;
  const decision = decide(at.facts, settings, autopilotPhrases);
  const asks = decision.readings.some(
    (r) => r.kind === "person" && (r.topic === "early_check_in" || r.topic === "late_check_out"),
  );
  const offers =
    asks && thread.bookingId ? await autopilotOffers(deps, tx, orgId, thread.bookingId) : null;
  return {
    messageId: at.messageId,
    decision: offers ? decide({ ...at.facts, offers }, settings, autopilotPhrases) : decision,
  };
}

/** Forms an opinion about one conversation and does what does not have to wait. */
async function read(
  deps: MessagingDeps,
  tx: Tx,
  orgId: string,
  repo: DrizzleAutopilotRepository,
  thread: AutopilotThreadRow,
  property: AutopilotPropertyRow,
  settings: AutopilotSettings,
  nowIso: string,
  out: AutopilotRun,
): Promise<void> {
  const at = await decideOn(deps, tx, orgId, thread, property, settings, nowIso);
  if (!at) return;
  const { decision } = at;
  const state = firstState(decision);
  const id = await repo.record({
    threadId: thread.id,
    propertyId: thread.propertyId,
    messageId: at.messageId,
    decision,
    topics: askedIn(decision),
    state,
    sendAfter:
      state === "waiting"
        ? new Date(Date.parse(nowIso) + settings.waitMinutes * 60_000).toISOString()
        : null,
    nowIso,
  });
  if (!id) return; // another run read it first
  out.read++;
  if (state === "held") out.held++;
  if (state === "closed") {
    out.closed++;
    await closeThread(deps, tx, orgId, thread, nowIso);
  }
  if (decision.issue) {
    // the same leak described twice is one leak
    const open = await repo.openIssueFrom(thread.id, decision.issue.category);
    const issueId = open ?? Id.next();
    if (!open) {
      await new DrizzleOperationsRepository(tx, orgId).insertIssue({
        id: issueId,
        propertyId: thread.propertyId,
        unitId: await repo.unitOf(thread.bookingId, thread.propertyId),
        reportedVia: "guest",
        severity: decision.issue.severity,
        category: decision.issue.category,
        description: decision.issue.text.slice(0, 500),
      });
      await notifyTeam(tx, orgId, nowIso, {
        kind: "guest_reported_problem",
        to: null,
        propertyId: thread.propertyId,
        params: {
          property: property.title,
          what: decision.issue.text.slice(0, 300),
          urgency: decision.issue.severity,
        },
        path: `/inbox?view=all&thread=${thread.id}`,
        dedupeKey: `issue:${issueId}`,
      });
    }
    await repo.setIssue(id, issueId);
  }
  if (decision.acknowledgement) {
    await new DrizzleMessagingRepository(tx, orgId, deps.crypto).queueGuestMessage(thread.id, {
      authorType: "automation",
      authorId: null,
      body: decision.acknowledgement,
      sentAt: nowIso,
      holding: true,
    });
    out.acknowledged++;
  }
  if (thread.bookingId && decision.arrivalTime && thread.stay?.cancelled === false) {
    await saveArrival(deps, tx, orgId, thread.bookingId, { time: decision.arrivalTime });
  }
  if (thread.bookingId && decision.left && (await repo.noteGuestLeft(thread.bookingId, nowIso))) {
    await tellCleaners(tx, orgId, thread.bookingId, property, nowIso);
  }
}

/** "Thank you!" needs no answer: off the list, and Booking.com is told so where it asks. */
async function closeThread(
  deps: MessagingDeps,
  tx: Tx,
  orgId: string,
  thread: AutopilotThreadRow,
  nowIso: string,
): Promise<void> {
  await new DrizzleMessagingRepository(tx, orgId, deps.crypto).setState(
    thread.id,
    "no_reply_needed",
    "autopilot",
    nowIso,
  );
  if (!channelCapabilities(thread.provider).noReplyNeeded) return;
  await enqueueOutbox(tx, {
    type: "thread.close",
    orgId: orgId as Id,
    aggregate: { kind: "message_thread", id: thread.id as Id },
    payload: { threadId: thread.id, reason: "no_reply_needed" },
    occurredAt: nowIso,
    dedupeKey: `thread.close:${thread.id}:autopilot:${nowIso}`,
  });
}

/** Whoever cleans after this stay hears that the place is empty. */
async function tellCleaners(
  tx: Tx,
  orgId: string,
  bookingId: string,
  property: AutopilotPropertyRow,
  nowIso: string,
): Promise<void> {
  const tasks = await rawRows<{ id: string; assignee_id: string | null }>(
    tx,
    sql`select id, assignee_id from turnover_task where departing_booking_id = ${bookingId}
        and state in ('planned', 'assigned', 'accepted') and assignee_id is not null`,
  );
  for (const t of tasks) {
    await notifyTeam(tx, orgId, nowIso, {
      kind: "guests_left",
      to: t.assignee_id,
      propertyId: property.id,
      params: { property: property.title },
      path: "/cleaner",
      dedupeKey: `left:${t.id}`,
    });
  }
}

/** Sends the answers whose waiting time is over, unless something changed while they waited. */
async function sendDue(
  deps: MessagingDeps,
  tx: Tx,
  orgId: string,
  repo: DrizzleAutopilotRepository,
  properties: ReadonlyMap<string, AutopilotPropertyRow>,
  settingsOf: (propertyId: string) => AutopilotSettings,
  nowIso: string,
  out: AutopilotRun,
): Promise<void> {
  const messages = new DrizzleMessagingRepository(tx, orgId, deps.crypto);
  const due = await repo.due(nowIso);
  const threads = new Map(
    (
      await waiting(deps, tx, orgId, await repo.threads([...new Set(due.map((d) => d.threadId))]))
    ).map((t) => [t.id, t]),
  );
  for (const d of due) {
    const thread = threads.get(d.threadId);
    const property = properties.get(d.propertyId);
    // read once more: a code may have changed, a guide been corrected, the hours be over, and
    // somebody else may have booked the night before
    const at =
      thread && property
        ? await decideOn(deps, tx, orgId, thread, property, settingsOf(d.propertyId), nowIso)
        : null;
    // a newer message has a decision of its own, and a reply made this one pointless
    if (!at || at.messageId !== d.messageId) {
      await repo.settle(d.id, ["waiting"], "passed", { nowIso });
      continue;
    }
    const last = at.decision;
    if (property!.killSwitch || last.action !== "answer" || !last.send || !last.draft) {
      // the answer may still be good; it just may not leave on its own any more
      await repo.settle(d.id, ["waiting"], "ready", { nowIso });
      continue;
    }
    if (!(await repo.settle(d.id, ["waiting"], "sent", { nowIso }))) continue;
    if (last.draft !== d.draft) await repo.setDraft(d.id, last.draft);
    const messageId = await messages.queueGuestMessage(d.threadId, {
      authorType: "automation",
      authorId: null,
      body: last.draft,
      sentAt: nowIso,
      answersAll: true,
    });
    await repo.setSentMessage(d.id, messageId);
    out.sent++;
  }
}
