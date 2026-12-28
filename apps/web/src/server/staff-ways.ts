import type { Opens } from "@pms/core";
import { DrizzleAccessRepository } from "@pms/db";
import { container } from "./container";
import type { ActorCtx } from "./with-permission";

/** What opens a door for the host's own people today, and what they were told about it (OPS-17). */
export interface WayThere {
  opens: Opens;
  /** A door of the room they go to, on top of the place's own. */
  ofRoom: boolean;
  code: string | null;
  note: string | null;
}

export const doorsOf = async (ctx: ActorCtx): Promise<DrizzleAccessRepository> =>
  new DrizzleAccessRepository(ctx.tx, ctx.orgId, (await container()).crypto);

/**
 * How somebody gets into the places they have work at. Only ever asked for work that is theirs and
 * still to be done: the list of their work is the record of who could read which code.
 */
export async function waysThere(
  ctx: ActorCtx,
  work: ReadonlyArray<{ propertyId: string }>,
): Promise<(at: { propertyId: string; unitId: string | null }) => WayThere[]> {
  const ways = await (await doorsOf(ctx)).staffWays([...new Set(work.map((w) => w.propertyId))]);
  return (at) =>
    ways
      .filter(
        (w) => w.propertyId === at.propertyId && (w.unitId === null || w.unitId === at.unitId),
      )
      .filter((w) => w.code !== null || w.note !== null)
      .map((w) => ({ opens: w.opens, ofRoom: w.unitId !== null, code: w.code, note: w.note }));
}
