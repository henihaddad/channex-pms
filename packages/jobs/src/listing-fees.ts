import {
  Id,
  listingWithOurs,
  sameListing,
  ThrottleError,
  TransientError,
  type CallMeta,
  type Clock,
  type ConnectivityProvider,
  type DomainEvent,
  type ListingPricing,
} from "@pms/core";
import {
  asSystem,
  DrizzlePricingDefaultsRepository,
  DrizzleStayChargesRepository,
  enqueueOutbox,
  type Db,
  type ListingFeesState,
  type ListingLink,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";

/**
 * The fees and discounts of a property on its Airbnb listings (spec 10 §10.2b): asked for with
 * the save, sent once that is committed, and compared afterwards with what Airbnb then has.
 * Booking.com and Vrbo take no fees from a channel manager, so there a host sets them by hand.
 */

/** Airbnb unreachable is tried for this long (the queue spaces its tries out over it). */
const GIVE_UP_AFTER_MS = 30 * 60_000;

/** Send what these properties charge to the listings in `links`, and keep doing so. */
export async function askListingFees(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  links: readonly ListingLink[],
  by: string,
): Promise<number> {
  const repo = new DrizzleStayChargesRepository(tx, orgId);
  const askedAt = deps.clock.now().toString();
  let asked = 0;
  for (const link of links) {
    if (!link.active) continue;
    await repo.follow(link.connectionId, by, askedAt);
    await enqueueOutbox(tx, {
      type: "listing.fees",
      orgId: orgId as Id,
      aggregate: { kind: "channel_connection", id: link.connectionId as Id },
      payload: { connectionId: link.connectionId, askedAt },
      occurredAt: askedAt,
      dedupeKey: `listing.fees:${link.connectionId}:${askedAt}`,
    });
    asked++;
  }
  return asked;
}

/** What a listing charges on Airbnb at this moment, asked of Airbnb itself. */
export async function listingPricing(
  provider: Pick<ConnectivityProvider, "getChannelListingDetails">,
  channelId: string,
  listingId: string,
  meta: CallMeta,
): Promise<ListingPricing | null> {
  return (
    (await provider.getChannelListingDetails({ id: channelId }, listingId, meta)).pricing ?? null
  );
}

export interface ListingFeesDeps {
  db: Db;
  provider: ConnectivityProvider;
  clock: Clock;
  log: Logger;
}

/** Consumer of `listing.fees`: Airbnb is called outside any transaction. */
export async function sendListingFees(
  deps: ListingFeesDeps,
  event: DomainEvent,
): Promise<{ state: ListingFeesState | "gone"; sent?: number; error?: string }> {
  const { connectionId, askedAt } = event.payload as { connectionId: string; askedAt: string };
  const asked = await asSystem(deps.db, event.orgId, async (tx) => {
    const link = await new DrizzleStayChargesRepository(tx, event.orgId).asked(
      connectionId,
      askedAt,
    );
    if (!link) return null;
    const { fees, discounts } = await new DrizzlePricingDefaultsRepository(tx).get(link.propertyId);
    return { link, ours: { fees, discounts } };
  });
  if (!asked) return { state: "gone" };
  const { link, ours } = asked;
  const meta = { dedupeKey: event.dedupeKey, requestId: Id.next() };
  let error: string | null = null;
  let sent = 0;
  try {
    const remote = await deps.provider.listChannels(link.remotePropertyId ?? "", meta);
    const mappings = remote.find((r) => r.id === link.channelId)?.mappings ?? [];
    for (const listingId of link.listingIds) {
      const mapping = mappings.find((m) => (m.listingId ?? m.roomCode) === listingId);
      const now = await listingPricing(deps.provider, link.channelId, listingId, meta);
      if (!mapping?.id || !now) {
        error = "not_linked";
        break;
      }
      const { next } = listingWithOurs(now, ours);
      if (sameListing(now, next)) continue;
      const after = await deps.provider.setListingPricing(
        { id: link.channelId },
        mapping.id,
        next,
        { ...meta, dedupeKey: `${meta.dedupeKey}:${listingId}` },
      );
      sent++;
      if (!sameListing(after, next)) error = "changed";
    }
  } catch (e) {
    const passing = e instanceof TransientError || e instanceof ThrottleError;
    const age = deps.clock.now().epochMilliseconds - Date.parse(askedAt);
    if (passing && age < GIVE_UP_AFTER_MS) throw e;
    error = passing ? "unreachable" : why(e);
  }
  if (error !== null)
    deps.log.warn({ orgId: event.orgId, connectionId, error }, "listing.fees.refused");
  const state = error === null ? "same" : "refused";
  await asSystem(deps.db, event.orgId, (tx) =>
    new DrizzleStayChargesRepository(tx, event.orgId).settle(connectionId, askedAt, {
      state,
      error,
      at: deps.clock.now().toString(),
    }),
  );
  return { state, sent, ...(error === null ? {} : { error }) };
}

/** What Airbnb said, without the name of our own call. */
const why = (e: unknown): string =>
  (e instanceof Error ? e.message : String(e)).replace(/^airbnb\.\w+: /, "").slice(0, 300);
