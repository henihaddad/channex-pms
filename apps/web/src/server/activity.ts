import { inTurn, isoAt, rawRows, sql, uuids, type SQL } from "@pms/db";
import { accountLanguage, Id, isReportKey, placeName, reportWords } from "@pms/core";
import { AREAS, looks, type Area } from "@/lib/activity";
import type { ActorCtx } from "./with-permission";

const PAGE = 50;

export interface ActivityQuery {
  /** `user:<id>` or `key:<id>`, `guest`, `system`. */
  who?: string | undefined;
  area?: Area | undefined;
  /** Also what was only opened. */
  opened?: boolean | undefined;
  /** Entries older than this one. */
  before?: number | undefined;
}

export interface ActivityEntry {
  seq: number;
  action: string;
  kind: string;
  at: string;
  who: {
    type: "user" | "key" | "app" | "support" | "guest" | "system";
    name: string | null;
  };
  about: About | null;
}

/** What an entry is about, in the words its page uses. */
export interface About {
  /** A place, a person, a crew, a template. */
  name: string | null;
  from?: string | null;
  /** The day they leave, or the last day of a period. */
  to?: string | null;
  day?: string | null;
  href: string | null;
}

interface Found extends About {
  id: string;
}

const PLACE = sql`p.title as place, null::text as room`;
const booking = (id: SQL, from: SQL): SQL =>
  sql`select ${id} as id, ${PLACE}, b.arrival_date::text as "from", b.departure_date::text as "to",
      '/reservations/' || b.id as href
    from ${from} join property p on p.id = b.property_id`;

/** Somebody with a link of their own (RBAC-13); without it they are off the team, and only a name. */
const byLink = (ids: SQL): SQL =>
  sql`select u.id, u.name, case when l.user_id is not null then '/operations/crews#links' end as href
    from "user" u left join personal_link l on l.user_id = u.id where u.id = any(${ids})`;

/** A clean, by its place, its room and its day. */
const aClean = (ids: SQL): SQL =>
  sql`select t.id, p.title as place, u.name as room, t.date::text as day,
      '/operations/cleans/' || t.id as href
    from turnover_task t join unit u on u.id = t.unit_id join property p on p.id = u.property_id
    where t.id = any(${ids})`;

