import type { CheckInStep } from "@pms/core";
import type { StayCheckIn } from "@pms/jobs";

/** A place in the guest's check-in; every step has its own address, so "back" works. */
export function here(to: {
  step?: string | null;
  /** The id of a guest, or `new` for the next one. */
  guest?: string;
  /** The list of guests, also when there is only one. */
  list?: boolean;
  /** Say what is missing. */
  check?: boolean;
  problem?: string;
}): string {
  const q = new URLSearchParams();
  if (to.step) q.set("step", to.step);
  if (to.guest) q.set("guest", to.guest);
  if (to.list) q.set("list", "1");
  if (to.check) q.set("check", "1");
  if (to.problem) q.set("problem", to.problem);
  const query = q.toString();
  return `/guest/check-in${query ? `?${query}` : ""}`;
}

/** Where the guest goes once a step is saved: what is still open, the steps after this one first. */
export function afterwards(c: StayCheckIn, step: CheckInStep, check = false): string {
  const { steps } = c.view.progress;
  const at = steps.findIndex((s) => s.step === step);
  const open = [...steps.slice(at + 1), ...steps.slice(0, at + 1)].find((s) => !s.done);
  if (!open) return here({ step: "done" });
  return here({ step: open.step, ...(open.step === step && check ? { check } : {}) });
}
