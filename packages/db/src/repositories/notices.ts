import { sql, type SQL } from "drizzle-orm";
import { evaluate } from "@pms/authz";
import {
  ALONE_WITHIN_MS,
  EVENING,
  eveningKey,
  Id,
  isNoticeKind,
  parseNoticeSettings,
  placeName,
  shortName,
  soldHere,
  type AnswerOutcome,
  type CleanOfDay,
  type Crypto,
  type GrantRecord,
  type Notice,
  type NoticeKind,
  type NoticeNames,
  type NoticePerson,
  type NoticeSettings,
  type Told,
  type Unseen,
  type WrittenSince,
} from "@pms/core";
import { dayThere, todayThere } from "../moments.js";
import { zoneOfMost } from "../portfolio-day.js";
import { inTurn, isoAt, rawRows, uuids, type Tx } from "../tenant.js";
import { evaluated, scopeGraph } from "./identity.js";
import { cleaningJob, DrizzleOperationsRepository, HOUSE_TIMES } from "./operations.js";
import { payoutStillFailed } from "./owners.js";
import { ANSWERS_HERE } from "./auto-answers.js";
import { LISTENING } from "./push.js";
import { UNANSWERED } from "./unanswered.js";

/** Somebody who can be told something in this organization (spec 09 §9.11). */
export interface NoticeReader extends NoticePerson {
  name: string;
  /** Where their mails go; null when nobody knows an address of theirs. */
  email: string | null;
  /** The key of the link that is their way in, sealed (spec 02 RBAC-13); null for an account. */
  linkSealed: string | null;
  locale: string;
  settings: NoticeSettings;
  /** Browsers and phones of theirs that show notices now. */
  devices: number;
  /** They did something in the app in the last two minutes. */
  active: boolean;
  /** The clock of the organization's places, until a device of theirs named its own. */
  zone: string;
}

/** A booking revision a look dealt with, and when it came in. */
export interface HeardRevision {
  id: string;
  at: number;
}

/** One notice for one person, before it is written. */
export interface NewNotice extends Notice {
  /** The id of the unseen one it takes the place of, so that links to that one keep working. */
  id?: string;
  userId: string;
  propertyId: string | null;
  urgent: boolean;
  key: string;
  pushAt: string | null;
  mailAt: string | null;
  /** Neither way is wanted: it stands in the list and asks for no attention. */
  quiet: boolean;
}

export interface StoredNotice extends Notice {
  id: string;
  userId: string;
  propertyId: string | null;
  urgent: boolean;
  createdAt: string;
  seenAt: string | null;
  readAt: string | null;
  settledAt: string | null;
}
/** A notice with everything its words are made of, for somebody who may read them. */
export interface ReadableNotice extends StoredNotice {
  names: NoticeNames;
}

/** An unseen notice about something there is news of, with when it was to go out. */
export interface PendingNotice extends Unseen {
  userId: string;
  pushAt: string | null;
  mailAt: string | null;
}

/** How long somebody counts as at work after they last did something. */
const ACTIVE_MINUTES = 2;
/** A push or a mail that is being sent is not taken a second time for this long. */
const LEASE_MINUTES = 2;
/** After this many tries a way that does not work is given up; the list still has it. */
const TRIES = 5;

/** It came in since, and nothing told them so: no page, no device, no mail. */
const untold = (since: string): SQL =>
  sql`n.created_at > ${since} and n.shown_at is null and n.pushed_at is null and n.mailed_at is null`;

const HANDS_ON: ReadonlySet<string> = new Set(["cleaner", "maintenance_tech"]);

const ms = (at: SQL): SQL => sql`(extract(epoch from ${at}) * 1000)::float8`;
/** When it was decided what becomes of a message a place may answer by itself (alias `a`). */
const DECIDED = sql`coalesce(a.settled_at, a.decided_at, a.created_at)`;
const ALONE_WITHIN = sql`make_interval(secs => ${ALONE_WITHIN_MS / 1000})`;
/** Somebody at the console did it: they and their team know. */
const NOT_BY_STAFF = (column: SQL): SQL => sql`(${column} is null or ${column} <> 'user')`;

