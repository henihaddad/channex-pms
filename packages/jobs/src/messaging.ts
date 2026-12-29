import {
  assertSendable,
  AuthorizationError,
  channelCapabilities,
  describeChannelEvent,
  Id,
  interpolate,
  medianFirstResponseMinutes,
  answeredWithin,
  outcomeOf,
  ProviderError,
  requestOutcome,
  ThrottleError,
  TransientError,
  writtenByMail,
  type Clock,
  type ConnectivityProvider,
  type Crypto,
  type Mailer,
  type SlaTargets,
  type ThreadPage,
  type LiveFeedEvent,
  type LiveFeedResolution,
} from "@pms/core";
import {
  asSystem,
  DrizzleChannelRepository,
  DrizzleMessagingRepository,
  rawRows,
  sql,
  withoutTenant,
  type QueuedOutbound,
  type Db,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { guestLetterFor } from "./guest-mail.js";

export interface MessagingDeps {
  db: Db;
  provider: ConnectivityProvider;
  clock: Clock;
  crypto: Crypto;
  log: Logger;
  /** `direct` threads (staff bookings, the booking engine) go out over our own mail. */
  mailer?: Mailer;
  /** Public base URL: a guest who gets such a mail answers on their own page. */
  appUrl?: string;
  sla?: SlaTargets;
}

const MAX_ATTEMPTS = 5;
/** Re-read a little before the cursor: provider clocks and ours disagree by seconds. */
const CURSOR_SLACK_MS = 5 * 60_000;
/** An answer given on Airbnb in the last minute is read before the request counts as unanswered. */
const LAPSE_SLACK_MS = 10 * 60_000;
/** By then the queue has given up on carrying an answer to Airbnb. */
const UNDELIVERED_MS = 10 * 60_000;

const isoBefore = (iso: string, ms: number): string => new Date(Date.parse(iso) - ms).toISOString();

const repoFor = (deps: MessagingDeps, tx: Tx, orgId: string) =>
  new DrizzleMessagingRepository(tx, orgId, deps.crypto);

/** Properties whose threads and reviews we mirror: provisioned on the provider and not archived. */
export async function messagingProperties(
  db: Db,
  orgId?: string,
): Promise<Array<{ orgId: string; propertyId: string; remoteId: string }>> {
  const rows = await withoutTenant(db, (tx) =>
    rawRows<{ org_id: string; id: string; remote: string }>(
      tx,
      sql`select org_id, id, channex_property_id as remote from property
          where archived_at is null and channex_property_id is not null and state in ('syncing', 'live')
          ${orgId ? sql`and org_id = ${orgId}` : sql``}`,
    ),
  );
  return rows.map((r) => ({ orgId: r.org_id, propertyId: r.id, remoteId: r.remote }));
}

/**
 * CXMSG-2/3: pull every thread changed since our cursor and upsert it. A
 * `message` webhook only triggers this; the 2-minute poll makes it exact.
 * The provider call happens outside the tenant transaction (ADR-0007).
 */
export async function syncThreads(
  deps: MessagingDeps,
  job: { orgId: string; propertyId: string },
): Promise<{ threads: number; newInbound: number }> {
  const [prop] = await withoutTenant(deps.db, (tx) =>
    rawRows<{ remote: string | null }>(
      tx,
      sql`select channex_property_id as remote from property where id = ${job.propertyId} and org_id = ${job.orgId}`,
    ),
  );
  if (!prop?.remote) return { threads: 0, newInbound: 0 };
  const cursor = await asSystem(deps.db, job.orgId, (tx) =>
    repoFor(deps, tx, job.orgId).syncCursor(job.propertyId),
  );
  const updatedSince = cursor
    ? new Date(Date.parse(cursor) - CURSOR_SLACK_MS).toISOString()
    : undefined;
  const threads: ThreadPage["threads"] = [];
  let page: string | undefined;
  do {
    const res = await deps.provider.listThreads(
      {
        propertyId: prop.remote,
        ...(updatedSince ? { updatedSince } : {}),
        ...(page ? { cursor: page } : {}),
      },
      { dedupeKey: `threads.list:${job.propertyId}:${String(Date.now())}`, requestId: Id.next() },
    );
    threads.push(...res.threads);
    page = res.nextCursor;
  } while (page);
  const now = deps.clock.now().toString();
  let newInbound = 0;
  await asSystem(deps.db, job.orgId, async (tx) => {
    const repo = repoFor(deps, tx, job.orgId);
    for (const t of threads) {
      const r = await repo.upsertFromProvider(job.propertyId, t, now, deps.sla);
      newInbound += r.newInbound;
    }
    if (!updatedSince) await repo.giveUpLooseFiles(job.propertyId);
  });
  if (newInbound > 0)
    deps.log.info({ propertyId: job.propertyId, newInbound }, "messages.sync.inbound");
  return { threads: threads.length, newInbound };
}

/** The 2-minute poll (HOOK-6 for messages): every mirrored property. */
export async function pollThreads(
  deps: MessagingDeps,
  orgId?: string,
): Promise<{ properties: number; newInbound: number }> {
  let newInbound = 0;
  const props = await messagingProperties(deps.db, orgId);
  for (const p of props) {
    try {
      newInbound += (await syncThreads(deps, p)).newInbound;
      await closeMessagesAppGap(deps, p);
    } catch (e) {
      deps.log.warn(
        { propertyId: p.propertyId, err: e instanceof Error ? e.message : String(e) },
        "messages.sync.failed",
      );
      if (e instanceof AuthorizationError) await recordMessagesAppGap(deps, p);
    }
  }
  return { properties: props.length, newInbound };
}

const MESSAGES_APP_MISSING = "messages_app_missing";

/**
 * CXMSG-1: Channex answers 403 on the threads list while the property has no
 * Messages application installed. One open event names the gap and its remedy
 * on the inbox; it closes itself on the first successful sync.
 */
async function recordMessagesAppGap(
  deps: MessagingDeps,
  p: { orgId: string; propertyId: string },
): Promise<void> {
  await asSystem(deps.db, p.orgId, async (tx) => {
    const ch = new DrizzleChannelRepository(tx, p.orgId);
    const open = await ch.listEvents({ propertyId: p.propertyId, openOnly: true, limit: 50 });
    if (open.some((e) => e.type === MESSAGES_APP_MISSING)) return;
    const [row] = await rawRows<{ title: string }>(
      tx,
      sql`select title from property where id = ${p.propertyId}`,
    );
    const alert = describeChannelEvent(MESSAGES_APP_MISSING, {
      propertyTitle: row?.title ?? p.propertyId,
      channelTitle: "Channex",
    });
    await ch.insertEvent({
      id: Id.next(),
      connectionId: null,
      propertyId: p.propertyId,
      type: MESSAGES_APP_MISSING,
      severity: alert.severity,
      message: `${alert.title}. ${alert.consequence} ${alert.action}`,
      occurredAt: deps.clock.now().toString(),
    });
  });
}

async function closeMessagesAppGap(
  deps: MessagingDeps,
  p: { orgId: string; propertyId: string },
): Promise<void> {
  await asSystem(deps.db, p.orgId, (tx) =>
    tx.execute(
      sql`update channel_event set acknowledged_at = now() where property_id = ${p.propertyId} and type = ${MESSAGES_APP_MISSING} and acknowledged_at is null`,
    ),
  );
}

export async function syncReviews(
  deps: MessagingDeps,
  job: { orgId: string; propertyId: string },
): Promise<{ reviews: number; created: number }> {
  const [prop] = await withoutTenant(deps.db, (tx) =>
    rawRows<{ remote: string | null; since: string | null }>(
      tx,
      sql`select p.channex_property_id as remote, (select max(inserted_at)::text from review r where r.property_id = p.id) as since
          from property p where p.id = ${job.propertyId} and p.org_id = ${job.orgId}`,
    ),
  );
  if (!prop?.remote) return { reviews: 0, created: 0 };
  const since = prop.since
    ? new Date(Date.parse(prop.since) - CURSOR_SLACK_MS).toISOString()
    : undefined;
  const page = await deps.provider.listReviews(
    { propertyId: prop.remote, ...(since ? { since } : {}) },
    { dedupeKey: `reviews.list:${job.propertyId}:${String(Date.now())}`, requestId: Id.next() },
  );
  let created = 0;
  await asSystem(deps.db, job.orgId, async (tx) => {
    const repo = repoFor(deps, tx, job.orgId);
    const now = deps.clock.now().toString();
    for (const r of page.reviews) if (await repo.upsertReview(job.propertyId, r, now)) created++;
  });
  return { reviews: page.reviews.length, created };
}

/**
 * Airbnb booking requests (spec 09 §9.12): pull the live feed since our cursor and mirror the
 * inquiries, reservation requests and alteration requests, including decisions made on Airbnb.
 */
export async function syncRequests(
  deps: MessagingDeps,
  job: { orgId: string; propertyId: string },
): Promise<{ requests: number; created: number }> {
  const [prop] = await withoutTenant(deps.db, (tx) =>
    rawRows<{ remote: string | null }>(
      tx,
      sql`select channex_property_id as remote from property where id = ${job.propertyId} and org_id = ${job.orgId}`,
    ),
  );
  if (!prop?.remote) return { requests: 0, created: 0 };
  const cursor = await asSystem(deps.db, job.orgId, (tx) =>
    repoFor(deps, tx, job.orgId).requestCursor(job.propertyId),
  );
  // open requests are re-read every time: a decision on Airbnb, or the window closing, has to land here
  const [oldestOpen] = await asSystem(deps.db, job.orgId, (tx) =>
    rawRows<{ at: string | null }>(
      tx,
      sql`select min(provider_inserted_at)::text as at from booking_request where property_id = ${job.propertyId} and state = 'open'`,
    ),
  );
  const sinceCandidates = [cursor, oldestOpen?.at].filter((x): x is string => !!x);
  const since = sinceCandidates.length
    ? new Date(
        Math.min(...sinceCandidates.map((x) => Date.parse(x))) - CURSOR_SLACK_MS,
      ).toISOString()
    : undefined;
  const events: LiveFeedEvent[] = [];
  let page: string | undefined;
  do {
    const res = await deps.provider.listLiveFeed(
      { propertyId: prop.remote, ...(since ? { since } : {}), ...(page ? { cursor: page } : {}) },
      { dedupeKey: `live_feed.list:${job.propertyId}:${String(Date.now())}`, requestId: Id.next() },
    );
    events.push(...res.events);
    page = res.nextCursor;
  } while (page);
  let created = 0;
  const now = deps.clock.now().toString();
  await asSystem(deps.db, job.orgId, async (tx) => {
    const repo = repoFor(deps, tx, job.orgId);
    for (const e of events) if (await repo.upsertRequest(job.propertyId, e, now)) created++;
    await repo.lapseRequests(job.propertyId, isoBefore(now, LAPSE_SLACK_MS), now);
  });
  // an answer the queue gave up on: Airbnb may still take it, or say why not
  const waiting = await asSystem(deps.db, job.orgId, (tx) =>
    repoFor(deps, tx, job.orgId).undeliveredRequests(
      job.propertyId,
      isoBefore(now, UNDELIVERED_MS),
    ),
  );
  for (const id of waiting) await deliverRequestDecision(deps, job.orgId, id);
  return { requests: events.length, created };
}

/** The 2-minute poll for booking requests; the webhooks are the trigger, this is the truth. */
export async function pollRequests(
  deps: MessagingDeps,
  orgId?: string,
): Promise<{ properties: number; created: number }> {
  let created = 0;
  const props = await messagingProperties(deps.db, orgId);
  for (const p of props) {
    try {
      created += (await syncRequests(deps, p)).created;
    } catch (e) {
      deps.log.warn(
        { propertyId: p.propertyId, err: e instanceof Error ? e.message : String(e) },
        "requests.sync.failed",
      );
    }
  }
  return { properties: props.length, created };
}

/**
 * Answer a request. The provider call happens outside any transaction (ADR-0007) and the
 * decision is final on the OTA's side; ours is recorded with who made it. What Airbnb answers is
 * what happened: when somebody decided there first, their decision stands and not ours. An answer
 * it will not take, however often it is sent, puts the request back for another one.
 */
export async function resolveRequest(
  deps: MessagingDeps,
  orgId: string,
  requestId: string,
  resolution: LiveFeedResolution,
  actor: { userId: string | null },
): Promise<{ state: string }> {
  const r = await asSystem(deps.db, orgId, (tx) => repoFor(deps, tx, orgId).request(requestId));
  if (!r) throw new Error("request not found");
  if (r.state !== "open" && r.state !== "deciding") return { state: r.state };
  if (r.kind !== resolution.kind) throw new Error("resolution does not match the request");
  const asked = outcomeOf(resolution);
  let remote: LiveFeedEvent;
  try {
    remote = await deps.provider.resolveLiveFeedEvent({ id: r.providerEventId }, resolution, {
      dedupeKey: `live_feed.resolve:${requestId}:${asked}`,
      requestId: Id.next(),
    });
  } catch (e) {
    if (!(e instanceof ProviderError) || e.retryable) throw e;
    deps.log.warn({ requestId, err: e.message }, "requests.answer.refused");
    await asSystem(deps.db, orgId, (tx) =>
      repoFor(deps, tx, orgId).reopenRequest(requestId, {
        refused: e.message,
        nowIso: deps.clock.now().toString(),
      }),
    );
    return { state: "open" };
  }
  const told = requestOutcome(remote.resolution);
  const state = told === "resolved_elsewhere" ? asked : told;
  const now = deps.clock.now().toString();
  await asSystem(deps.db, orgId, (tx) =>
    repoFor(deps, tx, orgId).markRequestResolved(requestId, {
      state,
      resolution:
        state === asked
          ? { ...resolution, remote: remote.resolution ?? remote.status ?? null }
          : { remote: remote.resolution ?? remote.status ?? null },
      byUserId: state === asked ? actor.userId : null,
      nowIso: now,
    }),
  );
  return { state };
}

/**
 * Carry a decision the console recorded (`deciding`) to the OTA: the `request.resolve`
 * outbox event, retried by the queue until Airbnb has it.
 */
export async function deliverRequestDecision(
  deps: MessagingDeps,
  orgId: string,
  requestId: string,
): Promise<{ state: string }> {
  const r = await asSystem(deps.db, orgId, (tx) => repoFor(deps, tx, orgId).request(requestId));
  if (!r) throw new Error("request not found");
  if (r.state !== "deciding") return { state: r.state };
  const { remote: _remote, ...resolution } = r.resolution ?? {};
  return resolveRequest(deps, orgId, requestId, resolution as unknown as LiveFeedResolution, {
    userId: r.resolvedBy,
  });
}

export async function pollReviews(deps: MessagingDeps, orgId?: string): Promise<number> {
  let created = 0;
  for (const p of await messagingProperties(deps.db, orgId)) {
    try {
      created += (await syncReviews(deps, p)).created;
    } catch (e) {
      deps.log.warn(
        { propertyId: p.propertyId, err: e instanceof Error ? e.message : String(e) },
        "reviews.sync.failed",
      );
    }
  }
  return created;
}

/**
 * What waits to be sent. A message that was tried before may have reached the guest while its answer
 * got lost: the channel is asked first, and what it has already is not sent a second time.
 */
async function messagesToSend(deps: MessagingDeps, orgId: string): Promise<QueuedOutbound[]> {
  const read = () =>
    asSystem(deps.db, orgId, (tx) =>
      repoFor(deps, tx, orgId).queuedOutbound(deps.clock.now().toString()),
    );
  const waiting = await read();
  const unsure = new Set(
    waiting.filter((m) => m.attempts > 0 && !writtenByMail(m.provider)).map((m) => m.propertyId),
  );
  for (const propertyId of unsure) {
    try {
      await syncThreads(deps, { orgId, propertyId });
    } catch (e) {
      deps.log.warn(
        { propertyId, err: e instanceof Error ? e.message : String(e) },
        "message.deliver.look_first",
      );
    }
  }
  return unsure.size > 0 ? read() : waiting;
}

/**
 * CXMSG-4: deliver queued guest messages and review responses. Only rows the
 * repository selected as guest messages get here, and `assertSendable` checks
 * the shape again: an internal note has no path to a provider (MSG-6). A failed
 * send is rendered as failed, never as delivered.
 */
export async function deliverOutbound(
  deps: MessagingDeps,
  orgId: string,
): Promise<{ sent: number; failed: number; retried: number }> {
  const nowIso = (): string => deps.clock.now().toString();
  const queued = await messagesToSend(deps, orgId);
  const responses = await asSystem(deps.db, orgId, (tx) =>
    repoFor(deps, tx, orgId).queuedReviewResponses(),
  );
  const guestReviews = await asSystem(deps.db, orgId, (tx) =>
    repoFor(deps, tx, orgId).queuedGuestReviews(),
  );
  const out = { sent: 0, failed: 0, retried: 0 };
  for (const m of queued) {
    // two deliveries can be under way at once: whoever takes it in hand is the one to send it
    const mine = await asSystem(deps.db, orgId, (tx) =>
      repoFor(deps, tx, orgId).takeForDelivery(m.id, nowIso()),
    );
    if (!mine) continue;
    const entry = assertSendable({
      kind: "guest_message",
      threadId: m.threadId,
      direction: "outbound",
      authorType: "staff",
      authorId: null,
      body: m.body,
      sentAt: deps.clock.now().toString(),
      providerMessageId: null,
      deliveryState: "queued",
    });
    let providerMessageId: string | undefined;
    let error: string | undefined;
    let retryable = false;
    try {
      if (writtenByMail(m.provider)) {
        if (!deps.mailer) throw new Error("no mail transport");
        const letter =
          m.bookingId === null
            ? null
            : await asSystem(deps.db, orgId, (tx) => guestLetterFor(deps, tx, orgId, m.bookingId!));
        if (!letter) throw new Error("guest has no email address");
        await deps.mailer.send(letter.mail("guest_message", { body: entry.body }));
        providerMessageId = `mail:${m.id}`;
      } else {
        const ref = await deps.provider.sendMessage(
          {
            threadId: m.providerThreadId,
            body: entry.body,
            ...(m.attachmentProviderRefs.length ? { attachmentIds: m.attachmentProviderRefs } : {}),
          },
          { dedupeKey: `message.send:${m.id}`, requestId: Id.next() },
        );
        providerMessageId = ref.id;
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      retryable =
        (e instanceof TransientError || e instanceof ThrottleError) &&
        m.attempts + 1 < MAX_ATTEMPTS;
    }
    await asSystem(deps.db, orgId, async (tx) => {
      const repo = repoFor(deps, tx, orgId);
      if (providerMessageId !== undefined) {
        await repo.markDelivery(m.id, "sent", { providerMessageId });
        out.sent++;
      } else if (retryable) {
        await repo.markDelivery(m.id, "queued", { error: error ?? "retry" });
        out.retried++;
      } else {
        await repo.markDelivery(m.id, "failed", { error: error ?? "failed" });
        out.failed++;
        deps.log.warn({ messageId: m.id, error }, "message.deliver.failed");
      }
    });
  }
  for (const r of responses) {
    let error: string | undefined;
    let retryable = false;
    try {
      await deps.provider.respondToReview({ id: r.providerReviewId }, r.body, {
        dedupeKey: `review.respond:${r.id}`,
        requestId: Id.next(),
      });
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      retryable =
        (e instanceof TransientError || e instanceof ThrottleError) &&
        r.attempts + 1 < MAX_ATTEMPTS;
    }
    await asSystem(deps.db, orgId, (tx) =>
      repoFor(deps, tx, orgId).markReviewResponse(
        r.id,
        error === undefined ? "sent" : retryable ? "queued" : "failed",
        error,
      ),
    );
    if (error === undefined) out.sent++;
    else if (retryable) out.retried++;
    else out.failed++;
  }
  // Airbnb: the host's review of the guest; a transient failure stays queued for the next pass
  for (const g of guestReviews) {
    let error: string | undefined;
    let retryable = false;
    try {
      await deps.provider.reviewGuest({ id: g.providerReviewId }, g.review, {
        dedupeKey: `review.guest_review:${g.id}`,
        requestId: Id.next(),
      });
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      retryable = e instanceof TransientError || e instanceof ThrottleError;
      if (!retryable) deps.log.warn({ reviewId: g.id, error }, "review.guest_review.failed");
    }
    await asSystem(deps.db, orgId, (tx) =>
      repoFor(deps, tx, orgId).markGuestReview(
        g.id,
        error === undefined ? "sent" : retryable ? "queued" : "failed",
        deps.clock.now().toString(),
      ),
    );
    if (error === undefined) out.sent++;
    else if (retryable) out.retried++;
    else out.failed++;
  }
  return out;
}

/** Closing a thread (resolved or Booking.com "no reply needed") reaches the provider where it supports it. */
export async function closeThreadRemote(
  deps: MessagingDeps,
  orgId: string,
  threadId: string,
  reason: "resolved" | "no_reply_needed",
): Promise<boolean> {
  const t = await asSystem(deps.db, orgId, (tx) => repoFor(deps, tx, orgId).thread(threadId));
  if (!t || writtenByMail(t.provider) || t.providerThreadId.startsWith("booking:")) return false;
  if (!channelCapabilities(t.provider).closeThread) return false;
  await deps.provider.closeThread({ id: t.providerThreadId }, reason, {
    dedupeKey: `thread.close:${threadId}:${reason}`,
    requestId: Id.next(),
  });
  return true;
}

/** A saved reply as this guest would read it, and what it lacks. */
export async function renderTemplate(
  tx: Tx,
  orgId: string,
  crypto: Crypto,
  templateId: string,
  bookingId: string | null,
): Promise<{ text: string; missing: string[]; templateName: string } | null> {
  const repo = new DrizzleMessagingRepository(tx, orgId, crypto);
  const tpl = await repo.template(templateId);
  if (!tpl) return null;
  const ctx = bookingId ? await repo.templateContext(bookingId) : null;
  const rendered = interpolate(
    tpl.body,
    ctx ?? { guest: { first_name: "" }, property: { name: "" } },
    tpl.locale,
  );
  return { text: rendered.text, missing: rendered.missing, templateName: tpl.name };
}

interface Replies {
  median: number | null;
  n: number;
}
export interface FirstResponseKpi {
  overall: number | null;
  /** The share of guests' messages answered within an hour and within a day, 0 to 1. */
  withinHour: number | null;
  withinDay: number | null;
  /** How many guests still wait for an answer, and how many of them for more than a day. */
  waiting: number;
  waitingLong: number;
  byProperty: Array<Replies & { propertyId: string; title: string }>;
  byChannel: Array<Replies & { provider: string }>;
  /** Nobody's id: answered automatically, or by somebody in the channel's own app. */
  byAgent: Array<Replies & { agentId: string | null; name: string | null; automatic: boolean }>;
}

/** Median first response time per property, channel and person (spec 09 §9.9), the slowest first. */
export async function firstResponseKpi(
  tx: Tx,
  orgId: string,
  crypto: Crypto,
  asked: {
    sinceIso: string;
    nowIso: string;
    /** Up to here and one place only, for a report over some days. */
    beforeIso?: string;
    propertyId?: string | null;
  },
): Promise<FirstResponseKpi> {
  const { nowIso } = asked;
  const before = asked.beforeIso === undefined ? Infinity : Date.parse(asked.beforeIso);
  const pairs = (
    await new DrizzleMessagingRepository(tx, orgId, crypto).firstResponsePairs(asked.sinceIso)
  ).filter(
    (p) =>
      Date.parse(p.inboundAt) < before && (!asked.propertyId || p.propertyId === asked.propertyId),
  );
  type Pair = (typeof pairs)[number];
  const answered = pairs.filter((p) => p.repliedAt !== null);
  const group = <T>(key: (p: Pair) => string, of: (p: Pair) => T): Array<Replies & T> => {
    const m = new Map<string, Pair[]>();
    for (const p of answered) m.set(key(p), [...(m.get(key(p)) ?? []), p]);
    return [...m.values()]
      .map((ps) => ({ ...of(ps[0]!), median: medianFirstResponseMinutes(ps), n: ps.length }))
      .sort((a, b) => (b.median ?? 0) - (a.median ?? 0) || b.n - a.n);
  };
  const waiting = pairs.filter((p) => p.repliedAt === null);
  return {
    overall: medianFirstResponseMinutes(pairs),
    withinHour: answeredWithin(pairs, 60, nowIso),
    withinDay: answeredWithin(pairs, 1440, nowIso),
    waiting: waiting.length,
    waitingLong: waiting.filter((p) => Date.parse(nowIso) - Date.parse(p.inboundAt) > 86_400_000)
      .length,
    byProperty: group(
      (p) => p.propertyId,
      (p) => ({ propertyId: p.propertyId, title: p.propertyTitle }),
    ),
    byChannel: group(
      (p) => p.provider,
      (p) => ({ provider: p.provider }),
    ),
    byAgent: group(
      (p) => (p.automatic ? "automatic" : (p.agentId ?? "app")),
      (p) => ({ agentId: p.agentId, name: p.agentName, automatic: p.automatic }),
    ),
  };
}
