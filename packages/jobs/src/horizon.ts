import {
  DEFAULT_HORIZON_DAYS,
  extendHorizon,
  LocalDate,
  startingPrice,
  type Clock,
  type Id,
  type RestrictionValues,
} from "@pms/core";
import { asSystem, DrizzlePropertyRepository, withoutTenant, type Db } from "@pms/db";
import type { Logger } from "@pms/runtime";
import { orgsWithProperties, queueAriPush } from "./ari-events.js";
import { recomputeAvailability } from "./availability.js";
import { eachOrg, oneByOne } from "./each-org.js";

/**
 * Rolling horizon (spec 06 §6.7, PROV-5): every live rate plan always has
 * `horizonDays` of cells ahead; new dates copy the same weekday a year earlier.
 */
export async function extendHorizons(deps: {
  db: Db;
  clock: Clock;
  log: Logger;
  horizonDays?: number;
}): Promise<{ plans: number; cells: number }> {
  const days = deps.horizonDays ?? DEFAULT_HORIZON_DAYS;
  const orgs = await withoutTenant(deps.db, (tx) => orgsWithProperties(tx, ["syncing", "live"]));
  let plans = 0;
  let cells = 0;
  await eachOrg(deps.log, "horizon.extend", orgs, async (orgId) => {
    const ends = await asSystem(deps.db, orgId, (tx) =>
      new DrizzlePropertyRepository(tx, orgId).horizonEnds(),
    );
    const touched = new Set<string>();
    const extend = async (e: (typeof ends)[number]) => {
      const today = deps.clock.today(e.timezone);
      const target = today.plusDays(days - 1);
      const last = LocalDate.parse(e.lastDate);
      if (!last.isBefore(target)) return;
      const from = last.isBefore(today.minusDays(1)) ? today.minusDays(1) : last;
      const n = await asSystem(deps.db, orgId, async (tx) => {
        const repo = new DrizzlePropertyRepository(tx, orgId);
        const priorYear = await repo.rateCells(
          e.ratePlanId,
          from.plusDays(1).minusDays(364).toString(),
          target.minusDays(364).toString(),
        );
        const lookup = new Map(priorYear.map((c) => [c.date, c.values]));
        const [lastCell] = await repo.rateCells(e.ratePlanId, e.lastDate, e.lastDate);
        const defaults: RestrictionValues = lastCell?.values ?? {
          rate: startingPrice(e.currency),
          minStay: 1,
          stopSell: false,
        };
        const newCells = extendHorizon(
          e.ratePlanId,
          from,
          today,
          days,
          (d) => lookup.get(d),
          defaults,
        );
        if (newCells.length === 0) return 0;
        await repo.seedRateCells(e.propertyId as Id, newCells);
        // counted, not assumed: a stay a year and a half away, a room out of order or a listing it
        // shares rooms with may already hold those nights, and nights further ahead than guests may
        // book must not go out as free, not even for a minute
        await recomputeAvailability(
          tx,
          orgId,
          e.roomTypeId,
          newCells[0]!.date,
          newCells.at(-1)!.date,
          deps.clock.now().epochMilliseconds,
          "horizon",
        );
        return newCells.length;
      });
      if (n > 0) {
        plans++;
        cells += n;
        touched.add(e.propertyId);
      }
    };
    await oneByOne(ends, extend, ({ propertyId, ratePlanId }, err) => {
      deps.log.error({ orgId, propertyId, ratePlanId, err }, "horizon.extend.plan_failed");
    });
    const now = deps.clock.now().epochMilliseconds;
    for (const propertyId of touched)
      await asSystem(deps.db, orgId, (tx) => queueAriPush(tx, orgId, propertyId, now, "horizon"));
  });
  deps.log.info({ plans, cells }, "horizon.extended");
  return { plans, cells };
}
