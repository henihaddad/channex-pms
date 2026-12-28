import { getTranslations } from "next-intl/server";
import {
  Id,
  isIssueState,
  issueStands,
  repairSteps,
  type IssueState,
  type LocalDate,
} from "@pms/core";
import {
  DrizzleMaintenanceRepository,
  DrizzleOperationsRepository,
  rawRows,
  sql,
  type IssueRow,
} from "@pms/db";
import { expenseFromIssue, recomputeAvailability } from "@pms/jobs";
import { parseUnitChoice } from "@/lib/checklist";
import { container } from "./container";
import { HttpProblem, forbidden } from "./errors";
import { amountOf, textOf } from "./fields";
import { peopleWho, type Person } from "./people";
import type { ActorCtx } from "./with-permission";

/** How long a repair that was done stays on the page. */
const DONE_DAYS = 30;
/** A year is more than any repair takes; the rest is a typing mistake. */
const MOST_NIGHTS_OFF = 365;

export interface Repairs {
  /** The list of somebody who repairs: what they were given, and nothing else (OPS-10). */
  mine: boolean;
  issues: IssueRow[];
  /** Who can be given one; empty for somebody who may not give it. */
  people: Person[];
  mayChange: boolean;
}

export async function repairs(ctx: ActorCtx): Promise<Repairs> {
  const { clock } = await container();
  const mine = ctx.rowFilter !== undefined;
  const issues = await new DrizzleMaintenanceRepository(ctx.tx).list(clock.now().toString(), {
    closedSince: clock.today("UTC").minusDays(DONE_DAYS).toString(),
    ...(mine ? { assigneeId: ctx.userId } : {}),
  });
  const give = !mine && ctx.can("maintenance:assign");
  return {
    mine,
    issues,
    people: give ? await peopleWho(ctx, "maintenance:update") : [],
    mayChange: mine || ctx.can("maintenance:update"),
  };
}

export interface ReportablePlace {
  id: string;
  name: string;
  propertyId: string;
  propertyTitle: string;
}

/**
 * Every unit somebody may report a problem in, and whether they may take it off sale meanwhile. It
 * lists all the homes, so it takes the right to see them: a cleaner reports from the clean they are at.
 */
export async function reportable(
  ctx: ActorCtx,
): Promise<{ places: ReportablePlace[]; mayBlock: boolean }> {
  if (!ctx.can("unit:read")) throw forbidden("unit:read", "own_rows_only");
  const places = await rawRows<ReportablePlace>(
    ctx.tx,
    sql`select u.id, u.name, u.property_id as "propertyId", p.title as "propertyTitle"
        from unit u join property p on p.id = u.property_id
        where u.archived_at is null and p.archived_at is null order by p.title, u.name, u.id`,
  );
  return { places, mayBlock: ctx.can("block:manage") };
}

/** The unit picked in the form, with its property: the right is asked for that one. */
export const placeOf = (fd: FormData): { propertyId: string; unitId: string | null } => {
  const [propertyId = "", unitId = ""] = parseUnitChoice(textOf(fd, "unit"), 2);
  return { propertyId, unitId: unitId || null };
};

/** What is wrong somewhere, from anybody of the team; the unit can go off sale at once. */
export async function reportIssue(ctx: ActorCtx, fd: FormData): Promise<void> {
  const place = placeOf(fd);
  if (!ctx.can("unit:read", { kind: "property", id: place.propertyId }))
    throw forbidden("unit:read", "own_rows_only");
  const t = await getTranslations("maintenance.errors");
  const [unit] = await rawRows<{ room_type_id: string; timezone: string }>(
    ctx.tx,
    sql`select u.room_type_id, p.timezone from unit u join property p on p.id = u.property_id
        where u.id = ${place.unitId} and u.property_id = ${place.propertyId}`,
  );
  if (!unit) throw new HttpProblem(422, "unit_mismatch", t("unit"), t("unit"));
  const description = textOf(fd, "description");
  if (!description) throw new HttpProblem(422, "description", t("description"), t("description"));
  const off = fd.get("blocksAvailability") === "on";
  // nights off sale go to every channel: that takes the right to block them, not to report a leak
  if (off && !ctx.can("block:manage", { kind: "property", id: place.propertyId }))
    throw forbidden("block:manage", "role");
  const id = Id.next();
  await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).insertIssue({
    id,
    ...place,
    reportedBy: ctx.userId,
    reportedVia: "staff",
    severity: textOf(fd, "severity") || "normal",
    category: textOf(fd, "category") || "general",
    description,
    blocksAvailability: off,
  });
  if (off)
    await takeOffSale(ctx, {
      issueId: id,
      propertyId: place.propertyId,
      unitId: place.unitId!,
      roomTypeId: unit.room_type_id,
      from: (await container()).clock.today(unit.timezone),
      nights: Math.min(MOST_NIGHTS_OFF, Math.max(1, Math.trunc(Number(textOf(fd, "nights"))) || 1)),
    });
}

