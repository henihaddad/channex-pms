import { getTranslations } from "next-intl/server";
import {
  Id,
  repairAfter,
  repairStateWith,
  type RepairSeverity,
  type RepairState,
  type RepairStep,
} from "@pms/core";
import {
  DrizzleOperationsRepository,
  DrizzleRepairRepository,
  rawRows,
  sql,
  type RepairPlace,
  type RepairRow,
} from "@pms/db";
import { followRepairCost, recomputeAvailability } from "@pms/jobs";
import { container } from "./container";
import { forbidden, Refusal } from "./errors";
import { portfolioToday } from "./portfolio-day";
import { rightsOf } from "./rights";
import { blockRoom } from "./rooms";
import { waysThere, type WayThere } from "./staff-ways";
import { whoAmI, type Person } from "./today/week";
import type { ActorCtx } from "./with-permission";

const repairs = (ctx: ActorCtx) => new DrizzleRepairRepository(ctx.tx, ctx.orgId);

const no = async (status: number, code: string, key: "gone" | "settled" | "person" | "notYours") =>
  new Refusal(status, code, (await getTranslations("repairs.errors"))(key));

/** Everybody a repair can be given to: technicians, cleaners, then the one who is looking. */
export async function repairPeople(ctx: ActorCtx): Promise<Person[]> {
  const people = await repairs(ctx).people();
  // an API key repairs nothing itself
  if (ctx.actor.type !== "user" || people.some((p) => p.id === ctx.userId)) return people;
  return [...people, await whoAmI(ctx)];
}

export interface RepairsPage {
  repairs: RepairRow[];
  places: RepairPlace[];
  people: Person[];
  me: string;
  /** On the clock of the oldest place: the first night a room can be kept free from. */
  today: string;
  can: {
    report: boolean;
    assign: boolean;
    change: boolean;
    /** Take a room off sale, and put it back on. */
    block: boolean;
    messages: boolean;
    expenses: boolean;
  };
}

/** The office's repairs (spec 08 §8.8); `issueId` is the one a link leads to. */
export async function repairsPage(ctx: ActorCtx, issueId: string | null): Promise<RepairsPage> {
  const may = await rightsOf(ctx);
  const can = {
    report: may("maintenance:create"),
    assign: may("maintenance:assign"),
    change: may("maintenance:update"),
    block: may("block:manage"),
    messages: may("message:read"),
    expenses: may("expense:read"),
  };
  const repo = repairs(ctx);
  return {
    repairs: await repo.list(issueId),
    places: can.report ? await repo.places() : [],
    people: can.assign ? await repairPeople(ctx) : [],
    me: ctx.userId,
    today: await portfolioToday(ctx),
    can,
  };
}

export interface RepairReport {
  propertyId: string;
  unitId: string | null;
  severity: RepairSeverity;
  description: string;
  assigneeId: string | null;
  /** Nights to keep the room free of guests, the first and the last. */
  offSale: { from: string; lastNight: string } | null;
}

/**
 * Something is broken. Nothing is written when the room cannot be taken off sale as asked. Saying
 * who repairs it, and closing a room, are rights of their own.
 */
export async function reportRepair(ctx: ActorCtx, i: RepairReport): Promise<string> {
  const may = await rightsOf(ctx);
  if (i.assigneeId && !may("maintenance:assign")) throw forbidden("maintenance:assign", "no_grant");
  if (i.offSale && !may("block:manage")) throw forbidden("block:manage", "no_grant");
  const id = Id.next();
  const unitId = i.unitId ?? (await onlyRoom(ctx, i.propertyId));
  await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).insertIssue({
    id,
    propertyId: i.propertyId,
    unitId,
    reportedBy: ctx.userId,
    reportedVia: "staff",
    severity: i.severity,
    category: "general",
    description: i.description,
    blocksAvailability: i.offSale !== null,
  });
  if (i.assigneeId) await giveRepair(ctx, { issueId: id, to: i.assigneeId });
  if (i.offSale && unitId) {
    const b = await blockRoom(ctx, {
      propertyId: i.propertyId,
      unitId,
      from: i.offSale.from,
      lastNight: i.offSale.lastNight,
      reason: "maintenance",
      issueId: id,
    });
    if (!b.ok) {
      const t = await getTranslations("repairs.errors");
      throw new Refusal(409, "room_taken", t("taken", { guest: b.guest, room: b.room }));
    }
  }
  return id;
}

