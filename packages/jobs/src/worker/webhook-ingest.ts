import {
  asSystem,
  DrizzleChannelRepository,
  enqueueCoalesced,
  enqueueOutbox,
  markWebhook,
  rawRows,
  readInboundWebhook,
  sql,
  type Db,
  type Tx,
} from "@pms/db";
import {
  describeChannelEvent,
  Id,
  transition,
  webhookKind,
  type Clock,
  type DomainEvent,
  type WebhookKind,
} from "@pms/core";
import type { Logger } from "@pms/runtime";
import { changedElsewhere } from "./reported-changes.js";

/** What a channel's state was longer ago is no news: the health poll has read it every five minutes. */
const NEWS_FOR_MS = 24 * 3_600_000;

/** What a notice makes us fetch (docs: Webhook Collection); the 2-minute poll makes it exact (CXMSG-2). */
const PULLS: Partial<Record<WebhookKind, string>> = {
  booking: "booking.pull",
  message: "message.sync",
  request: "requests.sync",
  review: "review.sync",
};

/**
 * webhook.ingest: a webhook is a trigger, not truth (spec 04 §4.4). A booking event queues a feed
 * pull for the property, an `ari` event that says something else than we do a comparison;
 * everything else is recorded and counted (HOOK-4). What arrives while a pull still waits shares it,
 * what arrives later gets its own (`enqueueCoalesced`); the changes reported in one minute share a
 * comparison at the end of it (`untilMinuteEnds`).
 */
export async function processWebhook(
  { db, clock, log }: { db: Db; clock: Clock; log: Logger },
  event: DomainEvent,
): Promise<WebhookKind> {
  const p = { ...(event.payload as WebhookNews), at: event.occurredAt };
  const isNews = clock.now().epochMilliseconds - Date.parse(event.occurredAt) <= NEWS_FOR_MS;
  return asSystem(db, event.orgId, async (tx) => {
    const toProperty = {
      orgId: event.orgId,
      aggregate: { kind: "property", id: p.propertyId as Id },
      payload: { orgId: event.orgId, propertyId: p.propertyId, reason: "webhook" },
      occurredAt: event.occurredAt,
    };
    const kind = webhookKind(p.event);
    const pull = PULLS[kind];
    if (pull) await enqueueCoalesced(tx, { ...toProperty, type: pull });
    else if (kind === "ari") {
      const minute = Math.floor(Date.parse(p.at) / 60_000);
      if (await changedElsewhere(tx, { ...p, receivedAt: p.at }))
        await enqueueOutbox(tx, {
          ...toProperty,
          type: "ari.reconcile",
          dedupeKey: `ari.reconcile:${p.propertyId}:${String(minute)}`,
        });
    } else if (isNews && (kind === "channel" || kind === "sync"))
      await recordChannelStateEvent(tx, event.orgId, p);
    // the one webhook whose payload is the news: the date, and which connection
    else if (isNews && kind === "removal") await recordRemovalWarning(tx, event.orgId, p);
    await markWebhook(tx, p.webhookId, "processed");
    log.debug({ event: p.event, propertyId: p.propertyId, kind }, "webhook.ingest");
    return kind;
  });
}

interface WebhookNews {
  webhookId: string;
  propertyId: string;
  event: string;
}
/** With when it came: that is when it happened, also when the queue was slow. */
type Dated = WebhookNews & { at: string };

