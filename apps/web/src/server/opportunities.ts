import {
  groupOpportunities,
  hiddenUntil,
  LocalDate,
  nightTotals,
  NIGHT_KINDS,
  opportunityVersion,
  stayOnMessage,
  totalsOf,
  type Opportunity,
  type OpportunityGroup,
  type OpportunityKind,
} from "@pms/core";
import {
  DrizzleOpportunityRepository,
  DrizzleReservationRepository,
  type GuestShortName,
  type OpportunityRecord,
} from "@pms/db";
import { findOpportunities, undoBulkOperation, type OpportunityScan } from "@pms/jobs";
import { writeReversibly } from "./ari";
import { container } from "./container";
import { HttpProblem } from "./errors";
import type { ActorCtx } from "./with-permission";

/**
 * Opportunities as the console and the API see them (spec 11 §11.8): what is worth doing now, one
 * press that does it, the way back, and what came of it. The finders are in @pms/core and the
 * search in @pms/jobs. Nothing is stored about an opportunity until somebody decides on it.
 */

/** Listings one press may change: more than this is no longer something a person looked at. */
export const DO_ALL = 25;
/** How far back "what came of it" counts. */
const CAME_DAYS = 90;
const DONE_SHOWN = 6;

const repoOf = (ctx: ActorCtx) => new DrizzleOpportunityRepository(ctx.tx, ctx.orgId);
const nowMs = async () => (await container()).clock.now().epochMilliseconds;

/** One press: everything it decided, and whether it still stands. */
export interface OpportunityPress {
  id: string;
  kind: OpportunityKind;
  decision: "done" | "hidden";
  at: string;
  undone: boolean;
  items: OpportunityRecord[];
}

export interface OpportunityView extends OpportunityScan {
  groups: OpportunityGroup[];
  /** What the free nights add up to, and how many they are. */
  free: { totals: OpportunityGroup["totals"]; nights: number };
  owed: { totals: OpportunityGroup["totals"]; guests: number };
  came: Array<{ currency: string; nights: number; minor: number }>;
  done: OpportunityPress[];
  /** The press the page is about to confirm. */
  press: OpportunityPress | null;
  /** By booking id; empty for somebody who may not read bookings. */
  guests: Map<string, GuestShortName>;
  /** May press the buttons, may add a price rule, may write to a guest. */
  canAct: boolean;
  canRule: boolean;
  canWrite: boolean;
}

function presses(records: readonly OpportunityRecord[]): OpportunityPress[] {
  const by = new Map<string, OpportunityRecord[]>();
  for (const r of records) by.set(r.decidedAt, [...(by.get(r.decidedAt) ?? []), r]);
  return [...by.values()].map((items) => ({
    id: items[0]!.id,
    kind: items[0]!.kind,
    decision: items[0]!.decision,
    at: items[0]!.decidedAt,
    undone: items.every((r) => r.undone),
    items,
  }));
}

const bookingOf = (o: Pick<Opportunity, "facts">): string[] =>
  o.facts.kind === "extend" || o.facts.kind === "unpaid" ? [o.facts.bookingId] : [];

export const scanFor = async (ctx: ActorCtx, propertyIds?: readonly string[]) =>
  findOpportunities(ctx.tx, ctx.orgId, (await container()).clock, propertyIds);

export async function opportunityView(ctx: ActorCtx, pressId?: string): Promise<OpportunityView> {
  const repo = repoOf(ctx);
  const scan = await scanFor(ctx);
  const all = scan.opportunities;
  const done = presses(await repo.done(DONE_SHOWN));
  const press = pressId ? (presses(await repo.press(pressId))[0] ?? null) : null;
  const came = await repo.came(new Date((await nowMs()) - CAME_DAYS * 86_400_000).toISOString());
  const about = [...all, ...done.flatMap((p) => p.items), ...(press?.items ?? [])];
  const reservations = new DrizzleReservationRepository(
    ctx.tx,
    ctx.orgId,
    (await container()).crypto,
  );
  const unpaid = all.filter((o) => o.kind === "unpaid");
  const nights = all.filter((o) => (NIGHT_KINDS as readonly string[]).includes(o.kind));
  return {
    ...scan,
    groups: groupOpportunities(all),
    free: { totals: nightTotals(all), nights: nights.reduce((n, o) => n + o.nights.length, 0) },
    owed: { totals: totalsOf(unpaid), guests: unpaid.length },
    came,
    done,
    press,
    guests: ctx.can("booking:read")
      ? await reservations.shortNames([...new Set(about.flatMap(bookingOf))])
      : new Map(),
    canAct: ctx.can("ari:bulk_execute"),
    canRule: ctx.can("yield_rule:create"),
    canWrite: ctx.can("message:send"),
  };
}

