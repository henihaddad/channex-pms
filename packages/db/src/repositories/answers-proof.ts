import { sql, type SQL } from "drizzle-orm";
import {
  NIGHT_HOURS,
  type AnswerOutcome,
  type Crypto,
  type Doubt,
  type Reason,
  type SaidThen,
  type Why,
} from "@pms/core";
import { CANCELLED_AT } from "../moments.js";
import { isoAt, rawRows, uuids, type Tx } from "../tenant.js";
import { nobodyCameSql } from "./absent.js";
import { NOTICE, NOTICE_O } from "./messaging.js";

/** A conversation as it went, with the stay it is about (spec 09 §9.2c). */
export interface PastTalk {
  threadId: string;
  propertyId: string;
  /** Empty while nobody knows it. */
  guestName: string;
  /** What the channel says they read. */
  guestLanguage: string | null;
  /** What was said to each other; a rule's own message is not in it. */
  said: SaidThen[];
  /** Messages the record has a line for: what became of them is known. */
  recorded: ReadonlySet<string>;
  stay: PastStay | null;
}

export interface PastStay {
  arrivalDate: string;
  departureDate: string;
  /** Agreed with this guest; null for the house times. */
  checkIn: string | null;
  checkOut: string | null;
  currency: string;
  otaName: string | null;
  guests: number;
  unitIds: string[];
  /** When it was cancelled; null while it stands. */
  offMs: number | null;
  nobodyCame: boolean;
}

/** What became of each time a guest waited where a place answers by itself. */
export interface AnswerFigures {
  /** A thank-you waits for nothing. */
  waited: number;
  sent: number;
  /** Of those, asked while people sleep, by the clock there. */
  atNight: number;
  wrong: number;
  /** Left to people, by the heaviest reason, the most frequent one first. */
  left: Array<{ why: Why; n: number }>;
  /** Somebody was quicker. */
  passed: number;
  /** Somebody held it back. */
  stopped: number;
}

/** One line of the record, as somebody reads it who wants to know what was said in their name. */
export interface LoggedAnswer {
  id: string;
  threadId: string;
  propertyTitle: string;
  timezone: string;
  guestName: string | null;
  /** When they wrote, ISO, UTC. */
  at: string;
  /** All they wrote before anybody answered. */
  said: string;
  /** A photo or another file came along. */
  files: boolean;
  state: AnswerOutcome;
  reasons: Reason[];
  unsure: Doubt[];
  dueAt: string | null;
  /** Who was quicker, or held it back. */
  by: string | null;
  wrong: boolean;
  /** What they read. */
  answer: string | null;
}
export type LoggedState = Exclude<AnswerOutcome, "closed">;

/** A turn that began before the days that are asked for is needed to read the first one in them. */
const BEFORE = sql`interval '2 days'`;

/** At one place alone, where one is named. */
const at = (place: SQL, propertyId: string | undefined): SQL =>
  propertyId === undefined ? sql`` : sql`and ${place} = ${propertyId}`;

/** A message (`m`) that reached whom it was for. */
const REACHED = sql`(m.delivery_state is null or m.delivery_state not in ('scheduled', 'held', 'failed'))`;

