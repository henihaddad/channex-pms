import type { Clock } from "../shared/clock.js";
import { Id } from "../shared/id.js";
import type { DomainEvent } from "../shared/domain-event.js";
import type {
  BookingRevisionPayload,
  CallMeta,
  ConnectivityProvider,
  RemoteBooking,
  UnreadableRevision,
} from "../connectivity/port.js";
import { ProjectionConflict, type BookingRepository, type IngestAlerts } from "./ports.js";
import { diffProjection, isNewerThan, projectRevision } from "./projection.js";

export interface IngestDeps {
  provider: ConnectivityProvider;
  repo: BookingRepository;
  clock: Clock;
  orgId: string;
  alerts?: IngestAlerts;
  log?: { info(o: object, m: string): void; warn(o: object, m: string): void };
}

export interface IngestSummary {
  seen: number;
  applied: number;
  duplicates: number;
  reacked: number;
  acked: number;
  ackFailures: number;
  stale: number;
  /** What could not be taken in. It stays in the feed, unacknowledged, and the next run tries again. */
  failed: UnreadableRevision[];
}

const nothingYet = (): IngestSummary => ({
  seen: 0,
  applied: 0,
  duplicates: 0,
  reacked: 0,
  acked: 0,
  ackFailures: 0,
  stale: 0,
  failed: [],
});

export const ACK_SWEEP_AFTER_MS = 5 * 60 * 1000;
export const ACK_ALERT_AFTER_MS = 10 * 60 * 1000;
/** A revision the feed still serves this long after we acknowledged it was not acknowledged there. */
export const ACK_SETTLES_MS = 2 * 60 * 1000;

/**
 * Pull the revisions feed for a property and apply the ack loop (spec 05 §5.6):
 * duplicate → skip; stored but unacked → re-ack; new → transaction then ack.
 * The ack happens only after the local transaction commits (BK-1, CX-6).
 *
 * A revision that cannot be taken in does not hold back those behind it (BK-10): it is tried once
 * more at the end, stays unacknowledged, and the summary names it.
 */
export async function ingestProperty(
  deps: IngestDeps,
  propertyId: string,
  meta: CallMeta,
): Promise<IngestSummary> {
  const s = nothingYet();
  // The feed lists unacked revisions only and pages by offset (docs: Bookings Collection), so
  // acking a page shrinks the feed and "page 2" would skip a hundred revisions. After a page that
  // brought new revisions the feed is read from its first page again; a page of only known
  // revisions (acks that failed) moves on by offset.
  const seen = new Set<string>();
  const again: BookingRevisionPayload[] = [];
  const unreadable = new Map<string, UnreadableRevision>();
  let cursor: string | undefined;
  for (let round = 0; round < MAX_FEED_ROUNDS; round += 1) {
    const page = await deps.provider.listBookingRevisions(propertyId, cursor, {
      ...meta,
      dedupeKey: `${meta.dedupeKey}:feed:${cursor ?? "1"}:${String(round)}`,
    });
    for (const r of page.unreadable ?? []) unreadable.set(r.revisionId, r);
    let fresh = 0;
    for (const rev of page.revisions) {
      if (seen.has(rev.systemId)) continue;
      seen.add(rev.systemId);
      fresh += 1;
      s.seen += 1;
      // a read that fails is the store's trouble, not this revision's: it ends the run
      const existing = await deps.repo.findRevision(rev);
      if (existing?.ackedAt && !overdue(existing.ackedAt, deps.clock)) {
        s.duplicates += 1;
        continue;
      }
      if (existing) {
        s.reacked += 1;
        await ack(deps, [existing.channexRevisionId], meta, s);
        continue;
      }
      try {
        await applyOne(deps, rev, s);
      } catch {
        again.push(rev);
        continue;
      }
      await ack(deps, [rev.revisionId], meta, s);
    }
    if (!page.nextCursor) break;
    cursor = fresh > 0 ? undefined : page.nextCursor;
  }
  for (const rev of again)
    try {
      // another run may have stored it while this one tried: that is why it was refused
      if (!(await deps.repo.findRevision(rev))) await applyOne(deps, rev, s);
      await ack(deps, [rev.revisionId], meta, s);
    } catch (e) {
      s.failed.push(refused(rev, e));
    }
  s.failed.push(...unreadable.values());
  return s;
}

