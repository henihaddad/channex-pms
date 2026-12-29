import {
  cleanMinutes,
  coveredTowns,
  isClean,
  planCleaners,
  townsWithoutCrew,
  type Cleaner,
  type CleanerReason,
  type CleanerSuggestion,
  type CleaningJob,
  type TakenJob,
} from "@pms/core";
import {
  DrizzleCleaningRepository,
  DrizzleOperationsRepository,
  type SaidNo,
  type TaskRow,
} from "@pms/db";
import type { ActorCtx } from "../with-permission";
import { container } from "../container";
import { HttpProblem } from "../errors";
import { placeName } from "@/lib/place";
import { DAYS, plus, whoAmI, type Person } from "./week";

/** Cleans nobody has (spec 08 OPS-9): who should do each, giving them, and the way back. */

/** Cleaning habits older than half a year say little about who does it now. */
const HABIT_DAYS = 180;

export interface CleanView {
  taskId: string;
  date: string;
  place: string;
  type: string;
  /** From when the place is free, and by when it must be ready; no end where nothing presses. */
  from: string;
  to: string | null;
  /** The next guest comes the same day. */
  sameDay: boolean;
  cleanerId: string | null;
  reason: CleanerReason | null;
  /** Nobody to suggest: no crew works in that town, all who do said no, or their day is full. */
  nobody: CleanerSuggestion["nobody"];
  /** Who said that they cannot, the last one first (CLN-5): they are not asked again. */
  declined: SaidNo[];
  town: string | null;
  /** Everybody whose day has room for it. */
  fits: string[];
}
export interface CleanersNeed {
  cleans: CleanView[];
  /** Everybody who can be chosen: whoever cleans, then the person looking. */
  people: Person[];
  /** False until the team has somebody who cleans: then there is nobody to suggest. */
  cleaners: boolean;
  /** Somebody cleans a place regularly already, so whoever looks knows that this can be said. */
  regular: boolean;
  /** Which of the people is the one looking. */
  me: string;
}

const wallClock = (iso: string, timeZone: string): string =>
  new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
  }).format(new Date(iso));

const number = (v: string | null): number | null => {
  const n = v === null ? NaN : Number(v);
  return Number.isFinite(n) ? n : null;
};
/** Until when it has to be done; null where the whole day is as good as the morning. */
export const endOf = (t: Pick<TaskRow, "windowTo">): string | null =>
  t.windowTo === "23:59" ? null : t.windowTo;

/** A clean as the planner sees it: where, from when, by when, and how long it takes. */
export const cleaningJob = (t: TaskRow): CleaningJob => ({
  id: t.id,
  date: t.date,
  propertyId: t.propertyId,
  unitId: t.unitId,
  windowFrom: t.windowFrom,
  windowTo: t.windowTo,
  minutes: cleanMinutes(t.type, t.wholeMinutes),
  town: t.address["city"]?.trim() || null,
  lat: number(t.lat),
  lng: number(t.lng),
  declined: t.declined.map((d) => d.by),
});

type Crews = Awaited<ReturnType<DrizzleOperationsRepository["listCrews"]>>;

/** Whoever cleans: the people in the crews, then the team's cleaners who are in none. */
export const whoCleans = (crews: Crews, cleaners: readonly Person[]): Person[] => [
  ...new Map(
    [
      ...crews.flatMap((cr) => cr.members.map((m) => ({ id: m.userId, name: m.name }))),
      ...cleaners,
    ].map((p) => [p.id, p] as const),
  ).values(),
];

/** Everybody a clean can be given to: whoever cleans, then the one who is looking. */
export const withMe = async (ctx: ActorCtx, people: Person[]): Promise<Person[]> =>
  people.some((p) => p.id === ctx.userId) ? people : [...people, await whoAmI(ctx)];

/** Somebody in two crews is one person, who works in the towns of both. */
function everybody(members: readonly Cleaner[]): Cleaner[] {
  const all = new Map<string, Cleaner>();
  for (const m of members) {
    const was = all.get(m.id);
    all.set(m.id, {
      ...(was ?? m),
      towns: was && was.towns && m.towns ? [...was.towns, ...m.towns] : was ? null : m.towns,
    });
  }
  return [...all.values()];
}

