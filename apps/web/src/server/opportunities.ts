import {
  byText,
  groupOpportunities,
  guestLanguage,
  hiddenUntil,
  Id,
  LocalDate,
  opportunityVersion,
  stayOnMessage,
  withinReach,
  type CurrencyTotal,
  type Opportunity,
  type OpportunityFacts,
  type OpportunityKind,
} from "@pms/core";
import {
  DrizzleOpportunityRepository,
  DrizzleSmartPricingRepository,
  loadAllSharing,
  type OpportunityDone,
} from "@pms/db";
import { findOpportunities, type FoundOpportunities } from "@pms/jobs";
import { applyCellEdits, undoOperation } from "./ari";
import { container } from "./container";
import { HttpProblem } from "./errors";
import { messaging } from "./inbox";
import { guestsOf } from "./moves";
import { portfolioToday } from "./portfolio-day";
import { writeWithSecondThought } from "./today/guests";
import { pricesNeed } from "./today/prices";
import type { ActorCtx } from "./with-permission";

/**
 * Opportunities as the console and the API see them (spec 11 §11.8): what is worth doing now, one
 * press that does it, the way back, and what came of it. The finders are in @pms/core and the
 * search in @pms/jobs. Nothing is stored about an opportunity until somebody decides about it.
 */

/** Rows of a kind on the page; the rest comes up when these are done. */
const LISTED = 50;
/** How far back "what came of it" counts. */
const CAME_DAYS = 90;
const PRESSES_SHOWN = 6;

const repoOf = (ctx: ActorCtx) => new DrizzleOpportunityRepository(ctx.tx, ctx.orgId);

/** What a button sends: which opportunity, and what it looked like. */
export const seenAs = (o: Opportunity): string => `${o.key}@${opportunityVersion(o)}`;

/** One opportunity as a page shows it. */
export interface Spotted {
  seen: string;
  key: string;
  kind: OpportunityKind;
  propertyId: string;
  /** The listing, and the room type where it has several. */
  place: string;
  room: string | null;
  currency: string;
  nights: string[];
  amountMinor: number;
  facts: OpportunityFacts;
  /** Who could stay on, and the question to them; null where no message would reach them. */
  guest: { first: string; short: string; ask: { body: string; language: string } | null } | null;
}

export interface SpottedGroup {
  kind: OpportunityKind;
  items: Spotted[];
  /** With the ones that are not listed. */
  count: number;
  places: number;
  nights: number;
  totals: CurrencyTotal[];
}

/** One press and what came of it. */
export interface PressView {
  id: string;
  kind: OpportunityKind;
  at: string;
  /** The listing, when it was one. */
  place: string | null;
  places: number;
  /** Who was asked to stay on. */
  guest: string | null;
  nights: number;
  soldNights: number;
  sold: CurrencyTotal[];
  /** On the calendar, while one of its nights is still ahead. */
  canUndo: boolean;
  /** The question to a guest that has not left yet. */
  waiting: { threadId: string; propertyId: string; messageId: string } | null;
}

/** What is decided on another page, so that this one need not repeat it (OPP-1). */
export interface PricesElsewhere {
  /** Better prices that wait for a yes, and what they add when they all sell. */
  tips: { nights: number; more: CurrencyTotal[] };
  /** Listings that smart pricing does not look after. */
  off: number;
  /** Free nights of the coming week: Today has a price for each. */
  empty: number;
}

export interface OpportunityView {
  /** ISO instant, UTC: when the page was drawn. */
  now: string;
  listings: number;
  groups: SpottedGroup[];
  /** What the free nights add up to. */
  within: { totals: CurrencyTotal[]; nights: number };
  came: Array<CurrencyTotal & { nights: number }>;
  done: PressView[];
  prices: PricesElsewhere | null;
  can: { change: boolean; write: boolean; connect: boolean };
}