/** The page behind the automatic answers: it reads the conversations and the record, and changes nothing. */
export class DrizzleAnswersProofRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Pick<Crypto, "open">,
  ) {}

  /** The conversations in which a guest wrote since then, the newest first, and whether there are more. */
  async talks(
    sinceIso: string,
    most: number,
    propertyId?: string,
  ): Promise<{ talks: PastTalk[]; more: boolean }> {
    const threads = await rawRows<{
      id: string;
      propertyId: string;
      name: string | null;
      language: string | null;
      stay: PastStay | null;
    }>(
      this.tx,
      sql`select t.id, t.property_id as "propertyId", t.guest_name_enc as name, t.guest_language as language,
            case when b.id is not null then jsonb_build_object(
              'arrivalDate', b.arrival_date, 'departureDate', b.departure_date, 'checkIn', b.agreed_checkin, 'checkOut', b.agreed_checkout,
              'currency', b.currency, 'otaName', b.ota_name, 'guests', r.guests, 'unitIds', r.units,
              'offMs', case when b.status = 'cancelled' then floor(extract(epoch from ${CANCELLED_AT}) * 1000) end,
              'nobodyCame', ${nobodyCameSql()}) end as stay
          from message_thread t join property p on p.id = t.property_id
          left join booking b on b.id = t.booking_id
          left join lateral (
            select coalesce(sum(coalesce((br.occupancy ->> 'adults')::int, 0) + coalesce((br.occupancy ->> 'children')::int, 0)), 0)::int as guests,
              coalesce(jsonb_agg(br.assigned_unit_id) filter (where br.assigned_unit_id is not null), '[]') as units
            from booking_room br where br.booking_id = b.id) r on true
          where t.org_id = ${this.orgId} and p.archived_at is null and t.last_inbound_at >= ${sinceIso} ${at(sql`t.property_id`, propertyId)}
            and (t.erased_at is null or t.last_inbound_at > t.erased_at)
          order by t.last_inbound_at desc, t.id limit ${most + 1}`,
    );
    const taken = threads.slice(0, most);
    const said = await this.said(
      taken.map((t) => t.id),
      sinceIso,
    );
    const talks: PastTalk[] = [];
    for (const t of taken)
      talks.push({
        threadId: t.id,
        propertyId: t.propertyId,
        guestName: t.name ? await this.crypto.open(t.name) : "",
        guestLanguage: t.language,
        stay: t.stay,
        ...(said.get(t.id) ?? { said: [], recorded: new Set<string>() }),
      });
    return { talks, more: threads.length > most };
  }

  private async said(
    threadIds: readonly string[],
    sinceIso: string,
  ): Promise<Map<string, { said: SaidThen[]; recorded: Set<string> }>> {
    const out = new Map<string, { said: SaidThen[]; recorded: Set<string> }>();
    if (threadIds.length === 0) return out;
    const rows = await rawRows<
      Omit<SaidThen, "text"> & { threadId: string; body: string; recorded: boolean }
    >(
      this.tx,
      sql`select m.thread_id as "threadId", m.id, (extract(epoch from m.sent_at) * 1000)::float8 as "atMs", m.body_enc as body,
            case when m.direction = 'inbound' then 'guest' when m.author_type = 'automation' then 'itself' else 'people' end as by,
            exists (select 1 from attachment f where f.message_id = m.id) as files,
            exists (select 1 from auto_answer a where a.message_id = m.id) as recorded
          from message m join message_thread t on t.id = m.thread_id
          where m.thread_id = any(${uuids(threadIds)}) and m.kind = 'guest_message' and ${REACHED} and not ${NOTICE}
            and (m.direction = 'outbound' or m.author_type = 'guest')
            and m.sent_at > greatest(coalesce(t.erased_at, '-infinity'), ${sinceIso}::timestamptz - ${BEFORE})
          order by m.sent_at, m.created_at, m.id`,
    );
    for (const { threadId, body, recorded, ...m } of rows) {
      const talk = out.get(threadId) ?? { said: [], recorded: new Set<string>() };
      out.set(threadId, talk);
      talk.said.push({ ...m, atMs: Number(m.atMs), text: await this.crypto.open(body) });
      if (recorded) talk.recorded.add(m.id);
    }
    return out;
  }

  /** What the record says of the days since then. */
  async figures(sinceIso: string, propertyId?: string): Promise<AnswerFigures> {
    const rows = await rawRows<{
      state: AnswerOutcome;
      why: Why | null;
      n: number;
      wrong: number;
      night: number;
    }>(
      this.tx,
      sql`select a.state, a.reasons -> 0 ->> 'why' as why, count(*)::int as n, count(a.wrong_at)::int as wrong,
            count(*) filter (where there.hour >= ${NIGHT_HOURS.from} or there.hour < ${NIGHT_HOURS.to})::int as night
          from auto_answer a join message q on q.id = a.message_id join property p on p.id = a.property_id
          cross join lateral (select to_char(q.sent_at at time zone p.timezone, 'HH24:MI') as hour) there
          where a.org_id = ${this.orgId} and a.created_at >= ${sinceIso} ${at(sql`a.property_id`, propertyId)}
          group by 1, 2 order by n desc, why`,
    );
    const of = (state: AnswerOutcome) => rows.filter((r) => r.state === state);
    const sum = (some: typeof rows, what: "n" | "wrong" | "night" = "n") =>
      some.reduce((n, r) => n + r[what], 0);
    return {
      waited: sum(rows.filter((r) => r.state !== "closed")),
      sent: sum(of("sent")),
      atNight: sum(of("sent"), "night"),
      wrong: sum(of("sent"), "wrong"),
      left: of("left").flatMap(({ why, n }) => (why ? [{ why, n }] : [])),
      passed: sum(of("passed")),
      stopped: sum(of("stopped")),
    };
  }

  /** The last lines of the record, the newest first. A thank-you is no line to look at. */
  async log(q: {
    limit: number;
    state?: LoggedState;
    propertyId?: string | undefined;
  }): Promise<LoggedAnswer[]> {
    const rows = await rawRows<
      Omit<LoggedAnswer, "guestName" | "said" | "unsure" | "answer"> & {
        name: string | null;
        surname: string | null;
        words: string[] | null;
        unsure: string | null;
        answer: string | null;
      }
    >(
      this.tx,
      sql`select a.id, a.thread_id as "threadId", p.title as "propertyTitle", p.timezone, ${isoAt(sql`q.sent_at`)} as at, a.state, a.reasons, a.unsure_enc as unsure,
            ${isoAt(sql`a.due_at`)} as "dueAt", coalesce(u.name, k.name) as by, a.wrong_at is not null as wrong, sent.body_enc as answer,
            coalesce(t.guest_name_enc, g.name_enc) as name, case when t.guest_name_enc is null then g.surname_enc end as surname, w.words, coalesce(w.files, false) as files
          from auto_answer a join message q on q.id = a.message_id join message_thread t on t.id = a.thread_id join property p on p.id = a.property_id
          left join booking b on b.id = t.booking_id left join guest g on g.id = b.guest_id
          left join "user" u on u.id = a.settled_by left join service_account k on k.id = a.settled_by left join message sent on sent.id = a.sent_message_id
          left join lateral (
            select array_agg(m.body_enc order by m.sent_at, m.created_at) as words, bool_or(exists (select 1 from attachment f where f.message_id = m.id)) as files
            from message m where m.thread_id = a.thread_id and m.kind = 'guest_message' and m.direction = 'inbound' and m.author_type = 'guest' and m.sent_at <= q.sent_at
              and m.sent_at > coalesce((select max(o.sent_at) from message o where o.thread_id = a.thread_id and o.kind = 'guest_message' and o.direction = 'outbound'
                and o.sent_at < q.sent_at and not ${NOTICE_O}), '-infinity')) w on true
          where a.org_id = ${this.orgId} and ${q.state ? sql`a.state = ${q.state}` : sql`a.state <> 'closed'`} ${at(sql`a.property_id`, q.propertyId)}
          order by q.sent_at desc, a.id desc limit ${q.limit}`,
    );
    const out: LoggedAnswer[] = [];
    for (const { name, surname, words, unsure, answer, ...r } of rows)
      out.push({
        ...r,
        guestName: (await this.all([name, surname])).join(" ").trim() || null,
        said: (await this.all(words ?? [])).join("\n").trim(),
        unsure: unsure ? (JSON.parse(await this.crypto.open(unsure)) as Doubt[]) : [],
        answer: answer ? await this.crypto.open(answer) : null,
      });
    return out;
  }

  private async all(sealed: ReadonlyArray<string | null>): Promise<string[]> {
    const out: string[] = [];
    for (const s of sealed) if (s) out.push(await this.crypto.open(s));
    return out;
  }
}
