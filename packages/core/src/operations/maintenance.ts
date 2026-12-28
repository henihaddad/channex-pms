import type { DateRange } from "../shared/date-range.js";
import type { LocalDate } from "../shared/local-date.js";

/** Repairs (spec 08 §8.8): where one stands, who has it, and when its cost goes to the owner. */

export type RepairState = "open" | "assigned" | "in_progress" | "closed";

/** What somebody says about a repair. Whether one that is still to do is with anybody follows from who has it. */
export const REPAIR_STEPS = ["todo", "in_progress", "closed"] as const;
export type RepairStep = (typeof REPAIR_STEPS)[number];

export interface Repair {
  state: RepairState;
  /** Somebody of the team, and the company that comes; it can be both. */
  assigneeId: string | null;
  vendor: string | null;
  costMinor: number | null;
  rebillToOwner: boolean;
}

/** What is left out stays as it was. */
export interface RepairChange {
  step?: RepairStep | undefined;
  assigneeId?: string | null | undefined;
  vendor?: string | null | undefined;
  costMinor?: number | null | undefined;
  rebillToOwner?: boolean | undefined;
}

export const repairStep = (state: RepairState): RepairStep =>
  state === "in_progress" || state === "closed" ? state : "todo";

const either = <T>(changed: T | undefined, was: T): T => (changed === undefined ? was : changed);

export function changeRepair(r: Repair, c: RepairChange): Repair {
  const assigneeId = either(c.assigneeId, r.assigneeId);
  const vendor = either(c.vendor, r.vendor);
  const step = c.step ?? repairStep(r.state);
  return {
    state: step === "todo" ? (assigneeId || vendor ? "assigned" : "open") : step,
    assigneeId,
    vendor,
    costMinor: either(c.costMinor, r.costMinor),
    rebillToOwner: either(c.rebillToOwner, r.rebillToOwner),
  };
}

/** Whether the owner gets the bill now: it is done, it cost something, and it is theirs to pay. */
export const billsOwner = (r: Repair): boolean =>
  r.state === "closed" && r.rebillToOwner && r.costMinor !== null && r.costMinor > 0;

/** The next days nobody sleeps there: from today, or from the morning somebody leaves. */
export interface EmptyDays {
  from: LocalDate;
  /** The day the next guests come; null when nobody is booked after that. */
  to: LocalDate | null;
}

/** When somebody can work there without a guest in the way. Stays that follow each other leave no day between. */
export function nextEmptyDays(stays: readonly DateRange[], today: LocalDate): EmptyDays {
  let from = today;
  for (const stay of [...stays].sort((a, b) => a.start.compare(b.start))) {
    if (stay.start.isAfter(from)) return { from, to: stay.start };
    if (stay.end.isAfter(from)) from = stay.end;
  }
  return { from, to: null };
}