/** What may not be read is not brought up: a guest who leaves, a channel that is missing. */
const NEEDS = { extend: "booking:read", channel_missing: "channel:read" } as const;
function readable(ctx: ActorCtx, o: Pick<Opportunity, "kind" | "propertyId">): boolean {
  const right = o.kind in NEEDS ? NEEDS[o.kind as keyof typeof NEEDS] : null;
  return right === null || ctx.can(right, { kind: "property", id: o.propertyId });
}

export async function scanFor(
  ctx: ActorCtx,
  propertyIds?: readonly string[],
): Promise<FoundOpportunities> {
  const found = await findOpportunities(ctx.tx, ctx.orgId, (await container()).clock, propertyIds);
  return { ...found, opportunities: found.opportunities.filter((o) => readable(ctx, o)) };
}

const nightsOf = (all: ReadonlyArray<{ nights: readonly unknown[] }>): number =>
  all.reduce((n, o) => n + o.nights.length, 0);

/** The question to every guest who could stay on, in their own language. */
export async function questions(
  ctx: ActorCtx,
  items: readonly Opportunity[],
): Promise<Map<string, NonNullable<Spotted["guest"]>>> {
  const leaving = items.flatMap((o) =>
    o.facts.kind === "extend" ? [{ id: o.facts.bookingId, nights: o.nights }] : [],
  );
  const ids = leaving.map((l) => l.id);
  const names = await guestsOf(ctx, ids);
  const readers = await repoOf(ctx).readers(ids);
  return new Map(
    leaving.map(({ id, nights }) => {
      const { first, short } = names.get(id) ?? { first: "", short: "" };
      const reader = readers.get(id);
      const until = LocalDate.parse(nights.at(-1)!).plusDays(1).toString();
      const language = guestLanguage(reader?.language);
      const body = stayOnMessage({ firstName: first, nights: nights.length, until, language });
      return [id, { first, short, ask: reader?.reachable ? { body, language } : null }];
    }),
  );
}

/** What is worth doing, kind by kind, and what the free nights add up to. */
export async function opportunityGroups(
  ctx: ActorCtx,
): Promise<Pick<OpportunityView, "listings" | "groups" | "within">> {
  const scan = await scanFor(ctx);
  const { parts } = await loadAllSharing(ctx.tx);
  const groups = groupOpportunities(scan.opportunities, parts);
  const shown = groups.flatMap((g) => g.items.slice(0, LISTED));
  const guests = await questions(ctx, shown);
  const spotted = (o: Opportunity): Spotted => ({
    seen: seenAs(o),
    key: o.key,
    kind: o.kind,
    propertyId: o.propertyId,
    place: scan.listings.get(o.propertyId)!.title,
    room: (o.roomTypeId && scan.roomTypes.get(o.roomTypeId)) ?? null,
    currency: o.currency,
    nights: o.nights,
    amountMinor: o.amountMinor,
    facts: o.facts,
    guest: o.facts.kind === "extend" ? guests.get(o.facts.bookingId)! : null,
  });
  return {
    listings: scan.listings.size,
    groups: groups.map((g) => ({
      kind: g.kind,
      items: g.items.slice(0, LISTED).map(spotted),
      count: g.items.length,
      places: new Set(g.items.map((o) => o.propertyId)).size,
      nights: nightsOf(g.items),
      totals: g.totals,
    })),
    within: withinReach(scan.opportunities, parts),
  };
}

export async function opportunityView(ctx: ActorCtx): Promise<OpportunityView> {
  const nowMs = (await container()).clock.now().epochMilliseconds;
  const since = new Date(nowMs - CAME_DAYS * 86_400_000).toISOString();
  return {
    now: new Date(nowMs).toISOString(),
    ...(await opportunityGroups(ctx)),
    came: (await repoOf(ctx).came(since)).map(({ minor, ...c }) => ({ ...c, amountMinor: minor })),
    done: await pressesOf(ctx),
    prices: ctx.can("yield_rule:read") ? await pricesElsewhere(ctx) : null,
    can: {
      change: ctx.can("ari:update_restriction"),
      write: ctx.can("message:send"),
      connect: ctx.can("channel:create"),
    },
  };
}

