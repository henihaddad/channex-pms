import { Id, ruleTemplate, type Clock, type Crypto, type RuleTemplate } from "@pms/core";
import { asSystem, DrizzleYieldRepository, type Db } from "@pms/db";
import { loadYieldViews, runYield } from "../yield.js";
import { SAMPLE_ZONE, type SampleListing } from "./data.js";
import { NEGLECTED } from "./oversights.js";

/** The rules a small manager starts with: the ready-made ones, as they come (spec 06 §6.5). */
const RULES: ReadonlyArray<[RuleTemplate, string]> = [
  ["weekend", "Weekends"],
  ["last_minute", "Last minute"],
  ["quiet", "Quiet weeks"],
  ["gap", "Gaps between bookings"],
];

/** One region per way of working, so every state of the switch has something to show. */
const MODE = { Lisbon: "auto", Porto: "suggest", Algarve: "suggest", Évora: "off" } as const;
type Listed = { propertyId: string } & Pick<SampleListing, "group" | "title">;
const modeOf = (l: Listed) => (l.title === NEGLECTED ? "off" : MODE[l.group]);

/**
 * Price rules on the sample portfolio: Lisbon prices itself, Porto and the Algarve wait for a yes.
 * The first run is made here, so the calendar opens with its reasons instead of in five minutes.
 */
export async function samplePriceRules(
  deps: { db: Db; clock: Clock; crypto: Crypto },
  orgId: string,
  listings: readonly Listed[],
  userId: string,
): Promise<void> {
  const { clock } = deps;
  const rules = await asSystem(deps.db, orgId, async (tx) => {
    const repo = new DrizzleYieldRepository(tx, orgId);
    for (const [template, name] of RULES)
      await repo.insertRule(
        {
          id: Id.next(),
          name,
          propertyIds: null,
          ...ruleTemplate(template, clock.today(SAMPLE_ZONE).toString()),
        },
        userId,
      );
    for (const mode of ["auto", "suggest"] as const)
      await repo.setMode(
        listings.filter((l) => modeOf(l) === mode).map((l) => l.propertyId),
        mode,
      );
    return repo.rules();
  });
  const by = { sha256Hex: (s: string) => deps.crypto.sha256Hex(s), surface: "worker" };
  const ids = listings.filter((l) => modeOf(l) !== "off").map((l) => l.propertyId);
  await asSystem(deps.db, orgId, async (tx) => {
    for (const view of await loadYieldViews(tx, orgId, ids, clock, rules))
      await runYield(tx, orgId, view, rules, clock, by);
  });
}