/** Every kind of thing the log can name, and how to find it by its id. */
export const FIND: Record<string, (ids: SQL) => SQL> = {
  property: (ids) =>
    sql`select p.id, ${PLACE}, '/properties/' || p.id as href from property p where p.id = any(${ids})`,
  booking: (ids) => sql`${booking(sql`b.id`, sql`booking b`)} where b.id = any(${ids})`,
  // the same booking, told apart from a note on it: when they come, and a note taken away
  arrival_hour: (ids) => sql`${booking(sql`b.id`, sql`booking b`)} where b.id = any(${ids})`,
  booking_note: (ids) => sql`${booking(sql`b.id`, sql`booking b`)} where b.id = any(${ids})`,
  booking_room: (ids) =>
    sql`${booking(sql`r.id`, sql`booking_room r join booking b on b.id = r.booking_id`)}
      where r.id = any(${ids})`,
  // the stay they were known by, never their name, and the page with everything about them
  guest: (ids) =>
    sql`select g.id, p.title as place, null::text as room, b.arrival_date::text as "from",
        b.departure_date::text as "to", '/reservations/guests/' || coalesce(g.same_as, g.id) as href
      from guest g
      left join lateral (select x.property_id, x.arrival_date, x.departure_date from booking x
        where x.guest_id = g.id order by x.arrival_date desc limit 1) b on true
      left join property p on p.id = b.property_id where g.id = any(${ids})`,
  folio: (ids) =>
    sql`${booking(sql`f.id`, sql`folio f join booking b on b.id = f.booking_id`)}
      where f.id = any(${ids})`,
  access_credential: (ids) =>
    sql`${booking(sql`a.id`, sql`access_credential a join booking b on b.id = a.booking_id`)}
      where a.id = any(${ids})`,
  // the same code, told apart from its reading: what was said about the door
  door: (ids) =>
    sql`${booking(sql`a.id`, sql`access_credential a join booking b on b.id = a.booking_id`)}
      where a.id = any(${ids})`,
  way_in: (ids) =>
    sql`select p.id, ${PLACE}, '/properties/getting-in?propertyId=' || p.id as href
      from property p where p.id = any(${ids})`,
  booking_request: (ids) =>
    sql`select q.id, ${PLACE}, '/reservations/requests' as href
      from booking_request q join property p on p.id = q.property_id where q.id = any(${ids})`,
  hold: (ids) =>
    sql`select h.id, ${PLACE}, h.arrival_date::text as "from", h.departure_date::text as "to",
        case when h.booking_id is not null then '/reservations/' || h.booking_id end as href
      from booking_hold h join property p on p.id = h.property_id where h.id = any(${ids})`,
  message_thread: (ids) =>
    sql`select m.id, ${PLACE}, '/inbox?thread=' || m.id as href
      from message_thread m join property p on p.id = m.property_id where m.id = any(${ids})`,
  review: (ids) =>
    sql`select r.id, ${PLACE}, '/reviews' as href
      from review r join property p on p.id = r.property_id where r.id = any(${ids})`,
  channel_connection: (ids) =>
    sql`select c.id, ${PLACE}, '/channels/' || c.id as href
      from channel_connection c join property p on p.id = c.property_id where c.id = any(${ids})`,
  calendar_link: (ids) =>
    sql`select l.id, l.name || ' · ' || p.title as place, nullif(r.title, p.title) as room,
        case when l.state <> 'removed' then '/channels/calendars/' || l.id end as href
      from calendar_link l join property p on p.id = l.property_id
      join room_type r on r.id = l.room_type_id where l.id = any(${ids})`,
  room_type: (ids) =>
    sql`select r.id, p.title as place, r.title as room, '/properties/' || p.id as href
      from room_type r join property p on p.id = r.property_id where r.id = any(${ids})`,
  rate_plan: (ids) =>
    sql`select r.id, p.title as place, r.title as room, '/properties/' || p.id as href
      from rate_plan r join property p on p.id = r.property_id where r.id = any(${ids})`,
  bulk_operation: (ids) =>
    sql`select o.id, ${PLACE}, '/calendar?propertyId=' || p.id as href
      from bulk_operation o join property p on p.id = o.property_id where o.id = any(${ids})`,
  opportunity: (ids) =>
    sql`select p.id, ${PLACE}, '/calendar/opportunities' as href from property p where p.id = any(${ids})`,
  // a press taken back, by the place it was about when it was one
  opportunity_undone: (ids) =>
    sql`select d.press_id as id, min(p.title) as place, null::text as room,
        '/calendar/opportunities' as href
      from opportunity_decision d join property p on p.id = d.property_id
      where d.press_id = any(${ids}) group by d.press_id having count(distinct d.property_id) = 1`,
  unit: (ids) =>
    sql`select u.id, p.title as place, u.name as room, '/operations/blocks' as href
      from unit u join property p on p.id = u.property_id where u.id = any(${ids})`,
  unit_block: (ids) =>
    sql`select b.id, p.title as place, u.name as room, b.date_from::text as "from",
        b.date_to::text as "to", '/operations/blocks' as href
      from unit_block b join property p on p.id = b.property_id left join unit u on u.id = b.unit_id
      where b.id = any(${ids})`,
  turnover_task: aClean,
  /** A clean its person said no to: the same one, in other words. */
  declined_clean: aClean,
  /** Which clean a photo was taken away from. */
  clean_photo: aClean,
  maintenance_issue: (ids) =>
    sql`select m.id, p.title as place, u.name as room, '/maintenance?issue=' || m.id as href
      from maintenance_issue m join property p on p.id = m.property_id left join unit u on u.id = m.unit_id
      where m.id = any(${ids})`,
  crew: (ids) =>
    sql`select c.id, c.name, '/operations/crews' as href from crew c where c.id = any(${ids})`,
  person_by_link: byLink,
  personal_link: byLink,
  new_link: byLink,
  gone_by_link: byLink,
  owner: (ids) =>
    sql`select o.id, o.name, '/owners/' || o.id as href from owner o where o.id = any(${ids})`,
  owner_statement: (ids) =>
    sql`select s.id, o.name, s.period_from::text as "from", s.period_to::text as "to",
        '/owners/statements/' || s.id as href
      from owner_statement s join owner o on o.id = s.owner_id where s.id = any(${ids})`,
  owner_agreement: (ids) =>
    sql`select a.id, o.name, '/owners/' || o.id as href
      from owner_agreement a join owner o on o.id = a.owner_id where a.id = any(${ids})`,
  owner_payout: (ids) =>
    sql`select y.id, o.name, '/owners/payouts' as href
      from owner_payout y join owner o on o.id = y.owner_id where y.id = any(${ids})`,
  budget: (ids) =>
    sql`select p.id, ${PLACE}, '/reports/budgets?property=' || p.id as href
      from property p where p.id = any(${ids})`,
  owner_expense: (ids) =>
    sql`select e.id, e.description as name, e.date::text as day, '/owners/expenses' as href
      from owner_expense e where e.id = any(${ids})`,
  automation_rule: (ids) =>
    sql`select r.id, r.name, '/inbox/automation/' || r.id as href from automation_rule r where r.id = any(${ids})`,
  message_template: (ids) =>
    sql`select m.id, m.name, '/inbox/templates' as href from message_template m where m.id = any(${ids})`,
  payment_plan: (ids) =>
    sql`select l.id, l.name, '/financials/payment-plans/' || l.id as href from payment_plan l where l.id = any(${ids})`,
  // what is one payment of a plan now was a rule of its own when older entries were written
  payment_rule: (ids) =>
    sql`select (x->>'id')::uuid as id, l.name, '/financials/payment-plans/' || l.id as href
      from payment_plan l, jsonb_array_elements(l.parts) x where (x->>'id')::uuid = any(${ids})`,
  grant: (ids) =>
    sql`select g.id, u.name, '/settings/members' as href
      from "grant" g join "user" u on u.id = g.subject_id where g.id = any(${ids})`,
  invitation: (ids) =>
    sql`select i.id, i.email as name, '/settings/members' as href from invitation i where i.id = any(${ids})`,
  api_key: (ids) =>
    sql`select k.id, s.name, '/settings/api' as href
      from api_key k join service_account s on s.id = k.service_account_id where k.id = any(${ids})`,
  oauth_grant: (ids) =>
    sql`select o.id, s.name, '/settings/api' as href
      from oauth_grant o join service_account s on s.id = o.service_account_id where o.id = any(${ids})`,
  alert: (ids) =>
    sql`select a.id, ${PLACE}, '/alerts' as href
      from alert a left join property p on p.id = a.property_id where a.id = any(${ids})`,
};
/** The same thing by another name: in older entries, or to have words of its own. */
const SAME: Record<string, string> = {
  thread: "message_thread",
  automatic_answer: "message_thread",
  airbnb_listing: "property",
  guest_copy: "guest",
  guest_news: "guest",
  guest_note: "guest",
  guest_same: "guest",
  guest_welcome: "guest",
  opportunity_hidden: "opportunity",
};