export class DrizzleNoticeRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Pick<Crypto, "open">,
  ) {}

  // ---- the look: what was written since ---------------------------------------------------------

  /**
   * From when on to read, and the row held until the transaction ends, so two looks never tell the
   * same thing. An organization that is looked at for the first time starts now: its past is no
   * news. One that is a day old starts at its beginning.
   */
  async watch(nowIso: string): Promise<{ since: string; recent: HeardRevision[] }> {
    await this.tx.execute(sql`
      insert into notification_watch (org_id, seen_to)
      select id, case when created_at > ${nowIso}::timestamptz - interval '1 day' then created_at else ${nowIso}::timestamptz end
        from organization where id = ${this.orgId}
      on conflict (org_id) do nothing`);
    const [w] = await rawRows<{ since: string; recent: HeardRevision[] }>(
      this.tx,
      sql`select to_char((seen_to - interval '2 minutes') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as since, recent
        from notification_watch where org_id = ${this.orgId} for update`,
    );
    return w ?? { since: nowIso, recent: [] };
  }

  async watched(seenTo: string, recent: readonly HeardRevision[]): Promise<void> {
    await this.tx.execute(
      sql`update notification_watch set seen_to = ${seenTo}, recent = ${JSON.stringify(recent)}::jsonb where org_id = ${this.orgId}`,
    );
  }

  /** Everybody who works here, what they may do and how they want to hear of things. */
  async people(only?: readonly string[]): Promise<NoticeReader[]> {
    const [rows, graph] = await inTurn([
      () =>
        rawRows<{
          id: string;
          name: string;
          email: string | null;
          linkSealed: string | null;
          locale: string;
          settings: unknown;
          active: boolean;
          zone: string;
          devices: number;
          grants: Array<Pick<GrantRecord, "roleKey" | "scopeType" | "scopeId" | "overrides">>;
        }>(
          this.tx,
          sql`select u.id, u.name, coalesce(u.email, l.email) as email, l.token_enc as "linkSealed", u.locale, n.settings,
              coalesce(n.active_at > now() - make_interval(mins => ${ACTIVE_MINUTES}), false) as active,
              ${zoneOfMost(this.orgId)} as zone,
              (select count(*)::int from push_device d where d.user_id = u.id and ${LISTENING}) as devices,
              json_agg(json_build_object('roleKey', g.role_key, 'scopeType', g.scope_type, 'scopeId', g.scope_id, 'overrides', g.overrides)) as grants
            from "grant" g join "user" u on u.id = g.subject_id
              left join personal_link l on l.org_id = g.org_id and l.user_id = u.id
              left join notification_settings n on n.org_id = g.org_id and n.user_id = u.id
            where g.org_id = ${this.orgId} and g.subject_type = 'user' and g.revoked_at is null and (g.expires_at is null or g.expires_at > now())
              ${only ? sql`and u.id = any(${uuids(only)})` : sql``}
            group by u.id, l.user_id, n.settings, n.active_at order by u.id`,
        ),
      () => scopeGraph(this.tx, this.orgId),
    ]);
    return rows.map((r) => {
      const grants = evaluated(r.grants.map((g) => ({ ...g, expiresAt: null })));
      const known = new Map<string, boolean>();
      return {
        id: r.id,
        name: r.name,
        email: r.email,
        linkSealed: r.linkSealed,
        locale: r.locale,
        active: r.active,
        zone: r.zone,
        devices: r.devices,
        settings: parseNoticeSettings(r.settings, {
          quiet: r.grants.every((g) => g.roleKey !== null && HANDS_ON.has(g.roleKey)),
        }),
        can: (right, propertyId) => {
          const key = `${right} ${propertyId ?? ""}`;
          const was = known.get(key);
          if (was !== undefined) return was;
          const d = evaluate({
            permission: right,
            grants,
            graph,
            target: propertyId
              ? { kind: "property", id: propertyId }
              : { kind: "organization", id: this.orgId },
          });
          // a right to one's own rows only (an owner's blocks, a cleaner's cleans) is not the job
          const yes = d.allow && !d.rowFilter;
          known.set(key, yes);
          return yes;
        },
      };
    });
  }

  /** Every row that may be news, read in one go; core decides which are (`newsIn`). */
  async written(
    since: string,
    nowIso: string,
    known: readonly string[] = [],
  ): Promise<WrittenSince> {
    const [bookings, unread, doubles, barred, requests, threads, reviews] = await inTurn([
      () => this.bookings(since, known),
      () => this.unreadBookings(),
      () => this.doubles(),
      () => this.barred(),
      () => this.requests(since, nowIso),
      () => this.threads(since, nowIso),
      () => this.reviews(since),
    ]);
    const [payments, refusedCards, returned, stuckRefunds, payouts] = await inTurn([
      () => this.payments(since),
      () => this.refusedCards(since),
      () => this.returned(since),
      () => this.stuckRefunds(),
      () => this.payouts(since),
    ]);
    const [channels, syncs, unreadable] = await inTurn([
      () => this.channelTrouble(since),
      () => this.refusedSyncs(),
      () => this.unreadableCalendars(),
    ]);
    const [openCleans, declinedCleans, readyCleans, givenCleans, cleansAhead] = await inTurn([
      () => this.openCleans(nowIso),
      () => this.declinedCleans(since, nowIso),
      () => this.readyCleans(since),
      () => this.givenCleans(nowIso),
      () => this.cleansAhead(nowIso),
    ]);
    const [repairs, doneRepairs] = await inTurn([
      () => this.givenRepairs(),
      () => this.doneRepairs(since),
    ]);
    const [problems, ownerBlocks, disputes] = await inTurn([
      () => this.problems(since),
      () => this.ownerBlocks(since),
      () => this.disputes(since),
    ]);
    return {
      bookings,
      unread,
      doubles,
      barred,
      requests,
      threads,
      reviews,
      payments,
      refusedCards,
      returned,
      stuckRefunds,
      payouts,
      channels,
      syncs,
      unreadable,
      openCleans,
      declinedCleans,
      readyCleans,
      givenCleans,
      cleansAhead,
      repairs,
      doneRepairs,
      problems,
      ownerBlocks,
      disputes,
    };
  }

  private async bookings(
    since: string,
    known: readonly string[],
  ): Promise<WrittenSince["bookings"]> {
    const rows = await rawRows<
      Omit<WrittenSince["bookings"][number], "minor" | "was"> & {
        nights: string;
        extras: string;
        was: { from: string; to: string; amount: string | null } | null;
      }
    >(
      this.tx,
      sql`select r.id as "revisionId", b.id as "bookingId", r.revision_type as type, ${ms(sql`r.received_at`)} as "atMs",
          b.property_id as "propertyId", p.timezone as zone, b.ota_name as channel, b.arrival_date::text as "from", b.departure_date::text as "to",
          b.currency, b.mapping_state = 'mapped' as placed, b.total_amount_minor::text as nights,
          (select coalesce(sum(l.amount_minor), 0)::text from folio f join folio_line l on l.folio_id = f.id where f.booking_id = b.id and l.kind <> 'room') as extras,
          before.was
        from booking_revision r join booking b on b.id = r.booking_id join property p on p.id = b.property_id
          left join lateral (
            select json_build_object('from', q.normalised->>'arrivalDate', 'to', q.normalised->>'departureDate', 'amount', q.normalised->>'amount') as was
            from booking_revision q where q.booking_id = r.booking_id and q.id <> r.id and q.applied_at is not null and q.inserted_at <= r.inserted_at
            order by q.inserted_at desc, q.received_at desc limit 1) before on r.revision_type = 'modified'
        where r.org_id = ${this.orgId} and r.received_at > ${since} and r.applied_at is not null and ${NOT_BY_STAFF(sql`r.actor_type`)}
          and r.id <> all(${uuids(known)})
        order by r.received_at, r.inserted_at`,
    );
    return rows.map(({ nights, extras, was, ...r }) => {
      // a booking sold here keeps its fees and taxes on the bill; a channel's total has them inside
      const here = soldHere(r.channel);
      const minor = Number(nights) + (here ? Number(extras) : 0);
      return {
        ...r,
        minor: minor > 0 ? minor : null,
        was: was && {
          from: was.from,
          to: was.to,
          minor: here || was.amount === null ? null : Number(was.amount),
        },
      };
    });
  }

  private requests(since: string, nowIso: string): Promise<WrittenSince["requests"]> {
    return rawRows(
      this.tx,
      sql`select q.id, q.kind, q.property_id as "propertyId", q.booking_id as "bookingId", q.thread_id as "threadId",
          q.details->>'checkIn' as "from", q.details->>'checkOut' as "to", ${ms(sql`q.created_at`)} as "atMs", ${ms(sql`q.respond_by`)} as "untilMs"
        from booking_request q where q.org_id = ${this.orgId} and q.state = 'open'
          and (q.created_at > ${since} or q.respond_by between ${nowIso}::timestamptz and ${nowIso}::timestamptz + interval '3 hours')
        order by q.created_at`,
    );
  }

  /**
   * Conversations whose guest waits, where something may be news: they wrote, a place that answers
   * by itself has decided what becomes of it, or an answer is late now.
   */
  private async threads(since: string, nowIso: string): Promise<WrittenSince["threads"]> {
    const rows = await rawRows<
      Omit<WrittenSince["threads"][number], "message" | "alone"> & {
        messageId: string | null;
        messageMs: number;
        cameMs: number;
        alone: boolean;
        state: AnswerOutcome | null;
        decidedMs: number | null;
        goesMs: number | null;
        byPerson: boolean;
      }
    >(
      this.tx,
      sql`select t.id as "threadId", t.property_id as "propertyId", t.booking_id as "bookingId", t.provider as channel,
          case when t.last_inbound_at > ${nowIso}::timestamptz - interval '1 day' then q.id end as "messageId", ${ms(sql`q.sent_at`)} as "messageMs", ${ms(sql`q.created_at`)} as "cameMs",
          a.id is not null or (q.author_type = 'guest' and ${ANSWERS_HERE}) as alone, a.state, ${ms(DECIDED)} as "decidedMs", ${ms(sql`a.due_at`)} as "goesMs",
          a.settled_by is not null as "byPerson", ${ms(sql`t.first_response_due_at`)} as "dueMs", coalesce(t.snoozed_until > ${nowIso}, false) as "setAside",
          ${ms(sql`coalesce((select min(f.sent_at) from message f where f.thread_id = t.id and f.direction = 'inbound' and f.sent_at > coalesce(t.last_outbound_at, '-infinity'::timestamptz)), t.last_inbound_at)`)} as "sinceMs",
          coalesce(t.triage->>'urgency' = 'now', false) as urgent, t.assignee_id as "assigneeId"
        from message_thread t join property p on p.id = t.property_id
          left join lateral (select x.id, x.sent_at, x.created_at, x.author_type from message x
            where x.thread_id = t.id and x.direction = 'inbound' and x.kind = 'guest_message' order by x.sent_at desc, x.created_at desc limit 1) q on true
          left join auto_answer a on a.message_id = q.id
        where t.org_id = ${this.orgId} and t.provider <> 'owner' and ${UNANSWERED}
          and t.last_inbound_at > ${nowIso}::timestamptz - interval '7 days'
          and (greatest(q.created_at, ${DECIDED}) > ${since}::timestamptz - interval '15 minutes'
            or greatest(t.first_response_due_at, a.due_at + ${ALONE_WITHIN}) between ${since}::timestamptz and ${nowIso}::timestamptz)
        order by t.last_inbound_at`,
    );
    return rows.map(
      ({ messageId, messageMs, cameMs, alone, state, decidedMs, goesMs, byPerson, ...r }) => ({
        ...r,
        message: messageId === null ? null : { id: messageId, atMs: messageMs, cameMs },
        alone: alone ? { state, atMs: decidedMs, goesMs, byPerson } : null,
      }),
    );
  }

  private reviews(since: string): Promise<WrittenSince["reviews"]> {
    return rawRows(
      this.tx,
      sql`select r.id, r.property_id as "propertyId", r.booking_id as "bookingId", r.ota as channel, r.rating, r.hidden,
          ${ms(sql`r.created_at`)} as "atMs", ${ms(sql`coalesce(r.received_at, r.inserted_at)`)} as "writtenMs"
        from review r where r.org_id = ${this.orgId} and r.response_state = 'pending' and r.created_at > ${since} order by r.created_at`,
    );
  }

  private async payments(since: string): Promise<WrittenSince["payments"]> {
    const rows = await rawRows<Omit<WrittenSince["payments"][number], "minor"> & { minor: string }>(
      this.tx,
      sql`select y.id, b.id as "bookingId", b.property_id as "propertyId", b.arrival_date::text as "from", b.departure_date::text as "to",
          y.amount_minor::text as minor, f.currency, ${ms(sql`y.received_at`)} as "atMs", ${ms(sql`b.created_at`)} as "bookedMs"
        from payment y join folio f on f.id = y.folio_id join booking b on b.id = f.booking_id
        where y.org_id = ${this.orgId} and y.received_at > ${since} and y.state = 'captured' and y.refund_of is null and y.amount_minor > 0
          and ${NOT_BY_STAFF(sql`y.actor_type`)} order by y.received_at`,
    );
    return rows.map((r) => ({ ...r, minor: Number(r.minor) }));
  }

  private refusedCards(since: string): Promise<WrittenSince["refusedCards"]> {
    return rawRows(
      this.tx,
      sql`select ps.id, b.id as "bookingId", b.property_id as "propertyId", b.arrival_date::text as "from", b.departure_date::text as "to",
          ps.amount_minor as minor, ps.currency, ${ms(sql`ps.tried_at`)} as "atMs", ps.attempts as tries,
          ps.last_error as refusal, ps.asks > 0 as link, false as deposit
        from payment_schedule ps join booking b on b.id = ps.booking_id
        where ps.org_id = ${this.orgId} and ps.attempts > 0 and ps.tried_at > ${since} and ps.last_error is not null
          and ps.tried_by is null and ps.state = 'scheduled'
        union all select d.id, b.id, b.property_id, b.arrival_date::text, b.departure_date::text,
          a.amount_minor, a.currency, ${ms(sql`a.settled_at`)}, 1, coalesce(a.failure, ''), false, true
        from payment_attempt a join deposit d on d.id = a.deposit_id join booking b on b.id = d.booking_id
        where a.org_id = ${this.orgId} and a.source = 'auto' and a.state = 'failed' and a.settled_at > ${since} and d.state = 'asked'
        order by "atMs"`,
    );
  }

  /** Payments there was no use for: they went back, or the processor would not send them. */
  private returned(since: string): Promise<WrittenSince["returned"]> {
    return rawRows(
      this.tx,
      sql`select a.id, h.booking_id as "bookingId", h.property_id as "propertyId", h.arrival_date::text as "from", h.departure_date::text as "to",
          a.amount_minor as minor, a.currency, ${ms(sql`a.settled_at`)} as "atMs", h.booking_id is not null as twice, a.state = 'returning' as "byHand"
        from payment_attempt a join booking_hold h on h.id = a.hold_id
        where a.org_id = ${this.orgId} and a.settled_at > ${since} and (a.state = 'returned' or (a.state = 'returning' and a.failure is not null))
        order by a.settled_at`,
    );
  }

  /**
   * Refunds and deposits a guest did not get, whenever that began: each alert is told once. A
   * payment there was no use for is told by `returned`, with what had become of its room.
   */
  private stuckRefunds(): Promise<WrittenSince["stuckRefunds"]> {
    return rawRows(
      this.tx,
      sql`select a.id, b.id as "bookingId", b.property_id as "propertyId", b.arrival_date::text as "from", b.departure_date::text as "to",
          (a.params->>'minor')::bigint as minor, a.params->>'currency' as currency, ${ms(sql`a.created_at`)} as "atMs",
          split_part(a.key, ':', 1) as "of", a.params->>'why' = 'silent' as silent
        from alert a join booking b on b.id = (a.params->>'booking')::uuid
        where a.org_id = ${this.orgId} and a.type = 'refund_refused' and a.state = 'open' and a.key not like 'payment:%' order by a.created_at`,
    );
  }

  private async payouts(since: string): Promise<WrittenSince["payouts"]> {
    const rows = await rawRows<Omit<WrittenSince["payouts"][number], "minor"> & { minor: string }>(
      this.tx,
      sql`select o.id, null as "bookingId", st.property_id as "propertyId", null as "from", null as "to", o.amount_minor::text as minor, o.currency,
          ${ms(sql`o.updated_at`)} as "atMs", o.statement_id as "statementId"
        from owner_payout o join owner_statement st on st.id = o.statement_id
        where o.org_id = ${this.orgId} and o.state = 'failed' and o.updated_at > ${since} order by o.updated_at`,
    );
    return rows.map((r) => ({ ...r, minor: Number(r.minor) }));
  }

  private channelTrouble(since: string): Promise<WrittenSince["channels"]> {
    return rawRows(
      this.tx,
      sql`select e.id, e.type, e.connection_id as "connectionId", e.property_id as "propertyId", c.adapter_code as channel,
          e.payload->>'removalDate' as "endsOn", ${ms(sql`e.occurred_at`)} as "atMs"
        from channel_event e left join channel_connection c on c.id = e.connection_id
        where e.org_id = ${this.orgId} and e.severity = 'p1' and e.occurred_at > ${since} order by e.occurred_at`,
    );
  }

  /** Nights a channel refuses now, whenever that began: each alert is told once. */
  private refusedSyncs(): Promise<WrittenSince["syncs"]> {
    return rawRows(
      this.tx,
      sql`select a.id as "alertId", a.property_id as "propertyId", coalesce((a.params->>'failed')::int, 0) as failed, ${ms(sql`a.created_at`)} as "atMs"
        from alert a where a.org_id = ${this.orgId} and a.type = 'sync_degraded' and a.state = 'open' and a.severity = 'critical'
          and a.property_id is not null order by a.created_at`,
    );
  }

  /** Calendars of other sites that cannot be read, whenever that began: each alert is told once. */
  private unreadableCalendars(): Promise<WrittenSince["unreadable"]> {
    return rawRows(
      this.tx,
      sql`select a.id as "alertId", a.property_id as "propertyId", a.key as "linkId", ${ms(sql`a.created_at`)} as "atMs"
        from alert a where a.org_id = ${this.orgId} and a.type = 'calendar_unreadable' and a.state = 'open' order by a.created_at`,
    );
  }

  /** What a channel has and the calendar has not, whenever that began: each alert is told once. */
  private unreadBookings(): Promise<WrittenSince["unread"]> {
    return rawRows(
      this.tx,
      sql`select a.id as "alertId", a.property_id as "propertyId", p.timezone as zone, coalesce(a.params->>'what', 'new') as what,
          a.params->>'channel' as channel, a.params->>'arrival' as "from", a.params->>'departure' as "to", ${ms(sql`a.created_at`)} as "atMs"
        from alert a join property p on p.id = a.property_id
        where a.org_id = ${this.orgId} and a.type = 'booking_not_taken' and a.state = 'open' order by a.created_at`,
    );
  }

  /** Stays without the rooms they booked, whenever that began: each alert is told once. */
  private async doubles(): Promise<WrittenSince["doubles"]> {
    const rows = await rawRows<
      Omit<WrittenSince["doubles"][number], "nights" | "bookingId"> & {
        dates: string;
        bookings: string;
      }
    >(
      this.tx,
      sql`select a.id as "alertId", a.property_id as "propertyId", p.timezone as zone, a.type = 'booked_while_closed' as closed,
          a.params->>'dates' as dates, a.params->>'bookings' as bookings, a.params->>'calendar' as "linkId", ${ms(sql`a.created_at`)} as "atMs"
        from alert a join property p on p.id = a.property_id
        where a.org_id = ${this.orgId} and a.type in ('double_booking', 'booked_while_closed') and a.state = 'open' order by a.created_at`,
    );
    return rows.map(({ dates, bookings, ...r }) => ({
      ...r,
      nights: dates.split(","),
      // none of ours, when two other sites sold the same nights
      bookingId: bookings.split(",").at(-1) || null,
    }));
  }

  /**
   * Stays to come of somebody who is not wanted back, whenever that began: each alert is told once,
   * and not to the person who has just said so of a guest who is on their way.
   */
  private barred(): Promise<WrittenSince["barred"]> {
    return rawRows(
      this.tx,
      sql`select a.id as "alertId", a.property_id as "propertyId", p.timezone as zone, b.id as "bookingId",
          a.params->>'arrival' as "from", a.params->>'departure' as "to", a.params->>'by' = 'name' as maybe, w.barred_by as by, ${ms(sql`a.created_at`)} as "atMs"
        from alert a join property p on p.id = a.property_id join booking b on b.id = a.key::uuid
          left join guest g on g.id = b.guest_id
          left join guest w on w.id = coalesce(g.same_as, g.id) and w.barred_at > b.created_at
        where a.org_id = ${this.orgId} and a.type = 'barred_guest_booked' and a.state = 'open' order by a.created_at`,
    );
  }

  private async openCleans(nowIso: string): Promise<WrittenSince["openCleans"]> {
    const rows = await rawRows<TaskShape & { level: string; arrives: string }>(
      this.tx,
      sql`select ${TASK}, t.escalated_level as level, ${ARRIVES} as arrives
        from turnover_task t where t.org_id = ${this.orgId} and t.date >= ${nowIso}::timestamptz::date - 1 and t.state = 'planned'
          and t.assignee_id is null and t.is_same_day and t.escalated_level is not null order by t.date, t.window_to`,
    );
    return rows.map((r) => ({
      ...taskOf(r),
      level: r.level,
      arrives: r.arrives.slice(0, 5),
    }));
  }

  /** Cleans somebody said no to since, while nobody has them: the last no of each. */
  private async declinedCleans(
    since: string,
    nowIso: string,
  ): Promise<WrittenSince["declinedCleans"]> {
    const rows = await rawRows<TaskShape & { zone: string; by: string; atMs: number }>(
      this.tx,
      sql`select ${TASK}, p.timezone as zone, x.n->>'by' as "by", ${ms(sql`(x.n->>'at')::timestamptz`)} as "atMs"
        from turnover_task t join property p on p.id = t.property_id
          cross join lateral (select e.n from jsonb_array_elements(t.declined) as e(n) order by e.n->>'at' desc limit 1) x
        where t.org_id = ${this.orgId} and t.date >= ${nowIso}::timestamptz::date - 1 and t.state = 'planned' and t.assignee_id is null
          and t.declined <> '[]'::jsonb and (x.n->>'at')::timestamptz > ${since} order by x.n->>'at'`,
    );
    return rows.map((r) => ({ ...taskOf(r), zone: r.zone, by: r.by, atMs: r.atMs }));
  }

  private async readyCleans(since: string): Promise<WrittenSince["readyCleans"]> {
    const rows = await rawRows<
      TaskShape & {
        zone: string;
        doneMs: number;
        doneBy: string | null;
        arrival: string | null;
        arrives: string;
      }
    >(
      this.tx,
      sql`select ${TASK}, p.timezone as zone, ${ms(sql`t.done_at`)} as "doneMs", t.done_by as "doneBy",
          (select a.arrival_date::text from booking a where a.id = t.arriving_booking_id and a.status <> 'cancelled') as arrival, ${ARRIVES} as arrives
        from turnover_task t join property p on p.id = t.property_id
        where t.org_id = ${this.orgId} and t.date >= ${dayThere(sql`now()`)} - 7 and t.state in ('done', 'inspected') and t.done_at > ${since} order by t.done_at`,
    );
    return rows.map((r) => ({
      ...taskOf(r),
      zone: r.zone,
      doneMs: r.doneMs,
      doneBy: r.doneBy,
      next: r.arrival === null ? null : { date: r.arrival, time: r.arrives.slice(0, 5) },
    }));
  }

  /** Cleans that differ from what their person was last told, or whose person has changed. */
  private async givenCleans(nowIso: string): Promise<WrittenSince["givenCleans"]> {
    const rows = await rawRows<
      TaskShape & {
        state: string;
        assigneeId: string | null;
        assignedBy: string | null;
        saidYes: boolean;
        told: Told | null;
        zone: string;
      }
    >(
      this.tx,
      sql`select ${TASK}, t.state, t.assignee_id as "assigneeId", t.assigned_by as "assignedBy", t.told, p.timezone as zone,
          t.state = 'accepted' or (t.state = 'cancelled' and t.accepted_at is not null) as "saidYes"
        from turnover_task t join property p on p.id = t.property_id
        where t.org_id = ${this.orgId} and t.date >= ${nowIso}::timestamptz::date - 1 and t.state in ('planned', 'assigned', 'accepted', 'cancelled')
          and case when t.state in ('assigned', 'accepted') and t.assignee_id is not null
            then t.told is null or t.told <> jsonb_build_object('who', t.assignee_id, 'date', t.date, 'from', t.window_from, 'to', t.window_to, 'sameDay', t.is_same_day)
            else t.told is not null end
        order by t.date, t.window_from, t.id`,
    );
    return rows.map((r) => ({
      ...taskOf(r),
      state: r.state,
      assigneeId: r.assigneeId,
      assignedBy: r.assignedBy,
      byItself: r.assignedBy === null && !r.saidYes,
      told: r.told,
      zone: r.zone,
    }));
  }

  /** In the evening at the place: the cleans of tomorrow of whoever has not been told of the day yet. */
  private async cleansAhead(nowIso: string): Promise<WrittenSince["cleansAhead"]> {
    const hour = sql`(${nowIso}::timestamptz at time zone p.timezone)::time`;
    const days = await rawRows<{ who: string; date: string }>(
      this.tx,
      sql`select distinct t.assignee_id as who, t.date::text as date
        from turnover_task t join property p on p.id = t.property_id
        where t.org_id = ${this.orgId} and t.date between ${nowIso}::timestamptz::date and ${nowIso}::timestamptz::date + 2
          and t.state in ('assigned', 'accepted') and t.assignee_id is not null
          and t.date = ${todayThere(nowIso)} + 1 and ${hour} >= ${EVENING.from}::time and ${hour} < ${EVENING.to}::time
        order by 2, 1`,
    );
    const known = await this.already(days.map((d) => ({ userId: d.who, key: eveningKey(d.date) })));
    const open = days.filter((d) => !known.has(`${d.who} ${eveningKey(d.date)}`));
    const [first] = open;
    if (!first) return [];
    // all of that day, also what is in another time zone
    const tasks = await new DrizzleOperationsRepository(this.tx, this.orgId).tasksBetween(
      first.date,
      open.at(-1)!.date,
    );
    return tasks.flatMap((t) =>
      (t.state === "assigned" || t.state === "accepted") &&
      open.some((d) => d.who === t.assigneeId && d.date === t.date)
        ? [
            {
              ...{ id: t.id, propertyId: t.propertyId, unitId: t.unitId, sameDay: t.isSameDay },
              clean: { date: t.date, from: t.windowFrom, to: t.windowTo },
              who: t.assigneeId!,
              job: cleaningJob(t),
            },
          ]
        : [],
    );
  }

  private givenRepairs(): Promise<WrittenSince["repairs"]> {
    return rawRows(
      this.tx,
      sql`select i.id, i.property_id as "propertyId", i.unit_id as "unitId", i.assignee_id as "assigneeId", i.assigned_by as "assignedBy", i.severity
        from maintenance_issue i where i.org_id = ${this.orgId} and i.assignee_id is not null and i.state <> 'closed'
          and i.told_assignee_id is distinct from i.assignee_id order by i.created_at`,
    );
  }

  private doneRepairs(since: string): Promise<WrittenSince["doneRepairs"]> {
    return rawRows(
      this.tx,
      sql`select i.id, i.property_id as "propertyId", i.unit_id as "unitId", i.closed_by as by, i.cost_minor::float8 as minor, p.currency, ${ms(sql`i.closed_at`)} as "atMs"
        from maintenance_issue i join property p on p.id = i.property_id
        where i.org_id = ${this.orgId} and i.state = 'closed' and i.closed_at > ${since} and i.closed_by = i.assignee_id order by i.closed_at`,
    );
  }

  private problems(since: string): Promise<WrittenSince["problems"]> {
    return rawRows(
      this.tx,
      sql`select i.id, i.property_id as "propertyId", i.unit_id as "unitId", i.reported_via as via, i.severity, i.reported_by as "reportedBy",
          i.booking_id as "bookingId", i.thread_id as "threadId", ${ms(sql`i.created_at`)} as "atMs"
        from maintenance_issue i where i.org_id = ${this.orgId} and i.created_at > ${since} and i.reported_via <> 'staff' and i.state <> 'closed'
        order by i.created_at`,
    );
  }

  private ownerBlocks(since: string): Promise<WrittenSince["ownerBlocks"]> {
    return rawRows(
      this.tx,
      sql`select k.id, k.property_id as "propertyId", k.unit_id as "unitId", k.date_from::text as "from", k.date_to::text as "to",
          ${ms(sql`k.created_at`)} as "atMs", k.created_by as by
        from unit_block k where k.org_id = ${this.orgId} and k.owner_id is not null and k.created_at > ${since} and k.cancelled_at is null
        order by k.created_at`,
    );
  }

  /** The owner's own message opens a dispute, and opens it again. */
  private disputes(since: string): Promise<WrittenSince["disputes"]> {
    return rawRows(
      this.tx,
      sql`select st.id as "statementId", st.property_id as "propertyId", st.period_from::text as "from", ${ms(sql`t.last_inbound_at`)} as "atMs"
        from owner_statement st join message_thread t on t.id = st.dispute_thread_id
        where st.org_id = ${this.orgId} and st.dispute_state = 'open' and t.last_inbound_at > ${since} order by t.last_inbound_at`,
    );
  }

  /** What the people who clean and repair know from now on. */
  async told(cleans: ReadonlyArray<{ id: string; told: Told | null }>): Promise<void> {
    if (cleans.length > 0)
      await this.tx.execute(sql`
        update turnover_task t set told = nullif(x.told, 'null'::jsonb)
        from jsonb_to_recordset(${JSON.stringify(cleans)}::jsonb) as x(id uuid, told jsonb)
        where t.id = x.id and t.org_id = ${this.orgId}`);
    await this.tx.execute(sql`
      update maintenance_issue set told_assignee_id = assignee_id
      where org_id = ${this.orgId} and state <> 'closed' and told_assignee_id is distinct from assignee_id`);
  }

  // ---- writing notices ----------------------------------------------------------------------------

  /** Which of these were told already: the same thing is told to the same person once. */
  async already(keys: ReadonlyArray<{ userId: string; key: string }>): Promise<Set<string>> {
    if (keys.length === 0) return new Set();
    const rows = await rawRows<{ k: string }>(
      this.tx,
      sql`select n.user_id || ' ' || n.dedupe_key as k from notification n
          join jsonb_to_recordset(${JSON.stringify(keys)}::jsonb) as x("userId" uuid, key text) on n.user_id = x."userId" and n.dedupe_key = x.key
        where n.org_id = ${this.orgId}`,
    );
    return new Set(rows.map((r) => r.k));
  }

  /** Notices these people have not looked at yet, about these things. */
  async unseenAbout(
    people: readonly string[],
    subjects: readonly string[],
  ): Promise<PendingNotice[]> {
    if (people.length === 0 || subjects.length === 0) return [];
    const rows = await rawRows<Omit<PendingNotice, "kind"> & { kind: string }>(
      this.tx,
      sql`select id, user_id as "userId", kind, subject_id as "subjectId", facts, push_at::text as "pushAt", mail_at::text as "mailAt",
          (pushed_at is not null or mailed_at is not null or shown_at is not null) as reached
        from notification where org_id = ${this.orgId} and user_id = any(${uuids(people)}) and seen_at is null and settled_at is null
          and subject_id in (select jsonb_array_elements_text(${JSON.stringify(subjects)}::jsonb))`,
    );
    return rows.flatMap((r) => (isNoticeKind(r.kind) ? [{ ...r, kind: r.kind }] : []));
  }

  async drop(ids: readonly string[]): Promise<void> {
    if (ids.length > 0)
      await this.tx.execute(
        sql`delete from notification where org_id = ${this.orgId} and id = any(${uuids(ids)})`,
      );
  }

  async add(notices: readonly NewNotice[], nowIso: string): Promise<void> {
    if (notices.length === 0) return;
    const rows = notices.map((n) => ({
      id: n.id ?? Id.next(),
      user: n.userId,
      kind: n.kind,
      subject: n.subjectId,
      property: n.propertyId,
      facts: n.facts,
      urgent: n.urgent,
      key: n.key,
      push: n.pushAt,
      mail: n.mailAt,
      quiet: n.quiet,
    }));
    await this.tx.execute(sql`
      insert into notification (id, org_id, user_id, kind, subject_id, property_id, facts, urgent, dedupe_key, created_at, push_at, mail_at, seen_at)
      select x.id, ${this.orgId}, x."user", x.kind, x.subject, x.property, x.facts, x.urgent, x.key, ${nowIso}::timestamptz, x.push, x.mail,
        case when x.quiet then ${nowIso}::timestamptz end
      from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
        as x(id uuid, "user" uuid, kind text, subject text, property uuid, facts jsonb, urgent boolean, key text, push timestamptz, mail timestamptz, quiet boolean)
      on conflict (org_id, user_id, dedupe_key) do nothing`);
  }

  /** What notices asked for and is done by now, by whoever: they ask for nothing any more. */
  async settle(nowIso: string): Promise<void> {
    const subject = sql`n.subject_id::uuid`;
    await this.tx.execute(sql`
      update notification n set settled_at = ${nowIso}, push_at = null, mail_at = null
      where n.org_id = ${this.orgId} and n.settled_at is null and case
        when n.kind in ('message_new', 'message_waiting') then not exists (select 1 from message_thread t where t.id = ${subject} and ${UNANSWERED})
        when n.kind in ('request_new', 'request_ending') then not exists (select 1 from booking_request q where q.id = ${subject} and q.state = 'open')
        when n.kind in ('booking_new', 'booking_changed') then exists (select 1 from booking b where b.id = ${subject} and b.status = 'cancelled')
        when n.kind = 'booking_unplaced' then exists (select 1 from booking b where b.id = ${subject} and (b.status = 'cancelled' or b.mapping_state = 'mapped'))
        when n.kind = 'review_new' then not exists (select 1 from review r where r.id = ${subject} and r.response_state = 'pending')
        when n.kind = 'card_refused' then not exists (select 1 from payment_schedule ps where ps.id = ${subject} and ps.state = 'scheduled')
          and not exists (select 1 from deposit d where d.id = ${subject} and d.state = 'asked')
        when n.kind = 'payment_returned' then coalesce((n.facts->>'byHand')::boolean, false) and exists (select 1 from payment_attempt a where a.id = ${subject} and a.state = 'returned')
        when n.kind = 'payout_failed' then not exists (select 1 from owner_payout o where o.id = ${subject} and ${payoutStillFailed("o")})
        when n.kind = 'channel_stopped' then exists (select 1 from channel_connection c where c.id = ${subject} and c.is_active)
        when n.kind = 'channel_ending' then exists (select 1 from channel_connection c where c.id = ${subject} and c.is_active)
          or exists (select 1 from property p where p.id = ${subject} and p.expected_removal_date is null)
        when n.kind in ('sync_refused', 'double_booked', 'barred_guest', 'booking_unread', 'calendar_unreadable', 'refund_refused') then not exists (select 1 from alert a where a.id = ${subject} and a.state = 'open')
        when n.kind in ('changeover_open', 'clean_declined') then not exists (select 1 from turnover_task t where t.id = ${subject} and t.state = 'planned' and t.assignee_id is null and t.date >= ${nowIso}::timestamptz::date - 1)
        when n.kind = 'place_ready' then not exists (select 1 from turnover_task t where t.id = ${subject} and t.state in ('done', 'inspected'))
        when n.kind = 'problem_reported' then not exists (select 1 from maintenance_issue i where i.id = ${subject} and i.state = 'open')
        when n.kind = 'repair_done' then not exists (select 1 from maintenance_issue i where i.id = ${subject} and i.state = 'closed')
        when n.kind = 'owner_dispute' then not exists (select 1 from owner_statement st where st.id = ${subject} and st.dispute_state = 'open')
        when n.kind in ('clean_given', 'clean_changed') then not exists (select 1 from turnover_task t where t.id = ${subject} and t.assignee_id = n.user_id and t.state = 'assigned')
        when n.kind = 'cleans_tomorrow' then (n.facts->'clean'->>'date')::date < ${nowIso}::timestamptz::date - 1
          or not exists (select 1 from turnover_task t where t.org_id = n.org_id and t.assignee_id = n.user_id and t.date = (n.facts->'clean'->>'date')::date and t.state in ('assigned', 'accepted', 'on_site'))
        when n.kind = 'repair_given' then not exists (select 1 from maintenance_issue i where i.id = ${subject} and i.assignee_id = n.user_id and i.state = 'assigned')
        else false end`);
  }

  // ---- sending -------------------------------------------------------------------------------------

  /** Notices whose moment on a phone has come, taken for a while so nobody else sends them too. */
  async duePushes(nowIso: string, limit = 200): Promise<Array<{ id: string; userId: string }>> {
    return rawRows(
      this.tx,
      sql`update notification set push_at = case when tries + 1 >= ${TRIES} then null else ${nowIso}::timestamptz + make_interval(mins => ${LEASE_MINUTES}) end, tries = tries + 1
        where id in (select id from notification where org_id = ${this.orgId} and push_at <= ${nowIso} order by push_at limit ${limit} for update skip locked)
        returning id, user_id as "userId"`,
    );
  }

  /** On its way to a phone; without a time, there was none to send it to and the mail has to do. */
  async pushed(ids: readonly string[], nowIso: string | null): Promise<void> {
    if (ids.length > 0)
      await this.tx.execute(
        sql`update notification set pushed_at = coalesce(${nowIso}::timestamptz, pushed_at), push_at = null, tries = 0 where org_id = ${this.orgId} and id = any(${uuids(ids)})`,
      );
  }

  /**
   * People a mail is due for, each with everything they have not looked at. One mail holds it all,
   * and the next one keeps its distance unless something in it is urgent. What is only good to
   * know goes along with something else, never alone.
   */
  async dueMails(
    nowIso: string,
    o: { apartMs: number; alone: readonly NoticeKind[] },
  ): Promise<Array<{ userId: string; ids: string[] }>> {
    const rows = await rawRows<{ id: string; userId: string }>(
      this.tx,
      sql`with due as (
          select distinct n.user_id from notification n
          where n.org_id = ${this.orgId} and n.mail_at <= ${nowIso} and n.kind in (${sql.join(
            o.alone.map((k) => sql`${k}`),
            sql`, `,
          )})
            and (n.urgent or not exists (select 1 from notification m where m.org_id = n.org_id and m.user_id = n.user_id
              and m.mailed_at > ${nowIso}::timestamptz - make_interval(secs => ${o.apartMs / 1000}))))
        update notification set mail_at = case when tries + 1 >= ${TRIES} then null else ${nowIso}::timestamptz + make_interval(mins => ${LEASE_MINUTES}) end, tries = tries + 1
        where id in (select n.id from notification n join due on due.user_id = n.user_id
          where n.org_id = ${this.orgId} and n.mail_at is not null and n.seen_at is null and n.settled_at is null for update of n skip locked)
        returning id, user_id as "userId"`,
    );
    const each = new Map<string, string[]>();
    for (const r of rows) each.set(r.userId, [...(each.get(r.userId) ?? []), r.id]);
    return [...each].map(([userId, ids]) => ({ userId, ids }));
  }

  async mailed(ids: readonly string[], nowIso: string): Promise<void> {
    if (ids.length > 0)
      await this.tx.execute(
        sql`update notification set mailed_at = ${nowIso}, mail_at = null, tries = 0 where org_id = ${this.orgId} and id = any(${uuids(ids)})`,
      );
  }

  /** When the next push or mail is due, or null when nothing waits. */
  async nextDue(): Promise<string | null> {
    const [r] = await rawRows<{ at: string | null }>(
      this.tx,
      sql`select least(min(push_at), min(mail_at) filter (where kind not in ('payment_in', 'place_ready', 'repair_done')))::text as at
        from notification where org_id = ${this.orgId} and (push_at is not null or mail_at is not null)`,
    );
    return r?.at ?? null;
  }

  // ---- reading --------------------------------------------------------------------------------------

  /** Notices with their words' parts, for one reader: guests' names and messages only where they may see them. */
  private async read(
    reader: Pick<NoticePerson, "can">,
    where: SQL,
    limit: number,
  ): Promise<ReadableNotice[]> {
    const rows = await rawRows<
      Omit<StoredNotice, "kind"> & {
        kind: string;
        place: string | null;
        zone: string | null;
        unit: string | null;
        guestName: string | null;
        guestSurname: string | null;
        threadGuest: string | null;
        requestGuest: string | null;
        checkoutGuest: string | null;
        reviewer: string | null;
        message: string | null;
        review: string | null;
        issue: string | null;
        reason: string | null;
        cannot: string | null;
        person: string | null;
        owner: string | null;
        site: string | null;
        cleans: Array<CleanOfDay & { unit: string | null }> | null;
        org: string;
      }
    >(
      this.tx,
      sql`select n.id, n.user_id as "userId", n.kind, n.subject_id as "subjectId", n.property_id as "propertyId", n.facts, n.urgent,
          ${isoAt(sql`n.created_at`)} as "createdAt", ${isoAt(sql`n.seen_at`)} as "seenAt", ${isoAt(sql`n.read_at`)} as "readAt", ${isoAt(sql`n.settled_at`)} as "settledAt",
          p.title as place, p.timezone as zone, case when u.is_system_managed then null else u.name end as unit,
          g.name_enc as "guestName", g.surname_enc as "guestSurname", t.guest_name_enc as "threadGuest", q.guest_name_enc as "requestGuest", h.guest_enc as "checkoutGuest", r.guest_name_enc as reviewer,
          m.body_enc as message, r.body as review, case when n.kind = 'repair_done' then coalesce(i.outcome, i.description) else i.description end as issue, op.failure_reason as reason,
          (select x.n->>'why' from jsonb_array_elements(nc.declined) as x(n) where x.n->>'by' = n.facts->>'by' limit 1) as cannot, usr.name as person, o.name as owner, cl.name as site,
          case when n.kind = 'cleans_tomorrow' then ${THEIR_DAY} end as cleans,
          (select name from organization where id = n.org_id) as org
        from notification n
          left join property p on p.id = n.property_id
          left join unit u on u.id = (n.facts->>'unitId')::uuid
          left join booking b on b.id = (n.facts->>'bookingId')::uuid
          left join guest g on g.id = b.guest_id
          left join message_thread t on t.id = (n.facts->>'threadId')::uuid
          left join message m on m.id = (n.facts->>'messageId')::uuid
          left join "user" usr on usr.id = (n.facts->>'by')::uuid
          left join review r on r.id = case when n.kind = 'review_new' then n.subject_id::uuid end
          left join maintenance_issue i on i.id = case when n.kind in ('problem_reported', 'repair_given', 'repair_done') then n.subject_id::uuid end
          left join turnover_task nc on nc.id = case when n.kind = 'clean_declined' then n.subject_id::uuid end
          left join booking_request q on q.id = case when n.kind in ('request_new', 'request_ending') then n.subject_id::uuid end
          left join payment_attempt a on a.id = case when n.kind = 'payment_returned' then n.subject_id::uuid end
          left join booking_hold h on h.id = a.hold_id
          left join owner_payout op on op.id = case when n.kind = 'payout_failed' then n.subject_id::uuid end
          left join unit_block k on k.id = case when n.kind = 'owner_blocked' then n.subject_id::uuid end
          left join calendar_link cl on cl.id = (n.facts->>'linkId')::uuid
          left join owner_statement st on st.id = case when n.kind = 'owner_dispute' then n.subject_id::uuid end
          left join owner o on o.id = coalesce(op.owner_id, k.owner_id, st.owner_id)
        where n.org_id = ${this.orgId} and ${where} order by n.created_at desc, n.id desc limit ${limit}`,
    );
    const out: ReadableNotice[] = [];
    for (const r of rows) {
      if (!isNoticeKind(r.kind)) continue;
      const other = r.threadGuest ?? r.requestGuest ?? r.reviewer;
      const guest = !reader.can("booking:read", r.propertyId)
        ? null
        : r.guestName
          ? `${await this.crypto.open(r.guestName)} ${r.guestSurname ? await this.crypto.open(r.guestSurname) : ""}`
          : other
            ? await this.crypto.open(other)
            : r.checkoutGuest
              ? await this.whoPaid(r.checkoutGuest)
              : null;
      const message =
        r.message && reader.can("message:read", r.propertyId)
          ? await this.crypto.open(r.message)
          : null;
      out.push({
        id: r.id,
        userId: r.userId,
        kind: r.kind,
        subjectId: r.subjectId,
        propertyId: r.propertyId,
        facts: r.facts,
        urgent: r.urgent,
        createdAt: r.createdAt,
        seenAt: r.seenAt,
        readAt: r.readAt,
        settledAt: r.settledAt,
        names: {
          place: placeName(r.place ?? r.org, r.unit),
          guest: guest ? shortName(guest) || null : null,
          who: r.owner ?? r.person ?? r.site,
          words: message ?? r.review ?? r.issue ?? r.reason ?? r.cannot,
          zone: r.zone ?? "UTC",
          ...(r.cleans
            ? {
                cleans: r.cleans.map(({ unit, ...c }) => ({
                  ...c,
                  place: placeName(c.place, unit),
                })),
              }
            : {}),
        },
      });
    }
    return out;
  }

  /** The name on a checkout that became no booking. */
  private async whoPaid(sealed: string): Promise<string> {
    const g = JSON.parse(await this.crypto.open(sealed)) as { name?: string; surname?: string };
    return `${g.name ?? ""} ${g.surname ?? ""}`;
  }

  async byIds(
    reader: Pick<NoticePerson, "can">,
    ids: readonly string[],
  ): Promise<ReadableNotice[]> {
    return ids.length === 0 ? [] : this.read(reader, sql`n.id = any(${uuids(ids)})`, ids.length);
  }

  /**
   * One person's list, the latest first; `before` is the last one they have. `untoldSince`: only
   * what came in since and reached them nowhere yet, neither on a page, a device nor by mail.
   */
  async list(
    reader: Pick<NoticePerson, "id" | "can">,
    o: { limit: number; before?: string; untoldSince?: string },
  ): Promise<ReadableNotice[]> {
    return this.read(
      reader,
      sql`n.user_id = ${reader.id} ${
        o.before
          ? sql`and (n.created_at, n.id) < (select x.created_at, x.id from notification x where x.id = ${o.before} and x.user_id = ${reader.id})`
          : sql``
      } ${o.untoldSince ? sql`and n.seen_at is null and n.settled_at is null and ${untold(o.untoldSince)}` : sql``}`,
      o.limit,
    );
  }

  /**
   * How many this person has not looked at and still can do something about, and how many of those
   * came in since and reached them nowhere yet.
   */
  async waiting(userId: string, since?: string): Promise<{ unseen: number; untold: number }> {
    const [r] = await rawRows<{ unseen: number; untold: number }>(
      this.tx,
      sql`select count(*)::int as unseen, (count(*) filter (where ${since ? untold(since) : sql`false`}))::int as untold
        from notification n where n.org_id = ${this.orgId} and n.user_id = ${userId} and n.seen_at is null and n.settled_at is null`,
    );
    return r ?? { unseen: 0, untold: 0 };
  }

  /**
   * They looked at the list, or are on the page it leads to: nothing has to go out for these.
   * `upTo` is the first line they saw: what came in since stays new. `read` says they are done
   * with it.
   */
  async seen(
    userId: string,
    which: readonly string[] | "all" | { upTo: string },
    nowIso: string,
    read = false,
  ): Promise<void> {
    const these =
      which === "all"
        ? sql``
        : "upTo" in which
          ? sql`and (created_at, id) <= (select x.created_at, x.id from notification x where x.id = ${which.upTo} and x.user_id = ${userId})`
          : sql`and id = any(${uuids(which)})`;
    await this.tx.execute(
      sql`update notification set seen_at = coalesce(seen_at, ${nowIso}::timestamptz), push_at = null, mail_at = null
          ${read ? sql`, read_at = coalesce(read_at, ${nowIso}::timestamptz)` : sql``}
        where org_id = ${this.orgId} and user_id = ${userId} and ${read ? sql`read_at is null` : sql`seen_at is null`} ${these}`,
    );
  }

  /** They have this conversation open: what its guest says is no news to them. */
  async seenThread(userId: string, threadId: string, nowIso: string): Promise<void> {
    await this.tx.execute(
      sql`update notification set seen_at = ${nowIso}, push_at = null, mail_at = null
        where org_id = ${this.orgId} and user_id = ${userId} and seen_at is null
          and kind in ('message_new', 'message_waiting') and subject_id = ${threadId}`,
    );
  }

  /** It appeared on the page they are working on: their phone and their mailbox stay quiet. */
  async shown(userId: string, ids: readonly string[], nowIso: string): Promise<void> {
    if (ids.length > 0)
      await this.tx.execute(
        sql`update notification set shown_at = coalesce(shown_at, ${nowIso}::timestamptz), push_at = null, mail_at = null
          where org_id = ${this.orgId} and user_id = ${userId} and seen_at is null and id = any(${uuids(ids)})`,
      );
  }

  /** Opened: the notice, when it is theirs. */
  async open(
    reader: Pick<NoticePerson, "id" | "can">,
    id: string,
    nowIso: string,
  ): Promise<ReadableNotice | null> {
    await this.tx.execute(
      sql`update notification set seen_at = coalesce(seen_at, ${nowIso}::timestamptz), read_at = coalesce(read_at, ${nowIso}::timestamptz), push_at = null, mail_at = null
        where org_id = ${this.orgId} and user_id = ${reader.id} and id = ${id}`,
    );
    const [n] = await this.read(reader, sql`n.id = ${id} and n.user_id = ${reader.id}`, 1);
    return n ?? null;
  }

  // ---- what a person wants --------------------------------------------------------------------------

  async saveSettings(userId: string, settings: NoticeSettings): Promise<void> {
    await this.tx.execute(sql`
      insert into notification_settings (org_id, user_id, settings) values (${this.orgId}, ${userId}, ${JSON.stringify(settings)}::jsonb)
      on conflict (org_id, user_id) do update set settings = excluded.settings, updated_at = now()`);
  }

  /**
   * They are at work in the app now, in this language: their phone and their mails speak it too.
   * Written once a minute at most.
   */
  async atWork(userId: string, locale: string): Promise<void> {
    await this.tx.execute(sql`
      insert into notification_settings (org_id, user_id, active_at) values (${this.orgId}, ${userId}, now())
      on conflict (org_id, user_id) do update set active_at = now()
        where notification_settings.active_at is null or notification_settings.active_at < now() - interval '1 minute'`);
    await this.tx.execute(
      sql`update "user" set locale = ${locale}, updated_at = now() where id = ${userId} and locale <> ${locale}`,
    );
  }
}

