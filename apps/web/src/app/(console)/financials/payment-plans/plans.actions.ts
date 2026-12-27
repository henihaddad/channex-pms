"use server";

import { revalidatePath } from "next/cache";
import { paymentPlanProblem, paymentPlanSchema } from "@/server/payment-plan-input";
import {
  removePlan,
  savePlan,
  setHowToPay,
  setReminders,
  switchPlan,
} from "@/server/payment-plans";
import { goTo, withPermission } from "@/server/with-permission";

const HOME = "/financials/payment-plans";
const str = (fd: FormData, k: string): string => String(fd.get(k) ?? "").trim();
const idOf = (fd: FormData) => ({ kind: "payment_plan", id: str(fd, "id") || "new" });
/** A plan only says when guests pay the host. The words that say *where to* do ask for the password. */
const plan = { scope: "organization", stepUp: false } as const;

function done(what: string) {
  revalidatePath(HOME);
  return goTo(`${HOME}?done=${what}`);
}

export interface SavePlanState {
  /** Codes of `editor.problems`. */
  problems: string[];
}

/** Create or change a plan; new bookings follow it from then on (spec 10 §10.4c). */
export const savePlanAction = withPermission<[SavePlanState, FormData], SavePlanState>(
  "payment:capture",
  {
    ...plan,
    subject: (_state, fd) => idOf(fd),
    auditInput: (_state, fd) => ({ plan: str(fd, "plan") }),
  },
  async (ctx, _state, fd) => {
    const plan = paymentPlanSchema.safeParse(JSON.parse(str(fd, "plan") || "{}"));
    if (!plan.success) return { problems: ["amount"] };
    const problem = paymentPlanProblem(plan.data);
    if (problem) return { problems: [problem] };
    await savePlan(ctx, str(fd, "id") || null, plan.data);
    return done("saved");
  },
);

export const switchPlanAction = withPermission<[FormData], void>(
  "payment:capture",
  { ...plan, subject: idOf },
  async (ctx, fd) => {
    await switchPlan(ctx, str(fd, "id"), fd.get("on") === "1");
    revalidatePath(HOME);
  },
);

export const deletePlanAction = withPermission<[FormData], void>(
  "payment:capture",
  { ...plan, subject: idOf },
  async (ctx, fd) => {
    await removePlan(ctx, str(fd, "id"));
    return done("deleted");
  },
);

/** Whether guests hear by themselves that something is due (§10.4d). */
export const setRemindersAction = withPermission<[FormData], void>(
  "payment:capture",
  plan,
  async (ctx, fd) => {
    await setReminders(ctx, fd.get("on") === "1");
    revalidatePath(HOME);
  },
);

/** The host's own words on how to pay them, as every guest reads them. */
export const setHowToPayAction = withPermission<[{ saved: number }, FormData], { saved: number }>(
  "payment:capture",
  { scope: "organization", auditInput: (_state, fd) => fd },
  async (ctx, state, fd) => {
    await setHowToPay(ctx, str(fd, "howToPay").slice(0, 2000));
    revalidatePath(HOME);
    return { saved: state.saved + 1 };
  },
);
