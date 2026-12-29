import type { BookingRevisionPayload } from "../connectivity/port.js";
import type { DomainEvent } from "../shared/domain-event.js";
import type { BookingProjection, RevisionDiff } from "./types.js";

export interface StoredRevisionRef {
  revisionId: string;
  channexRevisionId: string;
  bookingId: string;
  propertyId: string;
  ackedAt: string | null;
  receivedAt: string;
}

/**
 * The booking changed between reading and writing it: another revision was applied, or a person
 * moved the stay. Read it again and project again; writing would undo what the other one did.
 */
export class ProjectionConflict extends Error {
  constructor(channexBookingId: string) {
    super(`booking ${channexBookingId} changed since it was read`);
    this.name = "ProjectionConflict";
  }
}

/**
 * Persistence for ingestion. `applyRevision` is one transaction: revision row,
 * projection upsert, room nights, guest, outbox events (spec 04 §4.4). It throws
 * `ProjectionConflict` when the projection was made from something that is no longer there.
 */
export interface BookingRepository {
  /** The stored copy of a revision, by either of its names: not every answer carries both. */
  findRevision(rev: { systemId: string; revisionId: string }): Promise<StoredRevisionRef | null>;
  /** Which of these revisions, by the provider's id, are stored. */
  knownRevisions(revisionIds: readonly string[]): Promise<Set<string>>;
  loadProjection(channexBookingId: string): Promise<BookingProjection | null>;
  applyRevision(input: {
    revision: BookingRevisionPayload;
    /** Null when the revision is stale (BK-5): history is stored, projection untouched. */
    projection: BookingProjection | null;
    diff: RevisionDiff | null;
    events: Array<Omit<DomainEvent, "id">>;
    now: string;
    /** When the guest booked, if that was not just now. */
    bookedAt?: string;
  }): Promise<{ revisionId: string }>;
  markAcked(revisionIds: string[], at: string): Promise<void>;
  /** Unacked revisions received before `before` (ISO). */
  listUnacked(before: string): Promise<StoredRevisionRef[]>;
}

export interface IngestAlerts {
  unmappedBooking(input: {
    bookingId: string;
    propertyId: string;
    mappingState: string;
  }): Promise<void>;
  ackLagging(input: { revisionId: string; propertyId: string; ageMs: number }): Promise<void>;
}