async function onlyRoom(ctx: ActorCtx, propertyId: string): Promise<string | null> {
  const units = await rawRows<{ id: string }>(
    ctx.tx,
    sql`select id from unit where property_id = ${propertyId} and archived_at is null limit 2`,
  );
  return units.length === 1 ? units[0]!.id : null;
}

/**
 * Give a repair to somebody, or back to nobody; the one who had it before, to undo it. `from` says
 * who has it on the page somebody pressed: when that is no longer so, nothing changes.
 */
export async function giveRepair(
  ctx: ActorCtx,
  i: { issueId: string; to: string | null; from?: string | null },
): Promise<{ was: string | null } | null> {
  if (i.to !== null && !(await repairPeople(ctx)).some((p) => p.id === i.to))
    throw await no(422, "not_a_member", "person");
  const repo = repairs(ctx);
  const r = await repo.hold(i.issueId);
  if (!r) throw await no(404, "not_found", "gone");
  if (r.state === "closed" || (i.from !== undefined && r.assigneeId !== i.from)) return null;
  await repo.change(r.id, {
    assigneeId: i.to,
    state: repairStateWith(r.state, { assigneeId: i.to, vendor: r.vendor }),
  });
  return { was: r.assigneeId };
}

export interface RepairSave {
  issueId: string;
  vendor: string | null;
  outcome: string | null;
  costMinor: number | null;
  rebillToOwner: boolean;
  /** Whether it is fixed: true closes it, false opens it again, left out leaves it as it is. */
  fixed?: boolean | undefined;
  /** Fixed, and the room it was kept free for can be sold again. */
  backOnSale?: boolean | undefined;
}

/** What the office knows about a repair: who was called, what it cost, whether it is fixed. */
export async function saveRepair(ctx: ActorCtx, i: RepairSave): Promise<{ state: RepairState }> {
  const repo = repairs(ctx);
  const r = await repo.hold(i.issueId);
  if (!r) throw await no(404, "not_found", "gone");
  const settled = r.expense === "approved" || r.expense === "billed";
  if (settled && (i.costMinor !== r.costMinor || i.rebillToOwner !== r.rebillToOwner))
    throw await no(409, "cost_settled", "settled");
  const before = i.fixed === false ? "open" : r.state;
  const state = i.fixed
    ? "closed"
    : repairStateWith(before, { assigneeId: r.assigneeId, vendor: i.vendor });
  await repo.change(r.id, {
    state,
    vendor: i.vendor,
    outcome: i.outcome,
    costMinor: i.costMinor,
    rebillToOwner: i.rebillToOwner,
  });
  const c = await container();
  await followRepairCost(ctx.tx, ctx.orgId, c.crypto, r.id, ctx.userId);
  if (state === "closed" && i.backOnSale) await roomBackOnSale(ctx, r);
  return { state };
}

/** The nights a repaired room was still going to be kept free for go back on sale. */
export async function roomBackOnSale(
  ctx: ActorCtx,
  r: Pick<RepairRow, "block" | "zone">,
): Promise<boolean> {
  if (!r.block || !(await rightsOf(ctx))("block:manage")) return false;
  const c = await container();
  const today = c.clock.today(r.zone).toString();
  const freed = await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).endBlock(
    r.block.id,
    today,
  );
  if (!freed) return false;
  await recomputeAvailability(
    ctx.tx,
    ctx.orgId,
    freed.propertyId,
    freed.roomTypeId,
    freed.dateFrom,
    freed.dateTo,
    Date.now(),
    "repair_done",
  );
  return true;
}

export async function backOnSale(ctx: ActorCtx, issueId: string): Promise<boolean> {
  const r = await repairs(ctx).hold(issueId);
  return r ? roomBackOnSale(ctx, r) : false;
}

