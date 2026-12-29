import { LocalDate, type RoomTypePart } from "@pms/core";
import { combinables, loadAllSharing, nightsTaken, type Combinable } from "@pms/db";
import { combineListings, previewCombine, type CombineResult } from "@pms/jobs";
import { container } from "./container";
import { clashesOf, type Clash } from "./moves";
import { portfolioToday } from "./portfolio-day";
import type { ActorCtx } from "./with-permission";

/**
 * Listings that are the same rooms, as the console and the API see them (spec 06 §6.2a). What a
 * link does to the calendars is in @pms/jobs; here is what somebody may link, and what is worth
 * knowing about the links there are.
 */

/** How far ahead the list says how often the others close a listing. */
export const NIGHTS_AHEAD = 90;

export interface CombinedPlace extends Combinable {
  /** How many of it one of the whole takes; 1 for the whole itself. */
  units: number;
  /** Nights in the next `NIGHTS_AHEAD` with fewer to sell because another listing sold the rooms. */
  taken: number;
}

export interface Combination {
  whole: CombinedPlace;
  parts: CombinedPlace[];
  /** The person may change every listing in it: a link opens and closes all of them. */
  canChange: boolean;
}

export interface CombinedListings {
  combinations: Combination[];
  /** Listings at one address that nobody has linked, the largest first. */
  sameAddress: Combinable[][];
  /** Double bookings among listings that share rooms. */
  clashes: Clash[];
  canCreate: boolean;
}

const mayChange = (ctx: ActorCtx, p: Pick<Combinable, "propertyId">): boolean =>
  ctx.can("room_type:update", { kind: "property", id: p.propertyId });

export async function combinedListings(ctx: ActorCtx): Promise<CombinedListings> {
  const places = await combinables(ctx.tx);
  const shared = await loadAllSharing(ctx.tx);
  const byId = new Map(places.map((p) => [p.id, p]));
  const today = LocalDate.parse(await portfolioToday(ctx));
  const taken = await nightsTaken(
    ctx.tx,
    shared.members.map((m) => m.id),
    today.toString(),
    today.plusDays(NIGHTS_AHEAD - 1).toString(),
  );
  const place = (id: string, units: number): CombinedPlace | null => {
    const p = byId.get(id);
    return p ? { ...p, units, taken: taken.get(id) ?? 0 } : null;
  };
  const wholes = [...new Set(shared.parts.map((p) => p.wholeId))];
  const linked = new Set(shared.members.map((m) => m.id));
  return {
    combinations: wholes
      .flatMap((id) => {
        const whole = place(id, 1);
        const parts = shared.parts
          .filter((p) => p.wholeId === id)
          .flatMap((p) => place(p.partId, p.units) ?? []);
        return whole
          ? [{ whole, parts, canChange: [whole, ...parts].every((p) => mayChange(ctx, p)) }]
          : [];
      })
      .sort((a, b) => a.whole.propertyTitle.localeCompare(b.whole.propertyTitle)),
    sameAddress: atOneAddress(places.filter((p) => mayChange(ctx, p))).filter((g) =>
      g.some((p) => !linked.has(p.id)),
    ),
    clashes: (await clashesOf(ctx)).filter((c) => c.stays.some((s) => linked.has(s.roomTypeId))),
    canCreate: places.filter((p) => mayChange(ctx, p)).length > 1,
  };
}

/** Houses with more than one listing, each group with the largest first: that may be the whole. */
function atOneAddress(places: readonly Combinable[]): Combinable[][] {
  const groups = new Map<string, Combinable[]>();
  // the room types of one hotel share an address for a better reason than being the same rooms
  for (const p of places)
    if (p.address && p.propertyKind === "single_unit")
      groups.set(p.address, [...(groups.get(p.address) ?? []), p]);
  return [...groups.values()]
    .filter((g) => g.length > 1)
    .map((g) => g.sort((a, b) => b.sleeps - a.sleeps || a.title.localeCompare(b.title)));
}

export interface CombineForm {
  places: Combinable[];
  /** Everything that is linked, so that the form can start from it. */
  parts: RoomTypePart[];
}

/** What somebody can choose from, and what is chosen now. */
export async function combineForm(ctx: ActorCtx): Promise<CombineForm> {
  return {
    places: (await combinables(ctx.tx)).filter((p) => mayChange(ctx, p)),
    parts: (await loadAllSharing(ctx.tx)).parts,
  };
}

export interface CombineInput {
  wholeId: string;
  parts: ReadonlyArray<{ partId: string; units: number }>;
}

/**
 * Links or unlinks for the person asking, or shows what it would do. Every listing it touches must
 * be theirs to change, the ones it lets go of included.
 */
export async function combineFor(
  ctx: ActorCtx,
  i: CombineInput,
  o: { dryRun: boolean },
): Promise<CombineResult> {
  const { places, parts } = await combineForm(ctx);
  const mine = new Set(places.map((p) => p.id));
  const now = parts.filter((p) => p.wholeId === i.wholeId).map((p) => p.partId);
  const foreign = [i.wholeId, ...i.parts.map((p) => p.partId), ...now].find((id) => !mine.has(id));
  if (foreign) return { ok: false, problem: "unknown", partId: foreign };
  const { clock } = await container();
  return (o.dryRun ? previewCombine : combineListings)({ clock }, ctx.tx, ctx.orgId, {
    ...i,
    by: ctx.userId,
  });
}
