import { partProblem, type Clock, type PartProblem, type RoomTypePart } from "@pms/core";
import {
  availableAhead,
  listingToday,
  loadDoubleBookings,
  loadFamilies,
  lockInventory,
  writeParts,
  type DoubleBookingRow,
  type FamilyMember,
  type Tx,
} from "@pms/db";
import { recountAhead } from "./availability.js";

export interface CombineRequest {
  /** What is sold as a whole. */
  wholeId: string;
  /** Everything it is made of. Nothing: it is a place of its own again. */
  parts: ReadonlyArray<{ partId: string; units: number }>;
  by: string | null;
}

/** What the new link changes on one listing's calendar, from today on. */
export interface ListingChange extends FamilyMember {
  /** Nights nobody can book any more, because another listing sold the rooms. */
  closes: string[];
  opens: string[];
  /** Nights with fewer, or more, left to sell. */
  fewer: string[];
  more: string[];
}

export type CombineResult =
  | {
      ok: true;
      changes: ListingChange[];
      /** Stays that turn out to share a bed, which nobody could see before. */
      clashes: DoubleBookingRow[];
    }
  | { ok: false; problem: PartProblem | "unknown"; partId: string };

/**
 * Says what a place is made of, or that it is on its own again (spec 06 §6.2a), and counts every
 * night of all of them anew. Nothing is written when it cannot be: a part that is made of the
 * whole, or a whole that needs more rooms than exist.
 */
export async function combineListings(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  i: CombineRequest,
): Promise<CombineResult> {
  const asked = [i.wholeId, ...i.parts.map((p) => p.partId)];
  // what it is made of now is locked with it, so both sides of a link that ends are ours
  await lockInventory(tx, asked);
  const before = await loadFamilies(tx, asked);
  const known = new Map(before.members.map((m) => [m.id, m]));
  const missing = asked.find((id) => !known.has(id) || known.get(id)!.archived);
  if (missing) return { ok: false, problem: "unknown", partId: missing };

  const counts = new Map(before.members.map((m) => [m.id, m.count]));
  let links: RoomTypePart[] = before.parts.filter((p) => p.wholeId !== i.wholeId);
  for (const part of i.parts) {
    const candidate = { wholeId: i.wholeId, ...part };
    const problem = partProblem(links, candidate, counts);
    if (problem) return { ok: false, problem, partId: part.partId };
    links = [...links, candidate];
  }

  const today = (await listingToday(tx, known.get(i.wholeId)!.propertyId, deps.clock)).toString();
  const nowIso = deps.clock.now().toString();
  const nowMs = deps.clock.now().epochMilliseconds;
  const ids = before.members.map((m) => m.id);
  const free = await availableAhead(tx, ids, today);
  const seen = new Set((await loadDoubleBookings(tx, nowIso)).map((d) => d.key));
  await writeParts(tx, orgId, i.wholeId, i.parts, i.by);
  // one count per family: together they are one, apart they are several
  const counted = new Set<string>();
  for (const id of ids) {
    if (counted.has(id)) continue;
    const r = await recountAhead(tx, orgId, id, today, nowMs, "combined");
    for (const member of r.counted) counted.add(member);
  }
  const now = await availableAhead(tx, ids, today);

  const order = new Map(asked.map((id, at) => [id, at]));
  const changes = before.members
    .filter((m) => !m.archived)
    .map((m) => {
      const change: ListingChange = { ...m, closes: [], opens: [], fewer: [], more: [] };
      for (const [date, was] of free.get(m.id) ?? []) {
        const is = now.get(m.id)?.get(date) ?? was;
        if (is === was) continue;
        if (is === 0) change.closes.push(date);
        else if (was === 0) change.opens.push(date);
        else (is < was ? change.fewer : change.more).push(date);
      }
      return change;
    })
    .sort((a, b) => (order.get(a.id) ?? asked.length) - (order.get(b.id) ?? asked.length));
  return {
    ok: true,
    changes,
    clashes: (await loadDoubleBookings(tx, nowIso)).filter((d) => !seen.has(d.key)),
  };
}

/** Says "do not keep any of this" to the transaction around it. */
class OnlyLooking extends Error {}

/** The same, looked at before anybody decides: done for real, and taken back. */
export async function previewCombine(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  i: CombineRequest,
): Promise<CombineResult> {
  let result: CombineResult | undefined;
  try {
    await tx.transaction(async (inner) => {
      result = await combineListings(deps, inner, orgId, i);
      throw new OnlyLooking();
    });
  } catch (e) {
    if (!(e instanceof OnlyLooking)) throw e;
  }
  return result!;
}
