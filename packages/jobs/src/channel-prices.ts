import {
  AuthorizationError,
  describeChannelEvent,
  Id,
  markupDue,
  ValidationError,
  type ChannelMarkup,
  type MarkupProblem,
} from "@pms/core";
import {
  asSystem,
  DrizzleChannelPriceRepository,
  DrizzleChannelRepository,
  DrizzlePropertyRepository,
  enqueueOutbox,
  rawRows,
  sql,
  withoutTenant,
  type ChannelPriceConnection,
  type Tx,
} from "@pms/db";
import type { ChannelDeps } from "./channels.js";
import { takesPrices } from "./channel-markup.js";
import { eachOrg } from "./each-org.js";
import type { Lease } from "./worker/lease.js";

export interface ChannelPriceDeps extends ChannelDeps {
  /** One writer per provider channel: its mapping set is read and sent back whole. */
  lease?: Lease;
}

/**
 * Ask for the markups to be sent soon. The event is a nudge and carries no number: the job
 * compares what is wanted with what the connection has, so a lost, late or doubled event
 * can never put an old price on a channel.
 */
export async function queueChannelPrices(
  tx: Tx,
  orgId: string,
  propertyId: string,
  nowMs: number,
): Promise<void> {
  await enqueueOutbox(tx, {
    type: "channel.prices",
    orgId: orgId as Id,
    aggregate: { kind: "property", id: propertyId as Id },
    payload: { propertyId },
    occurredAt: new Date(nowMs).toISOString(),
    dedupeKey: `channel.prices:${propertyId}:${String(nowMs)}`,
  });
}

const LEASE_MS = 60_000;
const LEASE_TRIES = 5;
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * channel.prices: make what each channel adds equal to what the host asked for (spec 06
 * §6.6a). Runs after a change and on a sweep, so an outage or a missed event mends itself.
 * What a channel refused is not sent again until the host changes it or asks to try again.
 */
export async function pushChannelPrices(
  deps: ChannelPriceDeps,
  only?: string,
): Promise<{ sent: number; failed: number }> {
  const orgs = only
    ? [only]
    : (
        await withoutTenant(deps.db, (tx) =>
          rawRows<{ org_id: string }>(
            tx,
            sql`select distinct org_id from channel_connection
                where archived_at is null and channex_channel_id is not null and adapter_code <> 'direct' and state in ('active', 'paused')`,
          ),
        )
      ).map((r) => r.org_id);
  const total = { sent: 0, failed: 0 };
  await eachOrg(deps.log, "channel.prices", orgs, async (orgId) => {
    const due = (
      await asSystem(deps.db, orgId, (tx) =>
        new DrizzleChannelPriceRepository(tx, orgId).connections(),
      )
    ).filter((c) => takesPrices(c) && markupDue(c, c.problem));
    // one Airbnb account is one provider channel: its listings go out in one call
    const byChannel = new Map<string, ChannelPriceConnection[]>();
    for (const c of due)
      byChannel.set(c.channexChannelId!, [...(byChannel.get(c.channexChannelId!) ?? []), c]);
    for (const [channelId, conns] of byChannel) {
      const r = await pushOne(deps, orgId, channelId, conns);
      total.sent += r.sent;
      total.failed += r.failed;
    }
  });
  if (total.sent + total.failed > 0) deps.log.info(total, "channel.prices");
  return total;
}

