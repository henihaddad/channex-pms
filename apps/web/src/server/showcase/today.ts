import {
  checklistFor,
  type ChecklistItem,
  cleanMinutes,
  Id,
  LocalDate,
  localToInstant,
  RUNNING_OUT,
} from "@pms/core";
import {
  DrizzleCleaningRepository,
  DrizzleOperationsRepository,
  rawRows,
  sql,
  type TaskRow,
  type Tx,
  uuids,
} from "@pms/db";
import { PICTURES } from "./clean-photos";
import { CLEANS } from "./data";
import type { PlacedProperty } from "./stays";

const ZONE = "Europe/Lisbon";
const MINUTE = 60_000;
/** So many days of cleans lie behind the company, and so many of them with their photos. */
const CLEANED = { days: 60, photos: 14 };
/** The first clean of a day, and the minutes on to the next room or across town. */
const ROUND = { from: "11:10", nextDoor: 5, acrossTown: 35 };
/** A clean seldom takes what the plan says. */
const GIVE_OR_TAKE = [-9, 12, -4, 6, 0, 17, -12];
/** One of them says yes to a clean the evening before, the others in the morning. */
const YES = { early: "Ana Marques", evening: "19:40", morning: "08:30" };
/** What the last clean of a place found running out. */
const LOW: ReadonlyArray<[string, string]> = [
  ["ribeira", "Coffee"],
  ["alfama", "Toilet paper"],
];
/** When guests go on their last day, and when they come on their first if they did not say. */
const LEAVE = ["07:40", "09:15", "10:05", "08:30", "10:40"];
const COME = ["16:20", "17:35", "19:05", "21:10"];
/** From the hour a guest gave to the key in their hand. */
const LATE_BY = 12;
/** Whoever cleans through a link has said yes to so many days ahead, and looks at it in the morning. */
const BY_LINK = { days: 90, looks: "07:52" };

interface Day {
  orgId: string;
  userId: string;
  today: LocalDate;
  nowMs: number;
}
const there = (date: string, time: string): number => localToInstant(date, time, ZONE);
const iso = (ms: number): string => new Date(ms).toISOString();
const dayBefore = (date: string): string => LocalDate.parse(date).minusDays(1).toString();

/**
 * The day as it stands: who has left, how far those who clean are, who is here by now. Whoever opens
 * the sample at nine finds a morning, and whoever opens it at seven in the evening most of it done.
 */
export async function seedDay(tx: Tx, places: readonly PlacedProperty[], day: Day): Promise<void> {
  const ready = await seedCleans(tx, places, day);
  await seedDoor(tx, ready, day);
  await seedByLink(tx, day);
}

/** Who cleans a place, and in which crew. */
interface Cleaner {
  id: string;
  name: string;
  crew: string | null;
}
interface CleanSoFar {
  id: string;
  unitId: string;
  date: string;
  key: string;
  who: string;
  crew: string | null;
  items: readonly ChecklistItem[];
  state: "assigned" | "accepted" | "on_site" | "done";
  accepted: string | null;
  started: string | null;
  done: string | null;
  minutes: number | null;
  progress: TaskRow["progress"];
}

