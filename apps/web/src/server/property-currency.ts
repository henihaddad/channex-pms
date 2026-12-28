import { rawRows, sql } from "@pms/db";
import { HttpProblem } from "./errors";
import type { ActorCtx } from "./with-permission";

/** The currency everything of a property is in: what a form's amounts are read with. */
export async function propertyCurrency(ctx: ActorCtx, propertyId: string): Promise<string> {
  const [p] = await rawRows<{ currency: string }>(
    ctx.tx,
    sql`select currency from property where id = ${propertyId}`,
  );
  if (!p) throw new HttpProblem(404, "not_found", "Property not found");
  return p.currency;
}
