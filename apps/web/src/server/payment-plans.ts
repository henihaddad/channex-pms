import { Id } from "@pms/core";
import { DrizzlePaymentPlanRepository } from "@pms/db";
import { paymentPlansView, type PaymentPlansView } from "@pms/jobs";
import { container } from "./container";
import { HttpProblem } from "./errors";
import type { PaymentPlanInput } from "./payment-plan-input";
import type { ActorCtx } from "./with-permission";

const plansOf = (ctx: ActorCtx) => new DrizzlePaymentPlanRepository(ctx.tx, ctx.orgId);

/** Everything the payment plan pages show (spec 10 §10.4c). */
export const plansView = async (ctx: ActorCtx): Promise<PaymentPlansView> =>
  paymentPlansView(await container(), ctx.tx, ctx.orgId);

/** Every part with an id of its own: what a booking is asked for is found again by it. */
function withIds(parts: PaymentPlanInput["parts"]) {
  const taken = new Set<string>();
  return parts.map(({ id: known, ...terms }) => {
    const id = known && !taken.has(known) ? known : Id.next();
    taken.add(id);
    return { id, ...terms };
  });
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
    parts: withIds(input.parts),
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