interface Subject {
  kind: string;
  id: string;
}

/** The little of what was sent that says what an entry is about when its subject was new. */
interface Said {
  email: string | null;
  name: string | null;
  propertyId: string | null;
  /** The report a mail brings, which outlives the mail. */
  report: string | null;
}
/** Things whose name may stand in the log before they have an id. */
const NEW: Record<string, (said: Said, id: string) => string | null> = {
  invitation: (said) => said.email,
  property: (said) => said.name,
  owner: (said) => said.name,
  organization: () => null,
  automation_rule: (said) => said.name,
  message_template: (said) => said.name,
  payment_plan: (said) => said.name,
  payment_rule: (said) => said.name,
  api_key: (said) => said.name,
  crew: (said, id) => said.name ?? id,
  person_by_link: (said) => said.name,
  property_template: (_, id) => id,
};

/** A report is kept by its key, `city_tax.csv` for a file of it, and read by its name. */
function reportOf(s: Subject, said: Said, locale: string): About | null {
  if (s.kind !== "report" && s.kind !== "report_schedule") return null;
  const key = said.report ?? s.id.split(".")[0];
  return isReportKey(key)
    ? { name: reportWords(accountLanguage(locale)).reports[key].name, href: `/reports/${key}` }
    : null;
}

/** What to look for: the subject, or the place it was sent for (`changeover:<property>`, a new booking). */
function pointsTo(s: Subject, said: Said): Subject {
  const kind = SAME[s.kind] ?? s.kind;
  const id = s.id.split(":").at(-1) ?? "";
  if (kind === "checklist" || kind === "cleaning_habits") return { kind: "property", id };
  if (FIND[kind] && Id.is(id)) return { kind, id };
  return { kind: "property", id: said.propertyId ?? "" };
}

async function named(ctx: ActorCtx, subjects: readonly Subject[]): Promise<Map<string, Found>> {
  const byKind = new Map<string, Set<string>>();
  for (const s of subjects)
    if (Id.is(s.id)) byKind.set(s.kind, (byKind.get(s.kind) ?? new Set()).add(s.id));
  type Row = {
    id: string;
    name?: string | null;
    place?: string | null;
    room?: string | null;
    from?: string | null;
    to?: string | null;
    day?: string | null;
    href: string | null;
  };
  const kinds = [...byKind];
  const rows = await inTurn(
    kinds.map(
      ([kind, ids]) =>
        () =>
          rawRows<Row>(ctx.tx, FIND[kind]!(uuids([...ids]))),
    ),
  );
  return new Map(
    kinds.flatMap(([kind], i) =>
      rows[i]!.map((r): [string, Found] => [
        `${kind}:${r.id}`,
        {
          id: r.id,
          name: r.place ? placeName(r.place, r.room ?? null) : (r.name ?? null),
          from: r.from ?? null,
          to: r.to ?? null,
          day: r.day ?? null,
          href: r.href,
        },
      ]),
    ),
  );
}