/** The latest presses, newest first. */
async function pressesOf(ctx: ActorCtx): Promise<PressView[]> {
  const today = await portfolioToday(ctx);
  const presses = new Map<string, OpportunityDone[]>();
  for (const d of await repoOf(ctx).done(PRESSES_SHOWN))
    if (readable(ctx, d)) presses.set(d.pressId, [...(presses.get(d.pressId) ?? []), d]);
  const all = [...presses.values()];
  const guests = await guestsOf(
    ctx,
    all.map(([d]) => d!.bookingId),
  );
  return all.map((items) => {
    const [first] = items as [OpportunityDone, ...OpportunityDone[]];
    const places = new Set(items.map((d) => d.propertyId)).size;
    const sold = new Map<string, number>();
    for (const d of items) sold.set(d.currency, (sold.get(d.currency) ?? 0) + d.soldMinor);
    return {
      id: first.pressId,
      kind: first.kind,
      at: first.at,
      place: places === 1 ? first.propertyTitle : null,
      places,
      guest: first.bookingId && (guests.get(first.bookingId)?.short ?? ""),
      nights: nightsOf(items),
      soldNights: items.reduce((n, d) => n + d.soldNights, 0),
      sold: [...sold].map(([currency, amountMinor]) => ({ currency, amountMinor })),
      canUndo: items.some((d) => d.operationId !== null && d.nights.some((n) => n >= today)),
      waiting: first.waiting && { ...first.waiting, propertyId: first.propertyId },
    };
  });
}

/** Prices are smart pricing's: how many wait there, and what the coming week still has free. */
async function pricesElsewhere(ctx: ActorCtx): Promise<PricesElsewhere> {
  const repo = new DrizzleSmartPricingRepository(ctx.tx, ctx.orgId);
  const plans = await repo.plans();
  const totals = await repo.totals((await container()).clock.now().toString());
  const more = new Map<string, number>();
  let nights = 0;
  for (const p of plans) {
    const waiting = p.settings.mode === "suggest" ? totals.get(p.ratePlanId) : undefined;
    if (!waiting?.open) continue;
    nights += waiting.open;
    if (waiting.openValueMinor > 0)
      more.set(p.currency, (more.get(p.currency) ?? 0) + waiting.openValueMinor);
  }
  const off = plans.filter((p) => p.settings.mode === "off").map((p) => p.propertyId);
  return {
    tips: { nights, more: [...more].map(([currency, amountMinor]) => ({ currency, amountMinor })) },
    off: new Set(off).size,
    empty: (await pricesNeed(ctx, await portfolioToday(ctx))).nights,
  };
}

// ---- a press -------------------------------------------------------------------------------------

export interface Taken {
  /** Takes everything back that this press wrote; null when it wrote nothing. */
  press: string | null;
  kind: OpportunityKind | null;
  done: number;
  nights: number;
  places: number;
  /** Had changed since somebody looked, and was left alone. */
  changed: number;
  /** The operations on the calendar, one per opportunity. */
  undoIds: string[];
}

/**
 * Do what the buttons say. Everything is found again first: an opportunity that no longer looks the
 * way the person saw it is left alone and counted in `changed`.
 */
