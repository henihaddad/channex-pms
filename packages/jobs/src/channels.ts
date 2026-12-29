import {
  AuthError,
  AuthorizationError,
  ValidationError,
  type CallMeta,
  describeChannelEvent,
  Id,
  isOta,
  listingConflictMessage,
  listingConflicts,
  transition,
  type ChannelSpec,
  type Clock,
  type ConnectivityProvider,
  type Readiness,
  type RemoteChannel,
  type RemoteMapping,
} from "@pms/core";
import {
  asSystem,
  DrizzleChannelMarkupRepository,
  DrizzleChannelRepository,
  DrizzlePricingDefaultsRepository,
  DrizzlePropertyRepository,
  withoutTenant,
  rawRows,
  sql,
  type Db,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { markAllPending, queueAriPush } from "./ari-events.js";
import { askMarkup } from "./channel-markup.js";
import { askForEarlier } from "./earlier-reservations.js";
import { eachOrg } from "./each-org.js";

export interface ChannelDeps {
  db: Db;
  provider: ConnectivityProvider;
  clock: Clock;
  log: Logger;
  /** Waiting between polls of the provider; tests inject a no-op. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Where tenant transactions run. The worker opens system transactions per
 * call; a web action passes its own open transaction (a second connection would
 * deadlock a single-connection driver and lose the action's atomicity).
 */
export type TxRunner = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
export const systemRunner =
  (db: Db, orgId: string): TxRunner =>
  (fn) =>
    asSystem(db, orgId, fn);

/**
 * Activation (CH-4, CH-6): create the provider-side channel if needed, check
 * readiness, activate, then ask for the reservations it already has (CH-11) and
 * re-push the whole horizon. Returns the readiness so the wizard can list the
 * gaps when it is not ready.
 */
export async function activateConnection(
  deps: Omit<ChannelDeps, "db">,
  orgId: string,
  connectionId: string,
  run: TxRunner,
): Promise<{ activated: boolean; readiness: Readiness }> {
  const conn = await run((tx) =>
    new DrizzleChannelRepository(tx, orgId).getConnection(connectionId),
  );
  if (!conn) throw new Error("connection not found");
  const mappings = await run((tx) =>
    new DrizzleChannelRepository(tx, orgId).listMappings(connectionId),
  );
  const idMap = await run((tx) => new DrizzlePropertyRepository(tx, orgId).idMap(conn.propertyId));
  const remotePlan = new Map(idMap.ratePlans.map((r) => [r.local, r.remote]));
  const meta = (op: string) => ({
    dedupeKey: `channel:${connectionId}:${op}`,
    requestId: `channel:${connectionId}`,
  });
  const markup = await run((tx) => new DrizzleChannelMarkupRepository(tx, orgId).of(connectionId));
  let channexChannelId = conn.channexChannelId;
  if (!channexChannelId) {
    const ref = await deps.provider.createChannel(
      {
        adapterCode: conn.adapterCode,
        propertyId: idMap.property.remote,
        settings: conn.settings,
        mappings: await remoteMappings(
          deps,
          orgId,
          conn,
          mappings,
          idMap,
          run,
          meta,
          markup.wantedBps,
        ),
      },
      meta("create"),
    );
    channexChannelId = ref.id;
    await run(async (tx) => {
      await new DrizzleChannelRepository(tx, orgId).updateConnection(connectionId, {
        channexChannelId: ref.id,
      });
      // the first prices already carry it: a channel never sells below what the host meant
      await new DrizzleChannelMarkupRepository(tx, orgId).took(
        connectionId,
        markup.wantedBps,
        "activation",
        deps.clock.now().toString(),
      );
    });
  }
  if (isAirbnbViaChannex(conn)) {
    await refuseTakenListings(orgId, connectionId, channexChannelId, mappings, run);
    const held = await ensureListingMappings(deps, {
      channexChannelId,
      remotePropertyId: idMap.property.remote,
      wanted: mappings.map((m) => ({
        ratePlanId: remotePlan.get(m.ratePlanId) ?? m.ratePlanId,
        listingId: m.roomCode,
        markupBps: markup.wantedBps,
      })),
      meta,
    });
    await noteListingMarkup(deps, orgId, connectionId, markup.wantedBps, held, run);
  }
  const readiness = await deps.provider.checkReadiness({ id: channexChannelId }, meta("readiness"));
  if (!readiness.ready) {
    await run((tx) =>
      new DrizzleChannelRepository(tx, orgId).updateConnection(connectionId, {
        readiness,
        lastError: readiness.issues.join("; "),
      }),
    );
    return { activated: false, readiness };
  }
  await deps.provider.setChannelActive({ id: channexChannelId }, true, meta("activate"));
  const next = transition(conn.state, "activated");
  const now = deps.clock.now().epochMilliseconds;
  await run(async (tx) => {
    const ch = new DrizzleChannelRepository(tx, orgId);
    await ch.updateConnection(connectionId, {
      state: next.ok ? next.value : "active",
      isActive: true,
      // the readiness was read before activation: `inactive` is no longer true
      readiness: { ready: readiness.ready, issues: readiness.issues },
      lastError: null,
    });
    await askForEarlier(deps, tx, orgId, connectionId);
    await markAllPending(tx, conn.propertyId, now);
    await queueAriPush(tx, orgId, conn.propertyId, now, "channel.activate");
  });
  return { activated: true, readiness };
}

/**
 * The mapping set as the provider takes it (docs: Channel API examples): every mapping names
 * its occupancy, the hotel's pricing model, the rate's readonly flag, and exactly one mapping
 * per room + rate pair is primary.
 */
async function remoteMappings(
  deps: Omit<ChannelDeps, "db">,
  orgId: string,
  conn: { adapterCode: string; propertyId: string; settings: Record<string, unknown> },
  mappings: Array<{ ratePlanId: string; roomCode: string; rateCode: string; occupancy?: number }>,
  idMap: { property: { remote: string }; ratePlans: Array<{ local: string; remote: string }> },
  run: TxRunner,
  meta: (op: string) => CallMeta,
  markupBps: number,
): Promise<ChannelSpec["mappings"]> {
  const remotePlan = new Map(idMap.ratePlans.map((r) => [r.local, r.remote]));
  const options = await deps.provider.readChannelMappingOptions(
    { adapterCode: conn.adapterCode, propertyId: idMap.property.remote, settings: conn.settings },
    meta("mapping_details"),
  );
  const detail = await run((tx) => new DrizzlePropertyRepository(tx, orgId).get(conn.propertyId));
  const occupancyOf = (ratePlanId: string): number | undefined => {
    const rp = detail?.ratePlans.find((r) => r.id === ratePlanId);
    return detail?.roomTypes.find((r) => r.id === rp?.roomTypeId)?.defaultOccupancy;
  };
  const primaries = new Set<string>();
  return mappings.map((m) => {
    const rate = options.rooms
      .find((r) => r.code === m.roomCode)
      ?.rates.find((x) => x.code === m.rateCode);
    const wanted = m.occupancy ?? rate?.occupancy ?? occupancyOf(m.ratePlanId);
    // never above what the OTA rate takes: Channex refuses the mapping (occupancy_exceeds_max_persons)
    const occupancy =
      wanted !== undefined && rate?.maxPersons !== undefined
        ? Math.min(wanted, rate.maxPersons)
        : wanted;
    const pair = `${m.roomCode}::${m.rateCode}`;
    const primaryOcc = !primaries.has(pair);
    primaries.add(pair);
    return {
      ratePlanId: remotePlan.get(m.ratePlanId) ?? m.ratePlanId,
      roomCode: m.roomCode,
      rateCode: m.rateCode,
      ...(occupancy !== undefined ? { occupancy } : {}),
      ...(options.pricingType ? { pricingType: options.pricingType } : {}),
      primaryOcc,
      readonly: rate?.readonly ?? false,
      ...(markupBps > 0 ? { markupBps } : {}),
    };
  });
}

/**
 * MAP-4 on a connection the provider already holds: the saved mapping set replaces the
 * provider's as a whole (docs: Channel API › PUT /channels/{id}); Channex then pushes a full
 * synchronisation itself. Airbnb connections map listings one by one, and only while they are
 * live; a connection not yet created on the provider gets its mappings at activation. `before` is
 * the set that was saved until now.
 */
export async function syncMappings(
  deps: Omit<ChannelDeps, "db">,
  orgId: string,
  connectionId: string,
  run: TxRunner,
  before: readonly { roomCode: string }[] = [],
): Promise<{ pushed: boolean }> {
  const conn = await run((tx) =>
    new DrizzleChannelRepository(tx, orgId).getConnection(connectionId),
  );
  if (!conn) throw new Error("connection not found");
  if (!conn.channexChannelId) return { pushed: false };
  if (isAirbnbViaChannex(conn))
    return conn.isActive
      ? syncListings(deps, orgId, { ...conn, channexChannelId: conn.channexChannelId }, run, before)
      : { pushed: false };
  const mappings = await run((tx) =>
    new DrizzleChannelRepository(tx, orgId).listMappings(connectionId),
  );
  const idMap = await run((tx) => new DrizzlePropertyRepository(tx, orgId).idMap(conn.propertyId));
  const meta = (op: string) => ({
    dedupeKey: `channel:${connectionId}:${op}:${String(deps.clock.now().epochMilliseconds)}`,
    requestId: `channel:${connectionId}`,
  });
  // the set replaces the provider's as a whole, so it carries the markup the channel was told of
  const { wantedBps, asked } = await run((tx) =>
    new DrizzleChannelMarkupRepository(tx, orgId).of(connectionId),
  );
  const markupBps = asked === null ? 0 : wantedBps;
  await deps.provider.updateChannel(
    { id: conn.channexChannelId },
    {
      adapterCode: conn.adapterCode,
      mappings: await remoteMappings(deps, orgId, conn, mappings, idMap, run, meta, markupBps),
    },
    meta("update"),
  );
  return { pushed: true };
}

/**
 * The listings of a live Airbnb connection changed: those taken off are un-mapped, one that moved
 * to another rate plan is mapped again, and a new one is mapped and asked for its reservations.
 */
async function syncListings(
  deps: Omit<ChannelDeps, "db">,
  orgId: string,
  conn: { id: string; propertyId: string; channexChannelId: string },
  run: TxRunner,
  before: readonly { roomCode: string }[],
): Promise<{ pushed: boolean }> {
  const { mappings, idMap, markup } = await run(async (tx) => ({
    mappings: await new DrizzleChannelRepository(tx, orgId).listMappings(conn.id),
    idMap: await new DrizzlePropertyRepository(tx, orgId).idMap(conn.propertyId),
    markup: await new DrizzleChannelMarkupRepository(tx, orgId).of(conn.id),
  }));
  const remotePlan = new Map(idMap.ratePlans.map((r) => [r.local, r.remote]));
  const wanted = mappings.map((m) => ({
    ratePlanId: remotePlan.get(m.ratePlanId) ?? m.ratePlanId,
    listingId: m.roomCode,
    markupBps: markup.asked === null ? 0 : markup.wantedBps,
  }));
  const known = new Set(before.map((m) => m.roomCode));
  const meta = (op: string) => ({
    dedupeKey: `channel:${conn.id}:${op}:${String(deps.clock.now().epochMilliseconds)}`,
    requestId: `channel:${conn.id}`,
  });
  const target = {
    channexChannelId: conn.channexChannelId,
    remotePropertyId: idMap.property.remote,
    meta,
  };
  const fresh = wanted.filter((w) => !known.has(w.listingId));
  // the new ones first: one that Airbnb refuses leaves the others as they are
  if (fresh.length > 0)
    await ensureListingMappings(deps, { ...target, wanted: fresh, wait: false });
  await removeListingMappings(deps, { ...target, listingIds: [...known], keep: wanted });
  await ensureListingMappings(deps, { ...target, wanted, wait: false });
  if (fresh.length > 0)
    await run((tx) =>
      askForEarlier(
        deps,
        tx,
        orgId,
        conn.id,
        fresh.map((w) => w.listingId),
      ),
    );
  return { pushed: true };
}

export async function pauseConnection(
  deps: Omit<ChannelDeps, "db">,
  orgId: string,
  connectionId: string,
  paused: boolean,
  run: TxRunner,
): Promise<void> {
  const conn = await run((tx) =>
    new DrizzleChannelRepository(tx, orgId).getConnection(connectionId),
  );
  if (!conn) throw new Error("connection not found");
  const next = transition(conn.state, paused ? "paused" : "resumed");
  if (!next.ok) throw next.error;
  const meta = (op: string) => ({
    dedupeKey: `channel:${connectionId}:${op}:${String(deps.clock.now().epochMilliseconds)}`,
    requestId: connectionId,
  });
  if (conn.channexChannelId && isAirbnbViaChannex(conn)) {
    // one Airbnb account is one provider channel shared by the portfolio: pausing a property
    // un-maps its listings; the channel stays active for the others (spec 07 CH-5)
    const idMap = await run((tx) =>
      new DrizzlePropertyRepository(tx, orgId).idMap(conn.propertyId),
    );
    const mappings = await run((tx) =>
      new DrizzleChannelRepository(tx, orgId).listMappings(connectionId),
    );
    const remotePlan = new Map(idMap.ratePlans.map((r) => [r.local, r.remote]));
    const { wantedBps, asked } = await run((tx) =>
      new DrizzleChannelMarkupRepository(tx, orgId).of(connectionId),
    );
    const markupBps = asked === null ? 0 : wantedBps;
    const wanted = mappings.map((m) => ({
      ratePlanId: remotePlan.get(m.ratePlanId) ?? m.ratePlanId,
      listingId: m.roomCode,
      markupBps,
    }));
    if (paused)
      await removeListingMappings(deps, {
        channexChannelId: conn.channexChannelId,
        remotePropertyId: idMap.property.remote,
        listingIds: wanted.map((w) => w.listingId),
        meta,
      });
    else {
      await refuseTakenListings(orgId, connectionId, conn.channexChannelId, mappings, run);
      const held = await ensureListingMappings(deps, {
        channexChannelId: conn.channexChannelId,
        remotePropertyId: idMap.property.remote,
        wanted,
        meta,
      });
      if (asked) await noteListingMarkup(deps, orgId, connectionId, markupBps, held, run);
    }
  } else if (conn.channexChannelId) {
    await deps.provider.setChannelActive(
      { id: conn.channexChannelId },
      !paused,
      meta(paused ? "pause" : "resume"),
    );
  }
  const now = deps.clock.now().epochMilliseconds;
  await run(async (tx) => {
    await new DrizzleChannelRepository(tx, orgId).updateConnection(connectionId, {
      state: next.value,
      isActive: !paused,
    });
    if (!paused) {
      // what was sold there meanwhile never reached us
      await askForEarlier(deps, tx, orgId, connectionId);
      await markAllPending(tx, conn.propertyId, now);
      await queueAriPush(tx, orgId, conn.propertyId, now, "channel.resume");
    }
  });
}

/**
 * A listing another property already holds on the provider cannot be mapped again (Channex
 * rejects it as "rate plan already exists"): refused here, by name, before any provider call.
 */
async function refuseTakenListings(
  orgId: string,
  connectionId: string,
  channexChannelId: string,
  mappings: readonly { roomCode: string }[],
  run: TxRunner,
): Promise<void> {
  const claims = await run((tx) =>
    new DrizzleChannelRepository(tx, orgId).listingClaims(channexChannelId),
  );
  const taken = listingConflicts(
    mappings.map((m) => m.roomCode),
    claims,
    connectionId,
    "activate",
  );
  if (taken.length > 0) throw new Error(listingConflictMessage(taken));
}

/** Airbnb authorised through Channex (CH-5): the provider channel belongs to the host's account. */
function isAirbnbViaChannex(conn: { adapterCode: string; settings: Record<string, unknown> }) {
  return conn.adapterCode === "AirBNB" && conn.settings.managedIn === "channex";
}

const MAPPING_WAIT_MS = 45_000;
const MAPPING_POLL_MS = 3_000;

/**
 * Make the provider hold exactly the wanted listing mappings for a property: create the
 * missing ones (Channex rejects a listing mapped twice, so the existing ones are skipped)
 * and wait until they appear on the connection — Airbnb confirms a mapping asynchronously,
 * in about thirty seconds, and activation refuses a connection without mappings.
 */
async function ensureListingMappings(
  deps: Omit<ChannelDeps, "db">,
  input: {
    channexChannelId: string;
    remotePropertyId: string;
    /** A mapping made here carries the markup from its first price on. */
    wanted: Array<{ ratePlanId: string; listingId: string; markupBps: number }>;
    meta: (op: string) => { dedupeKey: string; requestId: string };
    /** Only activation needs them confirmed: a connection without mappings cannot go live. */
    wait?: boolean;
  },
): Promise<RemoteMapping[]> {
  const listing = (m: RemoteMapping) => m.listingId ?? m.roomCode ?? "";
  const mine = (all: RemoteMapping[]) =>
    all.filter((m) => input.wanted.some((w) => w.listingId === listing(m)));
  const current = async () => {
    const remote = await deps.provider.listChannels(input.remotePropertyId, input.meta("list"));
    return mine(remote.find((r) => r.id === input.channexChannelId)?.mappings ?? []);
  };
  const already = await current();
  const held = new Set(already.map(listing));
  let created = 0;
  for (const w of input.wanted) {
    if (held.has(w.listingId)) continue;
    await deps.provider.mapListing(
      { id: input.channexChannelId },
      {
        ratePlanId: w.ratePlanId,
        listingId: w.listingId,
        ...(w.markupBps > 0 ? { markupBps: w.markupBps } : {}),
      },
      input.meta(`map:${w.listingId}`),
    );
    created++;
  }
  if (created === 0 || input.wait === false) return already;
  const deadline = deps.clock.now().epochMilliseconds + MAPPING_WAIT_MS;
  for (;;) {
    const have = await current();
    if (input.wanted.every((w) => have.some((m) => listing(m) === w.listingId))) return have;
    if (deps.clock.now().epochMilliseconds >= deadline) {
      deps.log.warn(
        { channel: input.channexChannelId, wanted: input.wanted.length, have: have.length },
        "airbnb.mapping.pending",
      );
      return have;
    }
    await (deps.sleep ?? defaultSleep)(MAPPING_POLL_MS);
  }
}

/**
 * The listings of a connection are mapped: say that they carry the markup, or, when one was mapped
 * before with another, ask for it.
 */
async function noteListingMarkup(
  deps: Omit<ChannelDeps, "db">,
  orgId: string,
  connectionId: string,
  bps: number,
  held: readonly RemoteMapping[],
  run: TxRunner,
): Promise<void> {
  await run(async (tx) => {
    const repo = new DrizzleChannelMarkupRepository(tx, orgId);
    if (held.every((m) => m.markupBps === bps))
      return repo.took(connectionId, bps, "activation", deps.clock.now().toString());
    const link = (await repo.links()).find((l) => l.connectionId === connectionId);
    if (link)
      await askMarkup(deps, tx, orgId, [{ ...link, reachable: true }], () => bps, "activation");
  });
}

/**
 * The connections the provider already holds for a listing, made in its own screen or before the
 * listing came here (`remote`, with the provider's ids), as connections of ours: Channel health, the
 * calendar and the reservations they already had know of them from now on.
 */
export async function mirrorChannels(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  propertyId: string,
  remote: readonly RemoteChannel[],
): Promise<void> {
  const { ratePlans } = await new DrizzlePropertyRepository(tx, orgId).idMap(propertyId);
  const toLocal = new Map(ratePlans.map((r) => [r.remote, r.local]));
  const ch = new DrizzleChannelRepository(tx, orgId);
  const existing = await ch.listConnections(propertyId);
  for (const r of remote) {
    const known = existing.find((e) => e.channexChannelId === r.id);
    const id = known?.id ?? Id.next();
    if (!known)
      await ch.insertConnection({
        id,
        propertyId,
        adapterCode: r.adapterCode,
        settings: { managedIn: "channex", title: r.title },
      });
    // an Airbnb connection holds the listings of every property
    const here = r.mappings.filter((m) => toLocal.has(m.ratePlanId));
    // `status` exists on Google Hotel ARI connections only (docs: Channel API); the documented
    // signals for every channel are is_active and the mapping set, and the health poll asks
    // check_readiness for the real answer once the row exists
    const issues = [
      ...(r.mappings.length === 0 ? ["no_rooms"] : []),
      ...(r.status === "permanent_error"
        ? ["refused"]
        : r.status === "temporal_error"
          ? ["not_answering"]
          : []),
    ];
    await ch.updateConnection(id, {
      channexChannelId: r.id,
      state: r.isActive ? "active" : r.status === "permanent_error" ? "error" : "mapped",
      isActive: r.isActive,
      readiness: { ready: issues.length === 0, issues },
    });
    if (here.length > 0) {
      await ch.replaceMappings(
        id,
        here.map((m) => ({
          ratePlanId: toLocal.get(m.ratePlanId)!,
          // Airbnb knows no rooms and rates, only the listing
          roomCode: m.roomCode ?? m.listingId ?? "",
          rateCode: m.rateCode ?? m.listingId ?? "",
          ...(m.occupancy !== undefined ? { occupancy: m.occupancy } : {}),
        })),
        () => Id.next(),
      );
      await agreeOnMarkup(deps, tx, orgId, propertyId, id, here);
    }
    // switched on over there: nobody has asked it for the reservations it already had (CH-11)
    if (r.isActive && !known?.isActive) await askForEarlier(deps, tx, orgId, id);
  }
}

/**
 * What a connection adds to the prices when we first see it (spec 06 §6.6). A host who has said
 * nothing about this channel here wants what is there; one who has gets that instead.
 */
async function agreeOnMarkup(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  propertyId: string,
  connectionId: string,
  mappings: readonly RemoteMapping[],
): Promise<void> {
  const repo = new DrizzleChannelMarkupRepository(tx, orgId);
  const link = (await repo.links([propertyId])).find((l) => l.connectionId === connectionId);
  if (!link || link.asked !== null) return;
  const { channel } = link;
  if (!isOta(channel)) return;
  const pricing = new DrizzlePricingDefaultsRepository(tx);
  const defaults = await pricing.get(propertyId);
  const there = [...new Set(mappings.map((m) => m.markupBps))];
  const adds = there.length === 1 ? there[0]! : null;
  const wanted = defaults.markupBps[channel];
  if (wanted !== undefined && wanted !== adds) {
    await askMarkup(deps, tx, orgId, [link], () => wanted, "mirror");
    return;
  }
  if (adds === null || (adds === 0 && wanted === undefined)) return;
  await pricing.save(propertyId, {
    ...defaults,
    markupBps: { ...defaults.markupBps, [channel]: adds },
  });
  await repo.took(connectionId, adds, "mirror", deps.clock.now().toString());
}

/** Un-map the given listings from the provider channel; mappings it no longer holds are skipped. */
async function removeListingMappings(
  deps: Omit<ChannelDeps, "db">,
  input: {
    channexChannelId: string;
    remotePropertyId: string;
    listingIds: string[];
    meta: (op: string) => { dedupeKey: string; requestId: string };
    /** Left alone when they are mapped as these say. */
    keep?: ReadonlyArray<{ listingId: string; ratePlanId: string }>;
  },
): Promise<void> {
  const remote = await deps.provider.listChannels(input.remotePropertyId, input.meta("list"));
  const held = remote.find((r) => r.id === input.channexChannelId)?.mappings ?? [];
  for (const m of held) {
    const listing = m.listingId ?? m.roomCode ?? "";
    if (!m.id || !input.listingIds.includes(listing)) continue;
    if (input.keep?.some((k) => k.listingId === listing && k.ratePlanId === m.ratePlanId)) continue;
    await deps.provider.removeMapping(
      { id: input.channexChannelId },
      m.id,
      input.meta(`unmap:${listing}`),
    );
  }
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Removal (CH-6): an ordinary channel is deactivated on the provider. An Airbnb
 * account channel is shared by every property of the portfolio, so removing one
 * property un-maps its listings and the channel is deactivated only when no
 * other connection of the organisation still uses it.
 */
export async function removeConnection(
  deps: Omit<ChannelDeps, "db">,
  orgId: string,
  connectionId: string,
  run: TxRunner,
): Promise<void> {
  const conn = await run((tx) =>
    new DrizzleChannelRepository(tx, orgId).getConnection(connectionId),
  );
  if (!conn) throw new Error("connection not found");
  const meta = (op: string) => ({
    dedupeKey: `channel:${connectionId}:${op}:${String(deps.clock.now().epochMilliseconds)}`,
    requestId: connectionId,
  });
  if (conn.channexChannelId && isAirbnbViaChannex(conn)) {
    const idMap = await run((tx) =>
      new DrizzlePropertyRepository(tx, orgId).idMap(conn.propertyId),
    );
    const mappings = await run((tx) =>
      new DrizzleChannelRepository(tx, orgId).listMappings(connectionId),
    );
    await removeListingMappings(deps, {
      channexChannelId: conn.channexChannelId,
      remotePropertyId: idMap.property.remote,
      listingIds: mappings.map((m) => m.roomCode),
      meta,
    });
    const others = (
      await run((tx) => new DrizzleChannelRepository(tx, orgId).listConnections())
    ).filter((c) => c.id !== connectionId && c.channexChannelId === conn.channexChannelId);
    if (others.length === 0) await deleteOnProvider(deps, conn.channexChannelId, meta);
  } else if (conn.channexChannelId) {
    await deleteOnProvider(deps, conn.channexChannelId, meta);
  }
  await run((tx) => new DrizzleChannelRepository(tx, orgId).removeConnection(connectionId));
}

/**
 * Deactivate, then delete (docs: Channel API — an active connection cannot be deleted; a
 * deactivated one lingers 30 days and keeps its hotel code taken). A channel the provider
 * already deleted (404) is simply gone; removing it here must still succeed.
 */
export async function deleteOnProvider(
  deps: Pick<ChannelDeps, "provider">,
  channexChannelId: string,
  meta: (op: string) => CallMeta,
): Promise<void> {
  try {
    await deps.provider.setChannelActive({ id: channexChannelId }, false, meta("remove"));
  } catch (e) {
    if (isGone(e)) return;
    throw e;
  }
  try {
    await deps.provider.deleteChannel({ id: channexChannelId }, meta("delete"));
  } catch (e) {
    if (!isGone(e)) throw e;
  }
}

/** What was to be taken down does not stand there any more. */
export const isGone = (e: unknown): boolean =>
  e instanceof ValidationError && e.details.status === 404;

/**
 * channel.health_poll: readiness read-back for every active connection; a
 * regression opens a P2 event with the gaps, invalid credentials a P1 (spec 07 §7.4).
 */
export async function pollChannelHealth(
  deps: ChannelDeps,
): Promise<{ checked: number; regressions: number }> {
  const orgs = await withoutTenant(deps.db, (tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`select distinct org_id as id from channel_connection where archived_at is null and state in ('active','error') and channex_channel_id is not null`,
    ),
  );
  let checked = 0;
  let regressions = 0;
  const poll = async (orgId: string) => {
    const conns = await asSystem(deps.db, orgId, (tx) =>
      new DrizzleChannelRepository(tx, orgId).listConnections(),
    );
    for (const c of conns) {
      if (!c.channexChannelId || (c.state !== "active" && c.state !== "error")) continue;
      checked++;
      const ctx = { propertyTitle: c.propertyTitle, channelTitle: c.adapterCode };
      try {
        const r = await deps.provider.checkReadiness(
          { id: c.channexChannelId },
          {
            dedupeKey: `health:${c.id}:${String(deps.clock.now().epochMilliseconds)}`,
            requestId: `health:${c.id}`,
          },
        );
        // after activation, a channel the provider switched off is a gap like any other
        const gaps = r.inactive ? [...r.issues, "switched_off"] : r.issues;
        const readiness: Readiness = { ready: gaps.length === 0, issues: gaps };
        const expectedRemovalDate = r.expectedRemovalDate ?? null;
        await asSystem(deps.db, orgId, async (tx) => {
          const ch = new DrizzleChannelRepository(tx, orgId);
          // Channex deletes an inactive connection 30 days after deactivation (docs: Channel API):
          // the date is kept on the connection and announced once when it first appears
          if (expectedRemovalDate !== c.expectedRemovalDate) {
            await ch.updateConnection(c.id, { expectedRemovalDate });
            if (expectedRemovalDate) {
              const alert = describeChannelEvent("channel_removal_warning", {
                ...ctx,
                deadline: expectedRemovalDate,
              });
              await ch.insertEvent({
                id: Id.next(),
                connectionId: c.id,
                propertyId: c.propertyId,
                type: "channel_removal_warning",
                severity: alert.severity,
                message: `${alert.title}. ${alert.consequence} ${alert.action}`,
                payload: { removalDate: expectedRemovalDate },
              });
            }
          }
          if (!readiness.ready && c.readiness.ready) {
            regressions++;
            const alert = describeChannelEvent("readiness_regression", {
              ...ctx,
              detail: gaps.join("; "),
            });
            await ch.insertEvent({
              id: Id.next(),
              connectionId: c.id,
              propertyId: c.propertyId,
              type: "readiness_regression",
              severity: alert.severity,
              message: `${alert.title}. ${alert.consequence} ${alert.action}`,
              payload: { issues: gaps },
            });
            const next = transition(c.state, "readiness_failed");
            await ch.updateConnection(c.id, {
              readiness,
              ...(next.ok ? { state: next.value } : {}),
              lastError: gaps.join("; "),
            });
          } else if (readiness.ready && c.state === "error") {
            const next = transition(c.state, "recovered");
            await ch.updateConnection(c.id, {
              readiness,
              ...(next.ok ? { state: next.value } : {}),
              isActive: true, // it said so just now; the webhook that says it may have got lost
              lastError: null,
            });
          } else await ch.updateConnection(c.id, { readiness });
        });
      } catch (e) {
        const invalid = e instanceof AuthError || e instanceof AuthorizationError;
        // the provider no longer has the channel (deleted in Channex, or a shared test hotel reclaimed)
        const removed = e instanceof ValidationError && e.details.status === 404;
        const type = invalid
          ? "credentials_invalid"
          : removed
            ? "channel_removed"
            : "provider_error";
        const alert = describeChannelEvent(type, {
          ...ctx,
          detail: e instanceof Error ? e.message : String(e),
        });
        await asSystem(deps.db, orgId, async (tx) => {
          const ch = new DrizzleChannelRepository(tx, orgId);
          // one open event per cause; the poll runs every five minutes and must not shout each time
          const open = await ch.listEvents({ connectionId: c.id, openOnly: true, limit: 50 });
          if (!open.some((ev) => ev.type === type))
            await ch.insertEvent({
              id: Id.next(),
              connectionId: c.id,
              propertyId: c.propertyId,
              type,
              severity: invalid || removed ? "p1" : alert.severity,
              message: `${alert.title}. ${alert.consequence} ${alert.action}`,
            });
          if (invalid || removed) {
            const next = transition(c.state, "provider_error");
            await ch.updateConnection(c.id, {
              ...(next.ok ? { state: next.value } : {}),
              ...(removed
                ? { isActive: false, readiness: { ready: false, issues: ["switched_off"] } }
                : {}),
              lastError: alert.title,
            });
          }
        });
      }
    }
  };
  await eachOrg(
    deps.log,
    "channel.health_poll",
    orgs.map((o) => o.id),
    poll,
  );
  deps.log.info({ checked, regressions }, "channel.health_poll");
  return { checked, regressions };
}
