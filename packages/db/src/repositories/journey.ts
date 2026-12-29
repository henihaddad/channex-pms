import {
  credentialWindow,
  Id,
  isNeeded,
  localTime,
  providerCode,
  readReason,
  type AutomationRule,
  type AutomationTrigger,
  type Crypto,
  type Hours,
  type JourneyStay,
  type JourneyTalk,
  type RuleConditions,
  type RunReason,
  type WayInState,
  type WritingGuest,
} from "@pms/core";
import { sql, type SQL } from "drizzle-orm";
import * as s from "../schema/index.js";
import { ASKED_BY, isoAt, rawRows, uuids, type Tx } from "../tenant.js";
import { NOTHING_TO_TELL, WAY_IN } from "./access.js";
import { BOOKED_AT } from "./booked-at.js";
import { letters } from "./channel-name.js";
import { AUTO_ANSWER_MINUTES } from "./messaging.js";
import { HOUSE_TIMES } from "./operations.js";
import { UNANSWERED } from "./unanswered.js";

/** An automatic message of the guest journey as its host keeps it (spec 09 §9.5). */
export interface AutomaticMessage extends AutomationRule {
  /** The ready-made message it was added from. */
  madeFrom: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MessageToSave {
  name: string;
  trigger: AutomationTrigger;
  offsetDays: number | null;
  atLocalTime: string | null;
  conditions: RuleConditions;
  texts: Readonly<Record<string, string>>;
  mainLocale: string;
  quietHours: Hours | null;
  madeFrom?: string | null;
}

/** A stay with what decides about its messages. */
export interface StayToWrite extends JourneyStay {
  propertyTitle: string;
  /** AUTO-6: this place sends nothing by itself at the moment. */
  stopped: boolean;
}

/** What happened to one message of one guest. */
export interface MessageRun {
  id: string;
  ruleId: string;
  key: string;
  state: "sent" | "held" | "skipped";
  reason: RunReason | null;
  /** When it left, or when it was last looked at. */
  at: string;
  messageId: string | null;
  /** How the message itself fared: queued, sent, failed. */
  delivery: string | null;
}

export interface RunToWrite {
  ruleId: string;
  ruleVersion: number;
  propertyId: string;
  bookingId: string | null;
  threadId: string | null;
  key: string;
  state: "sent" | "held" | "skipped";
  reason: string | null;
  /** When the host meant it to go. */
  plannedFor: string | null;
  at: string;
}

/** A message that waits for something. */
export interface HeldMessage {
  key: string;
  ruleId: string;
  bookingId: string;
  reason: RunReason | null;
}

/** Somebody who wrote and has no answer yet: an inquiry, or a message at night. */
export interface WaitingGuest extends WritingGuest {
  bookingId: string | null;
  guestName: string | null;
  language: string | null;
  stopped: boolean;
}

/** Somebody whose messages can be looked at: who comes next, who is there, who has just left. */
export interface JourneyGuest {
  bookingId: string;
  name: string | null;
  propertyTitle: string;
  provider: string;
  arrivalDate: string;
  departureDate: string;
  when: "next" | "there" | "left";
}

/** A place to show the messages with, before anybody has booked it. */
export interface PlaceToShow {
  propertyId: string;
  title: string;
  timezone: string;
  currency: string;
  /** A room of it, where it has several. */
  unitId: string | null;
  unitName: string | null;
  attributes: Record<string, string>;
}

interface SealedName {
  nameEnc: string | null;
  surnameEnc: string | null;
}

/** Any number of texts as one parameter: a big portfolio has thousands of keys to look up. */
const texts = (list: readonly string[]): SQL =>
  sql`(select array_agg(k) from jsonb_array_elements_text(${JSON.stringify(list)}::jsonb) k)::text[]`;

/** Channex writes its times in UTC and without a zone. */
const utc = (column: SQL): SQL => sql`(nullif(${column}, '')::timestamp at time zone 'UTC')`;
const STOPPED = sql`coalesce((p.settings ->> 'automation_kill_switch')::boolean, false)`;

/** The guest of booking `b` has not been forgotten: nothing is written to somebody nobody knows any more. */
const KNOWN = sql`not exists (select 1 from guest f where f.id = b.guest_id and f.erased_at is not null)`;

/** The reason of a message a person did not want to go out. */
export const BY_HAND = "by_hand";

/** Four of one channel within ten minutes did not book that minute: the channel was just connected. */
const AT_ONCE = 4;

/** The automatic messages of an organization, the stays they are for and what became of them. */
export class DrizzleJourneyRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Crypto,
  ) {}

  // ---- the messages ------------------------------------------------------------------------------

  async messages(): Promise<AutomaticMessage[]> {
    return this.readMessages(sql`archived_at is null`);
  }

  async message(id: string): Promise<AutomaticMessage | null> {
    return (await this.readMessages(sql`id = ${id} and archived_at is null`))[0] ?? null;
  }

  /** One that was put away, for whoever opens its page again. */
  async deleted(id: string): Promise<AutomaticMessage | null> {
    return (await this.readMessages(sql`id = ${id} and archived_at is not null`))[0] ?? null;
  }

  private async readMessages(which: SQL): Promise<AutomaticMessage[]> {
    const rows = await rawRows<{
      id: string;
      name: string;
      version: number;
      trigger: AutomationTrigger;
      offsetDays: number | null;
      atLocalTime: string | null;
      conditions: RuleConditions | null;
      texts: Record<string, string>;
      mainLocale: string;
      quietFrom: string | null;
      quietTo: string | null;
      enabled: boolean;
      since: string | null;
      madeFrom: string | null;
      createdAt: string;
      updatedAt: string;
    }>(
      this.tx,
      sql`select id, name, version, trigger, offset_days as "offsetDays", at_local_time as "atLocalTime", conditions, texts, main_locale as "mainLocale",
            quiet_from as "quietFrom", quiet_to as "quietTo", enabled, ${isoAt(sql`since`)} as since, made_from as "madeFrom",
            ${isoAt(sql`created_at`)} as "createdAt", ${isoAt(sql`updated_at`)} as "updatedAt"
          from automation_rule where org_id = ${this.orgId} and ${which} order by created_at, id`,
    );
    return rows.map(({ offsetDays, atLocalTime, quietFrom, quietTo, conditions, ...r }) => ({
      ...r,
      conditions: conditions ?? {},
      ...(offsetDays === null ? {} : { offsetDays }),
      ...(atLocalTime === null ? {} : { atLocalTime }),
      ...(quietFrom && quietTo ? { quietHours: { from: quietFrom, to: quietTo } } : {}),
    }));
  }

  /**
   * Keep a message, new or changed; null when it is gone. A change of its moment or of who gets it
   * reaches everybody who has not had it and still has time for it; whoever had it does not get it
   * again. Only when it becomes a message about something else does it start from now.
   */
  async save(id: string | null, m: MessageToSave, nowIso: string): Promise<string | null> {
    const own = {
      name: m.name,
      trigger: m.trigger,
      offsetDays: m.offsetDays,
      atLocalTime: m.atLocalTime,
      conditions: { ...m.conditions },
      texts: { ...m.texts },
      mainLocale: m.mainLocale,
      quietFrom: m.quietHours?.from ?? null,
      quietTo: m.quietHours?.to ?? null,
    };
    if (id === null) {
      const fresh = Id.next();
      await this.tx.insert(s.automationRule).values({
        id: fresh,
        orgId: this.orgId,
        ...own,
        madeFrom: m.madeFrom ?? null,
        createdBy: ASKED_BY,
      });
      return fresh;
    }
    const [r] = await rawRows<{ id: string }>(
      this.tx,
      sql`update automation_rule set name = ${own.name}, trigger = ${own.trigger}, offset_days = ${own.offsetDays}, at_local_time = ${own.atLocalTime},
            conditions = ${JSON.stringify(own.conditions)}::jsonb, texts = ${JSON.stringify(own.texts)}::jsonb, main_locale = ${own.mainLocale},
            quiet_from = ${own.quietFrom}, quiet_to = ${own.quietTo}, version = version + 1, updated_at = now(),
            since = case when trigger <> ${own.trigger} then ${nowIso}::timestamptz else since end
          where id = ${id} and org_id = ${this.orgId} and archived_at is null returning id`,
    );
    return r?.id ?? null;
  }

  /**
   * Switch a message on from `since` (null: also for guests whose moment has passed and who can
   * still use it), or off. Answers what it was, so that the change can be taken back.
   */
  async setEnabled(
    id: string,
    on: boolean,
    since: string | null,
  ): Promise<{ enabled: boolean; since: string | null } | null> {
    const was = await this.message(id);
    if (!was) return null;
    await this.tx.execute(
      sql`update automation_rule set enabled = ${on}, since = case when ${on}::boolean then ${since}::timestamptz else since end, updated_at = now()
          where id = ${id} and org_id = ${this.orgId}`,
    );
    return { enabled: was.enabled, since: was.since ?? null };
  }

  /** Put a message away. What it sent stays in the log under its name. */
  async archive(id: string): Promise<boolean> {
    const rows = await rawRows(
      this.tx,
      sql`update automation_rule set archived_at = now(), enabled = false, updated_at = now()
          where id = ${id} and org_id = ${this.orgId} and archived_at is null returning id`,
    );
    return rows.length === 1;
  }

  async bringBack(id: string, was: { enabled: boolean; since: string | null }): Promise<boolean> {
    const rows = await rawRows(
      this.tx,
      sql`update automation_rule set archived_at = null, enabled = ${was.enabled}, since = ${was.since}::timestamptz, updated_at = now()
          where id = ${id} and org_id = ${this.orgId} and archived_at is not null returning id`,
    );
    return rows.length === 1;
  }

  // ---- the stays ---------------------------------------------------------------------------------

  /**
   * The stays a message can be about now: from `behind` days after their departure to `ahead` days
   * before their arrival, and whatever was booked or cancelled in the last two days. One row per
   * booking, however many rooms it has.
   */
  async stays(q: {
    nowIso: string;
    behind: number;
    ahead: number;
    /** Also work out which places were ready before guests came, for arrivals from so many days ago. */
    ready: number | null;
  }): Promise<StayToWrite[]> {
    // every place's own day is at most one off this one
    const { date } = localTime(Date.parse(q.nowIso), "UTC");
    return this.readStays(
      sql`b.org_id = ${this.orgId} and b.mapping_state = 'mapped' and p.archived_at is null
        and b.departure_date >= ${date}::date - ${q.behind + 1}::int
        and (b.arrival_date <= ${date}::date + ${q.ahead + 1}::int or b.created_at > ${q.nowIso}::timestamptz - interval '49 hours'
          or (b.status = 'cancelled' and b.updated_at > ${q.nowIso}::timestamptz - interval '25 hours'))`,
      q.ready === null
        ? sql`false`
        : sql`b.arrival_date between ${date}::date - ${q.ready}::int and ${date}::date + 1`,
    );
  }

  /** One stay, whenever it is. */
  async stay(bookingId: string): Promise<StayToWrite | null> {
    const which = sql`b.id = ${bookingId} and b.org_id = ${this.orgId} and b.mapping_state = 'mapped'`;
    return (await this.readStays(which, sql`true`))[0] ?? null;
  }

  private async readStays(which: SQL, ready: SQL): Promise<StayToWrite[]> {
    const rows = await rawRows<
      Omit<StayToWrite, "provider" | "wayIn"> & {
        otaName: string | null;
        way: WayInState;
        codeId: string | null;
        codeFrom: string | null;
        codeAt: string | null;
        metSince: string | null;
      }
    >(
      this.tx,
      sql`select b.id as "bookingId", b.property_id as "propertyId", p.title as "propertyTitle", p.timezone, b.ota_name as "otaName", b.status,
            b.arrival_date::text as "arrivalDate", b.departure_date::text as "departureDate",
            left(coalesce(b.agreed_checkin, po.check_in_time, ${HOUSE_TIMES.checkIn}), 5) as "checkInTime",
            left(coalesce(b.agreed_checkout, po.check_out_time, ${HOUSE_TIMES.checkOut}), 5) as "checkOutTime",
            ${isoAt(sql`booked.at`)} as "bookedAt", ${isoAt(sql`coalesce(${utc(sql`b.last_revision_inserted_at`)}, b.updated_at)`)} as "changedAt",
            rooms.none as "noShow", ${isoAt(sql`rooms.checked_in_at`)} as "checkedInAt",
            ${WAY_IN} as way, codes.id as "codeId", ${isoAt(sql`codes.valid_from`)} as "codeFrom", ${isoAt(sql`codes.at`)} as "codeAt",
            (select ${isoAt(sql`w.since`)} from way_in w where w.property_id = b.property_id and w.unit_id is null) as "metSince",
            ${isoAt(sql`clean.at`)} as "readyAt", ${STOPPED} as stopped,
            coalesce(b.ota_name <> '' and (
              exists (select 1 from channel_connection c where c.property_id = b.property_id and c.earlier_state = 'asked'
                and ${letters(sql`c.adapter_code`)} = ${letters(sql`b.ota_name`)}
                and booked.at between c.earlier_at - interval '1 minute' and c.earlier_at + interval '2 hours')
              or (select count(*) from booking x where x.property_id = b.property_id and x.ota_name = b.ota_name and x.arrival_date >= booked.at::date - 1
                and ${utc(sql`x.last_revision_inserted_at`)} between booked.at - interval '5 minutes' and booked.at + interval '5 minutes') >= ${AT_ONCE}
            ), false) as imported
          from booking b
          join property p on p.id = b.property_id
          left join lateral (select check_in_time, check_out_time from policy where property_id = p.id order by id limit 1) po on true
          cross join lateral (select ${BOOKED_AT} as at) booked
          left join lateral (
            select coalesce(bool_and(coalesce(ss.state, '') = 'no_show'), false) as none, min(ss.checked_in_at) as checked_in_at
            from booking_room br left join stay_state ss on ss.booking_room_id = br.id where br.booking_id = b.id) rooms on true
          left join lateral (
            select (array_agg(a.id order by a.issued_at desc, a.id desc))[1] as id, min(a.valid_from) as valid_from, max(greatest(a.issued_at, a.set_at)) as at
            from access_credential a where a.booking_id = b.id and a.property_id = b.property_id and a.revoked_at is null) codes on true
          left join lateral (
            select case when bool_and(coalesce(u.status in ('clean', 'inspected') and last.done_at is not null, false)) then max(last.done_at) end as at
            from booking_room br
            left join unit u on u.id = coalesce(br.assigned_unit_id, (select u2.id from unit u2 where u2.property_id = b.property_id and u2.is_system_managed limit 1))
            left join lateral (
              select case when tt.state in ('done', 'inspected') then tt.done_at end as done_at from turnover_task tt
              where tt.unit_id = u.id and tt.state <> 'cancelled' and tt.date between b.arrival_date - 30 and b.arrival_date
              order by tt.date desc, tt.done_at desc nulls first limit 1) last on true
            where br.booking_id = b.id) clean on ${ready}
          where ${which} and ${KNOWN}`,
    );
    return rows.map(({ otaName, way, codeId, codeFrom, codeAt, metSince, ...r }) => ({
      ...r,
      provider: providerCode(otaName),
      wayIn:
        NOTHING_TO_TELL[way] ??
        (codeId !== null && codeFrom !== null && codeAt !== null
          ? { id: codeId, validFrom: codeFrom, since: codeAt }
          : // somebody lets them in, when the place is theirs
            { id: "met", validFrom: credentialWindow(r).validFrom, since: metSince ?? r.bookedAt }),
    }));
  }

  /** The guests a host would ask about, nearest first. */
  async guests(today: string): Promise<JourneyGuest[]> {
    const some = (when: JourneyGuest["when"], which: SQL, order: SQL, limit: number): SQL =>
      sql`(select b.id as "bookingId", g.name_enc as "nameEnc", g.surname_enc as "surnameEnc", p.title as "propertyTitle", b.ota_name as "otaName",
             b.arrival_date::text as "arrivalDate", b.departure_date::text as "departureDate", ${when} as "when"
           from booking b join property p on p.id = b.property_id left join guest g on g.id = b.guest_id
           where b.org_id = ${this.orgId} and b.mapping_state = 'mapped' and b.status <> 'cancelled' and p.archived_at is null and ${KNOWN} and ${which}
           order by ${order}, b.id limit ${limit})`;
    const rows = await rawRows<
      Omit<JourneyGuest, "name" | "provider"> & SealedName & { otaName: string | null }
    >(
      this.tx,
      sql`${some("next", sql`b.arrival_date > ${today}::date`, sql`b.arrival_date`, 10)}
          union all ${some("there", sql`b.arrival_date <= ${today}::date and b.departure_date >= ${today}::date`, sql`b.departure_date`, 6)}
          union all ${some("left", sql`b.departure_date < ${today}::date and b.departure_date >= ${today}::date - 14`, sql`b.departure_date desc`, 4)}`,
    );
    return Promise.all(
      rows.map(async ({ nameEnc, surnameEnc, otaName, ...r }) => ({
        ...r,
        name: await this.nameOf({ nameEnc, surnameEnc }),
        provider: providerCode(otaName),
      })),
    );
  }

  /** What the guests of these bookings are called. */
  async guestNames(bookingIds: readonly string[]): Promise<Map<string, string>> {
    if (bookingIds.length === 0) return new Map<string, string>();
    const rows = await rawRows<SealedName & { id: string }>(
      this.tx,
      sql`select b.id, g.name_enc as "nameEnc", g.surname_enc as "surnameEnc" from booking b join guest g on g.id = b.guest_id where b.id = any(${uuids(bookingIds)})`,
    );
    const names = new Map<string, string>();
    for (const r of rows) {
      const name = await this.nameOf(r);
      if (name) names.set(r.id, name);
    }
    return names;
  }

  private async nameOf({ nameEnc, surnameEnc }: SealedName): Promise<string | null> {
    const parts = [
      nameEnc ? await this.crypto.open(nameEnc) : "",
      surnameEnc ? await this.crypto.open(surnameEnc) : "",
    ];
    return parts.join(" ").trim() || null;
  }

  /** One place, or the first one, with what its messages can say about the room. */
  async placeToShow(propertyId: string | null): Promise<PlaceToShow | null> {
    const [p] = await rawRows<
      Omit<PlaceToShow, "attributes"> & { attributes: Record<string, string> | null }
    >(
      this.tx,
      sql`select p.id as "propertyId", p.title, p.timezone, p.currency, case when not u.is_system_managed then u.id end as "unitId", u.name as "unitName", u.attributes
          from property p
          left join lateral (select id, name, attributes, is_system_managed from unit where property_id = p.id order by is_system_managed desc, name, id limit 1) u on true
          where p.org_id = ${this.orgId} and p.archived_at is null ${propertyId ? sql`and p.id = ${propertyId}` : sql``}
          order by p.created_at, p.id limit 1`,
    );
    return p ? { ...p, attributes: p.attributes ?? {} } : null;
  }

  /** The rooms of a stay, for the question whether there is one more night to offer. */
  async rooms(
    bookingId: string,
  ): Promise<Array<{ id: string; roomTypeId: string | null; ratePlanId: string | null }>> {
    return rawRows<{ id: string; roomTypeId: string | null; ratePlanId: string | null }>(
      this.tx,
      sql`select id, room_type_id as "roomTypeId", rate_plan_id as "ratePlanId" from booking_room where booking_id = ${bookingId} order by id`,
    );
  }

  /** How the conversation with this guest stands, and what they already had by itself. */
  async talk(
    stay: Pick<StayToWrite, "bookingId" | "timezone">,
    nowMs: number,
  ): Promise<JourneyTalk & { threadId: string | null }> {
    const [t] = await rawRows<{
      threadId: string;
      questionOpen: boolean;
      hadProblem: boolean;
    }>(
      this.tx,
      sql`select t.id as "threadId", coalesce(${UNANSWERED}, false) as "questionOpen",
            coalesce(t.triage ->> 'mood' = 'upset' or t.triage -> 'asks' @> '[{"kind":"problem"}]', false)
              or exists (select 1 from maintenance_issue i where i.property_id = t.property_id and i.reported_via = 'guest' and (i.thread_id = t.id or i.booking_id = t.booking_id)) as "hadProblem"
          from message_thread t where t.booking_id = ${stay.bookingId} order by t.created_at limit 1`,
    );
    const sent = await rawRows<{
      trigger: AutomationTrigger;
      conditions: RuleConditions;
      atMs: number;
    }>(
      this.tx,
      sql`select r.trigger, r.conditions, extract(epoch from u.executed_at)::float8 * 1000 as "atMs"
          from automation_run u join automation_rule r on r.id = u.rule_id where u.booking_id = ${stay.bookingId} and u.state = 'sent'`,
    );
    const day = (ms: number): string => localTime(ms, stay.timezone).date;
    const friendly = sent.filter((r) => !isNeeded(r));
    return {
      threadId: t?.threadId ?? null,
      questionOpen: t?.questionOpen ?? false,
      hadProblem: t?.hadProblem ?? false,
      friendlyInStay: friendly.length,
      friendlyToday: friendly.filter((r) => day(Number(r.atMs)) === day(nowMs)).length,
    };
  }

  // ---- what became of them ------------------------------------------------------------------------

  /** What is already written down under these keys. */
  async runs(keys: readonly string[]): Promise<Map<string, MessageRun>> {
    if (keys.length === 0) return new Map<string, MessageRun>();
    return this.readRuns(sql`u.org_id = ${this.orgId} and u.dedupe_key = any(${texts(keys)})`);
  }

  async runsOf(bookingId: string): Promise<Map<string, MessageRun>> {
    return this.readRuns(sql`u.booking_id = ${bookingId}`);
  }

  private async readRuns(which: SQL): Promise<Map<string, MessageRun>> {
    const rows = await rawRows<Omit<MessageRun, "reason"> & { reason: string | null }>(
      this.tx,
      sql`select u.id, u.rule_id as "ruleId", u.dedupe_key as key, u.state, u.reason, ${isoAt(sql`u.executed_at`)} as at,
            u.message_id as "messageId", m.delivery_state as delivery
          from automation_run u left join message m on m.id = u.message_id where ${which}`,
    );
    return new Map(rows.map((r) => [r.key, { ...r, reason: readReason(r.reason) }]));
  }

  /** Messages that wait for something, of those that are switched on. */
  async held(): Promise<HeldMessage[]> {
    const rows = await rawRows<Omit<HeldMessage, "reason"> & { reason: string | null }>(
      this.tx,
      sql`select u.dedupe_key as key, u.rule_id as "ruleId", u.booking_id as "bookingId", u.reason
          from automation_run u join automation_rule r on r.id = u.rule_id
          where u.org_id = ${this.orgId} and u.state = 'held' and u.booking_id is not null and r.enabled and r.archived_at is null`,
    );
    return rows.map((r) => ({ ...r, reason: readReason(r.reason) }));
  }

  /**
   * Write down what happens to a message, before it happens. Null when it went out or was dropped
   * already: two looks at the same moment cannot both send it (AUTO-4). A person who asks for it
   * can still send one that was dropped, never one that went out.
   */
  async claim(r: RunToWrite, asked = false): Promise<string | null> {
    const [row] = await rawRows<{ id: string }>(
      this.tx,
      sql`insert into automation_run (id, org_id, rule_id, rule_version, property_id, booking_id, thread_id, dedupe_key, state, reason, scheduled_for, executed_at)
          values (${Id.next()}, ${this.orgId}, ${r.ruleId}, ${r.ruleVersion}, ${r.propertyId}, ${r.bookingId}, ${r.threadId}, ${r.key}, ${r.state}, ${r.reason},
            ${r.plannedFor}::timestamptz, ${r.at}::timestamptz)
          on conflict (org_id, dedupe_key) do update set state = excluded.state, reason = excluded.reason, rule_version = excluded.rule_version,
            thread_id = coalesce(excluded.thread_id, automation_run.thread_id), executed_at = excluded.executed_at
          where automation_run.state = 'held' or (${asked} and automation_run.state = 'skipped') returning id`,
    );
    return row?.id ?? null;
  }

  /** The message it became. */
  async carried(runId: string, threadId: string, messageId: string): Promise<void> {
    await this.tx.execute(
      sql`update automation_run set thread_id = ${threadId}, message_id = ${messageId} where id = ${runId}`,
    );
  }

  /** What it waited for did not come in time: it stays in the log with that reason. */
  async giveUp(key: string, reason: string, nowIso: string): Promise<void> {
    await this.tx.execute(
      sql`update automation_run set state = 'skipped', reason = ${reason}, executed_at = ${nowIso}::timestamptz
          where org_id = ${this.orgId} and dedupe_key = ${key} and state = 'held'`,
    );
  }

  /**
   * Nothing is written down about this message any more: the stay it waited for has other dates or
   * is cancelled, or a person takes back that it should not go (`dropped`).
   */
  async forget(key: string, dropped = false): Promise<boolean> {
    const rows = await rawRows(
      this.tx,
      sql`delete from automation_run where org_id = ${this.orgId} and dedupe_key = ${key}
            and ${dropped ? sql`state = 'skipped' and reason = ${BY_HAND}` : sql`state = 'held'`} returning id`,
    );
    return rows.length === 1;
  }

  // ---- guests who write ---------------------------------------------------------------------------

  /** Conversations of the last hours in which the guest wrote last and nobody has answered. */
  async waitingGuests(sinceIso: string): Promise<WaitingGuest[]> {
    const rows = await rawRows<
      Omit<WaitingGuest, "guestName" | "autoAnswerMinutes"> & {
        nameEnc: string | null;
        auto: boolean;
        minutes: number | null;
      }
    >(
      this.tx,
      sql`select t.id as "threadId", t.property_id as "propertyId", p.timezone, t.provider, t.kind, t.booking_id as "bookingId", t.guest_name_enc as "nameEnc",
            coalesce(t.triage ->> 'language', t.guest_language) as language, ${isoAt(sql`t.last_inbound_at`)} as "lastInboundAt",
            ${isoAt(sql`t.last_outbound_at`)} as "lastOutboundAt", ${STOPPED} as stopped,
            coalesce((p.settings -> 'auto_answer' ->> 'on')::boolean, false) as auto, (p.settings -> 'auto_answer' ->> 'minutes')::int as minutes
          from message_thread t join property p on p.id = t.property_id
          where t.org_id = ${this.orgId} and p.archived_at is null and t.provider <> 'owner' and ${UNANSWERED} and t.last_inbound_at >= ${sinceIso}::timestamptz
          order by t.last_inbound_at`,
    );
    const out: WaitingGuest[] = [];
    for (const { nameEnc, auto, minutes, ...r } of rows)
      out.push({
        ...r,
        guestName: nameEnc ? await this.crypto.open(nameEnc) : null,
        autoAnswerMinutes: auto ? (minutes ?? AUTO_ANSWER_MINUTES) : null,
      });
    return out;
  }

  // ---- for the page --------------------------------------------------------------------------------

  /** What each message did since then: sent, could not be delivered, came too late, waits. */
  async figures(
    sinceIso: string,
  ): Promise<Map<string, { sent: number; failed: number; late: number; held: number }>> {
    const rows = await rawRows<{
      ruleId: string;
      sent: number;
      failed: number;
      late: number;
      held: number;
    }>(
      this.tx,
      sql`select u.rule_id as "ruleId", count(*) filter (where u.state = 'sent' and m.delivery_state is distinct from 'failed')::int as sent,
            count(*) filter (where u.state = 'sent' and m.delivery_state = 'failed')::int as failed,
            count(*) filter (where u.state = 'skipped' and u.reason like 'late:%')::int as late, count(*) filter (where u.state = 'held')::int as held
          from automation_run u left join message m on m.id = u.message_id
          where u.org_id = ${this.orgId} and u.executed_at >= ${sinceIso}::timestamptz group by u.rule_id`,
    );
    return new Map(rows.map(({ ruleId, ...r }) => [ruleId, r]));
  }

  /** Guests written to after they left since then, and how many of them left a review. */
  async askedAfterwards(sinceIso: string): Promise<{ asked: number; reviewed: number }> {
    const [r] = await rawRows<{ asked: number; reviewed: number }>(
      this.tx,
      sql`select count(*)::int as asked, count(*) filter (where exists (
              select 1 from review w where w.org_id = ${this.orgId} and w.booking_id = g.booking_id))::int as reviewed
          from (select distinct u.booking_id from automation_run u join automation_rule r on r.id = u.rule_id
            where u.org_id = ${this.orgId} and u.executed_at >= ${sinceIso}::timestamptz and u.state = 'sent' and r.trigger = 'after_departure') g`,
    );
    return r ?? { asked: 0, reviewed: 0 };
  }

  /** The last messages and why some did not go out, newest first. */
  async log(q: {
    limit: number;
    ruleIds?: readonly string[];
    state?: MessageRun["state"];
  }): Promise<LoggedMessage[]> {
    const rows = await rawRows<
      Omit<LoggedMessage, "guestName" | "reason"> & SealedName & { reason: string | null }
    >(
      this.tx,
      sql`select u.id, u.rule_id as "ruleId", r.name, r.trigger, u.state, u.reason, ${isoAt(sql`u.executed_at`)} as at, m.delivery_state as delivery,
            u.booking_id as "bookingId", u.thread_id as "threadId", u.property_id as "propertyId", p.title as "propertyTitle", p.timezone,
            b.arrival_date::text as "arrivalDate", b.departure_date::text as "departureDate", b.ota_name as "otaName",
            coalesce(g.name_enc, t.guest_name_enc) as "nameEnc", g.surname_enc as "surnameEnc"
          from automation_run u join automation_rule r on r.id = u.rule_id join property p on p.id = u.property_id
          left join message m on m.id = u.message_id left join booking b on b.id = u.booking_id left join guest g on g.id = b.guest_id
          left join message_thread t on t.id = u.thread_id
          where u.org_id = ${this.orgId} ${q.ruleIds ? sql`and u.rule_id = any(${uuids(q.ruleIds)})` : sql``}
            ${q.state ? sql`and u.state = ${q.state} and (u.state <> 'held' or (r.enabled and r.archived_at is null))` : sql``}
          order by u.executed_at desc, u.id desc limit ${q.limit}`,
    );
    const out: LoggedMessage[] = [];
    for (const { nameEnc, surnameEnc, reason, ...r } of rows)
      out.push({
        ...r,
        reason: readReason(reason),
        guestName: await this.nameOf({ nameEnc, surnameEnc }),
      });
    return out;
  }
}

export interface LoggedMessage {
  id: string;
  ruleId: string;
  name: string;
  trigger: AutomationTrigger;
  state: "sent" | "held" | "skipped";
  reason: RunReason | null;
  at: string;
  delivery: string | null;
  bookingId: string | null;
  threadId: string | null;
  propertyId: string;
  propertyTitle: string;
  timezone: string;
  arrivalDate: string | null;
  departureDate: string | null;
  otaName: string | null;
  guestName: string | null;
}
