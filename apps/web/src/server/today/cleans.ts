import {
  cleanMinutes,
  coveredTowns,
  planCleaners,
  type Cleaner,
  type CleanerReason,
  type CleaningJob,
  type TakenJob,
} from "@pms/core";
import { DrizzleOperationsRepository, type TaskRow } from "@pms/db";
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
  /** From when the place is free, and by when it must be ready; no end where nobody arrives that day. */
  from: string;
  to: string | null;
  cleanerId: string | null;
  reason: CleanerReason | null;
  /** Nobody to suggest: no crew works in that town, or everybody who does has a full day. */
  nobody: "far" | "full" | null;
  town: string | null;
  /** Everybody whose day has room for it. */
  fits: string[];
}
export interface CleanersNeed {
  cleans: CleanView[];
  /** Everybody who can be chosen: the crews, then the person looking. */
  people: Person[];
  /** False until somebody is in a crew: then there is nobody to suggest. */
  crews: boolean;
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
export const isClean = (t: Pick<TaskRow, "type">): boolean =>
  t.type !== "inspection" && t.type !== "linen";

/** A clean as the planner sees it: where, from when, by when, and how long it takes. */
export const cleaningJob = (t: TaskRow): CleaningJob => ({
  id: t.id,
  date: t.date,
  propertyId: t.propertyId,
  unitId: t.unitId,
  windowFrom: t.windowFrom,
  windowTo: t.windowTo,
  minutes: cleanMinutes(t.type),
  town: t.address["city"]?.trim() || null,
  lat: number(t.lat),
  lng: number(t.lng),
});

type Crews = Awaited<ReturnType<DrizzleOperationsRepository["listCrews"]>>;

/** Everybody a clean can be given to: the people in the crews, then the one who is looking. */
export async function cleaningPeople(ctx: ActorCtx, crews: Crews): Promise<Person[]> {
  const people = new Map(crews.flatMap((cr) => cr.members.map((m) => [m.userId, m.name] as const)));
  const list = [...people].map(([id, name]) => ({ id, name }));
  return people.has(ctx.userId) ? list : [...list, await whoAmI(ctx)];
}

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
  const tasks = (await ops.tasksBetween(from, plus(from, days - 1))).filter(isClean);
  const open = tasks.filter((t) => t.state === "planned" && t.assigneeId === null);
  const crews = await ops.listCrews();
  const towns = await ops.towns();
  const members = crews.flatMap((cr) =>
    cr.members.map((m) => ({
      id: m.userId,
      name: m.name,
      towns: coveredTowns(cr.serviceArea, towns),
      lat: number(cr.lat),
      lng: number(cr.lng),
    })),
  );
  const people = await cleaningPeople(ctx, crews);
  const base = { people, crews: members.length > 0, me: ctx.userId };
  if (open.length === 0) return { cleans: [], ...base };

  const nowIso = c.clock.now().toString();
  const job = (t: TaskRow): CleaningJob => {
    // nobody starts this morning's clean this afternoon and still has the whole window
    const now =
      c.clock.today(t.timezone).toString() === t.date ? wallClock(nowIso, t.timezone) : "";
    return { ...cleaningJob(t), windowFrom: now > t.windowFrom ? now : t.windowFrom };
  };
  const plan = planCleaners({
    jobs: open.map(job),
    cleaners: everybody(members),
    taken: tasks.flatMap((t): TakenJob[] =>
      t.assigneeId === null ? [] : [{ ...cleaningJob(t), cleanerId: t.assigneeId }],
    ),
    history: await ops.cleaningHistory(plus(from, -HABIT_DAYS)),
  });
  return {
    cleans: open.map((t, i) => ({
      taskId: t.id,
      date: t.date,
      place: placeName(t.propertyTitle, t.unitName),
      type: t.type,
      from: t.windowFrom,
      to: t.isSameDay ? t.windowTo : null,
      cleanerId: plan[i]!.cleanerId,
      reason: plan[i]!.reason,
      nobody: plan[i]!.nobody,
      town: cleaningJob(t).town,
      fits: plan[i]!.fits,
    })),
    ...base,
  };
}

export interface CleanerPick {
  taskId: string;
  cleanerId: string;
}

/** Which crew each person is in; the one looking may take a clean without being in any. */
async function crewOf(
  ctx: ActorCtx,
  ops: DrizzleOperationsRepository,
  cleaners: readonly string[],
): Promise<Map<string, string>> {
  const crews = new Map(
    (await ops.listCrews()).flatMap((cr) => cr.members.map((m) => [m.userId, cr.id] as const)),
  );
  if (cleaners.some((id) => id !== ctx.userId && !crews.has(id)))
    throw new HttpProblem(422, "not_in_crew", "Only somebody in a crew can be given a clean");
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
