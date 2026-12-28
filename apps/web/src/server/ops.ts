import { getTranslations } from "next-intl/server";
import {
  checklistBlockers,
  checklistFor,
  dayRoute,
  type ChecklistItem,
  type TaskState,
} from "@pms/core";
import {
  DrizzleCleaningRepository,
  DrizzleOperationsRepository,
  rawRows,
  sql,
  type TaskRow,
} from "@pms/db";
import type { ActorCtx } from "./with-permission";
import { HttpProblem } from "./errors";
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
    }
  >;
}

/** Only the caller's assignments, only what a cleaner needs: no financials, no PII beyond first names. */
export async function myDay(ctx: ActorCtx, date: string): Promise<MyDay> {
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  const tasks = await ops.tasksOn(date, { assigneeId: ctx.userId });
  const lists = await new DrizzleCleaningRepository(ctx.tx, ctx.orgId).checklists();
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
      };
    }),
  };
}
