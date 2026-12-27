import { dayRoute, dueEscalations, LocalDate, type DayStop } from "@pms/core";
import { DrizzleOperationsRepository, type RecentIssue, type TaskRow } from "@pms/db";
import type { ActorCtx } from "./with-permission";
import { container } from "./container";
import { portfolioToday } from "./portfolio-day";
import { rightsOf } from "./rights";
import {
  cleaningJob,
  cleaningPeople,
  cleanersNeed,
  isClean,
  type CleanersNeed,
} from "./today/cleans";
import { DAYS, plus, type Person } from "./today/week";

/** The turnover board (spec 08 §8.6): a week of cleans, who has them, and the open issues. */
export interface WeekBoard {
  /** The day it is where the places are, and the first of the seven days shown. */
  today: string;
  from: string;
  tasks: TaskRow[];
  /** For each clean somebody has: its place in their day (OPS-2). */
  stops: Record<string, DayStop & { n: number }>;
  issues: RecentIssue[];
  /** The names of everybody in a crew. */
  cleaners: string[];
  /** Everybody a clean can be given to, the one looking included; empty for who may only look. */
  people: Person[];
  me: string;
  escalations: Array<{ taskId: string; level: string; minutesLeft: number }>;
  /** The cleans that have nobody, with who should do them (OPS-9). */
  need: CleanersNeed | null;
}

/** Each person's days in the order that works best, by deadline and by the way there. */
export function stopsOf(tasks: readonly TaskRow[]): WeekBoard["stops"] {
  const days = new Map<string, TaskRow[]>();
  for (const t of tasks) {
    if (t.assigneeId === null || !isClean(t)) continue;
    const key = `${t.assigneeId}|${t.date}`;
    days.set(key, [...(days.get(key) ?? []), t]);
  }
  return Object.fromEntries(
    [...days.values()].flatMap((mine) =>
      dayRoute(mine.map(cleaningJob)).map((stop, i) => [stop.jobId, { ...stop, n: i + 1 }]),
    ),
  );
}

export async function weekBoard(ctx: ActorCtx, day: string | null): Promise<WeekBoard> {
  const c = await container();
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  const today = await portfolioToday(ctx);
  const from = day ?? today;
  const until = plus(from, DAYS - 1);
  const mayGive = (await rightsOf(ctx))("turnover:assign");
  const tasks = await ops.tasksBetween(from, until);
  const crews = await ops.listCrews();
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
    issues: await ops.recentIssues(),
    cleaners: [...new Set(crews.flatMap((cr) => cr.members.map((m) => m.name)))],
    people: mayGive ? await cleaningPeople(ctx, crews) : [],
    me: ctx.userId,
    escalations: dueEscalations(await ops.openSameDayTasks(from), c.clock.now().toString()).map(
      (e) => ({ taskId: e.task.id, level: e.level, minutesLeft: e.minutesLeft }),
    ),
    need,
  };
}
