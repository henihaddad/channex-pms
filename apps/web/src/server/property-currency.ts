import { rawRows, sql } from "@pms/db";
import { notFound } from "./errors";
import type { ActorCtx } from "./with-permission";

/** The currency everything of a listing is in: what the amounts of its forms are read with. */
export async function propertyCurrency(
  ctx: Pick<ActorCtx, "tx">,
  propertyId: string,
): Promise<string> {
  const [p] = await rawRows<{ currency: string }>(
    ctx.tx,
    sql`select currency from property where id = ${propertyId}`,
  );
  if (!p) throw notFound();
  return p.currency;
}