interface TaskShape {
  id: string;
  propertyId: string;
  unitId: string;
  date: string;
  from: string;
  to: string;
  sameDay: boolean;
}
const TASK = sql`t.id, t.property_id as "propertyId", t.unit_id as "unitId", t.date::text as date, t.window_from as "from", t.window_to as "to", t.is_same_day as "sameDay"`;
const taskOf = (t: TaskShape) => ({
  id: t.id,
  propertyId: t.propertyId,
  unitId: t.unitId,
  clean: { date: t.date, from: t.from, to: t.to },
  sameDay: t.sameDay,
});
/** Of the cleans a notice names, those that are still its reader's that day, in its order. */
const THEIR_DAY = sql`(select coalesce(jsonb_agg(jsonb_build_object('place', tp.title, 'unit', case when tu.is_system_managed then null else tu.name end,
      'clean', jsonb_build_object('date', t.date, 'from', t.window_from, 'to', t.window_to), 'sameDay', t.is_same_day, 'open', t.state = 'assigned') order by x.n), '[]'::jsonb)
    from jsonb_array_elements_text(n.facts->'cleans') with ordinality as x(id, n)
      join turnover_task t on t.id = x.id::uuid and t.assignee_id = n.user_id and t.state <> 'cancelled' and t.date = (n.facts->'clean'->>'date')::date
      join property tp on tp.id = t.property_id join unit tu on tu.id = t.unit_id)`;
/** When the next guest may come: agreed with them, or the hour of the house. */
const ARRIVES = sql`coalesce((select a.agreed_checkin from booking a where a.id = t.arriving_booking_id),
  (select pol.check_in_time from policy pol where pol.property_id = t.property_id order by pol.id limit 1), ${HOUSE_TIMES.checkIn})`;
