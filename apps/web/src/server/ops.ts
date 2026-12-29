import { getTranslations } from "next-intl/server";
import {
  checklistFor,
  cleanSteps,
  dayRoute,
  leftToDo,
  LocalDate,
  localTime,
  type ChecklistItem,
  type TaskState,
} from "@pms/core";
import {
  DrizzleCleaningRepository,
  DrizzleOperationsRepository,
  rawRows,
  sql,
  type CodeForClean,
  type TaskRow,
} from "@pms/db";
import type { ActorCtx } from "./with-permission";
import { container } from "./container";
import { notFound, Refusal } from "./errors";
import { portfolioToday } from "./portfolio-day";
import { doorsOf, waysThere, type WayThere } from "./staff-ways";
import { cleaningJob } from "./today/cleans";

/** How far a person is with a clean of theirs. */
export interface TaskUpdate {
  taskId: string;
  state: "accepted" | "on_site" | "done";
  progress?: TaskRow["progress"] | undefined;
  notes?: string | undefined;
}
/** Or that they cannot do it. */
export interface CannotDo {
  taskId: string;
  state: "declined";
  why?: string | undefined;
}
export interface Said {
  state: TaskUpdate["state"] | "declined";
  /** The office knew it already, or it is so anyway: the phone's queue sends some things twice. */
  replayed?: true;
}

/** What somebody says about a clean of theirs (spec 08 §8.7), as it leaves the queue of the phone (OPS-6). */
export const aboutClean = (ctx: ActorCtx, said: TaskUpdate | CannotDo): Promise<Said> =>
  said.state === "declined" ? cannotDo(ctx, said) : updateTask(ctx, said);

/** "I can't do it" (CLN-5): nobody's again, and whoever gives out the cleans hears who and why. */
async function cannotDo(ctx: ActorCtx, { taskId, why }: CannotDo): Promise<Said> {
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  const nowIso = (await container()).clock.now().toString();
  if (await ops.decline(taskId, { userId: ctx.userId, why: why || null, nowIso }))
    return { state: "declined" };
  const t = await getTranslations("cleaner.errors");
  const task = await ops.task(taskId);
  if (!task) throw new Refusal(404, "not_found", t("taskGone"));
  // said before, or the office took it away in the meantime: it is not theirs, as they want it
  if (task.assigneeId !== ctx.userId) return { state: "declined", replayed: true };
  throw new Refusal(409, "over", t("over"));
}

/** What a finished clean makes of its room, and what the room is again when that was a mistake. */
const roomAfter = (type: string, done: boolean): "clean" | "dirty" | "inspected" | null =>
  // fresh linen in a room says nothing about the rest of it
  type === "linen"
    ? null
    : type === "inspection"
      ? done
        ? "inspected"
        : "clean"
      : done
        ? "clean"
        : "dirty";

/** Cleaner task flow (spec 08 §8.7): assignee-only, checklist enforced on `done`, unit flips to clean (OPS-7). */
async function updateTask(ctx: ActorCtx, input: TaskUpdate): Promise<Said> {
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  const task = await ops.task(input.taskId);
  // the cleaner app shows `detail` as it is: in the cleaner's language, saying what to do
  const t = await getTranslations("cleaner.errors");
  if (!task) throw new Refusal(404, "not_found", t("taskGone"));
  if (task.assigneeId !== ctx.userId && !(await isCoordinator(ctx)))
    throw new Refusal(403, "not_yours", t("notYours"));
  const steps = cleanSteps(task.state, input.state);
  if (!steps) throw new Refusal(409, "not_found", t("taskGone"));
  const over = task.state === "done" || task.state === "inspected";
  if (input.progress && !(over && steps.length === 0))
    await ops.saveProgress(input.taskId, input.progress);
  if (steps.length === 0) return { state: input.state, replayed: true };
  if (input.state === "done") {
    const items = await new DrizzleCleaningRepository(ctx.tx, ctx.orgId).checklistFor(
      task.type,
      task.propertyId,
    );
    const progress = input.progress ?? task.progress;
    const photographed = task.photos.map((p) => p.itemKey);
    const left = leftToDo(items, progress, photographed).map((it) => it.label);
    if (left.length > 0)
      throw new Refusal(422, "checklist_incomplete", t("checklist", { items: left.join(", ") }));
    await codeOnTheDoor(ctx, task.id, progress);
  }
  const room = roomAfter(task.type, input.state === "done");
  if (room && (over || input.state === "done")) await ops.roomIs(task.unitId, room);
  for (const state of steps)
    await ops.setState(input.taskId, state, input.notes ? { notes: input.notes } : {});
  return { state: input.state };
}

