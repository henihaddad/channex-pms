import {
  DrizzleSmartPricingRepository,
  loadNight,
  type NightDetails,
  type SuggestionRow,
} from "@pms/db";
import type { ActorCtx } from "./with-permission";
import { HttpProblem } from "./errors";
import { waysBack, type NightChangeView } from "./price-history";

export interface NightView extends NightDetails {
  history: NightChangeView[];
  /** What smart pricing says about the night, with its reasons; null when it is off for the plan. */
  smart: Pick<
    SuggestionRow,
    "state" | "priceMinor" | "currentMinor" | "minStay" | "rail" | "steps" | "baselineMinor"
  > | null;
}

/** Everything the calendar's night card says that the grid does not carry. */
export async function nightDetails(
  ctx: ActorCtx,
  ratePlanId: string,
  date: string,
): Promise<NightView> {
  const found = await loadNight(ctx.tx, ctx.orgId, ratePlanId, date);
  if (!found) throw new HttpProblem(404, "not_found", "Rate plan not found");
  const night = { ...found, history: await waysBack(ctx, found) };
  const [s] = await new DrizzleSmartPricingRepository(ctx.tx, ctx.orgId).suggestions({
    ratePlanIds: [ratePlanId],
    from: date,
    to: date,
    limit: 1,
  });
  if (!s) return { ...night, smart: null };
  const { state, priceMinor, currentMinor, minStay, rail, steps, baselineMinor } = s;
  return {
    ...night,
    smart: { state, priceMinor, currentMinor, minStay, rail, steps, baselineMinor },
  };
}
