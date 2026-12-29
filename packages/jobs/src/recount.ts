import type { Clock } from "@pms/core";
import { asSystem, typesAhead, withoutTenant, type Db } from "@pms/db";
import type { Logger } from "@pms/runtime";
import { orgsWithProperties } from "./ari-events.js";
import { recountAhead } from "./availability.js";
import { eachOrg, oneByOne } from "./each-org.js";

/**
 * Every place counted again, once a night (spec 06 §6.2a). The calendar follows each change as it
 * happens; this turns a change we missed into a problem of hours, not of a season. One transaction
 * per place, so a guest at the checkout never waits for a portfolio. It should find nothing, and
 * says so loudly when it does.
 */
export async function recountAvailability(deps: {
  db: Db;
  clock: Clock;
  log: Logger;
}): Promise<{ places: number; corrected: number }> {
  const out = { places: 0, corrected: 0 };
  const orgs = await withoutTenant(deps.db, (tx) => orgsWithProperties(tx, ["syncing", "live"]));
  await eachOrg(deps.log, "availability.recount", orgs, async (orgId) => {
    const seen = new Set<string>();
    const recount = async ({ id, today }: { id: string; today: string }): Promise<void> => {
      if (seen.has(id)) return;
      const r = await asSystem(deps.db, orgId, (tx) =>
        recountAhead(tx, orgId, id, today, deps.clock.now().epochMilliseconds, "recount"),
      );
      for (const member of r.counted) seen.add(member);
      out.places++;
      out.corrected += r.cells;
      if (r.cells > 0)
        deps.log.warn({ orgId, roomTypeId: id, nights: r.cells }, "availability.corrected");
    };
    const types = await asSystem(deps.db, orgId, (tx) =>
      typesAhead(tx, deps.clock.now().toString()),
    );
    await oneByOne(types, recount, ({ id: roomTypeId }, err) => {
      deps.log.error({ orgId, roomTypeId, err }, "availability.recount.place_failed");
    });
  });
  deps.log.info(out, "availability.recounted");
  return out;
}
