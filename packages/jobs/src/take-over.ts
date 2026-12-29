import {
  adoptProperty,
  calendarEnded,
  DEFAULT_HORIZON_DAYS,
  hourAt,
  Id,
  initialProvisioning,
  limitsAsSeen,
  LocalDate,
  Money,
  ok,
  takeOver,
  ValidationError,
  webhookCredentials,
  type AriSnapshot,
  type Clock,
  type ConnectivityProvider,
  type Crypto,
  type RemoteListingCalendar,
  type Result,
  type TableLimits,
  type TakenOver,
} from "@pms/core";
import { withIdMap } from "@pms/connectivity";
import {
  asSystem,
  DrizzleAnalyticsRepository,
  DrizzleAriStore,
  DrizzleBookingRulesRepository,
  DrizzleOperationsRepository,
  DrizzlePropertyRepository,
  lockPlaces,
  type Db,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { recountNights } from "./availability.js";
import { mirrorChannels } from "./channels.js";
import { processBookings } from "./worker/booking-process.js";

/**
 * A listing that lived elsewhere before (spec 05 §5.3a): a property that is on the channel manager
 * already, or one read from the channel that sells it. It comes with the prices, closed nights,
 * reservations and channels it has, and nothing goes on sale because it moved.
 */

/** How far a taken-over property has got, in `refs.adopted` of its setup. */
export const ADOPTED = { calendar: "calendar", handOver: "hand_over", done: "done" } as const;

interface Listing {
  orgId: string;
  propertyId: string;
}

/**
 * Link a property that is on the provider under `remoteId`, in the caller's transaction. Its rooms
 * and rates are here at once; the setup that follows reads the rest. Throws `RemotePropertyTaken`
 * when it belongs to somebody here already.
 */
export async function adoptRemoteProperty(
  deps: { provider: ConnectivityProvider; clock: Clock; crypto: Crypto },
  tx: Tx,
  orgId: string,
  remoteId: string,
): Promise<Result<{ propertyId: string }>> {
  const imp = await deps.provider.importProperty(
    { id: remoteId },
    { dedupeKey: `adopt:${remoteId}`, requestId: `adopt:${remoteId}` },
  );
  const repo = new DrizzlePropertyRepository(tx, orgId);
  const adopted = await adoptProperty(
    {
      repo,
      clock: deps.clock,
      orgId: orgId as Id,
      webhookCredentials: () => webhookCredentials(deps.crypto),
    },
    imp,
  );
  if (!adopted.ok) return adopted;
  const { property, roomTypes, ratePlans } = adopted.value;
  await repo.setRemoteIds({
    propertyId: { local: property.id, remote: remoteId },
    roomTypes,
    ratePlans,
  });
  await repo.movedHere(property.id, deps.clock.now().epochMilliseconds);
  // from the rates on: one that has none over there gets its first
  await repo.saveProvisioning(property.id, {
    ...initialProvisioning(),
    step: "rate_plans",
    refs: {
      adopted: ADOPTED.calendar,
      property: remoteId,
      ...Object.fromEntries(roomTypes.map((r) => [`rt:${r.local}`, r.remote])),
      ...Object.fromEntries(ratePlans.map((r) => [`rp:${r.local}`, r.remote])),
    },
  });
  return ok({ propertyId: property.id });
}

export interface TakeOverDeps {
  db: Db;
  provider: ConnectivityProvider;
  clock: Clock;
  crypto: Crypto;
  log: Logger;
}

const meta = ({ propertyId }: Listing, what: string) => ({
  dedupeKey: `take_over:${propertyId}:${what}`,
  requestId: `take_over:${propertyId}`,
});

/** So many nights are read at once. */
const NIGHTS_A_READ = 365;

async function readNights(
  provider: ConnectivityProvider,
  at: Listing,
  range: { today: string; days: number },
  currencies: Record<string, string>,
): Promise<AriSnapshot> {
  const out: AriSnapshot = { availability: [], restrictions: [] };
  const today = LocalDate.parse(range.today);
  for (let from = 0; from < range.days; from += NIGHTS_A_READ) {
    const dateFrom = today.plusDays(from).toString();
    const dateTo = today.plusDays(Math.min(from + NIGHTS_A_READ, range.days) - 1).toString();
    const part = await provider.readAri(
      { propertyId: at.propertyId, dateFrom, dateTo, currencies },
      meta(at, `nights:${dateFrom}`),
    );
    out.availability.push(...part.availability);
    out.restrictions.push(...part.restrictions);
  }
  return out;
}

/**
 * Reads everything an adopted property has and stores it. The reading comes before the
 * transaction, whose last step (`finish`) says that it is done: broken off, it starts again.
 */
export async function takeOverProperty(
  deps: TakeOverDeps,
  at: Listing,
  finish: (tx: Tx) => Promise<void>,
): Promise<void> {
  const { orgId, propertyId } = at;
  const { place, ids } = await asSystem(deps.db, orgId, async (tx) => {
    const repo = new DrizzlePropertyRepository(tx, orgId);
    return { place: await repo.get(propertyId), ids: await repo.idMap(propertyId) };
  });
  if (!place) throw new Error(`property ${propertyId} not found`);
  const remote = { id: ids.property.remote };
  const here = withIdMap(deps.provider, ids);
  const { property } = await deps.provider.importProperty(remote, meta(at, "limits"));
  const nowMs = deps.clock.now().epochMilliseconds;
  const now = hourAt(nowMs, place.property.timezone);
  // the nights before the reservations: one that is booked in between must not look closed
  const nights = await readNights(
    here,
    at,
    { today: now.today, days: Math.min(property.limits.days, DEFAULT_HORIZON_DAYS) },
    Object.fromEntries(place.ratePlans.map((p) => [p.id, p.currency])),
  );
  const limits = limitsAsSeen(property.limits, nights, now);
  await processBookings(
    { ...deps, provider: here },
    { ...at, reason: "moved_here" },
    `take_over:${propertyId}`,
  );
  const channels = await deps.provider.listChannels(remote.id, meta(at, "channels"));
  const came = await asSystem(deps.db, orgId, async (tx) => {
    const taken = await fillCalendar(tx, orgId, propertyId, nowMs, { limits, nights });
    await mirrorChannels(deps, tx, orgId, propertyId, channels);
    await finish(tx);
    return taken;
  });
  deps.log.info(
    {
      ...at,
      nights: came.nights.length,
      asThere: came.nights.filter((n) => n.same).length,
      shut: came.nights.filter((n) => n.shut).length,
      channels: channels.length,
    },
    "take_over.done",
  );
}

/**
 * From here on our calendar is the one that counts: over there no plan follows another any more,
 * and no night closes by itself. Our booking rules do that, and send what they close.
 */
export async function takeTheLead(
  deps: Pick<TakeOverDeps, "db" | "provider" | "log">,
  at: Listing,
): Promise<void> {
  const ids = await asSystem(deps.db, at.orgId, (tx) =>
    new DrizzlePropertyRepository(tx, at.orgId).idMap(at.propertyId),
  );
  for (const { local, remote } of ids.ratePlans)
    try {
      await deps.provider.detachRatePlan({ id: remote }, meta(at, `plan:${local}`));
    } catch (e) {
      // it goes on following its parent, whose nights are ours: the nightly check says where that
      // comes out differently
      if (!(e instanceof ValidationError)) throw e;
      deps.log.warn({ ...at, ratePlanId: local, err: e.message }, "take_over.plan_not_detached");
    }
  await deps.provider.updatePropertySettings(
    { id: ids.property.remote },
    {
      state_length: DEFAULT_HORIZON_DAYS,
      max_day_advance: null,
      cut_off_time: null,
      cut_off_days: null,
    },
    meta(at, "settings"),
  );
}

export interface CalendarThere {
  limits: TableLimits;
  /** With our ids. */
  nights: AriSnapshot;
}

/**
 * Fill the empty calendar of a new listing with what it was, once the reservations we can know of
 * are here. A calendar that stopped somewhere is said: nobody but the host can open what comes
 * after it.
 */
export async function fillCalendar(
  tx: Tx,
  orgId: string,
  propertyId: string,
  nowMs: number,
  { limits, nights }: CalendarThere,
): Promise<TakenOver> {
  await lockPlaces(tx, [propertyId]);
  const places = new DrizzlePropertyRepository(tx, orgId);
  const place = await places.get(propertyId);
  if (!place) throw new Error(`property ${propertyId} not found`);
  const now = hourAt(nowMs, place.property.timezone);
  const days = DEFAULT_HORIZON_DAYS;
  for (const t of place.roomTypes)
    await places.seedAvailability(propertyId as Id, t.id, now.today, days, t.countOfRooms);
  // first who is in which room: what is not on sale besides was closed
  await recountNights(tx, orgId, propertyId, nowMs, "taken_over");
  const store = new DrizzleAriStore(tx);
  const last = LocalDate.parse(now.today)
    .plusDays(days - 1)
    .toString();
  const free = new Map(place.roomTypes.map((t) => [t.id as string, new Map<string, number>()]));
  for (const n of await store.roomsLeft(propertyId, now.today, last))
    free.get(n.roomTypeId)?.set(n.date, n.available);
  const came = takeOver({
    now,
    days,
    limits,
    there: nights,
    types: place.roomTypes.map((t) => ({
      id: t.id,
      rooms: t.countOfRooms,
      plans: place.ratePlans.filter((p) => p.roomTypeId === t.id).map((p) => p.id),
      free: free.get(t.id)!,
    })),
  });
  await store.takeOver(propertyId, orgId, came.nights);
  const rooms = new DrizzleOperationsRepository(tx, orgId);
  for (const c of came.closed)
    await rooms.insertBlock({
      ...{ id: Id.next(), propertyId, ...c, unitId: null },
      ...{ reason: "closed_before", reducesAvailability: true },
    });
  await new DrizzleBookingRulesRepository(tx, orgId).save(propertyId, came.rules, null);
  await recountNights(tx, orgId, propertyId, nowMs, "taken_over");
  if (came.endsAfter !== undefined) {
    const { title } = place.property;
    const ended = calendarEnded({ propertyId, propertyTitle: title, last: came.endsAfter });
    await new DrizzleAnalyticsRepository(tx, orgId).raise([ended], now.today);
  }
  return came;
}

/** The calendar of a listing on a channel, as the nights of its one room and one rate here. */
export function calendarOfListing(
  { currency, days }: RemoteListingCalendar,
  limits: Omit<TableLimits, "days">,
  ids: { roomTypeId: string; ratePlanId: string },
): CalendarThere {
  return {
    limits: { ...limits, days: days.length },
    nights: {
      availability: days.map((d) => ({
        ...{ roomTypeId: ids.roomTypeId, date: d.date },
        availability: d.available ? 1 : 0,
      })),
      restrictions: days.map((d) => ({
        ...{ ratePlanId: ids.ratePlanId, date: d.date },
        rate: d.price === null ? 0 : Money.fromUnits(d.price, currency).minor,
        minStay: d.minNights ?? 1,
        maxStay: d.maxNights ?? 0,
        closedToArrival: d.closedToArrival ?? false,
        closedToDeparture: d.closedToDeparture ?? false,
        stopSell: false,
      })),
    },
  };
}
