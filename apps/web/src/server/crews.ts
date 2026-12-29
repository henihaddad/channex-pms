import {
  checklistItems,
  cleaningHabits,
  coveredTowns,
  Id,
  parseCleaningHabits,
  townsWithoutCrew,
  type Checklist,
  type CleaningHabits,
  type Id as IdT,
} from "@pms/core";
import {
  DrizzleCleaningRepository,
  DrizzleOperationsRepository,
  enqueueOutbox,
  rawRows,
  sql,
  type FollowedRegular,
} from "@pms/db";
import { container } from "./container";
import { notFound } from "./errors";
import { rightsOf } from "./rights";
import { replanProperty } from "./rooms";
import { whoCleans, withMe } from "./today/cleans";
import type { Person } from "./today/week";
import type { ActorCtx } from "./with-permission";

/** The kinds of clean a list can be written for; one after a stay does for every whole clean. */
export const LIST_KINDS = ["changeover", "mid_stay", "deep", "inspection"] as const;

export interface CrewView {
  id: string;
  name: string;
  /** The towns it works in; null for everywhere. */
  towns: string[] | null;
  people: Person[];
}
export interface CrewsPage {
  crews: CrewView[];
  /** Whoever cleans and is in no crew. */
  alone: Person[];
  /** Where those are suggested besides the places they know: null for everywhere. */
  aloneIn: string[] | null;
  /** Everybody whose role lets them finish a clean: who can be put in a crew. */
  candidates: Person[];
  /** Who can be the one who cleans a place regularly: whoever cleans, then the one looking. */
  regulars: Person[];
  me: string;
  /** The towns there are places in. */
  towns: string[];
  habits: Awaited<ReturnType<DrizzleCleaningRepository["habits"]>>;
  checklists: Checklist[];
  can: { crews: boolean; lists: boolean; invite: boolean };
}

const ops = (ctx: ActorCtx) => new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
const cleaning = (ctx: ActorCtx) => new DrizzleCleaningRepository(ctx.tx, ctx.orgId);

/** Who cleans, how, and what they tick off (spec 08 §8.6, §8.7). Persona: ops_coordinator. */
export async function crewsPage(ctx: ActorCtx): Promise<CrewsPage> {
  const may = await rightsOf(ctx);
  const repo = ops(ctx);
  const towns = await repo.towns();
  const crews = await repo.listCrews();
  const areas = crews.map((c) => coveredTowns(c.serviceArea, towns));
  const inOne = new Set(crews.flatMap((c) => c.members.map((m) => m.userId)));
  const cleaners = await repo.cleaners();
  return {
    crews: crews.map((c, i) => ({
      id: c.id,
      name: c.name,
      towns: areas[i] ?? null,
      people: c.members.map((m) => ({ id: m.userId, name: m.name })),
    })),
    alone: cleaners.filter((p) => !inOne.has(p.id)),
    // a crew without people covers nothing: nobody of it can be asked
    aloneIn: townsWithoutCrew(
      areas.filter((_, i) => crews[i]!.members.length > 0),
      towns,
    ),
    candidates: await repo.whoMayClean(),
    regulars: may("turnover:assign") ? await withMe(ctx, whoCleans(crews, cleaners)) : cleaners,
    me: ctx.userId,
    towns,
    habits: await cleaning(ctx).habits(),
    checklists: await cleaning(ctx).checklists(),
    can: {
      crews: may("turnover:assign"),
      lists: may("checklist:manage"),
      invite: may("member:invite"),
    },
  };
}

export async function addCrew(ctx: ActorCtx, name: string): Promise<{ crewId: string }> {
  const crewId = Id.next();
  await ops(ctx).insertCrew({ id: crewId, name });
  return { crewId };
}

export interface CrewChange {
  crewId: string;
  name?: string | undefined;
  /** None: everywhere. */
  towns?: string[] | undefined;
  /** Gone, or back again. */
  away?: boolean | undefined;
}
export async function changeCrew(ctx: ActorCtx, i: CrewChange): Promise<void> {
  const repo = ops(ctx);
  if (i.name !== undefined) await repo.renameCrew(i.crewId, i.name);
  if (i.towns) await repo.setCrewArea(i.crewId, i.towns.length > 0 ? i.towns.join(", ") : null);
  if (i.away !== undefined) await repo.putCrewAway(i.crewId, i.away);
}

