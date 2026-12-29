"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { PasswordNeeded } from "@/components/password-again";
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
const planOf = (id: string | null) => ({ kind: "payment_plan", id: id ?? "new" });

function done(what: "saved" | "deleted") {
  revalidatePath(HOME);
  return goTo(`${HOME}?done=${what}`);
}

const saved = z.object({ id: z.uuid().nullable(), plan: paymentPlanSchema });

/**
 * Create or change a plan; new bookings follow it from then on (spec 10 §10.4c). It says when guests
 * pay the host, and nothing leaves by it, so no password: the words that say *where to* do ask.
 * Answers with a code of `editor.problems` when it makes no sense.
 */
export const savePlanAction = withPermission<[z.input<typeof saved>], { problem: string }>(
  "payment:capture",
  {
    scope: "organization",
    stepUp: false,
    schema: saved,
    subject: (i) => planOf(i.id),
    // the log finds a plan's name even after the plan is gone
    auditInput: (i) => ({ id: i.id, ...i.plan }),
  },
  async (ctx, { id, plan }) => {
    const problem = paymentPlanProblem(plan);
    if (problem) return { problem };
    await savePlan(ctx, id, plan);
    return done("saved");
  },
);

const switched = z.object({ id: z.uuid(), on: z.boolean() });

export const switchPlanAction = withPermission<[z.input<typeof switched>], void>(
  "payment:capture",
  { scope: "organization", stepUp: false, schema: switched, subject: (i) => planOf(i.id) },
  async (ctx, { id, on }) => {
    await switchPlan(ctx, id, on);
    revalidatePath(HOME);
  },
);

export const deletePlanAction = withPermission<[FormData], void>(
  "payment:capture",
  { scope: "organization", stepUp: false, subject: (fd) => planOf(String(fd.get("id"))) },
  async (ctx, fd) => {
    await removePlan(ctx, String(fd.get("id")));
    return done("deleted");
  },
);

/** Whether guests hear by themselves that something is due (§10.4d). */
export const setRemindersAction = withPermission<[boolean], void>(
  "payment:capture",
  {
    scope: "organization",
    stepUp: false,
    schema: z.boolean(),
    subject: () => ({ kind: "payment_reminders", id: "all" }),
    auditInput: (on) => ({ on }),
  },
  async (ctx, on) => {
    await setReminders(ctx, on);
    revalidatePath(HOME);
  },
);

/** The host's own words on how to pay them, as every guest reads them. */
export const setHowToPayAction = withPermission<[string], PasswordNeeded>(
  "payment:capture",
  {
    scope: "organization",
    schema: z.string().max(2000),
    passwordNeeded: { password: true },
    subject: () => ({ kind: "how_to_pay", id: "all" }),
    auditInput: (text) => ({ text }),
  },
  async (ctx, text) => {
    await setHowToPay(ctx, text);
    revalidatePath(HOME);
    return {};
  },
);
