import type { ChecklistItem } from "@pms/core";
import {
  DrizzleCleaningRepository,
  DrizzleIdentityRepository,
  DrizzleOperationsRepository,
  type CleanPhoto,
  type CleanStory,
  type TaskRow,
} from "@pms/db";
import type { Id } from "@pms/core";
import { notFound } from "./errors";
import { listingToday } from "./portfolio-day";
import { rightsOf } from "./rights";
import { whoCleans, withMe } from "./today/cleans";
import type { Person } from "./today/week";
import type { ActorCtx } from "./with-permission";

/**
 * One clean as the office sees it (spec 08 OPS-20): who does it, what was ticked and photographed,
 * and what was found broken. Persona: the operations coordinator.
 */
export interface CleanPage {
  task: TaskRow;
  /** The day at the place: a clean of a later one is not finished yet. */
  today: string;
  list: Array<ChecklistItem & { done: boolean; photos: CleanPhoto[] }>;
  /** Of the home, and of steps the list no longer has. */
  photos: CleanPhoto[];
  problems: Array<{ id: string; description: string; state: string; photos: CleanPhoto[] }>;
  story: CleanStory;
  /** Everybody it can be given to; empty for whoever may only look. */
  people: Person[];
  me: string;
  can: Record<"give" | "change" | "repairs" | "bookings" | "lists", boolean>;
  /** Whoever has it works with a link of their own: they can be asked in a chat. */
  byLink: boolean;
}

export async function cleanPage(ctx: ActorCtx, taskId: string): Promise<CleanPage> {
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  const task = await ops.task(taskId);
  const story = task && (await ops.cleanStory(taskId));
  if (!story) throw notFound();
  const may = await rightsOf(ctx);
  const give = may("turnover:assign");
  const items = await new DrizzleCleaningRepository(ctx.tx, ctx.orgId).checklistFor(
    task.type,
    task.propertyId,
  );
  const problems = await ops.problemsAt([task]);
  const link =
    give && task.assigneeId
      ? await new DrizzleIdentityRepository(ctx.tx).findPersonalLink(task.assigneeId as Id)
      : null;
  const ofStep = (key: string) => task.photos.filter((p) => !p.issueId && p.itemKey === key);
  const listed = new Set(items.map((it) => it.key));
  return {
    // why somebody could not is for whoever gives out the cleans
    task: give ? task : { ...task, declined: [] },
    today: await listingToday(ctx, task.propertyId),
    list: items.map((it) => ({
      ...it,
      done: task.progress.some((p) => p.key === it.key && p.done),
      photos: ofStep(it.key),
    })),
    photos: task.photos.filter((p) => !p.issueId && !(p.itemKey && listed.has(p.itemKey))),
    problems: problems.map(({ id, description, state }) => ({
      ...{ id, description, state },
      photos: task.photos.filter((p) => p.issueId === id),
    })),
    story,
    people: give ? await withMe(ctx, whoCleans(await ops.listCrews(), await ops.cleaners())) : [],
    me: ctx.userId,
    can: {
      give,
      change: may("turnover:update"),
      repairs: may("maintenance:read"),
      bookings: may("booking:read"),
      lists: may("checklist:manage"),
    },
    byLink: link !== null,
  };
}
