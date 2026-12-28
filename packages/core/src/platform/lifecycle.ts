import type { TenantEvent, TenantState } from "./types.js";

/**
 * Spec 12 §12.3 state machine. Illegal transitions return null so callers cannot skip a state.
 * `leftFrom` is the state a tenant that is leaving had before.
 */
export function nextTenantState(
  state: TenantState,
  event: TenantEvent,
  leftFrom?: TenantState | null,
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
      // whoever stays after all is back where they were: what was unpaid then still is
      return event === "offboarding_withdrawn" ? (leftFrom ?? "active") : null;
  }
}

/** How long everything keeps working, and can be kept, for a tenant that is leaving (§12.3). */
export const LEAVING_DAYS = 30;

/** The last day on which nothing is deleted yet, for a tenant that asked to leave at `since`. */
export function leavingUntil(since: string): string {
  return new Date(Date.parse(since) + LEAVING_DAYS * 86_400_000).toISOString().slice(0, 10);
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
 * Console access per state; the billing page stays reachable so the tenant can recover. Whoever is
 * leaving keeps the access they had. Sync, ingest and ack ask for none of this: they run for every
 * tenant that still has data, because stopping them would sell nights twice.
 */
export function consoleAccess(
  state: TenantState,
  at: { hosted: boolean; leftFrom?: TenantState | null },
): "full" | "billing_only" {
  const now = stateHere(state === "offboarding" ? (at.leftFrom ?? "active") : state, at.hosted);
  return now === "suspended" || now === "expired" ? "billing_only" : "full";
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
