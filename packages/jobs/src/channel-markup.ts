import {
  Id,
  ThrottleError,
  TransientError,
  type Clock,
  type ConnectivityProvider,
  type DomainEvent,
  type MarkupChange,
  type RemoteMapping,
} from "@pms/core";
import {
  asSystem,
  DrizzleChannelMarkupRepository,
  enqueueOutbox,
  type Db,
  type MarkupLink,
  type MarkupToSend,
  type SoldListing,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import type { Lease } from "./worker/lease.js";

/**
 * What a channel adds to our prices (spec 06 §6.6): asked for with the save and sent once that is
 * committed, as a rule on the connection's mappings. The provider applies it to every price we
 * send, so the calendar keeps one price per night whatever the channels take.
 */

/** A channel that cannot be reached is tried for this long (the queue spaces its tries over it). */
const GIVE_UP_AFTER_MS = 30 * 60_000;

/**
 * Ask these connections to add `bpsOf` theirs, and say how many go out now. One that is paused has
 * no mappings to put a rule on, so its figure waits and returns with them; one that was never
 * switched on takes it along with its first prices.
 */
export async function askMarkup(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  links: readonly MarkupLink[],
  bpsOf: (link: MarkupLink) => number,
  by: string,
): Promise<number> {
  const repo = new DrizzleChannelMarkupRepository(tx, orgId);
  const askedAt = deps.clock.now().toString();
  let asked = 0;
  for (const link of links) {
    if (link.channelId === null) continue;
    await repo.ask(link.connectionId, bpsOf(link), by, askedAt);
    if (!link.reachable) continue;
    await enqueueOutbox(tx, {
      type: "channel.markup",
      orgId: orgId as Id,
      aggregate: { kind: "channel_connection", id: link.connectionId as Id },
      payload: { channelId: link.channelId },
      occurredAt: askedAt,
      dedupeKey: `channel.markup:${link.connectionId}:${askedAt}`,
    });
    asked++;
  }
  return asked;
}

export interface MarkupDeps {
  db: Db;
  provider: ConnectivityProvider;
  clock: Clock;
  log: Logger;
  /** One change at a time per connection: each writes the whole mapping set back. */
  lease: Lease;
}

/**
 * Consumer of `channel.markup`. An Airbnb connection holds the listings of every property, so one
 * run sends every markup waiting for it in one go; the events of the others then find nothing.
 */
export async function sendMarkup(
  deps: MarkupDeps,
  event: DomainEvent,
): Promise<{ sent: number; refused: number }> {
  const { channelId } = event.payload as { channelId: string };
  const key = `channel.mappings:${channelId}`;
  if (!(await deps.lease.acquire(key, 120_000)))
    throw new TransientError("channel.markup: the connection is being changed");
  try {
    const { orgId } = event;
    const { waiting, sold } = await asSystem(deps.db, orgId, async (tx) => {
      const repo = new DrizzleChannelMarkupRepository(tx, orgId);
      return {
        waiting: await repo.waiting(channelId),
        sold: await repo.soldListings(channelId),
      };
    });
    if (waiting.length === 0) return { sent: 0, refused: 0 };
    const errors = await sendAll(deps, channelId, waiting, sold, event);
    await asSystem(deps.db, orgId, async (tx) => {
      const repo = new DrizzleChannelMarkupRepository(tx, orgId);
      const at = deps.clock.now().toString();
      for (const w of waiting) {
        const error = errors(w);
        await repo.settle(w.connectionId, w.askedAt, {
          state: error === null ? "same" : "refused",
          error,
          at,
        });
      }
    });
    const refused = waiting.filter((w) => errors(w) !== null);
    if (refused.length > 0)
      deps.log.warn(
        { orgId, channelId, connections: refused.map((w) => [w.connectionId, errors(w)]) },
        "channel.markup.refused",
      );
    return { sent: waiting.length - refused.length, refused: refused.length };
  } finally {
    await deps.lease.release(key);
  }
}

/** Send them in one request; answers with what went wrong for each, null for what the channel took. */
async function sendAll(
  deps: MarkupDeps,
  channelId: string,
  waiting: readonly MarkupToSend[],
  sold: readonly SoldListing[],
  event: DomainEvent,
): Promise<(w: MarkupToSend) => string | null> {
  const changes = waiting.flatMap((w) =>
    w.mappings.map((m): MarkupChange => ({
      ratePlanId: m.ratePlanId,
      ...(m.listingId === null ? {} : { listingId: m.listingId }),
      bps: w.bps,
    })),
  );
  const meta = { dedupeKey: event.dedupeKey, requestId: Id.next() };
  try {
    const after = await deps.provider.setMarkup({ id: channelId }, changes, meta);
    // a listing mapped while the set was being written back is not in it: it is put back at once,
    // since an unmapped listing gets neither prices nor bookings through us
    const lost = sold.filter((l) => !after.some((a) => isFor(a, l)));
    for (const l of lost) {
      deps.log.error({ orgId: event.orgId, channelId, ...l }, "channel.markup.mapping_lost");
      await deps.provider.mapListing(
        { id: channelId },
        {
          ratePlanId: l.ratePlanId,
          listingId: l.listingId,
          ...(l.markupBps > 0 ? { markupBps: l.markupBps } : {}),
        },
        { ...meta, dedupeKey: `${meta.dedupeKey}:${l.listingId}` },
      );
    }
    return (w) => {
      if (lost.some((l) => l.connectionId === w.connectionId)) return null;
      const mine = after.filter((a) => w.mappings.some((m) => isFor(a, m)));
      if (mine.length === 0) return "not_linked";
      return mine.every((a) => a.markupBps === w.bps) ? null : "changed";
    };
  } catch (e) {
    const passing = e instanceof TransientError || e instanceof ThrottleError;
    const age = deps.clock.now().epochMilliseconds - Date.parse(event.occurredAt);
    if (passing && age < GIVE_UP_AFTER_MS) throw e;
    const error = passing ? "unreachable" : why(e);
    return () => error;
  }
}

const isFor = (a: RemoteMapping, m: { ratePlanId: string; listingId: string | null }): boolean =>
  a.ratePlanId === m.ratePlanId &&
  (m.listingId === null || (a.listingId ?? a.roomCode) === m.listingId);

/** What the channel said, without the name of our own call. */
const why = (e: unknown): string =>
  (e instanceof Error ? e.message : String(e)).replace(/^channels\.\w+: /, "").slice(0, 300);
