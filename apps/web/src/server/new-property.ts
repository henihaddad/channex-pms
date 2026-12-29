import {
  createProperty,
  initialProvisioning,
  webhookCredentials,
  type CreatedProperty,
  type PropertyInput,
} from "@pms/core";
import { DrizzlePropertyRepository } from "@pms/db";
import { container } from "./container";
import { HttpProblem } from "./errors";
import type { ActorCtx } from "./with-permission";

/**
 * A new property, in the request's transaction. The worker sets it up on the channel manager once
 * that is over. `horizonDays: 0` leaves the calendar empty for the caller to fill.
 */
export async function newProperty(
  ctx: ActorCtx,
  input: PropertyInput,
  { horizonDays }: { horizonDays?: number } = {},
): Promise<CreatedProperty> {
  const c = await container();
  const repo = new DrizzlePropertyRepository(ctx.tx, ctx.orgId);
  const r = await createProperty(
    {
      repo,
      clock: c.clock,
      orgId: ctx.orgId,
      webhookCredentials: () => webhookCredentials(c.crypto),
      ...(horizonDays === undefined ? {} : { horizonDays }),
    },
    input,
  );
  if (!r.ok) throw new HttpProblem(422, r.error.code, r.error.message);
  await repo.saveProvisioning(r.value.property.id, initialProvisioning());
  return r.value;
}
