import { and, eq, isNull, sql } from "drizzle-orm";
import { Id, type DomainEvent } from "@pms/core";
import * as s from "../schema/index.js";
import type { Db } from "../client.js";
import { rowsOf, withoutTenant, type Tx } from "../tenant.js";

/** Write a domain event in the caller's transaction (transactional outbox, spec 03 §3.9). */
export async function enqueueOutbox(
  tx: Tx,
  event: Omit<DomainEvent, "id"> & { id?: Id },
): Promise<DomainEvent> {
  const full: DomainEvent = { id: event.id ?? Id.next(), ...event };
  await tx
    .insert(s.outboxEvent)
    .values({
      id: full.id,
      orgId: full.orgId,
      type: full.type,
      aggregate: full.aggregate,
      payload: full.payload,
      dedupeKey: full.dedupeKey,
      requestId: full.requestId ?? null,
      occurredAt: full.occurredAt,
    })
    .onConflictDoNothing({ target: s.outboxEvent.dedupeKey });
  return full;
}

/**
 * Ask for something to be done once the caller's changes are saved: a push, a pull, a sync. Everybody
 * who asks for the same thing before it goes out shares one event; a change that comes after gets an
 * event of its own, so nothing is left behind (spec 05 §5.4.4).
 *
 * The event that still waits is locked until this transaction ends. The publisher passes over locked
 * events, so it cannot send this one before our rows are there to be read. When another transaction
 * holds it we write a second one: a job too many finds nothing to do, a job too few leaves a sold room
 * on sale. Returns whether a new event was written.
 */
export async function askOutbox(
  tx: Tx,
  ask: Omit<DomainEvent, "id" | "dedupeKey">,
): Promise<boolean> {
  const id = Id.next();
  const written = rowsOf(
    await tx.execute(sql`
      with waiting as materialized (
        select id from outbox_event
        where published_at is null and org_id = ${ask.orgId} and type = ${ask.type}
          and aggregate->>'id' = ${ask.aggregate.id}
        order by occurred_at limit 1
        for update skip locked
      )
      insert into outbox_event (id, org_id, type, aggregate, payload, dedupe_key, request_id, occurred_at)
      select ${id}::uuid, ${ask.orgId}::uuid, ${ask.type}::text, ${JSON.stringify(ask.aggregate)}::jsonb,
             ${JSON.stringify(ask.payload)}::jsonb, ${`${ask.type}:${ask.aggregate.id}:${id}`}::text,
             ${ask.requestId ?? null}::text, ${ask.occurredAt}::timestamptz
      where not exists (select 1 from waiting)
      returning id`),
  );
  return written.length > 0;
}

export interface OutboxPublisher {
  /** Deliver the event to the queue. Must be idempotent on dedupeKey. */
  publish(event: DomainEvent): Promise<void>;
  /** The queue did not take it, for the `attempt`-th time; it is offered again after the others. */
  refused?(event: DomainEvent, error: unknown, attempt: number): void;
}

const EVENT = sql`id, org_id, type, aggregate, payload, dedupe_key, request_id, attempts,
  to_char(occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as occurred_at`;

const eventOf = (r: Record<string, unknown>): DomainEvent => ({
  id: r.id as Id,
  orgId: r.org_id as Id,
  type: r.type as string,
  aggregate: r.aggregate as DomainEvent["aggregate"],
  payload: r.payload,
  dedupeKey: r.dedupe_key as string,
  occurredAt: r.occurred_at as string,
  ...(r.request_id ? { requestId: r.request_id as string } : {}),
});

/**
 * Publisher loop step: claim a batch with SKIP LOCKED, publish, mark. Runs as
 * the connecting role without a tenant setting, so it needs the pms_owner-level
 * connection (the worker's), never a tenant transaction. Exactly-once effect is
 * guaranteed by consumers checking processed_event, not by this loop.
 *
 * What the queue has refused before waits behind the rest: a batch full of events that nobody can
 * publish must not stop every push and every booking that comes after them.
 */
export async function drainOutbox(
  db: Db,
  publisher: OutboxPublisher,
  batch = 100,
): Promise<number> {
  return withoutTenant(db, async (tx) => {
    const list = rowsOf(
      await tx.execute(sql`
      select ${EVENT} from outbox_event e where published_at is null
      order by e.attempts, e.occurred_at limit ${batch} for update skip locked`),
    );
    let published = 0;
    for (const row of list) {
      const event = eventOf(row);
      try {
        await publisher.publish(event);
        await tx.execute(
          sql`update outbox_event set published_at = now(), attempts = attempts + 1 where id = ${event.id}`,
        );
        published += 1;
      } catch (e) {
        publisher.refused?.(event, e, Number(row.attempts) + 1);
        await tx.execute(
          sql`update outbox_event set attempts = attempts + 1 where id = ${event.id}`,
        );
      }
    }
    return published;
  });
}

/** Consumer-side idempotency: returns false when this consumer already processed the key. */
export async function claimEvent(
  tx: Tx,
  orgId: string,
  consumer: string,
  dedupeKey: string,
): Promise<boolean> {
  const rows = await tx
    .insert(s.processedEvent)
    .values({ orgId, consumer, dedupeKey })
    .onConflictDoNothing({ target: [s.processedEvent.consumer, s.processedEvent.dedupeKey] })
    .returning({ dedupeKey: s.processedEvent.dedupeKey });
  return rows.length === 1;
}

/**
 * Published events of one type that some of these consumers have not processed, oldest first
 * (across organizations, like the publisher). For the net under the queue (spec 05 §5.4.4).
 */
export async function eventsNotFollowed(
  db: Db,
  q: { type: string; consumers: readonly string[]; publishedFrom: string; publishedTo: string },
): Promise<DomainEvent[]> {
  return withoutTenant(db, async (tx) =>
    rowsOf(
      await tx.execute(sql`
        select ${EVENT} from outbox_event e
        where published_at between ${q.publishedFrom}::timestamptz and ${q.publishedTo}::timestamptz
          and type = ${q.type}
          and (select count(*) from processed_event d
            where d.dedupe_key = e.dedupe_key
              and d.consumer in (${sql.join(
                q.consumers.map((c) => sql`${c}`),
                sql`, `,
              )})) < ${q.consumers.length}
        order by e.occurred_at limit 500`),
    ).map(eventOf),
  );
}

export async function pendingOutboxCount(tx: Tx, orgId: string): Promise<number> {
  const rows = await tx
    .select({ id: s.outboxEvent.id })
    .from(s.outboxEvent)
    .where(and(eq(s.outboxEvent.orgId, orgId), isNull(s.outboxEvent.publishedAt)));
  return rows.length;
}