async function takeOffSale(
  ctx: ActorCtx,
  b: {
    issueId: string;
    propertyId: string;
    unitId: string;
    roomTypeId: string;
    from: LocalDate;
    nights: number;
  },
): Promise<void> {
  const [dateFrom, dateTo] = [b.from.toString(), b.from.plusDays(b.nights).toString()];
  await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).insertBlock({
    id: Id.next(),
    propertyId: b.propertyId,
    roomTypeId: b.roomTypeId,
    unitId: b.unitId,
    dateFrom,
    dateTo,
    reason: "maintenance",
    reducesAvailability: true,
    maintenanceIssueId: b.issueId,
    createdBy: ctx.userId,
  });
  const reason = "maintenance_block";
  await recomputeAvailability(
    ctx.tx,
    ctx.orgId,
    b.roomTypeId,
    dateFrom,
    dateTo,
    Date.now(),
    reason,
  );
}

/** What somebody said about a repair, once it is known to be theirs to say. */
interface Said {
  state: IssueState;
  assigneeId?: string | null;
  vendor?: string | null;
  ownerPays: boolean;
}

/** The person who repairs: that they began, that it is done. The agreement says who pays. */
function saidByMyself(issue: IssueRow, state: string): Said {
  const step = repairSteps(issue.state).find((s) => s === state);
  return { state: step ?? issue.state, ownerPays: issue.owned && issue.ownerPaysRepairs };
}

/** Whoever runs the board: who gets it, where it stands, and who pays. */
async function saidByOffice(ctx: ActorCtx, issue: IssueRow, fd: FormData): Promise<Said> {
  const t = await getTranslations("maintenance.errors");
  const assigneeId = fd.has("assigneeId") ? textOf(fd, "assigneeId") || null : issue.assigneeId;
  if (assigneeId !== issue.assigneeId) {
    if (!ctx.can("maintenance:assign", { kind: "property", id: issue.propertyId }))
      throw forbidden("maintenance:assign", "role");
    const known = await peopleWho(ctx, "maintenance:update");
    if (assigneeId && !known.some((p) => p.id === assigneeId))
      throw new HttpProblem(422, "person_unknown", t("person"), undefined, { field: "assigneeId" });
  }
  const vendor = fd.has("vendor") ? textOf(fd, "vendor") || null : issue.vendor;
  const said = textOf(fd, "state");
  return {
    state: issueStands(isIssueState(said) ? said : issue.state, { person: assigneeId, vendor }),
    assigneeId,
    vendor,
    ownerPays: issue.owned && fd.get("ownerPays") === "on",
  };
}

/** Who has it, how far it is, what was done, and what it cost (spec 08 §8.8, OPS-10, OPS-11). */
export async function changeIssue(ctx: ActorCtx, fd: FormData): Promise<void> {
  const [c, t] = await Promise.all([container(), getTranslations("maintenance.errors")]);
  const repo = new DrizzleMaintenanceRepository(ctx.tx);
  const id = textOf(fd, "issueId");
  await repo.lock(id);
  const issue = await repo.one(id, c.clock.now().toString());
  const mine = ctx.rowFilter !== undefined;
  // somebody else's repair does not exist for a contractor
  if (!issue || (mine && issue.assigneeId !== ctx.userId))
    throw new HttpProblem(404, "not_found", t("gone"), t("gone"));
  const said = mine ? saidByMyself(issue, textOf(fd, "state")) : await saidByOffice(ctx, issue, fd);
  const costMinor = issue.ownerExpenseId
    ? issue.costMinor
    : fd.has("cost")
      ? amountOf(fd, "cost", issue.currency)
      : issue.costMinor;
  const outcome = fd.has("outcome") ? textOf(fd, "outcome") || null : issue.outcome;
  const billed = said.state === "closed" && said.ownerPays && Boolean(costMinor);
  // spec 17 §17.3: what differs from the agreement needs a reason
  if (billed && !issue.ownerPaysRepairs && !outcome)
    throw new HttpProblem(422, "reason_required", t("whyOwner"), undefined, { field: "outcome" });
  await repo.change(id, {
    state: said.state,
    costMinor,
    outcome,
    rebillToOwner: said.state === "closed" ? said.ownerPays : issue.rebillToOwner,
    ...(said.assigneeId === undefined ? {} : { assigneeId: said.assigneeId }),
    ...(said.vendor === undefined ? {} : { vendor: said.vendor }),
  });
  if (billed && ctx.can("expense:create", { kind: "property", id: issue.propertyId }))
    await expenseFromIssue(ctx.tx, ctx.orgId, c.crypto, id, ctx.userId);
}
