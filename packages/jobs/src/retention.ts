import { CLEAN_PHOTOS, GUEST_KEYS_VERSION, type Clock, type Crypto } from "@pms/core";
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
import { forgetOldCalendarEntries } from "./calendar-links.js";
import { forgetOldGuests, tidyGuests } from "./guest-care.js";
import { forgetOldNotices } from "./notices.js";
import { purgeCardMetadata } from "./operations.js";
import { forgetOldPrices } from "./price-history.js";

export interface RetentionDeps {
  db: Db;
  clock: Clock;
  crypto: Crypto;
  log: Logger;
}

/** What is kept for a time and no longer (spec 13 §13.4). Each answers how many it let go. */
const KINDS = {
  cards: async (d: RetentionDeps) => (await purgeCardMetadata(d)).purged,
  notices: (d: RetentionDeps) => forgetOldNotices(d),
  calendars: (d: RetentionDeps) => forgetOldCalendarEntries(d),
  prices: (d: RetentionDeps) => forgetOldPrices(d),
  /**
   * Photos of a clean, once nobody can complain about it any more (OPS-8). Those of something broken
   * stay as long as somebody may still look at it: until a month after it was repaired.
   */
  photos: (d: RetentionDeps) =>
    inParts(
      d,
      (limit) => sql`delete from clean_photo where id in (
        select ph.id from clean_photo ph left join maintenance_issue i on i.id = ph.issue_id
        where ph.created_at < ${ago(d, CLEAN_PHOTOS.days)} and (i.id is null or i.closed_at < ${ago(d, 30)}) limit ${limit})`,
    ),
  /** Why somebody could not do a clean is often an illness; that they could not stays (CLN-5). */
  reasons: (d: RetentionDeps) =>
    inParts(
      d,
      (
        limit,
      ) => sql`update turnover_task t set declined = (select jsonb_agg(n - 'why' order by at) from jsonb_array_elements(t.declined) with ordinality as x(n, at))
        where t.id in (select id from turnover_task where date < (${ago(d, CLEAN_PHOTOS.days)})::date and declined @? '$[*].why' limit ${limit})`,
    ),
  /** What the channel manager told us is kept for finding out what went wrong. */
  webhooks: (d: RetentionDeps) =>
    inParts(d, (limit) => {
      const over = sql`state = any(array['received', 'processed', 'failed', 'dead']) and received_at < ${ago(d, 90)}`;
      return sql`delete from inbound_webhook where id in (select id from inbound_webhook where ${over} limit ${limit})`;
    }),
  /** What happened here, once everybody has been told: a plugin that was not reached yet still is. */
  events: (d: RetentionDeps) =>
    inParts(
      d,
      (limit) => sql`delete from outbox_event where id in (
        select o.id from outbox_event o where o.published_at < ${ago(d, 30)}
          and not exists (select 1 from plugin_delivery p where p.event_id = o.id and p.state in ('pending', 'failed'))
        limit ${limit})`,
    ),
  /** Who has seen which event is only of use as long as the event can come again. */
  followed: (d: RetentionDeps) =>
    inParts(
      d,
      (limit) => sql`delete from processed_event where (consumer, dedupe_key) in (
        select consumer, dedupe_key from processed_event where processed_at < ${ago(d, 30)} limit ${limit})`,
    ),
  /** What somebody said about an opportunity, which nobody looks at after thirteen months. */
  decisions: (d: RetentionDeps) =>
    inParts(
      d,
      (limit) => sql`delete from opportunity_decision where id in (
        select id from opportunity_decision where decided_at < ${ago(d, 400)} limit ${limit})`,
    ),
  /** What became of a guest's question: the page looks back thirty days. */
  answers: (d: RetentionDeps) =>
    inParts(
      d,
      (limit) => sql`delete from auto_answer where id in (
        select id from auto_answer where created_at < ${ago(d, 400)} limit ${limit})`,
    ),
  exports: (d: RetentionDeps) =>
    inParts(
      d,
      (limit) => sql`update data_export set state = 'expired', bundle = null where id in (
        select id from data_export where bundle is not null and expires_at <= ${ago(d, 0)} limit ${limit})`,
    ),
  /**
   * What somebody typed who began to book and did not finish, or has booked since. As long as they
   * have money to come from us, we know whose it is.
   */
  holds: (d: RetentionDeps) =>
    inParts(
      d,
      (limit) => sql`update booking_hold set guest_enc = null where id in (
        select h.id from booking_hold h where h.guest_enc is not null and h.state <> 'held' and h.expires_at < ${ago(d, 30)}
          and not exists (select 1 from payment_attempt a where a.hold_id = h.id and a.state = 'returning') limit ${limit})`,
    ),
  /** Whose card it is was stored once, and never shown to anybody. */
  cardholders: (d: RetentionDeps) =>
    inParts(
      d,
      (limit) => sql`update payment_instrument set cardholder = null where id in (
        select id from payment_instrument where cardholder is not null limit ${limit})`,
    ),
  /** Not gone, but no longer in the open, and found again by its mark. */
  sealed: (d: RetentionDeps) => sealWhatWasOpen(d),
  /** Rows of guests nobody booked with any more. Who is one person has to be known before the next. */
  tidied: (d: RetentionDeps) => tidyGuests(d),
  /** GST-6: whoever was last heard of longer ago than their host keeps guests. */
  guests: (d: RetentionDeps) => forgetOldGuests(d),
};

export type Forgotten = Partial<Record<keyof typeof KINDS, number>>;

/**
 * `retention.purge`, every night: every kind has its turn, whatever became of the one before it.
 * If any of them went wrong the job has failed all the same, because what stays behind is what
 * should no longer be here (PCI-4, PRIV-1).
 */
export async function forgetWhatIsOver(deps: RetentionDeps): Promise<Forgotten> {
  const gone: Forgotten = {};
  const failed: string[] = [];
  for (const [kind, forget] of Object.entries(KINDS))
    try {
      gone[kind as keyof Forgotten] = await forget(deps);
    } catch (err) {
      failed.push(kind);
      deps.log.error({ kind, err }, "retention.purge.failed");
    }
  deps.log.info(gone, "retention.purge.run");
  if (failed.length > 0) throw new Error(`not purged: ${failed.join(", ")}`);
  return gone;
}

const ago = ({ clock }: RetentionDeps, days: number) =>
  sql`${new Date(clock.now().epochMilliseconds - days * 86_400_000).toISOString()}::timestamptz`;

/** Rows a statement touches at once, so that no statement holds the table for long. */
const PART = 5_000;

async function inParts(
  { db }: RetentionDeps,
  statement: (limit: number) => ReturnType<typeof sql>,
): Promise<number> {
  let all = 0;
  for (let n = PART; n === PART; all += n)
    n = await withoutTenant(
      db,
      async (tx) => (await rawRows(tx, sql`${statement(PART)} returning 1`)).length,
    );
  return all;
}

/** What was written of a guest before the history was kept without names, made like today's. */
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
