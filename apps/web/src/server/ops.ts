import { getTranslations } from "next-intl/server";
import {
  checklistBlockers,
  checklistFor,
  dayRoute,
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
import { HttpProblem, Refusal } from "./errors";
import { portfolioToday } from "./portfolio-day";
import { doorsOf, waysThere, type WayThere } from "./staff-ways";
import { cleaningJob } from "./today/cleans";

export interface TaskUpdate {
  taskId: string;
  state: TaskState;
  progress?: TaskRow["progress"];
  photos?: TaskRow["photos"];
  notes?: string;
}

/** Cleaner task flow (spec 08 §8.7): assignee-only, checklist enforced on `done`, unit flips to clean (OPS-7). */
export async function updateTask(ctx: ActorCtx, input: TaskUpdate): Promise<{ state: TaskState }> {
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  const task = await ops.task(input.taskId);
  // the cleaner app shows `detail` as it is: in the cleaner's language, saying what to do
  const t = await getTranslations("cleaner.errors");
  if (!task) throw new HttpProblem(404, "not_found", t("taskGone"), t("taskGone"));
  if (task.assigneeId !== ctx.userId && !(await isCoordinator(ctx)))
    throw new HttpProblem(403, "not_yours", t("notYours"), t("notYours"));
  if (input.progress)
    await ops.saveProgress(input.taskId, input.progress, input.photos ?? task.photos);
  if (input.state === "done") {
    const items = await new DrizzleCleaningRepository(ctx.tx, ctx.orgId).checklistFor(
      task.type,
      task.propertyId,
    );
    const progress = input.progress ?? task.progress;
    if (checklistBlockers(items, progress).length > 0) {
      const done = new Map(progress.map((p) => [p.key, p]));
      const left = items
        .filter((it) => {
          const p = done.get(it.key);
          return !p?.done || (it.requiresPhoto && !p.photoRef);
        })
        .map((it) => it.label)
        .join(", ");
      const detail = t("checklist", { items: left });
      throw new HttpProblem(422, "checklist_incomplete", detail, detail);
    }
    await codeOnTheDoor(ctx, task.id, progress);
    // fresh linen in a room says nothing about the rest of it
    if (task.type !== "linen")
      await ops.roomIs(task.unitId, task.type === "inspection" ? "inspected" : "clean");
  }
  const state = await ops.setState(input.taskId, input.state, {
    ...(input.photos ? { photos: input.photos } : {}),
    ...(input.notes ? { notes: input.notes } : {}),
  });
  return { state };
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
  const task = await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).task(i.taskId);
  const t = await getTranslations("cleaner.errors");
  if (!task) throw new Refusal(404, "not_found", t("taskGone"));
  if (task.assigneeId !== ctx.userId && ctx.rowFilter)
    throw new Refusal(403, "not_yours", t("notYours"));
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

export interface MyDay {
  date: string;
  tasks: Array<
    TaskRow & {
      checklist: ChecklistItem[];
      /** Minutes from the place before; null for the first, and where nobody can tell. */
      travel: number | null;
      /** How to get in (OPS-17): the day before until the day after, while it is to be cleaned. */
      waysIn: WayThere[];
      /** The next guest's code, where this clean is the one that puts it on the door (OPS-16). */
      nextCode: Omit<CodeForClean, "taskId"> | null;
    }
  >;
}

/** Yesterday's late finish, today, and tomorrow, which the phone keeps for a dead spot. */
const isNear = (t: TaskRow, nowMs: number): boolean =>
  Math.abs(LocalDate.parse(localTime(nowMs, t.timezone).date).daysUntil(LocalDate.parse(t.date))) <=
  1;
const TO_DO: readonly TaskState[] = ["assigned", "accepted", "on_site"];

/** Only the caller's assignments, only what a cleaner needs: no financials, no PII beyond first names. */
export async function myDay(ctx: ActorCtx, asked: string | null): Promise<MyDay> {
  const date = asked ?? (await portfolioToday(ctx));
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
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
  // OPS-2: the order that works best, by deadline and by the way there
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return {
    date,
    tasks: dayRoute(tasks.map(cleaningJob)).map((stop) => {
      const t = byId.get(stop.jobId)!;
      return {
        ...t,
        travel: stop.travel,
        checklist: checklistFor(lists, t.type, t.propertyId),
        waysIn: near.includes(t) ? waysTo(t) : [],
        nextCode: codes.get(t.id) ?? null,
      };
    }),
  };
}