const overdue = (ackedAt: string, clock: Clock): boolean =>
  clock.now().epochMilliseconds - Date.parse(ackedAt) >= ACK_SETTLES_MS;

const refused = (rev: BookingRevisionPayload, e: unknown): UnreadableRevision => ({
  revisionId: rev.revisionId,
  reason: e instanceof Error ? e.message : String(e),
  bookingId: rev.bookingId,
  status: rev.status,
  otaName: rev.otaName,
  otaReservationCode: rev.otaReservationCode,
  arrivalDate: rev.arrivalDate,
  departureDate: rev.departureDate,
});

export interface MissingSummary {
  /** What the feed itself brought on the way. */
  feed: IngestSummary;
  /** How many bookings were compared. */
  compared: number;
  /** The ones the feed did not have although they had not reached us, by the provider's id: taken in now. */
  found: string[];
  failed: UnreadableRevision[];
}

/**
 * The net under the feed (BK-11). The feed shows a revision until somebody acknowledges it, and
 * another system on the same account can do that before we have seen it: such a booking never comes
 * by again. So the bookings themselves are compared, and whatever ends on `from` or later and is
 * not stored as it is now is read and taken in.
 *
 * The list is read first and the feed after it. What is listed, not stored and not in the feed
 * either was acknowledged by somebody else; the other way round, a booking made in between would
 * look like one.
 */
export async function takeInMissing(
  deps: IngestDeps,
  propertyId: string,
  from: string,
  meta: CallMeta,
): Promise<MissingSummary> {
  const listed = new Map<string, RemoteBooking>();
  let cursor: string | undefined;
  do {
    const page = await deps.provider.listBookings({ propertyId, departureFrom: from }, cursor, {
      ...meta,
      dedupeKey: `${meta.dedupeKey}:bookings:${cursor ?? "1"}`,
    });
    for (const b of page.bookings) listed.set(b.revisionId, b);
    cursor = page.nextCursor;
  } while (cursor);
  const feed = await ingestProperty(deps, propertyId, meta);
  const out: MissingSummary = { feed, compared: listed.size, found: [], failed: [] };
  const known = await deps.repo.knownRevisions([...listed.keys()]);
  // the feed has these, and could not take them in either: they are its trouble, not a loss
  for (const r of feed.failed) known.add(r.revisionId);
  for (const b of listed.values()) {
    if (known.has(b.revisionId)) continue;
    // one that came and went without us has nothing left to tell
    if (b.status === "cancelled" && !(await deps.repo.loadProjection(b.id))) continue;
    try {
      // the revision, not the booking: only that has the names the feed would give it
      const rev = await deps.provider.getBookingRevision(
        { id: b.revisionId },
        { ...meta, dedupeKey: `${meta.dedupeKey}:revision:${b.revisionId}` },
      );
      if (await deps.repo.findRevision(rev)) continue;
      await applyOne(deps, rev, nothingYet(), b.bookedAt);
      // somebody else acknowledged it: there is nothing left to acknowledge
      await deps.repo.markAcked([rev.revisionId], deps.clock.now().toString());
      out.found.push(b.id);
    } catch (e) {
      out.failed.push({
        revisionId: b.revisionId,
        reason: e instanceof Error ? e.message : String(e),
        bookingId: b.id,
        status: b.status,
        arrivalDate: b.arrivalDate,
        departureDate: b.departureDate,
      });
    }
  }
  return out;
}

/** A backlog of a million revisions in one run is a bug, not a Tuesday. */
const MAX_FEED_ROUNDS = 10_000;

/** How often a revision is projected again because the booking changed under it. */
const MAX_PROJECTIONS = 5;

/** Apply a single revision. `bookedAt` is for one that reaches us long after the guest booked. */
export async function applyOne(
  deps: IngestDeps,
  rev: BookingRevisionPayload,
  s: IngestSummary,
  bookedAt?: string,
): Promise<void> {
  for (let attempt = 1; ; attempt += 1)
    try {
      await projectAndApply(deps, rev, s, bookedAt);
      return;
    } catch (e) {
      // somebody moved the stay, or another revision landed, while we were looking at it
      if (!(e instanceof ProjectionConflict) || attempt === MAX_PROJECTIONS) throw e;
    }
}

