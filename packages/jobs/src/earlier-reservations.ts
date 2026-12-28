import {
  channelTitle,
  describeChannelEvent,
  Id,
  ThrottleError,
  TransientError,
  type Clock,
  type ConnectivityProvider,
  type DomainEvent,
} from "@pms/core";
import {
  asSystem,
  DrizzleChannelRepository,
  enqueueOutbox,
  type ConnectionRow,
  type Db,
  type EarlierState,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";

/**
 * The reservations a channel already has when it goes live, or took while it was paused (spec 07
 * CH-11). Nobody sends them by themselves, and until they are here their nights look free and are
 * offered on every other channel. So the channel is asked for them as soon as it is live; they then
 * arrive in the booking feed like any other.
 */

/** A channel that cannot be reached is tried for this long (the queue spaces its tries over it). */
const GIVE_UP_AFTER_MS = 30 * 60_000;

/** False where people only compare prices and then book with us: there is nothing to hand over. */
const takesBookings = (adapterCode: string) => !/^(google|trivago|tripadvisor)/i.test(adapterCode);

/**
 * Ask once this transaction is committed. An Airbnb connection is asked listing by listing (docs:
 * "call it for each newly mapped listing"): `listingIds` names the new ones, left out for all.
 */
export async function askForEarlier(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  connectionId: string,
  listingIds?: readonly string[],
): Promise<void> {
  const at = deps.clock.now().toString();
  await new DrizzleChannelRepository(tx, orgId).updateConnection(connectionId, {
    earlierState: "waiting",
    earlierAt: at,
    earlierError: null,
  });
  await enqueueOutbox(tx, {
    type: "channel.earlier",
    orgId: orgId as Id,
    aggregate: { kind: "channel_connection", id: connectionId as Id },
    payload: listingIds ? { listingIds } : {},
    occurredAt: at,
    dedupeKey: `channel.earlier:${connectionId}:${at}`,
  });
}

export interface EarlierDeps {
  db: Db;
  provider: ConnectivityProvider;
  clock: Clock;
  log: Logger;
}

/** Consumer of `channel.earlier`: the calls to the channel, outside any transaction. */
export async function fetchEarlier(
  deps: EarlierDeps,
  event: DomainEvent,
): Promise<{ state: EarlierState | "gone"; error?: string }> {
  const { orgId } = event;
  const connectionId = event.aggregate.id;
  const found = await asSystem(deps.db, orgId, async (tx) => {
    const ch = new DrizzleChannelRepository(tx, orgId);
    const conn = await ch.getConnection(connectionId);
    const mappings = conn ? await ch.listMappings(connectionId) : [];
    return conn?.isActive && conn.channexChannelId ? { conn, mappings } : null;
  });
  // paused or removed meanwhile: it is asked when it comes back
  if (!found) return { state: "gone" };
  const { conn } = found;
  const { listingIds } = event.payload as { listingIds?: string[] };
  const listings =
    conn.adapterCode === "AirBNB" ? (listingIds ?? found.mappings.map((m) => m.roomCode)) : null;
  const answer = await askChannel(deps, conn, listings, event);
  await asSystem(deps.db, orgId, (tx) => settle(deps, tx, orgId, conn, answer));
  if (answer.state === "refused")
    deps.log.warn(
      { orgId, connectionId, adapter: conn.adapterCode, error: answer.error },
      "channel.earlier.refused",
    );
  return { state: answer.state, ...(answer.error === null ? {} : { error: answer.error }) };
}

interface Answer {
  state: EarlierState;
  error: string | null;
}

async function askChannel(
  deps: EarlierDeps,
  conn: ConnectionRow,
  listings: readonly string[] | null,
  event: DomainEvent,
): Promise<Answer> {
  const ref = { id: conn.channexChannelId ?? "" };
  const meta = (part: string) => ({
    dedupeKey: `${event.dedupeKey}:${part}`,
    requestId: Id.next(),
  });
  try {
    if (listings) {
      for (const l of new Set(listings))
        await deps.provider.loadFutureReservations(ref, meta(l), l);
      return { state: "asked", error: null };
    }
    const { handsOverReservations } = await deps.provider.checkReadiness(ref, meta("readiness"));
    if (!handsOverReservations) return { state: "by_hand", error: null };
    await deps.provider.loadFutureReservations(ref, meta("all"));
    return { state: "asked", error: null };
  } catch (e) {
    const passing = e instanceof TransientError || e instanceof ThrottleError;
    const age = deps.clock.now().epochMilliseconds - Date.parse(event.occurredAt);
    if (passing && age < GIVE_UP_AFTER_MS) throw e;
    return { state: "refused", error: passing ? "unreachable" : why(e) };
  }
}

const PROBLEM = {
  refused: "reservations_refused",
  by_hand: "reservations_by_hand",
} as const;

/** Keep the answer, and tell the host when there is something for them to do. */
async function settle(
  deps: EarlierDeps,
  tx: Tx,
  orgId: string,
  conn: ConnectionRow,
  answer: Answer,
): Promise<void> {
  const ch = new DrizzleChannelRepository(tx, orgId);
  await ch.updateConnection(conn.id, {
    earlierState: answer.state,
    earlierAt: deps.clock.now().toString(),
    earlierError: answer.error,
  });
  const open = (await ch.listEvents({ connectionId: conn.id, openOnly: true, limit: 50 })).filter(
    (e) => e.type === PROBLEM.refused || e.type === PROBLEM.by_hand,
  );
  const type =
    answer.state === "refused"
      ? PROBLEM.refused
      : answer.state === "by_hand" && takesBookings(conn.adapterCode)
        ? PROBLEM.by_hand
        : null;
  for (const e of open) if (e.type !== type) await ch.acknowledgeEvent(e.id);
  if (!type || open.some((e) => e.type === type)) return;
  const alert = describeChannelEvent(type, {
    propertyTitle: conn.propertyTitle,
    channelTitle: channelTitle(conn.adapterCode) ?? conn.adapterCode,
  });
  await ch.insertEvent({
    id: Id.next(),
    connectionId: conn.id,
    propertyId: conn.propertyId,
    type,
    severity: alert.severity,
    message: `${alert.title}. ${alert.consequence} ${alert.action}`,
    ...(answer.error === null ? {} : { payload: { errorType: answer.error } }),
  });
}

/** What the channel said, without the name of our own call. */
const why = (e: unknown): string =>
  (e instanceof Error ? e.message : String(e)).replace(/^channels\.\w+: /, "").slice(0, 300);
