import type { BookingRevisionPayload } from "../connectivity/port.js";
import type { DomainEvent } from "../shared/domain-event.js";
import { Id } from "../shared/id.js";
import { ProjectionConflict, type BookingRepository, type StoredRevisionRef } from "./ports.js";
import type { BookingProjection, RevisionDiff } from "./types.js";

/** In-memory booking repository with the same contract as the Drizzle one. Tests and chaos runner only. */
export class MemoryBookingRepository implements BookingRepository {
  readonly revisions = new Map<
    string,
    StoredRevisionRef & { revision: BookingRevisionPayload; diff: RevisionDiff | null }
  >(); // by systemId
  readonly projections = new Map<string, BookingProjection>(); // by channexBookingId
  readonly events: Array<Omit<DomainEvent, "id">> = [];

  async findRevision(rev: {
    systemId: string;
    revisionId: string;
  }): Promise<StoredRevisionRef | null> {
    return (
      this.revisions.get(rev.systemId) ??
      [...this.revisions.values()].find((r) => r.channexRevisionId === rev.revisionId) ??
      null
    );
  }

  async knownRevisions(revisionIds: readonly string[]): Promise<Set<string>> {
    const stored = new Set([...this.revisions.values()].map((r) => r.channexRevisionId));
    return new Set(revisionIds.filter((id) => stored.has(id)));
  }

  async loadProjection(channexBookingId: string): Promise<BookingProjection | null> {
    return this.projections.get(channexBookingId) ?? null;
  }

  async applyRevision(input: {
    revision: BookingRevisionPayload;
    projection: BookingProjection | null;
    diff: RevisionDiff | null;
    events: Array<Omit<DomainEvent, "id">>;
    now: string;
  }): Promise<{ revisionId: string }> {
    const rev = input.revision;
    if (this.revisions.has(rev.systemId))
      throw new Error(`duplicate system_id ${rev.systemId} (INV-4)`);
    const p = input.projection;
    if (p && p.version !== this.projections.get(rev.bookingId)?.version)
      throw new ProjectionConflict(rev.bookingId);
    const id = Id.next();
    this.revisions.set(rev.systemId, {
      revisionId: id,
      channexRevisionId: rev.revisionId,
      bookingId:
        input.projection?.bookingId ?? this.projections.get(rev.bookingId)?.bookingId ?? "",
      propertyId: rev.propertyId,
      ackedAt: null,
      receivedAt: input.now,
      revision: rev,
      diff: input.diff,
    });
    if (p) this.projections.set(rev.bookingId, { ...p, version: rev.systemId });
    this.events.push(...input.events);
    return { revisionId: id };
  }

  async markAcked(channexRevisionIds: string[], at: string): Promise<void> {
    for (const r of this.revisions.values())
      if (channexRevisionIds.includes(r.channexRevisionId)) r.ackedAt = at;
  }

  async listUnacked(before: string): Promise<StoredRevisionRef[]> {
    return [...this.revisions.values()].filter((r) => !r.ackedAt && r.receivedAt <= before);
  }
}