/** The coming week's cleans without a person, each with who should do it and why. */
export async function cleanersNeed(
  ctx: ActorCtx,
  from: string,
  days: number = DAYS,
): Promise<CleanersNeed> {
  const c = await container();
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  const tasks = await ops.tasksBetween(from, plus(from, days - 1));
  const open = tasks.filter((t) => isClean(t) && t.state === "planned" && t.assigneeId === null);
  const crews = (await ops.listCrews()).filter((cr) => cr.members.length > 0);
  const cleaners = whoCleans(crews, await ops.cleaners());
  const base = {
    people: await withMe(ctx, cleaners),
    cleaners: cleaners.length > 0,
    regular: false,
    me: ctx.userId,
  };
  if (open.length === 0) return { cleans: [], ...base };

  const towns = await ops.towns();
  const history = await ops.cleaningHistory(plus(from, -HABIT_DAYS));
  const areas = crews.map((cr) => coveredTowns(cr.serviceArea, towns));
  const members = crews.flatMap((cr, i) =>
    cr.members.map((m) => ({
      id: m.userId,
      towns: areas[i] ?? null,
      lat: number(cr.lat),
      lng: number(cr.lng),
    })),
  );
  const inCrew = new Set(members.map((m) => m.id));
  const elsewhere = townsWithoutCrew(areas, towns);
  // somebody in no crew is asked where no crew works, and where they have cleaned before
  const townOf = new Map(open.map((t) => [t.propertyId, cleaningJob(t).town]));
  const alone = cleaners
    .filter((p) => !inCrew.has(p.id))
    .map((p) => ({
      id: p.id,
      towns: elsewhere && [
        ...elsewhere,
        ...history.flatMap((h) => (h.cleanerId === p.id && townOf.get(h.propertyId)) || []),
      ],
      lat: null,
      lng: null,
    }));

  const nowIso = c.clock.now().toString();
  const job = (t: TaskRow): CleaningJob => {
    // nobody starts this morning's clean this afternoon and still has the whole window
    const now =
      c.clock.today(t.timezone).toString() === t.date ? wallClock(nowIso, t.timezone) : "";
    return { ...cleaningJob(t), windowFrom: now > t.windowFrom ? now : t.windowFrom };
  };
  const plan = planCleaners({
    jobs: open.map(job),
    cleaners: everybody([...members, ...alone]),
    taken: tasks.flatMap((t): TakenJob[] =>
      t.assigneeId === null ? [] : [{ ...cleaningJob(t), cleanerId: t.assigneeId }],
    ),
    history,
  });
  return {
    cleans: open.map((t, i) => ({
      taskId: t.id,
      date: t.date,
      place: placeName(t.propertyTitle, t.unitName),
      type: t.type,
      from: t.windowFrom,
      to: endOf(t),
      sameDay: t.isSameDay,
      cleanerId: plan[i]!.cleanerId,
      reason: plan[i]!.reason,
      nobody: plan[i]!.nobody,
      declined: t.declined,
      town: cleaningJob(t).town,
      fits: plan[i]!.fits,
    })),
    ...base,
    regular: (await new DrizzleCleaningRepository(ctx.tx, ctx.orgId).regulars()).some(
      (r) => r.who !== null,
    ),
  };
}

export interface CleanerPick {
  taskId: string;
  cleanerId: string;
}

/** Which crew each person is in, if any. Only somebody who cleans is given one, or the one looking. */
export async function crewOf(
  ctx: ActorCtx,
  ops: DrizzleOperationsRepository,
  cleaners: readonly string[],
): Promise<Map<string, string>> {
  const crews = new Map(
    (await ops.listCrews()).flatMap((cr) => cr.members.map((m) => [m.userId, cr.id] as const)),
  );
  const cleans = new Set([...crews.keys(), ...(await ops.cleaners()).map((p) => p.id)]);
  // whoever is looking may take one; an API key cleans nothing itself
  if (ctx.actor.type === "user") cleans.add(ctx.userId);
  if (!cleaners.every((id) => cleans.has(id)))
    throw new HttpProblem(422, "not_a_cleaner", "Only somebody who cleans can be given a clean");
  return crews;
}

/** Give the cleans to these people. One that somebody filled in the meantime stays as it is. */
export async function giveCleans(
  ctx: ActorCtx,
  picks: readonly CleanerPick[],
): Promise<{ given: CleanerPick[]; gone: number }> {
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  const crews = await crewOf(
    ctx,
    ops,
    picks.map((p) => p.cleanerId),
  );
  const given = new Set(
    await ops.assignOpen(picks.map((p) => ({ ...p, crewId: crews.get(p.cleanerId) ?? null }))),
  );
  return {
    given: picks.filter((p) => given.has(p.taskId)),
    gone: picks.length - given.size,
  };
}

/** One clean to one person, or back to nobody. Null when it has begun, or was accepted meanwhile. */
export async function giveClean(
  ctx: ActorCtx,
  taskId: string,
  cleanerId: string | null,
): Promise<{ was: string | null } | null> {
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  const crews = await crewOf(ctx, ops, cleanerId === null ? [] : [cleanerId]);
  return ops.reassign(
    taskId,
    cleanerId,
    cleanerId === null ? null : (crews.get(cleanerId) ?? null),
  );
}

/** The way back. A clean the person has already accepted stays theirs. */
export async function takeCleansBack(
  ctx: ActorCtx,
  picks: readonly CleanerPick[],
): Promise<number> {
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  return (await ops.takeBack(picks)).length;
}