export async function takeOpportunities(
  ctx: ActorCtx,
  seen: readonly string[],
  propertyIds?: readonly string[],
): Promise<Taken> {
  const wanted = new Set(seen);
  const found = (await scanFor(ctx, propertyIds)).opportunities.filter(
    (o) => o.changes.length > 0 && wanted.has(seenAs(o)),
  );
  // one order for everybody: two people who press at once wait for each other, never in a circle
  found.sort((a, b) => byText(a.propertyId, b.propertyId) || byText(a.key, b.key));
  const items: Array<{ opportunity: Opportunity; operationId: string }> = [];
  for (const o of found) {
    const { undoId } = await applyCellEdits(ctx, o.propertyId, o.changes, "opportunity", {
      kind: "opportunity",
      opportunity: o.kind,
      key: o.key,
    });
    // null: somebody changed one of its nights this very second
    if (undoId) items.push({ opportunity: o, operationId: undoId });
  }
  const press = Id.next();
  await repoOf(ctx).record({ id: press, decision: "done", by: ctx.userId }, items);
  const done = items.map((x) => x.opportunity);
  return {
    press: done.length > 0 ? press : null,
    kind: done[0]?.kind ?? null,
    done: done.length,
    nights: nightsOf(done),
    places: new Set(done.map((o) => o.propertyId)).size,
    changed: wanted.size - done.length,
    undoIds: items.map((x) => x.operationId),
  };
}

/** "Not now": gone for good, or until it is worth another look. Null when it was gone already. */
export async function hideOpportunity(
  ctx: ActorCtx,
  { key, propertyId }: { key: string; propertyId: string },
): Promise<{ press: string; until: string | null } | null> {
  const scan = await scanFor(ctx, [propertyId]);
  const o = scan.opportunities.find((x) => x.key === key);
  if (!o) return null;
  const until = hiddenUntil(o.kind, scan.listings.get(propertyId)!.today);
  const press = Id.next();
  await repoOf(ctx).record({ id: press, decision: "hidden", by: ctx.userId }, [
    { opportunity: o, hiddenUntil: until },
  ]);
  return { press, until };
}

/**
 * Take one press back: what it wrote on the calendar, or what it hid. `kept` counts nights that
 * somebody has decided about since, which stay as they are.
 */
export async function undoPress(ctx: ActorCtx, press: string): Promise<{ kept: number }> {
  const repo = repoOf(ctx);
  const written = await repo.written(press);
  let kept = 0;
  for (const w of written) kept += (await undoOperation(ctx, w.operationId, w.propertyId)).kept;
  if (written.length + (await repo.unhide(press)) === 0)
    throw new HttpProblem(409, "already_undone", "This has been taken back already");
  return { kept };
}

/** Remember that a guest was asked to stay on: nobody asks twice, and the page can say what came of it. */
const rememberAsked = (ctx: ActorCtx, opportunity: Opportunity, messageId: string) =>
  repoOf(ctx).record({ id: Id.next(), decision: "done", by: ctx.userId }, [
    { opportunity, messageId },
  ]);

async function stayOnOf(
  ctx: ActorCtx,
  bookingId: string,
  propertyId: string,
): Promise<Opportunity | undefined> {
  await repoOf(ctx).holdStay(bookingId);
  return (await scanFor(ctx, [propertyId])).opportunities.find(
    (o) => o.key === `extend:${bookingId}`,
  );
}

/**
 * Ask a guest to stay on, in the words somebody has read. Null when the nights after the stay are
 * gone, or a colleague has just asked: then nobody writes anything.
 */
export async function askToStayOn(
  ctx: ActorCtx,
  i: { bookingId: string; propertyId: string; body: string },
): Promise<{ threadId: string; messageId: string } | null> {
  const o = await stayOnOf(ctx, i.bookingId, i.propertyId);
  if (!o) return null;
  const threadId = await (await messaging(ctx)).ensureThreadForBooking(i.bookingId);
  const { messageId } = await writeWithSecondThought(ctx, threadId, i.body);
  await rememberAsked(ctx, o, messageId);
  return { threadId, messageId };
}

/** The same for a message that went another way: an assistant's, through `send_message`. */
export async function askedToStayOn(
  ctx: ActorCtx,
  i: { bookingId: string; propertyId: string; messageId: string },
): Promise<void> {
  const o = await stayOnOf(ctx, i.bookingId, i.propertyId);
  if (o) await rememberAsked(ctx, o, i.messageId);
}
