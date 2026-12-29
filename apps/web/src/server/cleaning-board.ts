import { checklistFor, dayRoute, dueEscalations, howFar, LocalDate, type DayStop } from "@pms/core";
import {
  cleaningJob,
  DrizzleCleaningRepository,
  DrizzleOperationsRepository,
  DrizzleRepairRepository,
  type RecentIssue,
  type RepairPlace,
  type TaskRow,
} from "@pms/db";
import type { ActorCtx } from "./with-permission";
import { container } from "./container";
import { reachedByLink } from "./links";
import { portfolioToday } from "./portfolio-day";
import { rightsOf } from "./rights";
import { cleanersNeed, whoCleans, withMe, type CleanersNeed } from "./today/cleans";
import { DAYS, plus, type Person } from "./today/week";
import { placeName } from "@/lib/place";

/** The turnover board (spec 08 §8.6): a week of cleans, who has them, and the open issues. */
export interface WeekBoard {
  /** The day it is where the places are, and the first of the seven days shown. */
  today: string;
  from: string;
  tasks: TaskRow[];
  /** For each clean somebody has: its place in their day (OPS-2). */
  stops: Record<string, DayStop & { n: number }>;
  /** For each clean that is going on: how much of its list is ticked (OPS-20). */
  soFar: Record<string, ReturnType<typeof howFar>>;
  issues: RecentIssue[];
  /** The names of everybody who cleans. */
  cleaners: string[];
  /** Everybody a clean can be given to, the one looking included; empty for who may only look. */
  people: Person[];
  /** Where a clean can be added, with the rooms; empty for who may only look. */
  places: RepairPlace[];
  /** Who cleans each place regularly (CLN-2), by its id; empty for who may only look. */
  regular: Record<string, string>;
  /** Whoever works with a link that whoever looks may send (CLN-1). */
  links: string[];
  me: string;
  /** Today's guests whose room nobody is cleaning, whichever week is shown (OPS-4). */
  escalations: Array<{ taskId: string; place: string; level: string; minutesLeft: number }>;
  /** The cleans that have nobody, with who should do them (OPS-9). */
  need: CleanersNeed | null;
}

/** Each person's days in the order that works best, by deadline and by the way there. */
export function stopsOf(tasks: readonly TaskRow[]): WeekBoard["stops"] {
  const days = new Map<string, TaskRow[]>();
  for (const t of tasks) {
    if (t.assigneeId === null) continue;
    const key = `${t.assigneeId}|${t.date}`;
    days.set(key, [...(days.get(key) ?? []), t]);
  }
  return Object.fromEntries(
    [...days.values()].flatMap((mine) =>
      dayRoute(mine.map(cleaningJob)).map((stop, i) => [stop.jobId, { ...stop, n: i + 1 }]),
    ),
  );
}

async function soFarOf(ctx: ActorCtx, tasks: readonly TaskRow[]): Promise<WeekBoard["soFar"]> {
  const going = tasks.filter((t) => t.state === "on_site");
  if (going.length === 0) return {};
  const lists = await new DrizzleCleaningRepository(ctx.tx, ctx.orgId).checklists();
  return Object.fromEntries(
    going.map((t) => [t.id, howFar(checklistFor(lists, t.type, t.propertyId), t.progress)]),
  );
}

async function regularOf(ctx: ActorCtx): Promise<WeekBoard["regular"]> {
  const all = await new DrizzleCleaningRepository(ctx.tx, ctx.orgId).regulars();
  return Object.fromEntries(all.flatMap((r) => (r.who ? [[r.propertyId, r.who]] : [])));
}

export async function weekBoard(ctx: ActorCtx, day: string | null): Promise<WeekBoard> {
  const c = await container();
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  const today = await portfolioToday(ctx);
  const from = day ?? today;
  const until = plus(from, DAYS - 1);
  const mayGive = (await rightsOf(ctx))("turnover:assign");
  // why somebody could not is for whoever gives out the cleans
  const tasks = (await ops.tasksBetween(from, until)).map((t) =>
    mayGive ? t : { ...t, declined: [] },
  );
  const cleaners = whoCleans(await ops.listCrews(), await ops.cleaners());
  // days that are over need nobody any more: a suggestion starts today at the earliest
  const first = from > today ? from : today;
  const need =
    mayGive && first <= until
      ? await cleanersNeed(ctx, first, LocalDate.parse(first).daysUntil(LocalDate.parse(until)) + 1)
      : null;
  return {
    today,
    from,
    tasks,
    stops: stopsOf(tasks),
    soFar: await soFarOf(ctx, tasks),
    issues: await ops.recentIssues(),
    cleaners: cleaners.map((p) => p.name),
    people: mayGive ? await withMe(ctx, cleaners) : [],
    places: mayGive
      ? (await new DrizzleRepairRepository(ctx.tx, ctx.orgId).places()).filter(
          (p) => p.only !== null || p.rooms.length > 0,
        )
      : [],
    regular: mayGive ? await regularOf(ctx) : {},
    links: mayGive ? await reachedByLink(ctx) : [],
    me: ctx.userId,
    escalations: dueEscalations(await ops.openSameDayTasks(today), c.clock.now().toString()).map(
      ({ task, level, minutesLeft }) => ({
        taskId: task.id,
        place: placeName(task.propertyTitle, task.unitName),
        level,
        minutesLeft,
      }),
    ),
    need,
  };
}
