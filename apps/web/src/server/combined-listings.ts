import {
  addressLine,
  combineProblem,
  DEFAULT_HORIZON_DAYS,
  LocalDate,
  type CombineProblem,
  type Part,
} from "@pms/core";
import { combinedParts, listingRooms, rawRows, saveCombinedParts, sql } from "@pms/db";
import {
  findDoubleBookings,
  ifCombined,
  listingNames,
  recomputeAvailability,
  replanProperty,
  watchDoubleBookingsIn,
} from "@pms/jobs";
import { container } from "./container";
import { HttpProblem, notFound } from "./errors";
import type { ActorCtx } from "./with-permission";

/**
 * Combined listings (spec 06 §6.7b; persona: the owner of a house that is sold whole and by the
 * floor, and the small hotel whose family suite is two rooms): what is made of what, and what
 * a change would do to the calendar, before it is made.
 */

/** A listing as the picker shows it. */
export interface ListingChoice {
  id: string;
  propertyId: string;
  title: string;
  /** Street and town, to tell two flats apart and to see which are in one house. */
  address: string;
  city: string;
  sleeps: number;
  rooms: number;
}

export interface CombinedPart extends ListingChoice {
  /** Rooms of this listing that one stay in the whole takes. */
  needs: number;
}

export interface CombinedListing {
  whole: ListingChoice;
  parts: CombinedPart[];
}

export interface CombinedListingsView {
  combined: CombinedListing[];
  listings: ListingChoice[];
}

/** Consecutive nights, first and last. */
export interface Span {
  from: string;
  to: string;
}

export interface CombinedPreview {
  problem: CombineProblem | null;
  /** What the calendar would say the moment it is saved. */
  changes: Array<{ listingId: string; title: string; closes: Span[]; opens: Span[] }>;
  /** Stays that want the same beds already: they would be on the double bookings page. */
  clashes: Array<{ title: string; from: string; to: string; stays: number }>;
}

export interface CombinedInput {
  wholeId: string;
  /** Empty: the listing is sold on its own again. */
  parts: Array<{ partId: string; needs: number }>;
}

async function choices(ctx: ActorCtx): Promise<ListingChoice[]> {
  const rows = await rawRows<{
    id: string;
    property_id: string;
    address: Record<string, string> | null;
    sleeps: number;
    rooms: number;
  }>(
    ctx.tx,
    sql`select rt.id, rt.property_id, p.address, rt.max_occupancy as sleeps, rt.count_of_rooms as rooms
          from room_type rt join property p on p.id = rt.property_id
          where rt.archived_at is null and p.archived_at is null and p.state <> 'archived'
          order by p.title, p.id, rt.title, rt.id`,
  );
  const names = await listingNames(
    ctx.tx,
    rows.map((r) => r.id),
  );
  return rows.map((r) => ({
    id: r.id,
    propertyId: r.property_id,
    title: names.get(r.id)?.title ?? "",
    address: addressLine(r.address),
    city: r.address?.city?.trim() ?? "",
    sleeps: r.sleeps,
    rooms: r.rooms,
  }));
}

export async function combinedListingsView(ctx: ActorCtx): Promise<CombinedListingsView> {
  const listings = await choices(ctx);
  const byId = new Map(listings.map((l) => [l.id, l]));
  const wholes = new Map<string, CombinedPart[]>();
  for (const p of await combinedParts(ctx.tx)) {
    const part = byId.get(p.partId);
    if (part)
      wholes.set(p.wholeId, [...(wholes.get(p.wholeId) ?? []), { ...part, needs: p.needs }]);
  }
  return {
    listings,
    // in the order of the listings, so that nothing jumps around after a change
    combined: listings.flatMap((whole) => {
      const parts = wholes.get(whole.id);
      return parts ? [{ whole, parts: [...parts].sort((a, b) => b.sleeps - a.sleeps) }] : [];
    }),
  };
}

const spans = (dates: readonly string[]): Span[] => {
  const out: Span[] = [];
  for (const d of dates) {
    const last = out.at(-1);
    if (last && LocalDate.parse(last.to).plusDays(1).toString() === d) last.to = d;
    else out.push({ from: d, to: d });
  }
  return out;
};