async function projectAndApply(
  deps: IngestDeps,
  rev: BookingRevisionPayload,
  s: IngestSummary,
  bookedAt?: string,
): Promise<void> {
  const now = deps.clock.now().toString();
  const prev = await deps.repo.loadProjection(rev.bookingId);
  const bookingId = prev?.bookingId ?? Id.next();
  if (!isNewerThan(rev, prev)) {
    // out-of-order delivery: keep the history, never regress the projection (BK-5)
    s.stale += 1;
    await deps.repo.applyRevision({ revision: rev, projection: null, diff: null, events: [], now });
    return;
  }
  const next = projectRevision(rev, bookingId, prev);
  const diff = diffProjection(prev, next);
  const events: Array<Omit<DomainEvent, "id">> = [
    {
      type: "booking.revision_applied",
      orgId: deps.orgId as Id,
      aggregate: { kind: "booking", id: bookingId as Id },
      payload: {
        bookingId,
        propertyId: next.propertyId,
        revisionId: rev.revisionId,
        status: rev.status,
        diff,
      },
      occurredAt: now,
      dedupeKey: `booking.revision_applied:${rev.systemId}`,
    },
  ];
  if (diff.mappingState !== "mapped") {
    events.push({
      type: "booking.unmapped",
      orgId: deps.orgId as Id,
      aggregate: { kind: "booking", id: bookingId as Id },
      payload: { bookingId, propertyId: next.propertyId, mappingState: diff.mappingState },
      occurredAt: now,
      dedupeKey: `booking.unmapped:${rev.systemId}`,
    });
    await deps.alerts?.unmappedBooking({
      bookingId,
      propertyId: next.propertyId,
      mappingState: diff.mappingState,
    });
  }
  await deps.repo.applyRevision({
    revision: rev,
    projection: next,
    diff,
    events,
    now,
    ...(bookedAt ? { bookedAt } : {}),
  });
  s.applied += 1;
}

async function ack(
  deps: IngestDeps,
  channexRevisionIds: string[],
  meta: CallMeta,
  s: IngestSummary,
): Promise<void> {
  try {
    await deps.provider.ackBookingRevisions(channexRevisionIds, {
      ...meta,
      dedupeKey: `${meta.dedupeKey}:ack`,
    });
    await deps.repo.markAcked(channexRevisionIds, deps.clock.now().toString());
    s.acked += channexRevisionIds.length;
  } catch (e) {
    // stored but unacked: the sweep re-acks; Channex keeps re-serving it, which findRevision absorbs
    s.ackFailures += channexRevisionIds.length;
    deps.log?.warn(
      { ids: channexRevisionIds, err: e instanceof Error ? e.message : String(e) },
      "booking.ack.failed",
    );
  }
}

/** Safety net (BK-3): re-ack anything unacked after 5 minutes; alert after 10, inside Channex's 30-minute warning. */
export async function ackSweep(
  deps: IngestDeps,
  meta: CallMeta,
): Promise<{ reacked: number; alerted: number; failed: number }> {
  const nowMs = deps.clock.now().epochMilliseconds;
  const before = new Date(nowMs - ACK_SWEEP_AFTER_MS).toISOString();
  const stale = await deps.repo.listUnacked(before);
  let reacked = 0;
  let alerted = 0;
  let failed = 0;
  for (const r of stale) {
    const ageMs = nowMs - new Date(r.receivedAt).getTime();
    if (ageMs >= ACK_ALERT_AFTER_MS) {
      alerted += 1;
      await deps.alerts?.ackLagging({ revisionId: r.revisionId, propertyId: r.propertyId, ageMs });
    }
    try {
      await deps.provider.ackBookingRevisions([r.channexRevisionId], {
        ...meta,
        dedupeKey: `${meta.dedupeKey}:sweep:${r.channexRevisionId}`,
      });
      await deps.repo.markAcked([r.channexRevisionId], deps.clock.now().toString());
      reacked += 1;
    } catch {
      failed += 1;
    }
  }
  return { reacked, alerted, failed };
}
