import {
  Id,
  type Crypto,
  type PhoneSetting,
  type PushSubscriptionKeys,
  type RingKind,
} from "@pms/core";
import { sql } from "drizzle-orm";
import * as s from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";
import { answeredSince } from "./answers.js";

export type PhonePerson = { kind: "user" | "cleaner"; id: string };

/** Somebody whose phone can ring, and since when: what happened before is no news to them. */
export type RingablePerson = PhonePerson & { since: string };

export type PhoneDevice = {
  id: string;
  label: string;
  /** The hash of the browser's own cookie, to say "this one" in a list. */
  browser: string | null;
  lastOkAt: string | null;
  createdAt: string;
};

/** What a phone may ring for; `key` tells one thing from another. */
export interface NewRing {
  person: PhonePerson;
  kind: RingKind;
  key: string;
  propertyId: string | null;
  path: string;
  facts: Record<string, unknown>;
  dueAt: string;
}

/** Why something did not ring, or not yet. */
export type RingWhy =
  | "answered" // somebody was quicker
  | "autopilot" // the autopilot answered, or is about to
  | "assigned" // the conversation is somebody else's
  | "quiet" // held back until the quiet hours are over
  | "newer" // a newer one about the same page rang in its place
  | "off" // not wanted
  | "gone" // what it was about is not there any more, or not theirs to see
  | "nowhere"; // no phone took it

export type DueRing = {
  id: string;
  personId: string;
  kind: RingKind;
  key: string;
  propertyId: string | null;
  path: string;
  facts: Record<string, unknown>;
  tries: number;
  createdAt: string;
};

export type RingLogRow = {
  id: string;
  kind: RingKind;
  home: string | null;
  path: string;
  state: "waiting" | "rung" | "dropped";
  why: RingWhy | null;
  dueAt: string;
  createdAt: string;
  settledAt: string | null;
};

/** An unanswered message of a guest that no phone was asked about yet. */
export type UntoldMessage = {
  threadId: string;
  messageId: string;
  propertyId: string;
  assigneeId: string | null;
  at: string;
};

/** Somebody asks to book or to change a stay, and the channel waits for a yes or a no. */
export type UntoldRequest = Omit<UntoldMessage, "threadId" | "messageId"> & {
  requestId: string;
  threadId: string | null;
};

/** Nobody has more; a browser that is set up again and again does not add up. */
const MOST_DEVICES = 10;
/** Whoever claimed them and stopped halfway gives them back after this. */
const CLAIM_MINUTES = 2;