/** Every combination there would be after the change, and what is wrong with it. */
async function after(
  ctx: ActorCtx,
  i: CombinedInput,
): Promise<{ before: Part[]; parts: Part[]; problem: CombineProblem | null; today: string }> {
  const before = await combinedParts(ctx.tx);
  const rooms = await listingRooms(ctx.tx, [i.wholeId, ...i.parts.map((p) => p.partId)]);
  const whole = rooms.get(i.wholeId);
  if (!whole) throw notFound();
  const others = before.filter((p) => p.wholeId !== i.wholeId);
  return {
    before,
    // where the house is
    today: (await container()).clock.today(whole.timezone).toString(),
    parts: [...others, ...i.parts.map((p) => ({ wholeId: i.wholeId, ...p }))],
    problem: combineProblem(
      i.wholeId,
      i.parts,
      others,
      new Map([...rooms].map(([id, r]) => [id, r.rooms])),
    ),
  };
}

/** What would close, what would open and who is booked twice already. Saves nothing. */
export async function previewCombined(ctx: ActorCtx, i: CombinedInput): Promise<CombinedPreview> {
  const c = await container();
  const { before, parts, problem, today } = await after(ctx, i);
  // taking a combination apart is always possible
  if (problem !== null && problem !== "nothing") return { problem, changes: [], clashes: [] };
  const changed = await ifCombined(ctx.tx, {
    around: around(before, i),
    parts,
    from: today,
    to: horizon(today),
    nowIso: c.clock.now().toString(),
  });
  const now = new Set(
    (await findDoubleBookings(ctx.tx, ctx.orgId, c.crypto, c.clock)).map((d) => d.key),
  );
  const fresh = (await findDoubleBookings(ctx.tx, ctx.orgId, c.crypto, c.clock, parts)).filter(
    (d) => !now.has(d.key),
  );
  const names = await listingNames(ctx.tx, [
    ...new Set([...changed.map((x) => x.listingId), ...fresh.map((d) => d.listingId)]),
  ]);
  const title = (id: string) => names.get(id)?.title ?? "";
  return {
    problem,
    changes: changed.map((x) => ({
      listingId: x.listingId,
      title: title(x.listingId),
      closes: spans(x.closes),
      opens: spans(x.opens),
    })),
    clashes: fresh.map((d) => ({
      title: title(d.listingId),
      from: d.from,
      to: d.to,
      stays: d.claims.length,
    })),
  };
}

const horizon = (today: string): string =>
  LocalDate.parse(today).plusDays(DEFAULT_HORIZON_DAYS).toString();

/** The whole moves its new parts; a part that is left out has to be worked out on its own. */
const around = (before: readonly Part[], i: CombinedInput): string[] => [
  i.wholeId,
  ...before
    .filter((p) => p.wholeId === i.wholeId && !i.parts.some((x) => x.partId === p.partId))
    .map((p) => p.partId),
];

/**
 * Combines listings, or takes them apart when no parts are left. The nights of every listing
 * it touches are worked out again in the same transaction and pushed to the channels.
 */
export async function saveCombined(ctx: ActorCtx, i: CombinedInput): Promise<{ found: number }> {
  const c = await container();
  const { before, problem, today } = await after(ctx, i);
  if (problem !== null && problem !== "nothing")
    throw new HttpProblem(422, `combine_${problem}`, "These listings cannot be combined like this");
  await saveCombinedParts(ctx.tx, ctx.orgId, i.wholeId, i.parts, ctx.userId);
  const touched = around(before, i);
  const homes = await listingRooms(ctx.tx, touched);
  for (const id of touched) {
    const home = homes.get(id);
    if (home)
      await recomputeAvailability(
        ctx.tx,
        ctx.orgId,
        home.propertyId,
        id,
        today,
        horizon(today),
        c.clock.now().epochMilliseconds,
        "combined_listing",
      );
  }
  const deps = { db: c.db.db, clock: c.clock, crypto: c.crypto, lock: c.lock, log: c.log };
  // who arrives in the same rooms decides by when they have to be clean
  const all = await listingRooms(ctx.tx, [
    ...new Set([
      i.wholeId,
      ...i.parts.map((p) => p.partId),
      ...before.filter((p) => p.wholeId === i.wholeId).map((p) => p.partId),
    ]),
  ]);
  for (const id of new Set([...all.values()].map((l) => l.propertyId)))
    await replanProperty(deps, ctx.tx, ctx.orgId, id);
  // stays that already want the same beds are found now, not at the next booking
  const { told } = await watchDoubleBookingsIn(deps, ctx.tx, ctx.orgId);
  return { found: told };
}
