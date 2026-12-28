import { billsOwner, changeRepair, type Clock, type Crypto, type RepairChange } from "@pms/core";
import { DrizzleMaintenanceRepository, type Tx } from "@pms/db";
import { notifyTeam } from "./notifications.js";
import { expenseFromIssue } from "./owners.js";

export type RepairSaved =
  | {
      ok: true;
      /** A bill for the owner was made of it now. */
      billed: boolean;
    }
  | { ok: false; code: "gone" | "billed" | "person" };

/**
 * One change of a repair (spec 08 §8.8). Whoever it is given to hears about it, and once it is done
 * its cost goes to the owner who pays for it: as an expense that somebody still approves (EXP-1).
 */
export async function updateRepair(
  deps: { clock: Clock; crypto: Crypto },
  tx: Tx,
  orgId: string,
  id: string,
  change: RepairChange,
  by: {
    userId: string;
    /** Their right is to the repairs they were given. */
    onlyOwn: boolean;
  },
): Promise<RepairSaved> {
  const now = deps.clock.now().toString();
  const repo = new DrizzleMaintenanceRepository(tx, orgId);
  const was = await repo.take(id);
  if (!was || (by.onlyOwn && was.assigneeId !== by.userId)) return { ok: false, code: "gone" };
  const next = changeRepair(was, change);
  // a bill that somebody has in front of them, or that is on a statement, does not change behind their back
  const asked = was.bill !== null && was.bill !== "rejected";
  if (asked && (next.costMinor !== was.costMinor || next.rebillToOwner !== was.rebillToOwner))
    return { ok: false, code: "billed" };
  const to = next.assigneeId === was.assigneeId ? null : next.assigneeId;
  if (to && !(await repo.people(now)).some((p) => p.id === to))
    return { ok: false, code: "person" };
  await repo.save(id, next, now);
  const billed =
    billsOwner(next) && (await expenseFromIssue(tx, orgId, deps.crypto, id, by.userId)) !== null;
  if (to && to !== by.userId)
    await notifyTeam(tx, orgId, now, {
      kind: "repair_given",
      to,
      propertyId: was.propertyId,
      params: { what: was.description.slice(0, 500) },
      path: "/maintenance",
      text: `A repair for you: ${was.description.slice(0, 200)}`,
      ref: { issueId: id },
      dedupeKey: `${id}:${to}:${now}`,
    });
  return { ok: true, billed };
}