export interface TicksSoFar {
  taskId: string;
  progress: TaskRow["progress"];
}
/**
 * What is ticked while they are at it (OPS-20). It says nothing about the clean itself: one that is
 * finished by now, for the office too, stays as it is.
 */
export async function ticksSoFar(
  ctx: ActorCtx,
  { taskId, progress }: TicksSoFar,
): Promise<{ kept: boolean }> {
  const kept = (await theirClean(ctx, taskId)).state === "on_site";
  if (kept) await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).saveProgress(taskId, progress);
  return { kept };
}

/**
 * The office says that a clean is finished, because somebody told them so, or that they looked at
 * it (OPS-20). The list stays as it is ticked: they answer for it themselves. Said twice, or after
 * the clean was taken off the board, nothing changes.
 */
export async function officeSays(
  ctx: ActorCtx,
  { taskId, to }: { taskId: string; to: "done" | "inspected" },
): Promise<void> {
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  const task = await ops.task(taskId);
  if (!task) throw notFound();
  if (to === "inspected") {
    if (task.state === "done") await ops.setState(taskId, "inspected");
    return;
  }
  const steps = cleanSteps(task.state, "done") ?? [];
  const room = roomAfter(task.type, true);
  if (steps.length > 0 && room) await ops.roomIs(task.unitId, room);
  for (const state of steps) await ops.setState(taskId, state);
}

/** A clean somebody has something to say about: their own, or any for whoever plans them all. */
export async function theirClean(ctx: ActorCtx, taskId: string): Promise<TaskRow> {
  const task = await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).task(taskId);
  if (task && (task.assigneeId === ctx.userId || !ctx.rowFilter)) return task;
  const t = await getTranslations("cleaner.errors");
  throw task
    ? new Refusal(403, "not_yours", t("notYours"))
    : new Refusal(404, "not_found", t("taskGone"));
}

/** What a tick beside the next guest's code is called; `nocode:` says that it could not be set. */
const tick = (codeId: string) => ({ set: `code:${codeId}`, not: `nocode:${codeId}` });

/**
 * The last clean before a guest puts their code on the door (OPS-16). It is not done without it,
 * unless the cleaner says that it could not be set: then the code is on the office's list again.
 */
async function codeOnTheDoor(
  ctx: ActorCtx,
  taskId: string,
  progress: TaskRow["progress"],
): Promise<void> {
  const doors = await doorsOf(ctx);
  const [next] = await doors.forCleans([taskId]);
  if (!next || next.set) return;
  const said = (key: string) => progress.some((p) => p.key === key && p.done);
  const { set, not } = tick(next.codeId);
  if (said(set)) await doors.markSet(next.codeId, (await container()).clock.now().toString());
  else if (!said(not)) {
    const t = await getTranslations("cleaner.errors");
    // dates that changed since the phone last asked bring another code
    throw new Refusal(422, "code_not_set", t("code", { code: next.code }));
  }
}

export interface CodeAtClean {
  taskId: string;
  codeId: string;
  /** False: it was ticked by mistake. */
  set: boolean;
}

/** Ticked at the door: the guest can be told at once, not only when the last bed is made. */
export async function codeAtClean(ctx: ActorCtx, i: CodeAtClean): Promise<{ set: boolean }> {
  await theirClean(ctx, i.taskId);
  const t = await getTranslations("cleaner.errors");
  const doors = await doorsOf(ctx);
  const [next] = await doors.forCleans([i.taskId]);
  if (next?.codeId !== i.codeId)
    throw new Refusal(409, "code_changed", next ? t("code", { code: next.code }) : t("codeGone"));
  if (next.set === i.set) return { set: next.set };
  if (i.set) await doors.markSet(next.codeId, (await container()).clock.now().toString());
  else await doors.unmarkSet({ id: next.codeId, setAt: null, setFrom: null, setTo: null });
  return { set: i.set };
}

