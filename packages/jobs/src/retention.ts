import { GUEST_KEYS_VERSION, type Clock, type Crypto } from "@pms/core";
import {
  asSystem,
  DrizzleBookingRepository,
  DrizzleMessagingRepository,
  rawRows,
  renewGuests,
  sealOldForms,
  sql,
  trimOldWebhooks,
  withoutTenant,
  type Db,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { forgetOldGuests, tidyGuests } from "./guest-care.js";

export interface RetentionDeps {
  db: Db;
  clock: Clock;
  crypto: Crypto;
  log: Logger;
}

/** How many days each thing is kept (spec 13 §13.4). */
const KEPT_DAYS = {
  /** A card's masked number, after the guest has left. */
  cards: 30,
  /** What the channel manager told us: for finding out what went wrong. */
  webhooks: 90,
  /** What happened here, once everybody who follows it has been told. */
  events: 30,
  /** What somebody typed who began to book and did not finish. */
  holds: 30,
} as const;

export interface Purged {
  cards: number;
  webhooks: number;
  events: number;
  exports: number;
  holds: number;
  /** Rows from before 0044 with a guest in the open, or without the marks that find them again. */
  sealed: number;
  /** Guests who were last heard of longer ago than their host keeps them (GST-6). */
  forgotten: number;
  /** Conversations, reviews and requests of people who never became a guest, just as old. */
  words: number;
}

/**
 * Every night at 04:40 UTC, and when an operator asks: what is over its time goes. Failing is a P1:
 * what is promised to a guest is not kept then.
 */
export async function purgeWhatIsOver(deps: RetentionDeps): Promise<Purged> {
  const { db, clock } = deps;
  const before = (days: number): string =>
    new Date(clock.now().epochMilliseconds - days * 86_400_000).toISOString();
  const purged = {
    cards: (await purgeCardMetadata(deps)).purged,
    webhooks: await inParts(db, (limit) => {
      const over = sql`state = any(array['received', 'processed', 'failed', 'dead']) and received_at < ${before(KEPT_DAYS.webhooks)}::timestamptz`;
      return sql`delete from inbound_webhook where id in (select id from inbound_webhook where ${over} limit ${limit}) returning 1`;
    }),
    // a plugin that was not reached yet is still told what happened
    events: await inParts(
      db,
      (limit) =>
        sql`delete from outbox_event where id in (
              select o.id from outbox_event o where o.published_at < ${before(KEPT_DAYS.events)}::timestamptz
                and not exists (select 1 from plugin_delivery d where d.event_id = o.id and d.state in ('pending', 'failed'))
              limit ${limit}) returning 1`,
    ),
    exports: await count(
      db,
      sql`update data_export set state = 'expired', bundle = null
          where bundle is not null and expires_at <= ${before(0)}::timestamptz returning 1`,
    ),
    holds: await count(
      db,
      sql`update booking_hold set guest_enc = null
          where guest_enc is not null and state <> 'held' and expires_at < ${before(KEPT_DAYS.holds)}::timestamptz returning 1`,
    ),
    // whose card it is was stored and never shown to anybody
    sealed: await inParts(
      db,
      (limit) =>
        sql`update payment_instrument set cardholder = null where id in (select id from payment_instrument where cardholder is not null limit ${limit}) returning 1`,
    ),
    ...{ forgotten: 0, words: 0 },
  };
  // who has seen which event is only of use as long as the event can come again
  await inParts(
    db,
    (limit) =>
      sql`delete from processed_event where (consumer, dedupe_key) in (
            select consumer, dedupe_key from processed_event where processed_at < ${before(KEPT_DAYS.events)}::timestamptz limit ${limit}) returning 1`,
  );
  purged.sealed += await sealWhatWasOpen(deps);
  // who is one person has to be known before it is time to forget them
  await tidyGuests(deps);
  Object.assign(purged, await forgetOldGuests(deps));
  deps.log.info(purged, "retention.purge");
  return purged;
}

/**
 * PCI-4: card metadata is purged after the retention window, and with it the right to charge a kept
 * card. When the guest agreed to it stays on record: that is no card data, and a bank may ask for it
 * months later.
 */
export async function purgeCardMetadata(
  { db }: Pick<RetentionDeps, "db">,
  retentionDays: number = KEPT_DAYS.cards,
): Promise<{ purged: number }> {
  const purged = await count(
    db,
    sql`update payment_instrument set masked_number = null, expiry = null, cardholder = null, provider_token_ref = null, provider = null, customer_ref = null, vcc_balance_minor = null, purge_after = now()
        where purge_after is null and created_at < now() - make_interval(days => ${retentionDays}::int)
          and booking_id in (select id from booking where departure_date < current_date - ${retentionDays}::int) returning 1`,
  );
  return { purged };
}

/** Rows a statement touches at once, so that no statement holds the table for long. */
const PART = 5_000;

async function count(db: Db, statement: ReturnType<typeof sql>): Promise<number> {
  return (await withoutTenant(db, (tx) => rawRows(tx, statement))).length;
}

async function inParts(
  db: Db,
  statement: (limit: number) => ReturnType<typeof sql>,
): Promise<number> {
  let all = 0;
  for (;;) {
    const n = await count(db, statement(PART));
    all += n;
    if (n < PART) return all;
  }
}

/** What was written of a guest before 0044, and how a part of it is made like today's. */
const WRITTEN_BEFORE: ReadonlyArray<{
  /** The organizations that have any. */
  whose: ReturnType<typeof sql>;
  seal: (tx: Tx, orgId: string, crypto: Crypto, limit: number) => Promise<number>;
}> = [
  {
    whose: sql`select distinct org_id from booking_revision where raw_payload is not null`,
    seal: (tx, orgId, crypto, limit) =>
      new DrizzleBookingRepository(tx, orgId, crypto).sealOldRevisions(limit),
  },
  {
    whose: sql`select distinct org_id from inbound_webhook where payload ? 'property_id'`,
    seal: (tx, _orgId, _crypto, limit) => trimOldWebhooks(tx, limit),
  },
  {
    whose: sql`select distinct org_id from booking_request where details ? 'guestName'`,
    seal: (tx, orgId, crypto, limit) =>
      new DrizzleMessagingRepository(tx, orgId, crypto).sealOldRequests(limit),
  },
  {
    whose: sql`select distinct org_id from pre_checkin where preferences is not null or arrival_time is not null`,
    seal: (tx, _orgId, crypto, limit) => sealOldForms(tx, crypto, limit),
  },
  {
    whose: sql`select distinct org_id from guest where keys_version < ${GUEST_KEYS_VERSION}`,
    seal: (tx, orgId, crypto, limit) => renewGuests({ tx, orgId, crypto }, limit),
  },
];
/** Rows in one transaction, and in one night: a large installation is done in a few of them. */
const AT_ONCE = 500;
const A_NIGHT = 50_000;
/** What a transaction costs that finds next to nothing, in rows. */
const A_PART = 10;

/** A night's worth of the old rows; once there are none left, this finds nothing. */
async function sealWhatWasOpen({ db, crypto }: RetentionDeps): Promise<number> {
  let sealed = 0;
  let room = A_NIGHT;
  for (const { whose, seal } of WRITTEN_BEFORE) {
    const orgs = await withoutTenant(db, (tx) => rawRows<{ org_id: string }>(tx, whose));
    for (const { org_id: orgId } of orgs)
      for (let n = AT_ONCE; n === AT_ONCE && room > 0; room -= Math.max(n, A_PART)) {
        n = await asSystem(db, orgId, (tx) => seal(tx, orgId, crypto, AT_ONCE));
        sealed += n;
      }
  }
  return sealed;
}