const list = (values: readonly string[]): SQL =>
  sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  );

/** Who did what, newest first, with the thing it was about by its name. */
export async function activity(
  ctx: ActorCtx,
  q: ActivityQuery,
): Promise<{ entries: ActivityEntry[]; older: number | null }> {
  const only: SQL[] = [];
  if (q.before !== undefined) only.push(sql`a.seq < ${q.before}`);
  if (q.area) only.push(sql`split_part(a.action, ':', 1) in (${list(AREAS[q.area])})`);
  if (!q.opened)
    only.push(sql`(a.action !~ ${looks.pattern} or a.action in (${list(looks.told)})
      or a.subject->>'kind' in (${list(looks.done)}))`);
  const [kind, id] = (q.who ?? "").split(":");
  if (kind === "user" || kind === "key") only.push(sql`a.actor->>'id' = ${id ?? ""}`);
  if (kind === "guest") only.push(sql`a.actor->>'type' = 'guest'`);
  if (kind === "system") only.push(sql`a.actor->>'type' in ('system', 'automation')`);
  const rows = await rawRows<{
    seq: number;
    action: string;
    subject: Subject;
    actor: { type: string; id: string; label?: string; via?: string; impersonatedBy?: string };
    at: string;
    person: string | null;
    said: Said;
  }>(
    ctx.tx,
    sql`select a.seq::int as seq, a.action, a.subject, a.actor, ${isoAt(sql`a.occurred_at`)} as at,
          coalesce(u.name, u.email) as person,
          jsonb_build_object('email', a.after->>'email', 'propertyId', a.after->>'propertyId',
            'report', a.after->>'report', 'name', coalesce(a.after->>'name', a.after->>'title')) as said
        from audit_log a
        left join "user" u on a.actor->>'type' = 'user' and u.id::text = a.actor->>'id'
        ${only.length > 0 ? sql`where ${sql.join(only, sql` and `)}` : sql``}
        order by a.seq desc limit ${PAGE + 1}`,
  );
  const shown = rows.slice(0, PAGE);
  const things = await named(
    ctx,
    shown.map((r) => pointsTo(r.subject, r.said)),
  );
  const who = (r: (typeof shown)[number]): ActivityEntry["who"] => {
    if (r.actor.impersonatedBy) return { type: "support", name: null };
    if (r.actor.type === "service_account")
      return { type: r.actor.via === "app" ? "app" : "key", name: r.actor.label ?? null };
    if (r.actor.type === "user" || r.actor.type === "owner")
      return { type: "user", name: r.person };
    return { type: r.actor.type === "guest" ? "guest" : "system", name: null };
  };
  return {
    entries: shown.map((r) => {
      const at = pointsTo(r.subject, r.said);
      const about = things.get(`${at.kind}:${at.id}`);
      const fresh = NEW[r.subject.kind]?.(r.said, r.subject.id) ?? null;
      return {
        seq: r.seq,
        action: r.action,
        kind: r.subject.kind,
        at: r.at,
        who: who(r),
        about:
          reportOf(r.subject, r.said, ctx.locale) ??
          (about
            ? { name: about.name, from: about.from, to: about.to, day: about.day, href: about.href }
            : fresh
              ? { name: fresh, href: null }
              : null),
      };
    }),
    older: rows.length > PAGE ? shown.at(-1)!.seq : null,
  };
}

/** Everybody who may stand in the log: the team, people who left it, API keys and connected apps. */
export async function actors(ctx: ActorCtx): Promise<{
  people: Array<{ id: string; name: string }>;
  keys: Array<{ id: string; name: string }>;
}> {
  const [people, keys] = await inTurn([
    () =>
      rawRows<{ id: string; name: string }>(
        ctx.tx,
        sql`select u.id, coalesce(u.name, u.email) as name
            from org_membership m join "user" u on u.id = m.user_id
            where m.org_id = ${ctx.orgId} order by 2`,
      ),
    () =>
      rawRows<{ id: string; name: string }>(
        ctx.tx,
        sql`select id, name from service_account where org_id = ${ctx.orgId} order by name`,
      ),
  ]);
  return { people, keys };
}
