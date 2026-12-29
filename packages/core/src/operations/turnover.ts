import { LocalDate } from "../shared/local-date.js";
import { DomainError, err, ok, type Result } from "../shared/result.js";
import type {
  ChecklistItem,
  ChecklistProgress,
  ExistingTask,
  PlannedTask,
  PlanningOptions,
  ReplanResult,
  Stay,
  TaskState,
  TaskType,
} from "./types.js";

const DEFAULTS: Required<PlanningOptions> = {
  checkOutTime: "10:00",
  checkInTime: "15:00",
  midStayCadenceNights: 0,
  travelMinutes: 30,
};

const minutes = (hhmm: string): number => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};
const hhmm = (mins: number): string =>
  `${String(Math.floor(Math.max(0, mins) / 60)).padStart(2, "0")}:${String(Math.max(0, mins) % 60).padStart(2, "0")}`;

/**
 * What makes two tasks the same one: the room, the day and what is done there. A room is turned over
 * once a day, whether somebody arrives after it (a changeover) or not (a departure).
 */
export const taskKey = (t: Pick<PlannedTask, "unitId" | "date" | "type">): string =>
  `${t.unitId}|${t.date}|${t.type === "changeover" ? "departure" : t.type}`;

/**
 * OPS-1: tasks from stays. A departure clean on every checkout date; a
 * changeover (same-day, hard window) when another stay arrives that day on the
 * same unit, or through another listing of the same rooms; a mid-stay clean per cadence
 * for a guest's long stay, unless they leave the next day. Cancelled stays plan nothing.
 * Deterministic and idempotent: same stays, same tasks.
 */
export function planTurnovers(stays: readonly Stay[], opts: PlanningOptions = {}): PlannedTask[] {
  const o = { ...DEFAULTS, ...opts };
  const active = stays.filter((s) => s.status !== "cancelled" && s.arrivalDate < s.departureDate);
  const byUnit = new Map<string, Stay[]>();
  for (const s of active)
    if (!s.elsewhere) byUnit.set(s.unitId, [...(byUnit.get(s.unitId) ?? []), s]);
  const shared = active.filter((s) => s.uses !== undefined);
  const out = new Map<string, PlannedTask>();
  for (const [unitId, list] of byUnit) {
    const arrivals = new Map(list.map((s) => [s.arrivalDate, s]));
    for (const s of list) {
      const arriving =
        arrivals.get(s.departureDate) ??
        shared.find((a) => a.arrivalDate === s.departureDate && sameRooms(a, s));
      const sameDay =
        arriving !== undefined && (s.bookingId === null || arriving.bookingId !== s.bookingId);
      // a late departure or an early arrival agreed with the guest squeezes the clean: the plan
      // has to know, or the cleaner stands in front of a sleeping guest
      const leaves = s.checkOutTime ?? o.checkOutTime;
      const enters = arriving?.checkInTime ?? o.checkInTime;
      const windowTo = sameDay ? hhmm(minutes(enters) - o.travelMinutes) : "23:59";
      const task: PlannedTask = {
        unitId,
        date: s.departureDate,
        type: sameDay ? "changeover" : "departure",
        windowFrom: leaves,
        windowTo: sameDay ? (minutes(windowTo) > minutes(leaves) ? windowTo : enters) : windowTo,
        isSameDay: sameDay,
        departingBookingId: s.bookingId,
        arrivingBookingId: arriving?.bookingId ?? null,
      };
      out.set(taskKey(task), task);
      if (o.midStayCadenceNights > 0 && s.bookingId !== null) {
        const nights = LocalDate.parse(s.arrivalDate).daysUntil(LocalDate.parse(s.departureDate));
        const last = nights - Math.min(2, o.midStayCadenceNights);
        for (let n = o.midStayCadenceNights; n <= last; n += o.midStayCadenceNights) {
          const date = LocalDate.parse(s.arrivalDate).plusDays(n).toString();
          const mid: PlannedTask = {
            unitId,
            date,
            type: "mid_stay",
            windowFrom: "11:00",
            windowTo: "16:00",
            isSameDay: false,
            departingBookingId: s.bookingId,
            arrivingBookingId: null,
          };
          out.set(taskKey(mid), mid);
        }
      }
    }
  }
  return [...out.values()].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.unitId.localeCompare(b.unitId) ||
      a.type.localeCompare(b.type),
  );
}

/** Whether two stays certainly sleep in the same rooms, whichever listing sold them. */
function sameRooms(a: Stay, b: Stay): boolean {
  return (a.uses ?? []).some(
    (type) => b.uses?.includes(type) && (a.fills?.includes(type) || b.fills?.includes(type)),
  );
}

const sameShape = (a: PlannedTask, b: PlannedTask): boolean =>
  a.type === b.type &&
  a.windowFrom === b.windowFrom &&
  a.windowTo === b.windowTo &&
  a.isSameDay === b.isSameDay &&
  a.departingBookingId === b.departingBookingId &&
  a.arrivingBookingId === b.arrivingBookingId;

const over = (t: ExistingTask): boolean => t.state === "done" || t.state === "inspected";

