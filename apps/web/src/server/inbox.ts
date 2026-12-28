import { channelCapabilities, Id, promotionalWarnings, type AutomationTrigger } from "@pms/core";
import {
  DrizzleMessagingRepository,
  enqueueOutbox,
  rawRows,
  sql,
  type ThreadDetail,
} from "@pms/db";
import type { StayOfferDeps } from "@pms/jobs";
import type { ActorCtx } from "./with-permission";
import { container } from "./container";
import { HttpProblem } from "./errors";

export const PROVIDER_LABELS: Record<string, string> = {
  booking_com: "Booking.com",
  airbnb: "Airbnb",
  expedia: "Expedia",
  direct: "Direct",
};
export const providerLabel = (p: string): string => PROVIDER_LABELS[p] ?? p;

export const TRIGGERS: AutomationTrigger[] = [
  "booking_confirmed",
  "before_arrival",
  "access_window",
  "checked_in",
  "after_arrival",
  "mid_stay",
  "before_departure",
  "checkout_day",
  "after_departure",
  "inquiry_received",
  "message_outside_hours",
  "booking_cancelled",
];

export async function messaging(ctx: ActorCtx): Promise<DrizzleMessagingRepository> {
  const c = await container();
  return new DrizzleMessagingRepository(ctx.tx, ctx.orgId, c.crypto);
}

/** Every thread action names its property in the form; the handler checks the thread really lives there. */
export async function assertThreadInProperty(
  ctx: ActorCtx,
  threadId: string,
  propertyId: string,
): Promise<{
  id: string;
  propertyId: string;
  providerThreadId: string;
  provider: string;
  state: string;
}> {
  const t = await (await messaging(ctx)).thread(threadId);
  if (!t || t.propertyId !== propertyId)
    throw new HttpProblem(404, "not_found", "Thread not found in this property");
  return t;
}

/** The console queues; the worker (or the test drain) delivers. Never a provider call inside the transaction (ADR-0007). */
export async function queueDelivery(ctx: ActorCtx, messageId: string): Promise<void> {
  await enqueueOutbox(ctx.tx, {
    type: "message.deliver",
    orgId: ctx.orgId as Id,
    aggregate: { kind: "message", id: messageId as Id },
    payload: { messageId },
    occurredAt: new Date().toISOString(),
    dedupeKey: `message.deliver:${messageId}`,
  });
}

export async function queueThreadClose(
  ctx: ActorCtx,
  threadId: string,
  reason: "resolved" | "no_reply_needed",
): Promise<void> {
  await enqueueOutbox(ctx.tx, {
    type: "thread.close",
    orgId: ctx.orgId as Id,
    aggregate: { kind: "message_thread", id: threadId as Id },
    payload: { threadId, reason },
    occurredAt: new Date().toISOString(),
    dedupeKey: `thread.close:${threadId}:${reason}:${String(Date.now())}`,
  });
}

export function capabilitiesFor(detail: ThreadDetail) {
  const caps = channelCapabilities(detail.provider);
  // a thread the provider has not opened yet (automation wrote first) cannot be closed there
  const placeholder = detail.providerThreadId.startsWith("booking:");
  return {
    ...caps,
    closeThread: caps.closeThread && !placeholder,
    noReplyNeeded: caps.noReplyNeeded && !placeholder,
  };
}

export async function currentUserName(ctx: ActorCtx): Promise<string> {
  const [u] = await rawRows<{ name: string }>(
    ctx.tx,
    sql`select name from "user" where id = ${ctx.userId}`,
  );
  return u?.name ?? "Staff";
}

export async function currentUserEmail(ctx: ActorCtx): Promise<string | null> {
  const [u] = await rawRows<{ email: string }>(
    ctx.tx,
    sql`select email from "user" where id = ${ctx.userId}`,
  );
  return u?.email ?? null;
}

/** What fills a template with real values: the clock, the key and our own address. */
export async function templateDeps(): Promise<StayOfferDeps> {
  const { clock, crypto, config, payments } = await container();
  return { clock, crypto, payments, appUrl: config.NEXT_PUBLIC_APP_URL };
}

/** A rule's message edited beside the rule: when the body changed, the template is saved with it. */
export async function saveTemplateBody(
  repo: DrizzleMessagingRepository,
  templateId: string,
  body: FormDataEntryValue | null,
  userId: string,
): Promise<void> {
  const text = typeof body === "string" ? body.trim() : "";
  if (!text) return;
  const tpl = (await repo.listTemplates()).find((x) => x.id === templateId);
  if (!tpl || tpl.body.trim() === text) return;
  await repo.saveTemplate({
    id: tpl.id,
    name: tpl.name,
    category: tpl.category,
    locale: tpl.locale,
    channelScope: tpl.channelScope ?? null,
    body: text,
    warnings: promotionalWarnings(text),
    createdBy: userId,
  });
}
