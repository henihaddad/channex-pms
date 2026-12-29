import type { Closing, TenantEvent, TenantState } from "./types.js";

/**
 * Spec 12 §12.3 state machine. Illegal transitions return null so callers cannot skip a state.
 * Whoever changes their mind while the account is closing gets back exactly what they had, a
 * suspension included: closing an account is no way around an unpaid invoice.
 */
export function nextTenantState(
  state: TenantState,
  event: TenantEvent,
  closing: Closing | null = null,
): TenantState | null {
  switch (state) {
    case "trial":
      if (event === "plan_chosen") return "active";
      if (event === "trial_ended") return "expired";
      if (event === "offboarding_requested") return "offboarding";
      return null;
    case "active":
      if (event === "payment_failed") return "past_due";
      if (event === "offboarding_requested") return "offboarding";
      return null;
    case "past_due":
      if (event === "payment_recovered") return "active";
      if (event === "dunning_exhausted") return "suspended";
      if (event === "offboarding_requested") return "offboarding";
      return null;
    case "expired":
      if (event === "plan_chosen") return "active";
      if (event === "offboarding_requested" || event === "retention_expired") return "offboarding";
      return null;
    case "suspended":
      if (event === "reactivated" || event === "payment_recovered") return "active";
      if (event === "offboarding_requested" || event === "retention_expired") return "offboarding";
      return null;
    case "offboarding":
      return event === "stayed" ? (closing?.from ?? "expired") : null;
  }
}

/** How long everything is kept after an account was closed: time to change one's mind, and to take the data along. */
export const CLOSING_DAYS = 30;

/** The moment after which everything an account holds is deleted. */
export function purgedAfter(closing: Closing): string {
  return new Date(Date.parse(closing.since) + CLOSING_DAYS * 86_400_000).toISOString();
}

/**
 * The state as it counts on this installation. Only the hosted service sells plans (§12.5). Where
 * nobody does, there is nothing to try out and nothing that runs out: everybody is active, and an
 * organization that was closed for a trial is open again.
 */
export function stateHere(state: TenantState, hosted: boolean): TenantState {
  return !hosted && (state === "trial" || state === "expired") ? "active" : state;
}

/**
 * Console access per state; the billing page stays reachable so the tenant can recover, or take its
 * data along. Only the console closes (§12.3): in every state rooms are still taken off sale where
 * they are sold, and bookings still come in and are acknowledged.
 */
export function consoleAccess(state: TenantState): "full" | "billing_only" {
  return state === "suspended" || state === "expired" || state === "offboarding"
    ? "billing_only"
    : "full";
}

/** Dunning (§12.5, plan default): retries on days 3, 5 and 7 after the failure, then a 14-day grace period. */
export const DUNNING = { retryDays: [3, 5, 7] as const, graceDays: 14 };

export type DunningStep =
  | { kind: "retry"; attempt: number; dueOn: string }
  | { kind: "grace"; suspendOn: string }
  | { kind: "suspend" }
  | { kind: "none" };

/** What dunning should do today for a payment that failed on `failedOn`, given how many retries already ran. */
export function dunningStep(failedOn: string, retriesDone: number, today: string): DunningStep {
  const plus = (d: string, n: number) =>
    new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const lastRetry = DUNNING.retryDays[DUNNING.retryDays.length - 1]!;
  const suspendOn = plus(failedOn, lastRetry + DUNNING.graceDays);
  if (retriesDone < DUNNING.retryDays.length) {
    const dueOn = plus(failedOn, DUNNING.retryDays[retriesDone]!);
    return today >= dueOn ? { kind: "retry", attempt: retriesDone + 1, dueOn } : { kind: "none" };
  }
  if (today >= suspendOn) return { kind: "suspend" };
  return { kind: "grace", suspendOn };
}

export function trialEndsOn(createdAt: string, trialDays: number): string {
  return new Date(Date.parse(createdAt) + trialDays * 86_400_000).toISOString().slice(0, 10);
}
