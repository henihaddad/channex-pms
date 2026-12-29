import { placesFor } from "@pms/jobs";
import { placeName } from "@pms/core";
import { container } from "../container";
import { isOurs } from "@/lib/clash";
import { clashesOf, mayMove, type Clash, type OurClashStay } from "../moves";
import type { ActorCtx } from "../with-permission";

/** Rooms booked twice, or booked and closed, with the way out worked out (spec 06 §6.2b). */
export interface ClashNeed extends Clash {
  /** Whom to move, and what comes of it; null when no stay of ours is among them. */
  move: OurClashStay | null;
  way: Way;
}

export type Way =
  /** This place is free, and one move ends it. */
  | { kind: "free"; place: string }
  /** Whoever could make room has nowhere to go on their nights. */
  | { kind: "none" }
  /** One move is not enough. */
  | { kind: "several" }
  /** They all booked on linked sites, and only there somebody can be let go (spec 06 §6.7a). */
  | { kind: "elsewhere" }
  /** Whoever is asking moves nobody there. */
  | { kind: "unknown" };

/** So many are worked out: a morning with more of them begins with the first. */
const LOOKED_AT = 6;

/** Every clash nobody has called fine, the first night first. */
export async function clashesNeed(ctx: ActorCtx): Promise<ClashNeed[]> {
  const open = (await clashesOf(ctx)).filter((c) => !c.accepted);
  const out: ClashNeed[] = [];
  for (const [i, clash] of open.entries())
    out.push({
      ...clash,
      ...(i < LOOKED_AT
        ? await wayOut(ctx, clash)
        : { move: lastOf(clash), way: { kind: "unknown" } }),
    });
  return out;
}

const lastOf = (c: Clash): OurClashStay | null => {
  const ours = c.stays.filter(isOurs);
  return ours.findLast((s) => s.solves) ?? ours.at(-1) ?? null;
};

/** Who booked last moves first, unless only an earlier guest has somewhere to go. */
async function wayOut(ctx: ActorCtx, clash: Clash): Promise<Pick<ClashNeed, "move" | "way">> {
  const { clock } = await container();
  const move = lastOf(clash);
  if (!move) return { move, way: { kind: "elsewhere" } };
  const ours = clash.stays.filter(isOurs);
  if (!ours.some((s) => mayMove(ctx, s.propertyId))) return { move, way: { kind: "unknown" } };
  if (!move.solves) return { move, way: { kind: "several" } };
  for (const s of ours.filter((x) => x.solves).toReversed()) {
    const { stay, places } = await placesFor({ clock }, ctx.tx, {
      ...s,
      allowed: (propertyId) => mayMove(ctx, propertyId),
    });
    const best = places.find((p) => p.maxOccupancy >= (stay?.guests ?? 0));
    if (best)
      return {
        move: s,
        way: { kind: "free", place: placeName(best.propertyTitle, best.roomTypeTitle) },
      };
  }
  return { move, way: { kind: "none" } };
}