/** What a button sends: which opportunity, and what it looked like (`key@version`). */
export const seenAs = (o: Opportunity): string => `${o.key}@${opportunityVersion(o)}`;

/**
 * Do what the buttons say. Everything is found again first: an opportunity that no longer looks
 * the way the person saw it is left alone and counted in `changed`.
 */
export async function takeOpportunities(
  ctx: ActorCtx,
  seen: readonly string[],
  propertyIds?: readonly string[],
): Promise<{ id: string | null; done: Opportunity[]; operations: string[]; changed: number }> {
  const wanted = new Set(seen.slice(0, DO_ALL));
  const found = (await scanFor(ctx, propertyIds)).opportunities.filter(
    (o) => wanted.has(seenAs(o)) && o.changes.length > 0,
  );
  const items = [];
  for (const o of found) {
    const input = { kind: "opportunity", opportunity: o.kind, key: o.key };
    items.push({
      opportunity: o,
      operationId: await writeReversibly(ctx, o.propertyId, o.changes, "opportunity", input),
    });
  }
  const id = await repoOf(ctx).record("done", items, ctx.userId);
  return {
    id,
    done: found,
    operations: items.map((x) => x.operationId),
    changed: wanted.size - found.length,
  };
}

/** "Not now": gone from the page, for good or until it is worth another look. */
export async function hideOpportunity(
  ctx: ActorCtx,
  key: string,
  propertyId: string,
): Promise<string | null> {
  const scan = await scanFor(ctx, [propertyId]);
  const o = scan.opportunities.find((x) => x.key === key);
  if (!o) return null;
  const until = hiddenUntil(o.kind, scan.listings.get(propertyId)!.today);
  return repoOf(ctx).record("hidden", [{ opportunity: o, hiddenUntil: until }], ctx.userId);
}

const stayOnOf = async (ctx: ActorCtx, bookingId: string, propertyId: string) =>
  (await scanFor(ctx, [propertyId])).opportunities.find((o) => o.key === `extend:${bookingId}`);

/** The question to a guest who could stay longer, or null once the nights after are gone. */
export async function draftToStayOn(
  ctx: ActorCtx,
  i: { bookingId: string; propertyId: string; firstName: string; language: string | null },
): Promise<string | null> {
  const free = (await stayOnOf(ctx, i.bookingId, i.propertyId))?.nights;
  if (!free) return null;
  const until = LocalDate.parse(free.at(-1)!).plusDays(1).toString();
  return stayOnMessage({ ...i, nights: free.length, until });
}

/** The guest was asked to stay on: remember it, so nobody asks twice and the page can say what came of it. */
export async function askedToStayOn(
  ctx: ActorCtx,
  bookingId: string,
  propertyId: string,
): Promise<void> {
  const o = await stayOnOf(ctx, bookingId, propertyId);
  if (o) await repoOf(ctx).record("done", [{ opportunity: o }], ctx.userId);
}

/** Take one press back, with everything it wrote. What was undone on the calendar stays undone. */
export async function undoOpportunities(ctx: ActorCtx, id: string): Promise<void> {
  const repo = repoOf(ctx);
  if ((await repo.press(id)).length === 0)
    throw new HttpProblem(404, "not_found", "Nothing to undo");
  const at = await nowMs();
  for (const op of await repo.takeBack(id))
    await undoBulkOperation(ctx.tx, ctx.orgId, { ...op, userId: ctx.userId, nowMs: at });
}