async function isCoordinator(ctx: ActorCtx): Promise<boolean> {
  const [g] = await rawRows<{ n: number }>(
    ctx.tx,
    sql`select count(*)::int as n from "grant" where subject_id = ${ctx.userId} and revoked_at is null and role_key in ('org_owner','org_admin','portfolio_manager','property_manager','ops_coordinator')`,
  );
  return (g?.n ?? 0) > 0;
}

/** A clean of the days to come. How to get in is not on it before the day before (CLN-4). */
const inOneLine = (t: TaskRow) => ({
  id: t.id,
  date: t.date,
  timezone: t.timezone,
  type: t.type,
  state: t.state,
  windowFrom: t.windowFrom,
  windowTo: t.windowTo,
  isSameDay: t.isSameDay,
  propertyTitle: t.propertyTitle,
  unitName: t.unitName,
  address: t.address,
  notes: t.notes,
  told: t.told,
  nextArrival: t.nextArrival,
  arrivalTime: t.arrivalTime,
  expectedAt: t.expectedAt,
});
export type ComingClean = ReturnType<typeof inOneLine>;

export interface MyDay {
  date: string;
  /** What comes after that day, when it was asked for: to say yes or no in time. */
  ahead?: ComingClean[];
  tasks: Array<
    TaskRow & {
      checklist: ChecklistItem[];
      /** Minutes from the place before; null for the first, and where nobody can tell. */
      travel: number | null;
      /** How to get in (OPS-17): the day before until the day after, while it is to be cleaned. */
      waysIn: WayThere[];
      /** The next guest's code, where this clean is the one that puts it on the door (OPS-16). */
      nextCode: Omit<CodeForClean, "taskId"> | null;
      /** What was found broken there, and told to the office from the phone. */
      problems: Array<{ id: string; description: string }>;
    }
  >;
}

/** Yesterday's late finish, today, and tomorrow, which the phone keeps for a dead spot. */
const isNear = (t: TaskRow, nowMs: number): boolean =>
  Math.abs(LocalDate.parse(localTime(nowMs, t.timezone).date).daysUntil(LocalDate.parse(t.date))) <=
  1;
const TO_DO: readonly TaskState[] = ["assigned", "accepted", "on_site"];

export interface DayAsked {
  /** Left out: today. */
  date?: string | undefined;
  /** The days after it to look at too. */
  ahead: number;
}

/** Only the caller's assignments, only what a cleaner needs: no financials, no PII beyond first names. */
export async function myDay(ctx: ActorCtx, asked: DayAsked): Promise<MyDay> {
  const date = asked.date ?? (await portfolioToday(ctx));
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  const after = (n: number) => LocalDate.parse(date).plusDays(n).toString();
  const ahead =
    asked.ahead > 0
      ? (await ops.tasksBetween(after(1), after(asked.ahead), { assigneeId: ctx.userId }))
          .filter((t) => TO_DO.includes(t.state))
          .map(inOneLine)
      : null;
  const tasks = await ops.tasksOn(date, { assigneeId: ctx.userId });
  const lists = await new DrizzleCleaningRepository(ctx.tx, ctx.orgId).checklists();
  const nowMs = (await container()).clock.now().epochMilliseconds;
  const near = tasks.filter((t) => TO_DO.includes(t.state) && isNear(t, nowMs));
  const waysTo = await waysThere(ctx, near);
  const codes = new Map(
    (await (await doorsOf(ctx)).forCleans(near.map((t) => t.id))).map(({ taskId, ...c }) => [
      taskId,
      c,
    ]),
  );
  const problems = await ops.problemsAt(tasks);
  // OPS-2: the order that works best, by deadline and by the way there
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return {
    date,
    ...(ahead ? { ahead } : {}),
    tasks: dayRoute(tasks.map(cleaningJob)).map((stop) => {
      const t = byId.get(stop.jobId)!;
      return {
        ...t,
        // who else was asked, and why they could not, is for the office
        declined: [],
        travel: stop.travel,
        checklist: checklistFor(lists, t.type, t.propertyId),
        waysIn: near.includes(t) ? waysTo(t) : [],
        nextCode: codes.get(t.id) ?? null,
        problems: problems
          .filter((p) => p.taskId === t.id)
          .map(({ id, description }) => ({ id, description })),
      };
    }),
  };
}