/** Two months of cleans, today's and tomorrow's. Returns the rooms that were made ready today. */
async function seedCleans(
  tx: Tx,
  places: readonly PlacedProperty[],
  { orgId, today, nowMs }: Day,
): Promise<string[]> {
  const ops = new DrizzleOperationsRepository(tx, orgId);
  const since = today.minusDays(CLEANED.days).toString();
  const tomorrow = today.plusDays(1).toString();
  for (const p of places) await ops.replan(p.id, since, today.minusDays(1).toString());
  const lists = await new DrizzleCleaningRepository(tx, orgId).checklists();
  const cleaners = await cleanersOf(tx, orgId, places);

  // one after the other, everybody on their own round
  const rounds = new Map<string, { end: number; place: string }>();
  const cleans = (await ops.tasksBetween(since, tomorrow)).flatMap((t, i): CleanSoFar[] => {
    const own = cleaners.get(t.propertyId);
    // those of the guest house tomorrow wait for somebody, as on most days
    if (!own || (own.key === "largo" && t.date === tomorrow)) return [];
    const round = `${own.who.id} ${t.date}`;
    const last = rounds.get(round);
    const way = last?.place === t.propertyId ? ROUND.nextDoor : ROUND.acrossTown;
    const start = last ? last.end + way * MINUTE : there(t.date, ROUND.from);
    const minutes = cleanMinutes(t.type, t.wholeMinutes) + GIVE_OR_TAKE[i % GIVE_OR_TAKE.length]!;
    rounds.set(round, { end: start + minutes * MINUTE, place: t.propertyId });
    const items = checklistFor(lists, t.type, t.propertyId);
    return [
      {
        ...{ id: t.id, unitId: t.unitId, date: t.date, key: own.key, items },
        ...{ who: own.who.id, crew: own.who.crew },
        ...asItStands({ date: t.date, start, minutes, items }, own.who.name, nowMs),
      },
    ];
  });
  for (const [key, what] of LOW)
    cleans
      .findLast((x) => x.key === key && x.state === "done")
      ?.progress.push({ key: RUNNING_OUT + what, done: true });

  await tx.execute(sql`
    update turnover_task t set state = x.state, assignee_id = x.who, crew_id = x.crew, accepted_at = x.accepted, started_at = x.started,
      done_at = x.done, done_by = case when x.done is not null then x.who end, duration_actual_minutes = x.minutes, progress = x.progress,
      told = jsonb_build_object('who', x.who, 'date', t.date, 'from', t.window_from, 'to', t.window_to, 'sameDay', t.is_same_day)
    from jsonb_to_recordset(${JSON.stringify(cleans.map((x) => ({ ...x, items: undefined })))}::jsonb) as x(id uuid, state text, who uuid, crew uuid,
      accepted timestamptz, started timestamptz, done timestamptz, minutes int, progress jsonb)
    where t.id = x.id`);
  await seedPhotos(tx, orgId, { cleans, since: today.minusDays(CLEANED.photos).toString() });
  return cleans.flatMap((x) =>
    x.state === "done" && x.date === today.toString() ? [x.unitId] : [],
  );
}

/** How far a clean is that begins at `start`: finished, begun, or still to come. */
export function asItStands(
  c: { date: string; start: number; minutes: number; items: readonly ChecklistItem[] },
  name: string,
  nowMs: number,
): Pick<CleanSoFar, "state" | "accepted" | "started" | "done" | "minutes" | "progress"> {
  const end = c.start + c.minutes * MINUTE;
  const early = name === YES.early;
  const yes = early ? there(dayBefore(c.date), YES.evening) : there(c.date, YES.morning);
  // whoever says yes early has done so by now, whatever the hour is
  const accepted = early || yes <= nowMs ? iso(Math.min(yes, nowMs - 40 * MINUTE)) : null;
  if (c.start > nowMs)
    return {
      ...{ state: accepted ? "accepted" : "assigned", accepted, started: null, done: null },
      ...{ minutes: null, progress: [] },
    };
  const ticks = (items: readonly ChecklistItem[]) => items.map(({ key }) => ({ key, done: true }));
  const begun = { accepted, started: iso(c.start) };
  // the photos come at the end of each room, so those steps are still open
  if (end > nowMs)
    return {
      ...{ ...begun, state: "on_site", done: null, minutes: null },
      progress: ticks(c.items.filter((it) => !it.requiresPhoto)),
    };
  return { ...begun, state: "done", done: iso(end), minutes: c.minutes, progress: ticks(c.items) };
}

/** Who cleans where, by the place. */
async function cleanersOf(
  tx: Tx,
  orgId: string,
  places: readonly PlacedProperty[],
): Promise<Map<string, { key: string; who: Cleaner }>> {
  const team = await rawRows<Cleaner>(
    tx,
    sql`select u.id, u.name, (select m.crew_id from crew_member m join crew c on c.id = m.crew_id where m.user_id = u.id and c.org_id = ${orgId} limit 1) as crew
        from "user" u join "grant" g on g.subject_id = u.id where g.org_id = ${orgId} and g.role_key = 'cleaner'`,
  );
  return new Map(
    places.flatMap((p) => {
      const who = team.find((u) => u.name === CLEANS[p.key]);
      return who ? [[p.id, { key: p.key, who }] as const] : [];
    }),
  );
}