async function recordRemovalWarning(tx: Tx, orgId: string, p: Dated): Promise<void> {
  const stored = await readInboundWebhook(tx, p.webhookId);
  const body = (stored?.payload.payload ?? {}) as Record<string, unknown>;
  const removalDate = typeof body.removal_date === "string" ? body.removal_date : null;
  const ch = new DrizzleChannelRepository(tx, orgId);
  const [prop] = await rawRows<{ title: string }>(
    tx,
    sql`select title from property where id = ${p.propertyId}`,
  );
  const channelId = typeof body.channel_id === "string" ? body.channel_id : null;
  const conn = channelId
    ? (await ch.listConnections(p.propertyId)).find((c) => c.channexChannelId === channelId)
    : undefined;
  if (p.event === "channel_removal_warning") {
    if (conn) await ch.updateConnection(conn.id, { expectedRemovalDate: removalDate });
  } else {
    await tx.execute(
      sql`update property set expected_removal_date = ${removalDate} where id = ${p.propertyId}`,
    );
  }
  const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
  const alert = describeChannelEvent(p.event, {
    propertyTitle: prop?.title ?? text(body.property_name) ?? "",
    channelTitle: text(body.channel_name) ?? text(body.channel) ?? conn?.adapterCode ?? "Channex",
    ...(removalDate ? { deadline: removalDate } : {}),
  });
  await ch.insertEvent({
    id: Id.next(),
    connectionId: conn?.id ?? null,
    propertyId: p.propertyId,
    type: p.event,
    severity: alert.severity,
    message: `${alert.title}. ${alert.consequence} ${alert.action}`,
    payload: { removalDate, daysLeft: body.days_left ?? null, channelId },
    occurredAt: p.at,
  });
}

/**
 * `activate_channel` / `deactivate_channel`: the connection's state as the provider now holds it
 * (spec 05 §5.5: refresh the state, audit who changed it). `sync_error`: a channel-side rejection,
 * kept as an event so the health board names it.
 */
async function recordChannelStateEvent(tx: Tx, orgId: string, p: Dated): Promise<void> {
  const stored = await readInboundWebhook(tx, p.webhookId);
  const body = (stored?.payload.payload ?? {}) as Record<string, unknown>;
  const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
  const ch = new DrizzleChannelRepository(tx, orgId);
  const channelId = text(body.channel_id);
  const conn = channelId
    ? (await ch.listConnections(p.propertyId)).find((c) => c.channexChannelId === channelId)
    : undefined;
  if (!conn) return;
  const ctx = {
    propertyTitle: conn.propertyTitle,
    channelTitle: text(body.channel_name) ?? text(body.title) ?? conn.adapterCode,
  };
  if (webhookKind(p.event) === "sync") {
    // the docs give no payload example for sync_warning and rate_error: the same fields are read as
    // for sync_error and missing ones stay null
    const detail = text(body.error_type) ?? text(body.message) ?? text(body.error);
    const alert = describeChannelEvent(p.event, { ...ctx, ...(detail ? { detail } : {}) });
    await ch.insertEvent({
      id: Id.next(),
      connectionId: conn.id,
      propertyId: p.propertyId,
      type: p.event,
      severity: alert.severity,
      message: `${alert.title}. ${alert.consequence} ${alert.action}`,
      payload: { errorType: body.error_type ?? null, logId: body.log_id ?? null },
      occurredAt: p.at,
    });
    return;
  }
  if (
    p.event === "deactivate_channel" ||
    p.event === "disconnect_channel" ||
    p.event === "disconnect_listing"
  ) {
    // deactivate_channel echoes our own pause/remove; disconnect_* is always the provider's doing
    // (an automatic rule or a user in Channex) and a P1 (spec 05 §5.5.3)
    if (p.event === "deactivate_channel" && !conn.isActive && conn.state !== "active") return;
    const type = p.event === "deactivate_channel" ? "disconnect_channel" : p.event;
    const alert = describeChannelEvent(type, ctx);
    const next = transition(conn.state, "provider_error");
    await ch.updateConnection(conn.id, {
      isActive: false,
      ...(next.ok ? { state: next.value } : {}),
      lastError:
        p.event === "disconnect_listing"
          ? "Listing disconnected on Airbnb"
          : "Deactivated on the channel manager",
    });
    await ch.insertEvent({
      id: Id.next(),
      connectionId: conn.id,
      propertyId: p.propertyId,
      type,
      severity: alert.severity,
      message: `${alert.title}. ${alert.consequence} ${alert.action}`,
      payload: { source: "webhook", event: p.event, listingId: body.listing_id ?? null },
      occurredAt: p.at,
    });
    return;
  }
  // activate_channel: the provider switched it on (from its own screen, or our activation echoed)
  if (!conn.isActive) {
    const next = transition(conn.state, conn.state === "paused" ? "resumed" : "recovered");
    await ch.updateConnection(conn.id, {
      isActive: true,
      ...(next.ok ? { state: next.value } : {}),
      lastError: null,
    });
  }
}