const iso = (column: ReturnType<typeof sql>) =>
  sql`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const among = (ids: readonly string[]) =>
  sql`(select value::uuid from jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))`;

/** Message `m` of thread `t` has its answer. */
const ANSWERED = answeredSince(sql`m.sent_at`);
const NEWEST = sql`join lateral (select id, sent_at, created_at, body_enc from message where thread_id = t.id
  and kind = 'guest_message' and direction = 'inbound' and author_type = 'guest'
  order by sent_at desc, created_at desc limit 1) m on true`;

/** Phones, what each person wants to hear, and what is about to ring (spec 09 §9.13). */
export class DrizzlePhoneRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Crypto,
  ) {}

  // ---- what somebody chose ------------------------------------------------------------

  async settings(userIds: readonly string[]): Promise<Map<string, PhoneSetting>> {
    const rows = await rawRows<
      Omit<PhoneSetting, "quiet"> & { userId: string; from: string | null; to: string | null }
    >(
      this.tx,
      sql`select user_id as "userId", bookings, changes, messages, notices, names, quiet_from as "from", quiet_to as "to", timezone
          from phone_setting where org_id = ${this.orgId} and user_id in ${among(userIds)}`,
    );
    return new Map(
      rows.map(({ userId, from, to, ...r }) => [
        userId,
        { ...r, quiet: from !== null && to !== null ? { from, to } : null },
      ]),
    );
  }

  async saveSetting(userId: string, { quiet, ...rest }: PhoneSetting): Promise<void> {
    const values = { ...rest, quietFrom: quiet?.from ?? null, quietTo: quiet?.to ?? null };
    await this.tx
      .insert(s.phoneSetting)
      .values({ orgId: this.orgId, userId, ...values })
      .onConflictDoUpdate({
        target: [s.phoneSetting.orgId, s.phoneSetting.userId],
        set: { ...values, updatedAt: sql`now()` },
      });
  }

  // ---- phones ---------------------------------------------------------------------------

  /**
   * The same browser again is the same phone, now of whoever switched it on. With `again` a browser
   * that was on before only says where it is now; null when it was not, or was taken off since.
   */
  async register(
    person: PhonePerson,
    subscription: PushSubscriptionKeys,
    as: { label: string; browser: string | null; nowIso: string; again?: boolean },
  ): Promise<string | null> {
    const hash = this.crypto.sha256Hex(subscription.endpoint);
    const before = await rawRows<{ id: string }>(
      this.tx,
      sql`select id from push_device where org_id = ${this.orgId} and person_kind = ${person.kind} and person_id = ${person.id}
            and (endpoint_hash = ${hash} or browser = ${as.browser}) for update`,
    );
    if (as.again && before.length === 0) return null;
    const values = {
      personId: person.id,
      subscriptionEnc: await this.crypto.seal(JSON.stringify(subscription)),
      label: as.label,
      browser: as.browser,
      silentSince: null,
    };
    const d = s.pushDevice;
    const [row] = await this.tx
      .insert(d)
      .values({
        id: Id.next(),
        orgId: this.orgId,
        personKind: person.kind,
        endpointHash: hash,
        createdAt: as.nowIso,
        ...values,
      })
      .onConflictDoUpdate({
        target: [d.orgId, d.endpointHash, d.personKind],
        set: {
          ...values,
          // what happened while it was silent, or somebody else's, is no news to its owner
          createdAt: sql`case when ${d.personId} = ${person.id} and ${d.silentSince} is null
            then ${d.createdAt} else ${as.nowIso}::timestamptz end`,
        },
      })
      .returning({ id: d.id });
    // a browser has one address: the one it had before goes, and more phones than anybody has
    await this.tx.execute(
      sql`delete from push_device where org_id = ${this.orgId} and person_id = ${person.id} and id <> ${row!.id}
          and (id in ${among(before.map((b) => b.id))} or id in (
            select id from push_device where org_id = ${this.orgId} and person_id = ${person.id} and id <> ${row!.id}
            order by silent_since is not null, created_at desc offset ${MOST_DEVICES - 1}))`,
    );
    return row!.id;
  }

  async devices(personId: string): Promise<PhoneDevice[]> {
    return rawRows<PhoneDevice>(
      this.tx,
      sql`select id, label, browser, ${iso(sql`last_ok_at`)} as "lastOkAt", ${iso(sql`created_at`)} as "createdAt"
          from push_device where org_id = ${this.orgId} and person_id = ${personId} and silent_since is null order by created_at, id`,
    );
  }

  async forget(personId: string, deviceId: string): Promise<boolean> {
    const rows = await rawRows(
      this.tx,
      sql`delete from push_device where org_id = ${this.orgId} and person_id = ${personId} and id = ${deviceId} returning id`,
    );
    return rows.length > 0;
  }

  async forgetAddress(personId: string, endpoint: string): Promise<void> {
    await this.tx.execute(
      sql`delete from push_device where org_id = ${this.orgId} and person_id = ${personId}
          and endpoint_hash = ${this.crypto.sha256Hex(endpoint)}`,
    );
  }

  /** The phones of these people with what is needed to ring them. */
  async subscriptions(
    personIds: readonly string[],
  ): Promise<Map<string, { deviceId: string; to: PushSubscriptionKeys }[]>> {
    const rows = await rawRows<{ id: string; personId: string; enc: string }>(
      this.tx,
      sql`select id, person_id as "personId", subscription_enc as enc from push_device
          where org_id = ${this.orgId} and person_id in ${among(personIds)} and silent_since is null order by created_at, id`,
    );
    const out = new Map<string, { deviceId: string; to: PushSubscriptionKeys }[]>();
    for (const r of rows)
      out.set(r.personId, [
        ...(out.get(r.personId) ?? []),
        {
          deviceId: r.id,
          to: JSON.parse(await this.crypto.open(r.enc)) as PushSubscriptionKeys,
        },
      ]);
    return out;
  }

  async heard(took: readonly string[], gone: readonly string[], nowIso: string): Promise<void> {
    if (took.length > 0)
      await this.tx.execute(
        sql`update push_device set last_ok_at = ${nowIso} where org_id = ${this.orgId} and id in ${among(took)}`,
      );
    if (gone.length > 0)
      await this.tx.execute(
        sql`update push_device set silent_since = ${nowIso} where org_id = ${this.orgId} and id in ${among(gone)}`,
      );
  }

  // ---- what may ring ----------------------------------------------------------------------

  /** Everybody here with a phone that rings. */
  async people(): Promise<RingablePerson[]> {
    return rawRows<RingablePerson>(
      this.tx,
      sql`select person_kind as kind, person_id as id, ${iso(sql`min(created_at)`)} as since from push_device
          where org_id = ${this.orgId} and silent_since is null group by person_kind, person_id order by person_id`,
    );
  }

  /** How many are new: the same thing is told to the same person once. */
  async queue(rings: readonly NewRing[]): Promise<number> {
    if (rings.length === 0) return 0;
    const rows = await this.tx
      .insert(s.phoneNotice)
      .values(
        rings.map(({ person, ...r }) => ({
          id: Id.next(),
          orgId: this.orgId,
          personId: person.id,
          ...r,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: s.phoneNotice.id });
    return rows.length;
  }

  /** The newest message of every open conversation that waits for an answer and rang nowhere yet. */
  async untold(sinceIso: string): Promise<UntoldMessage[]> {
    return rawRows<UntoldMessage>(
      this.tx,
      sql`select t.id as "threadId", m.id as "messageId", t.property_id as "propertyId", t.assignee_id as "assigneeId",
            ${iso(sql`m.created_at`)} as at
          from message_thread t ${NEWEST}
          where t.org_id = ${this.orgId} and t.state = 'open' and t.last_inbound_at >= ${sinceIso} and m.sent_at >= ${sinceIso}
            and not ${ANSWERED}
            and not exists (select 1 from phone_notice n where n.org_id = t.org_id and n.key = 'message:' || m.id::text)
          order by m.sent_at limit 200`,
    );
  }

  /** Requests to book or to change a stay that nobody decided; an inquiry is a message like any other. */
  async untoldRequests(sinceIso: string): Promise<UntoldRequest[]> {
    return rawRows<UntoldRequest>(
      this.tx,
      sql`select r.id as "requestId", r.thread_id as "threadId", r.property_id as "propertyId", t.assignee_id as "assigneeId",
            ${iso(sql`r.created_at`)} as at
          from booking_request r left join message_thread t on t.id = r.thread_id
          where r.org_id = ${this.orgId} and r.state = 'open' and r.kind in ('reservation_request', 'alteration_request')
            and r.created_at >= ${sinceIso}
            and not exists (select 1 from phone_notice n where n.org_id = r.org_id and n.key = 'request:' || r.id::text)
          order by r.respond_by nulls last, r.id limit 200`,
    );
  }

  /** Claims what is due: two workers never ring twice for one thing. */
  async take(nowIso: string, limit = 200): Promise<DueRing[]> {
    return rawRows<DueRing>(
      this.tx,
      sql`update phone_notice set due_at = ${nowIso}::timestamptz + make_interval(mins => ${CLAIM_MINUTES}), tries = tries + 1
          where id in (select id from phone_notice where org_id = ${this.orgId} and state = 'waiting' and due_at <= ${nowIso}
            order by due_at, id limit ${limit} for update skip locked)
          returning id, person_id as "personId", kind, key, property_id as "propertyId", path, facts, tries,
            ${iso(sql`created_at`)} as "createdAt"`,
    );
  }

  async settle(
    ids: readonly string[],
    state: "rung" | "dropped",
    nowIso: string,
    why: RingWhy | null = null,
  ): Promise<void> {
    if (ids.length === 0) return;
    await this.tx.execute(
      sql`update phone_notice set state = ${state}, why = ${why}, settled_at = ${nowIso}
          where org_id = ${this.orgId} and id in ${among(ids)}`,
    );
  }

  /** Not now; a turn that was only looked at does not count as an attempt. */
  async postpone(
    ids: readonly string[],
    untilIso: string,
    why: RingWhy | null,
    { counts = false }: { counts?: boolean } = {},
  ): Promise<void> {
    if (ids.length === 0) return;
    await this.tx.execute(
      sql`update phone_notice set due_at = ${untilIso}, why = ${why}, tries = tries - ${counts ? 0 : 1}
          where org_id = ${this.orgId} and state = 'waiting' and id in ${among(ids)}`,
    );
  }

  /** When something about these pages last rang for somebody. */
  async lastRings(personId: string, sinceIso: string): Promise<Map<string, string>> {
    const rows = await rawRows<{ path: string; at: string }>(
      this.tx,
      sql`select path, ${iso(sql`max(settled_at)`)} as at from phone_notice
          where org_id = ${this.orgId} and person_id = ${personId} and state = 'rung' and settled_at > ${sinceIso} group by path`,
    );
    return new Map(rows.map((r) => [r.path, r.at]));
  }

  /** The last things their phone was asked about, newest first: what rang, what did not, and why. */
  async log(personId: string, limit = 12): Promise<RingLogRow[]> {
    return rawRows<RingLogRow>(
      this.tx,
      sql`select n.id, n.kind, p.title as home, n.path, n.state, n.why, ${iso(sql`n.due_at`)} as "dueAt",
            ${iso(sql`n.created_at`)} as "createdAt", ${iso(sql`n.settled_at`)} as "settledAt"
          from phone_notice n left join property p on p.id = n.property_id
          where n.org_id = ${this.orgId} and n.person_id = ${personId} order by n.created_at desc, n.id desc limit ${limit}`,
    );
  }

  // ---- the words, at the moment it rings -----------------------------------------------------

  /**
   * The language of these people, and where a cleaner's page is. Whoever left the team since is not
   * among them.
   */
  async readers(
    ids: readonly string[],
    nowIso: string,
  ): Promise<Map<string, PhonePerson & { language: string; token: string | null }>> {
    const rows = await rawRows<PhonePerson & { language: string; tokenEnc: string | null }>(
      this.tx,
      sql`select 'user' as kind, id, locale as language, null as "tokenEnc" from "user" u where id in ${among(ids)}
            and exists (select 1 from "grant" g where g.org_id = ${this.orgId} and g.subject_type = 'user' and g.subject_id = u.id
              and g.revoked_at is null and (g.expires_at is null or g.expires_at > ${nowIso}))
          union all select 'cleaner', id, language, token_enc from cleaner
          where org_id = ${this.orgId} and archived_at is null and id in ${among(ids)}`,
    );
    const out = new Map<string, PhonePerson & { language: string; token: string | null }>();
    for (const { tokenEnc, ...r } of rows)
      out.set(r.id, { ...r, token: tokenEnc ? await this.crypto.open(tokenEnc) : null });
    return out;
  }

  /** A stay as a notification tells it; null when it is not there. */
  async stay(bookingId: string): Promise<{
    home: string;
    timezone: string;
    guest: string;
    arrival: string;
    departure: string;
    channel: string | null;
    totalMinor: number;
    currency: string;
    cancelled: boolean;
  } | null> {
    const [r] = await rawRows<{
      home: string;
      timezone: string;
      guest: string;
      arrival: string;
      departure: string;
      channel: string | null;
      total: string | number;
      currency: string;
      cancelled: boolean;
    }>(
      this.tx,
      sql`select p.title || case when p.kind = 'single_unit' then '' else coalesce(' · ' || (select string_agg(distinct rt.title, ', ')
              from booking_room br join room_type rt on rt.id = br.room_type_id where br.booking_id = b.id), '') end as home,
            p.timezone, coalesce((select trim(coalesce(br.guest_names->0->>'name', '') || ' ' || coalesce(br.guest_names->0->>'surname', ''))
              from booking_room br where br.booking_id = b.id order by br.id limit 1), '') as guest,
            b.arrival_date::text as arrival, b.departure_date::text as departure, b.ota_name as channel,
            b.total_amount_minor as total, b.currency, b.status = 'cancelled' as cancelled
          from booking b join property p on p.id = b.property_id where b.org_id = ${this.orgId} and b.id = ${bookingId}`,
    );
    return r ? { ...r, totalMinor: Number(r.total) } : null;
  }

  /**
   * A guest's message as it stands now: whether it is still the newest and unanswered, and what
   * the autopilot makes of it. The words are opened only here.
   */
  async message(
    threadId: string,
    messageId: string,
  ): Promise<{
    open: boolean;
    newest: boolean;
    answered: boolean;
    home: string;
    timezone: string;
    guest: string | null;
    text: string;
    at: string;
    decision: string | null;
    sendAfter: string | null;
    /** The stay it is about, when it is not cancelled. */
    arrival: string | null;
    departure: string | null;
    assigneeId: string | null;
  } | null> {
    const [r] = await rawRows<{
      open: boolean;
      newest: boolean;
      answered: boolean;
      home: string;
      timezone: string;
      guestEnc: string | null;
      bodyEnc: string;
      at: string;
      decision: string | null;
      sendAfter: string | null;
      arrival: string | null;
      departure: string | null;
      assigneeId: string | null;
    }>(
      this.tx,
      sql`select t.state = 'open' as open, m.id = ${messageId} as newest, ${ANSWERED} as answered, p.title as home, p.timezone,
            t.guest_name_enc as "guestEnc", m.body_enc as "bodyEnc", ${iso(sql`m.created_at`)} as at, d.state as decision,
            ${iso(sql`d.send_after`)} as "sendAfter", b.arrival_date::text as arrival, b.departure_date::text as departure,
            t.assignee_id as "assigneeId"
          from message_thread t ${NEWEST} join property p on p.id = t.property_id
            left join autopilot_decision d on d.message_id = ${messageId}
            left join booking b on b.id = t.booking_id and b.status <> 'cancelled'
          where t.org_id = ${this.orgId} and t.id = ${threadId}`,
    );
    if (!r) return null;
    const { guestEnc, bodyEnc, ...rest } = r;
    return {
      ...rest,
      guest: guestEnc ? await this.crypto.open(guestEnc) : null,
      text: await this.crypto.open(bodyEnc),
    };
  }

  /** Whether the autopilot reads what guests of this listing write: then it has the first word. */
  async autopilotReads(propertyId: string): Promise<boolean> {
    const [r] = await rawRows<{ on: boolean }>(
      this.tx,
      sql`select coalesce((select mode from autopilot_settings where org_id = ${this.orgId} and property_id = ${propertyId}),
              (select mode from autopilot_settings where org_id = ${this.orgId} and property_id is null), 'off') <> 'off'
            and coalesce((p.settings->>'automation_kill_switch')::boolean, false) = false as on
          from property p where p.id = ${propertyId}`,
    );
    return r?.on === true;
  }
}

/** Organizations in which a phone rings for somebody. */
export async function orgsWithPhones(tx: Tx): Promise<string[]> {
  const rows = await rawRows<{ orgId: string }>(
    tx,
    sql`select distinct org_id as "orgId" from push_device where silent_since is null`,
  );
  return rows.map((r) => r.orgId);
}

/** Where this browser rings, for whoever it is. */
export async function orgsOfBrowser(tx: Tx, browser: string): Promise<string[]> {
  const rows = await rawRows<{ orgId: string }>(
    tx,
    sql`select distinct org_id as "orgId" from push_device
        where browser = ${browser} and person_kind = 'user' and silent_since is null`,
  );
  return rows.map((r) => r.orgId);
}

/** It changed hands: it rings for nobody any more, or only for whoever signed in now. */
export async function silenceBrowser(
  tx: Tx,
  orgId: string,
  browser: string,
  nowIso: string,
  exceptFor: string | null = null,
): Promise<void> {
  await tx.execute(
    sql`update push_device set silent_since = ${nowIso} where org_id = ${orgId} and browser = ${browser}
        and person_kind = 'user' and silent_since is null and person_id is distinct from ${exceptFor}::uuid`,
  );
}

/** Somebody signs out where they are not: what they read there rings no more, on one browser or all but one. */
export async function silencePerson(
  tx: Tx,
  orgId: string,
  userId: string,
  where: { browser: string } | { allBut: string | null },
  nowIso: string,
): Promise<void> {
  const which =
    "browser" in where
      ? sql`browser = ${where.browser}`
      : sql`browser is distinct from ${where.allBut}`;
  await tx.execute(
    sql`update push_device set silent_since = ${nowIso} where org_id = ${orgId} and person_kind = 'user'
        and person_id = ${userId} and silent_since is null and ${which}`,
  );
}

/** What rang, or did not, a month ago is forgotten, and phones that nobody came back to. */
export async function forgetRings(tx: Tx, beforeIso: string): Promise<number> {
  await tx.execute(sql`delete from push_device where silent_since < ${beforeIso}`);
  const rows = await rawRows(
    tx,
    sql`delete from phone_notice where created_at < ${beforeIso} and (state <> 'waiting' or due_at < ${beforeIso}) returning id`,
  );
  return rows.length;
}