/** Every step that asks for a photo has one, in the cleans since a day. Each picture travels once. */
async function seedPhotos(
  tx: Tx,
  orgId: string,
  { cleans, since }: { cleans: readonly CleanSoFar[]; since: string },
): Promise<void> {
  const photos = cleans
    .filter((x) => x.done !== null && x.date >= since)
    .flatMap((x) =>
      x.items
        .filter((it) => it.requiresPhoto)
        .map((it, i) => ({
          ...{ id: Id.next(), task: x.id, item: it.key, who: x.who },
          shows: PICTURES.find((p) => it.label.includes(p.shows))?.shows ?? PICTURES[0].shows,
          at: iso(Date.parse(x.done!) - (25 - 12 * i) * MINUTE),
        })),
    );
  await tx.execute(sql`
    with picture as materialized (
      select shows, bytes, encode(sha256(bytes), 'hex') as sha from (
        select x.shows, decode(x.jpeg, 'base64') as bytes from jsonb_to_recordset(${JSON.stringify(PICTURES)}::jsonb) as x(shows text, jpeg text)) p
    )
    insert into clean_photo (id, org_id, task_id, item_key, bytes, size, sha256, taken_by, taken_at, created_at)
    select x.id, ${orgId}, x.task, x.item, p.bytes, length(p.bytes), p.sha, x.who, x.at, x.at
    from jsonb_to_recordset(${JSON.stringify(photos)}::jsonb) as x(id uuid, task uuid, item text, who uuid, shows text, at timestamptz)
      join picture p on p.shows = x.shows`);
}

/**
 * Those who leave today have left by their hour, and their room waits for its clean where it has
 * had none; those who come are in once they said they would be.
 */
async function seedDoor(
  tx: Tx,
  ready: readonly string[],
  { orgId, userId, today, nowMs }: Day,
): Promise<void> {
  const day = today.toString();
  const rooms = await rawRows<{
    room: string;
    booking: string;
    unit: string | null;
    leaves: boolean;
    hour: string | null;
  }>(
    tx,
    sql`select br.id as room, b.id as booking, br.assigned_unit_id as unit, br.checkout_date = ${day}::date as leaves, b.arrival_hour as hour
        from booking b join booking_room br on br.booking_id = b.id left join stay_state st on st.booking_room_id = br.id
        where b.org_id = ${orgId} and b.status <> 'cancelled'
          and (br.checkin_date = ${day}::date and st.state is null or br.checkout_date = ${day}::date and st.state = 'checked_in')
        order by br.id`,
  );
  const gone = rooms
    .filter((r) => r.leaves)
    .map((r, i) => ({ ...r, state: "checked_out", at: there(day, LEAVE[i % LEAVE.length]!) }));
  const here = rooms
    .filter((r) => !r.leaves)
    .map((r, i) => ({
      ...{ ...r, state: "checked_in" },
      at: there(day, r.hour ?? COME[i % COME.length]!) + LATE_BY * MINUTE,
    }));
  const moved = [...gone, ...here]
    .filter((r) => r.at <= nowMs)
    .map(({ at, ...r }) => ({ ...r, at: iso(at) }));
  await tx.execute(sql`
    insert into stay_state (org_id, booking_room_id, booking_id, state, checked_in_at, checked_out_at, updated_by, updated_at)
    select ${orgId}, x.room, x.booking, x.state, case when x.state = 'checked_in' then x.at end, case when x.state = 'checked_out' then x.at end,
      coalesce((select subject_id::text from "grant" where org_id = ${orgId} and role_key = 'guest_relations' limit 1), ${userId}), x.at
    from jsonb_to_recordset(${JSON.stringify(moved)}::jsonb) as x(room uuid, booking uuid, state text, at timestamptz)
    on conflict (booking_room_id) do update set state = excluded.state, checked_out_at = excluded.checked_out_at,
      updated_by = excluded.updated_by, updated_at = excluded.updated_at`);
  const left = moved.flatMap((r) =>
    r.leaves && r.unit && !ready.includes(r.unit) ? [r.unit] : [],
  );
  await tx.execute(
    sql`update unit set status = 'dirty' where id = any(${uuids(left)}) and status = 'clean'`,
  );
}

/** Whoever has a link instead of an account looked at it this morning, and said yes to what is near. */
async function seedByLink(tx: Tx, { orgId, today, nowMs }: Day): Promise<void> {
  const morning = there(today.toString(), BY_LINK.looks);
  const looked = iso(morning <= nowMs ? morning : there(dayBefore(today.toString()), YES.evening));
  await tx.execute(
    sql`update personal_link set seen_at = ${looked}::timestamptz where org_id = ${orgId}`,
  );
  await tx.execute(
    sql`update turnover_task t set state = 'accepted', accepted_at = ${looked}::timestamptz from personal_link l
        where l.org_id = ${orgId} and l.user_id = t.assignee_id and t.org_id = l.org_id and t.state = 'assigned'
          and t.date <= ${today.plusDays(BY_LINK.days).toString()}::date`,
  );
}