/**
 * OPS-3, OPS-11: re-plan after a revision. Tasks are the same by `taskKey`: missing ones are
 * created, whatever was cancelled there before; open ones that nothing needs any more are cancelled;
 * kept ones keep their person and are reported as changed when their hours, their bookings or what
 * they are moved, so that whoever has them is told. Finished tasks are never touched, and a room
 * that was cleaned that day is not cleaned again; nor is one of which somebody said that it needs
 * no clean when that guest leaves.
 */
export function reconcileTasks(
  existing: readonly ExistingTask[],
  planned: readonly PlannedTask[],
): ReplanResult {
  const result: ReplanResult = { create: [], cancel: [], changed: [], unchanged: [] };
  const finished = new Set(existing.filter(over).map(taskKey));
  const leaves = (t: PlannedTask): string => `${taskKey(t)}|${t.departingBookingId ?? ""}`;
  const skipped = new Set(existing.filter((t) => t.skipped).map(leaves));
  const wanted = new Map(
    planned
      .filter((p) => !finished.has(taskKey(p)) && !skipped.has(leaves(p)))
      .map((p) => [taskKey(p), p]),
  );
  const open = existing.filter((t) => t.state !== "cancelled" && !over(t));
  // of two for the same room and day, the one somebody has stays
  for (const cur of open.sort((a, b) => Number(!a.assigneeId) - Number(!b.assigneeId))) {
    const next = wanted.get(taskKey(cur));
    if (!next) {
      result.cancel.push(cur);
      continue;
    }
    wanted.delete(taskKey(cur));
    if (sameShape(cur, next)) result.unchanged.push(cur);
    else result.changed.push({ task: cur, next });
  }
  result.create.push(...wanted.values());
  return result;
}

const TRANSITIONS: Record<TaskState, readonly TaskState[]> = {
  planned: ["assigned", "cancelled"],
  assigned: ["accepted", "planned", "assigned", "cancelled"],
  accepted: ["on_site", "assigned", "cancelled"],
  on_site: ["done", "cancelled"],
  done: ["inspected", "on_site"],
  inspected: [],
  cancelled: [],
};

/** Spec 08 §8.7 state flow; inspection optional per org. */
export function transitionTask(from: TaskState, to: TaskState): Result<TaskState> {
  if (!TRANSITIONS[from].includes(to))
    return err(new DomainError("task.transition", `cannot move a ${from} task to ${to}`));
  return ok(to);
}

const ON_THE_WAY: readonly TaskState[] = ["assigned", "accepted", "on_site", "done", "inspected"];

/**
 * The states a clean goes through to get where its person says it is: whoever only says "finished"
 * was there, and had said yes. None when it is that far already, because an update that is sent
 * twice is the normal case (OPS-6); "finished" alone is taken back, when it was pressed by mistake.
 * Null for a clean nobody has any more.
 */
export function cleanSteps(
  from: TaskState,
  to: "accepted" | "on_site" | "done",
): TaskState[] | null {
  if (from === "done" && to === "on_site") return ["on_site"];
  const at = ON_THE_WAY.indexOf(from);
  return at < 0 ? null : ON_THE_WAY.slice(at + 1, ON_THE_WAY.indexOf(to) + 1);
}

/** So many days ahead somebody who cleans sees what is coming, to say yes or no in time (CLN-4). */
export const CLEANS_AHEAD_DAYS = 60;

const TO_DO: readonly TaskState[] = ["assigned", "accepted", "on_site"];
/** A clean somebody has and has not finished yet. */
export const stillToDo = (t: { state: TaskState }): boolean => TO_DO.includes(t.state);

/** CLN-5: whoever has a clean may say that they cannot do it, until it is done or its day is over. */
export const mayDecline = (t: { state: TaskState; date: string }, today: string): boolean =>
  stillToDo(t) && t.date >= today;

/**
 * What is left of its list before a clean is finished (OPS-8): the steps nobody ticked, and those
 * that need a photo and have none. `photographed` are the steps there is a photo of; a page from
 * before photos were kept only says that it took one (`photoRef`).
 */
export const leftToDo = (
  items: readonly ChecklistItem[],
  progress: readonly ChecklistProgress[],
  photographed: ReadonlyArray<string | null>,
): ChecklistItem[] =>
  items.filter((it) => {
    const p = progress.find((x) => x.key === it.key);
    return !p?.done || (it.requiresPhoto && !p.photoRef && !photographed.includes(it.key));
  });

/** How far a list is (OPS-20): what stands beside it, like what is running out, does not count. */
export const howFar = (
  items: readonly ChecklistItem[],
  progress: readonly ChecklistProgress[],
): { done: number; total: number } => ({
  done: items.filter((it) => progress.some((p) => p.key === it.key && p.done)).length,
  total: items.length,
});

/** What is running out is ticked beside the list, in the words somebody saw: `restock:Toilet paper`. */
export const RUNNING_OUT = "restock:";
export const runningOut = (progress: readonly ChecklistProgress[]): string[] =>
  progress
    .filter((p) => p.done && p.key.startsWith(RUNNING_OUT))
    .map((p) => p.key.slice(RUNNING_OUT.length));

export const TASK_TYPES: readonly TaskType[] = [
  "changeover",
  "departure",
  "mid_stay",
  "deep",
  "inspection",
  "linen",
];