export async function crewMember(
  ctx: ActorCtx,
  i: { crewId: string; userId: string; in: boolean },
): Promise<void> {
  const repo = ops(ctx);
  if (!i.in) return repo.dropCrewMember(i.crewId, i.userId);
  // a crew that is gone, or somebody who left the team in the meantime
  const known =
    (await repo.listCrews()).some((c) => c.id === i.crewId) &&
    (await repo.whoMayClean()).some((p) => p.id === i.userId);
  if (!known) throw notFound();
  await repo.addCrewMember(i.crewId, i.userId);
}

/** A place of this customer, or there is none by that id. */
async function placeOf(ctx: ActorCtx, propertyId: string): Promise<void> {
  const [p] = await rawRows<{ id: string }>(
    ctx.tx,
    sql`select id from property where id = ${propertyId} and org_id = ${ctx.orgId}`,
  );
  if (!p) throw notFound();
}

/** Say who cleans where, and let the cleans to come follow (CLN-2). */
async function following(
  ctx: ActorCtx,
  propertyId: string | null,
  change: (repo: DrizzleCleaningRepository) => Promise<void>,
): Promise<FollowedRegular> {
  const repo = cleaning(ctx);
  const before = await repo.regulars(propertyId);
  await change(repo);
  return repo.followRegular(before, (await container()).clock.now().toString());
}
/** Only somebody whose role lets them finish a clean can do it regularly. */
async function mayClean(ctx: ActorCtx, userId: string): Promise<void> {
  if (!(await ops(ctx).whoMayClean()).some((p) => p.id === userId)) throw notFound();
}

/** Where one person cleans regularly: at all places, also at those that come later, or at just these. */
export async function cleansAt(
  ctx: ActorCtx,
  userId: string,
  at: "all" | readonly string[],
): Promise<FollowedRegular> {
  await mayClean(ctx, userId);
  return following(ctx, null, (repo) => repo.cleansAt(userId, at));
}

/**
 * How long cleans take, how often guests of a long stay get one, and who cleans there regularly: at
 * one place, planned again at once, or everywhere (null), planned again by the worker.
 */
export async function saveHabits(
  ctx: ActorCtx,
  propertyId: string | null,
  said: Partial<CleaningHabits>,
): Promise<FollowedRegular> {
  if (propertyId !== null) await placeOf(ctx, propertyId);
  const habits = parseCleaningHabits(said);
  if (habits.who) await mayClean(ctx, habits.who);
  const followed = await following(ctx, propertyId, (repo) => repo.setHabits(propertyId, habits));
  if (propertyId !== null) await replanProperty(ctx, propertyId);
  else await planEverywhere(ctx);
  return followed;
}
/** Say who cleans one place regularly (null: nobody), and nothing else about it. */
export async function regularlyThere(
  ctx: ActorCtx,
  propertyId: string,
  who: string | null,
): Promise<FollowedRegular & { place: string; before: string | null }> {
  const { all, places } = await cleaning(ctx).habits();
  const place = places.find((p) => p.propertyId === propertyId);
  if (!place) throw notFound();
  const before = cleaningHabits(all, place.own).who;
  const followed = await saveHabits(ctx, propertyId, { ...place.own, who });
  return { ...followed, place: place.title, before };
}
async function planEverywhere(ctx: ActorCtx): Promise<void> {
  await enqueueOutbox(ctx.tx, {
    type: "cleaning.plan",
    orgId: ctx.orgId as IdT,
    aggregate: { kind: "organization", id: ctx.orgId as IdT },
    payload: {},
    occurredAt: (await container()).clock.now().toString(),
    dedupeKey: `cleaning.plan:${Id.next()}`,
  });
}

export interface ListInput {
  taskType: string;
  /** Null: at every place. */
  propertyId: string | null;
  rows: Array<{ key?: string | undefined; label: string; requiresPhoto: boolean }>;
}
export async function saveList(ctx: ActorCtx, i: ListInput): Promise<void> {
  if (i.propertyId !== null) await placeOf(ctx, i.propertyId);
  await cleaning(ctx).saveChecklist({
    taskType: i.taskType,
    propertyId: i.propertyId,
    items: checklistItems(i.rows),
  });
}