async function pushOne(
  deps: ChannelPriceDeps,
  orgId: string,
  channelId: string,
  conns: readonly ChannelPriceConnection[],
): Promise<{ sent: number; failed: number }> {
  const key = `channel:${channelId}`;
  if (deps.lease) {
    let mine = false;
    for (let i = 0; i < LEASE_TRIES && !mine; i++) {
      mine = await deps.lease.acquire(key, LEASE_MS);
      if (!mine) await (deps.sleep ?? defaultSleep)(1_000);
    }
    // somebody else is writing this channel; the next sweep sees what is still missing
    if (!mine) return { sent: 0, failed: 0 };
  }
  const now = deps.clock.now();
  const at = now.toString();
  try {
    const { plans, remote } = await asSystem(deps.db, orgId, async (tx) => {
      const properties = new DrizzlePropertyRepository(tx, orgId);
      const ids = new Map<string, string>();
      for (const propertyId of new Set(conns.map((c) => c.propertyId)))
        for (const r of (await properties.idMap(propertyId)).ratePlans) ids.set(r.local, r.remote);
      return {
        plans: await new DrizzleChannelPriceRepository(tx, orgId).mappedPlans(
          conns.map((c) => c.id),
        ),
        remote: ids,
      };
    });
    const planIds = (c: ChannelPriceConnection) =>
      (plans.get(c.id) ?? []).map((id) => remote.get(id) ?? id);
    const markups: ChannelMarkup[] = conns.flatMap((c) =>
      planIds(c).map((ratePlanId) => ({ ratePlanId, markupBps: c.wantedBps })),
    );
    // outside any tenant transaction: a slow provider must not hold a database connection (ADR-0007)
    const { missing } = await deps.provider.setChannelMarkups({ id: channelId }, markups, {
      dedupeKey: `channel:${channelId}:markups:${String(now.epochMilliseconds)}`,
      requestId: `channel:${channelId}`,
    });
    const gone = new Set(missing);
    const sent = conns.filter((c) => planIds(c).some((id) => !gone.has(id)));
    const absent = conns.filter((c) => !sent.includes(c));
    await asSystem(deps.db, orgId, async (tx) => {
      const repo = new DrizzleChannelPriceRepository(tx, orgId);
      // what was sent, not what is wanted by now: a change made meanwhile is still waiting
      for (const bps of new Set(sent.map((c) => c.wantedBps)))
        await repo.markSent(
          sent.filter((c) => c.wantedBps === bps).map((c) => c.id),
          bps,
          at,
        );
      for (const c of absent)
        await repo.markProblem(c.id, {
          kind: "not_mapped",
          message: "the channel does not list this rate plan yet",
          wantedBps: c.wantedBps,
          at,
        });
    });
    return { sent: sent.length, failed: absent.length };
  } catch (e) {
    const refused = e instanceof ValidationError || e instanceof AuthorizationError;
    const message = e instanceof Error ? e.message : String(e);
    deps.log.warn({ channelId, refused, err: message }, "channel.prices.failed");
    await asSystem(deps.db, orgId, async (tx) => {
      for (const c of conns)
        await noteProblem(tx, orgId, c, {
          kind: refused ? "refused" : "unreachable",
          message,
          wantedBps: c.wantedBps,
          at,
        });
    });
    return { sent: 0, failed: conns.length };
  } finally {
    await deps.lease?.release(key);
  }
}

/** Keep the reason with the connection; a refusal also goes to the channel's own list of problems. */
async function noteProblem(
  tx: Tx,
  orgId: string,
  c: ChannelPriceConnection,
  problem: MarkupProblem,
): Promise<void> {
  await new DrizzleChannelPriceRepository(tx, orgId).markProblem(c.id, problem);
  if (problem.kind !== "refused") return;
  const channels = new DrizzleChannelRepository(tx, orgId);
  const open = await channels.listEvents({ connectionId: c.id, openOnly: true, limit: 50 });
  if (open.some((e) => e.type === "markup_refused")) return;
  const conn = await channels.getConnection(c.id);
  const alert = describeChannelEvent("markup_refused", {
    propertyTitle: conn?.propertyTitle ?? "",
    channelTitle: c.adapterCode,
    detail: problem.message,
  });
  await channels.insertEvent({
    id: Id.next(),
    connectionId: c.id,
    propertyId: c.propertyId,
    type: "markup_refused",
    severity: alert.severity,
    message: `${alert.title}. ${alert.consequence} ${alert.action}`,
    payload: { wantedBps: c.wantedBps },
  });
}