// ---- on the phone (spec 08 §8.7) ----------------------------------------------------------------

/** One of my repairs: where, what, how urgent, and when the guests are in. No owner, no invoice. */
export type MyRepair = Pick<
  RepairRow,
  | "id"
  | "propertyTitle"
  | "unitName"
  | "address"
  | "zone"
  | "currency"
  | "severity"
  | "description"
  | "state"
  | "outcome"
  | "costMinor"
  | "stays"
  | "createdAt"
> & {
  /** How to get in, while it is still to be repaired (OPS-17). */
  waysIn: WayThere[];
};

/** What the person asking has to repair, and what they finished since yesterday. */
export async function myRepairs(ctx: ActorCtx): Promise<MyRepair[]> {
  const mine = await repairs(ctx).of(ctx.userId);
  const waysTo = await waysThere(
    ctx,
    mine.filter((r) => r.state !== "closed"),
  );
  return mine.map((r) => ({
    id: r.id,
    propertyTitle: r.propertyTitle,
    unitName: r.unitName,
    address: r.address,
    zone: r.zone,
    currency: r.currency,
    severity: r.severity,
    description: r.description,
    state: r.state,
    outcome: r.outcome,
    costMinor: r.costMinor,
    stays: r.stays,
    createdAt: r.createdAt,
    waysIn: r.state === "closed" ? [] : waysTo(r),
  }));
}

export interface ProblemAtClean {
  /** Made on the phone. */
  id: string;
  taskId: string;
  description: string;
}

/** Something broken, found while cleaning: a repair at the place of that clean. */
export async function problemAtClean(
  ctx: ActorCtx,
  i: ProblemAtClean,
): Promise<{ issueId: string }> {
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  const task = await ops.task(i.taskId);
  const t = await getTranslations("cleaner.errors");
  if (!task) throw new Refusal(404, "not_found", t("taskGone"));
  if (task.assigneeId !== ctx.userId && ctx.rowFilter)
    throw new Refusal(403, "not_yours", t("notYours"));
  const [known] = await rawRows<{ id: string }>(
    ctx.tx,
    sql`select id from maintenance_issue where id = ${i.id}`,
  );
  if (!known)
    await ops.insertIssue({
      id: i.id,
      propertyId: task.propertyId,
      unitId: task.unitId,
      taskId: task.id,
      reportedBy: ctx.userId,
      reportedVia: "cleaner",
      severity: "normal",
      category: "general",
      description: i.description,
    });
  return { issueId: i.id };
}

export interface MyRepairStep {
  issueId: string;
  state: RepairStep;
  outcome?: string | undefined;
  /** In the place's currency. */
  costMinor?: number | undefined;
}

/**
 * "I'm on it" and "it is fixed", from the person who has it. The phone sends what it kept without a
 * signal, sometimes twice: a step that changes nothing is answered like the first time. What it
 * cost becomes the owner's to pay where their agreement says so; somebody still approves it.
 */
export async function stepRepair(ctx: ActorCtx, i: MyRepairStep): Promise<{ state: RepairState }> {
  const repo = repairs(ctx);
  const r = await repo.hold(i.issueId);
  if (!r) throw await no(404, "not_found", "gone");
  // whoever may change every repair may step in; the others only for what they were given
  if (r.assigneeId !== ctx.userId && ctx.rowFilter) throw await no(403, "not_yours", "notYours");
  const state = repairAfter(r.state, i.state);
  if (state === null) return { state: r.state };
  const cost = state === "closed" && i.costMinor !== undefined ? i.costMinor : null;
  await repo.change(r.id, {
    state,
    ...(state === "closed" && i.outcome?.trim() ? { outcome: i.outcome.trim() } : {}),
    ...(cost === null ? {} : { costMinor: cost, rebillToOwner: r.ownerPays === true }),
  });
  if (state === "closed") {
    const c = await container();
    await followRepairCost(ctx.tx, ctx.orgId, c.crypto, r.id, ctx.userId);
  }
  return { state };
}
