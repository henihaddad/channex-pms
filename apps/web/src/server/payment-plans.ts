import { Id } from "@pms/core";
import { DrizzlePaymentPlanRepository } from "@pms/db";
import { paymentPlansView, type PaymentPlansView } from "@pms/jobs";
import { container } from "./container";
import type { PaymentPlanInput } from "./payment-plan-input";
import type { ActorCtx } from "./with-permission";
import { HttpProblem } from "./errors";

const plansOf = (ctx: ActorCtx) => new DrizzlePaymentPlanRepository(ctx.tx, ctx.orgId);

/** Everything the payment plan pages show (spec 10 §10.4c). */
export async function plansView(ctx: ActorCtx): Promise<PaymentPlansView> {
  return paymentPlansView(await container(), ctx.tx, ctx.orgId);
}

/** A new plan stands last, so that it never takes a booking away from one that is there already. */
export async function savePlan(
  ctx: ActorCtx,
  id: string | null,
  input: PaymentPlanInput,
): Promise<void> {
  const list = await plansOf(ctx).list();
  const known = list.find((p) => p.id === id);
  if (id && !known) throw new HttpProblem(404, "not_found", "No such payment plan");
  await plansOf(ctx).save({
    ...input,
    id: id ?? Id.next(),
    position: known?.position ?? Math.max(-1, ...list.map((p) => p.position)) + 1,
  });
}

export async function switchPlan(ctx: ActorCtx, id: string, enabled: boolean): Promise<void> {
  const plan = (await plansOf(ctx).list()).find((p) => p.id === id);
  if (!plan) throw new HttpProblem(404, "not_found", "No such payment plan");
  await plansOf(ctx).save({ ...plan, enabled });
}

export const removePlan = (ctx: ActorCtx, id: string): Promise<void> => plansOf(ctx).remove(id);

export const setReminders = (ctx: ActorCtx, on: boolean): Promise<void> =>
  plansOf(ctx).setReminders(on);

export const setHowToPay = (ctx: ActorCtx, text: string): Promise<void> =>
  plansOf(ctx).setHowToPay(text);
