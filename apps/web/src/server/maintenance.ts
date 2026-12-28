import { revalidatePath } from "next/cache";
import {
  DateRange,
  Id,
  LocalDate,
  nextEmptyDays,
  REPAIR_STEPS,
  type RepairChange,
  type RepairStep,
} from "@pms/core";
import {
  DrizzleMaintenanceRepository,
  DrizzleOperationsRepository,
  rawRows,
  sql,
  type RepairPerson,
  type RepairRow,
} from "@pms/db";
import { homeName, notifyTeam, recomputeAvailability, updateRepair } from "@pms/jobs";
import { parseUnitChoice } from "../lib/checklist";
import { decimalToMinor } from "../lib/amounts";
import { portfolioToday } from "./check-in-desk";
import { container } from "./container";
import type { ActorCtx } from "./with-permission";

/**
 * Repairs for the console (spec 08 §8.8; personas: the operations coordinator, who gives them out, and
 * the maintenance technician, who sees their own). What a repair does by itself lives in `@pms/jobs`.
 */

export interface RepairCard extends Omit<RepairRow, "stays" | "owner"> {
  /** For whoever decides who pays; the name for whoever may read owners. */
  owner: { name: string | null; pays: boolean } | null;
  /** The next days without a guest in the way; null when it is done, or not about one home. */
  empty: { from: string; to: string | null } | null;
}

export interface RepairsDesk {
  today: string;
  done: boolean;
  counts: { todo: number; done: number };
  repairs: RepairCard[];
  /** Whom one can be given to; null for whoever may not give them out. */
  people: RepairPerson[] | null;
  /** They see the ones they were given, and nothing else. */
  mine: boolean;
}

export async function repairsDesk(ctx: ActorCtx, done: boolean): Promise<RepairsDesk> {
  const c = await container();
  const repo = new DrizzleMaintenanceRepository(ctx.tx, ctx.orgId);
  const today = await portfolioToday(ctx, c);
  const mine = ctx.rowFilter === "own";
  const only = mine ? { assigneeId: ctx.userId } : {};
  const rows = await repo.list({ done, today: today.toString(), ...only });
  const gives = ctx.may("maintenance:assign");
  const names = ctx.may("owner:read");
  return {
    today: today.toString(),
    done,
    counts: await repo.counts(only.assigneeId),
    repairs: rows.map(({ stays, owner, ...r }) => ({
      ...r,
      owner: gives && owner ? { name: names ? owner.name : null, pays: owner.pays } : null,
      empty: done || !(r.unitId ?? r.oneUnit) ? null : emptyDays(stays, today),
    })),
    people: gives ? await repo.people(c.clock.now().toString()) : null,
    mine,
  };
}

const emptyDays = (stays: RepairRow["stays"], today: LocalDate): RepairCard["empty"] => {
  const d = nextEmptyDays(
    stays.filter((s) => s.from < s.to).map((s) => DateRange.parse(s.from, s.to)),
    today,
  );
  return { from: d.from.toString(), to: d.to?.toString() ?? null };
};

export interface RepairPlaces {
  /** `property:unit`, or `property:` for the whole of a listing that has several units. */
  homes: Array<{ value: string; name: string; whole: boolean }>;
  people: RepairPerson[] | null;
  mayClose: boolean;
}

/** What the form for a new one needs. */
export async function repairPlaces(ctx: ActorCtx): Promise<RepairPlaces> {
  const units = await rawRows<{
    id: string;
    name: string;
    propertyId: string;
    title: string;
    n: number;
  }>(
    ctx.tx,
    sql`select u.id, u.name, p.id as "propertyId", p.title, count(*) over (partition by p.id)::int as n
        from unit u join property p on p.id = u.property_id
        where u.archived_at is null and p.archived_at is null order by p.title, p.id, u.name, u.id`,
  );
  const now = (await container()).clock.now().toString();
  return {
    homes: units.flatMap((u, i) => {
      const first = u.n > 1 && units[i - 1]?.propertyId !== u.propertyId;
      const name = homeName({ propertyTitle: u.title, unitName: u.name, oneUnit: u.n === 1 });
      return [
        ...(first ? [{ value: `${u.propertyId}:`, name: u.title, whole: true }] : []),
        { value: `${u.propertyId}:${u.id}`, name, whole: false },
      ];
    }),
    people: ctx.may("maintenance:assign")
      ? await new DrizzleMaintenanceRepository(ctx.tx, ctx.orgId).people(now)
      : null,
    mayClose: ctx.may("block:manage"),
  };
}

/** What the page says after a form was sent; `code` names the text. */
export type RepairAnswer =
  | { ok: true; billed: boolean }
  | { ok: false; code: "amount" | "billed" | "gone" | "home" | "nights" | "person" | "what" };

const text = (fd: FormData, name: string): string => String(fd.get(name) ?? "").trim();
const SEVERITIES = ["low", "normal", "high", "urgent"];

/** The home that the form names, as `property:unit`. */
export const placeOf = (fd: FormData): { propertyId: string; unitId: string | null } => {
  const [propertyId = "", unitId = ""] = parseUnitChoice(text(fd, "home"), 2);
  return { propertyId, unitId: unitId || null };
};
export const closesNights = (fd: FormData): boolean => fd.get("closeNights") === "on";

export async function reportRepair(ctx: ActorCtx, fd: FormData): Promise<RepairAnswer> {
  const c = await container();
  const { propertyId, unitId } = placeOf(fd);
  const units = await rawRows<{ id: string; roomTypeId: string }>(
    ctx.tx,
    sql`select id, room_type_id as "roomTypeId" from unit
        where property_id = ${propertyId} and archived_at is null and (${unitId}::uuid is null or id = ${unitId})`,
  );
  if (units.length === 0) return { ok: false, code: "home" };
  const what = text(fd, "what").slice(0, 2_000);
  if (!what) return { ok: false, code: "what" };
  const nights = closesNights(fd) ? Number(text(fd, "nights")) : 0;
  if (closesNights(fd) && !(Number.isInteger(nights) && nights >= 1 && nights <= 365))
    return { ok: false, code: "nights" };
  const gives = ctx.may("maintenance:assign");
  const assigneeId = gives ? text(fd, "assigneeId") : "";
  const people = new DrizzleMaintenanceRepository(ctx.tx, ctx.orgId);
  if (
    assigneeId &&
    !(await people.people(c.clock.now().toString())).some((p) => p.id === assigneeId)
  )
    return { ok: false, code: "person" };
  const id = Id.next();
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  await ops.insertIssue({
    id,
    propertyId,
    unitId,
    reportedBy: ctx.userId,
    reportedVia: "staff",
    severity: SEVERITIES.find((s) => s === text(fd, "severity")) ?? "normal",
    category: text(fd, "category").slice(0, 60) || "general",
    description: what,
    blocksAvailability: nights > 0,
  });
  if (nights > 0) await closeNights(ctx, id, propertyId, units, nights);
  const by = { userId: ctx.userId, onlyOwn: false };
  if (assigneeId) await updateRepair(c, ctx.tx, ctx.orgId, id, { assigneeId }, by);
  if (!gives) await tellWhoGivesThemOut(ctx, id, propertyId, what);
  for (const p of ["/maintenance", "/operations", "/calendar"]) revalidatePath(p);
  return { ok: true, billed: false };
}

/** From tonight on, in every flat it is about, and off the channels with it. */
async function closeNights(
  ctx: ActorCtx,
  issueId: string,
  propertyId: string,
  units: ReadonlyArray<{ id: string; roomTypeId: string }>,
  nights: number,
): Promise<void> {
  const { clock } = await container();
  const [p] = await rawRows<{ timezone: string }>(
    ctx.tx,
    sql`select timezone from property where id = ${propertyId}`,
  );
  const from = clock.today(p?.timezone ?? "UTC");
  const [dateFrom, dateTo] = [from.toString(), from.plusDays(nights).toString()];
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  for (const u of units)
    await ops.insertBlock({
      id: Id.next(),
      propertyId,
      roomTypeId: u.roomTypeId,
      unitId: u.id,
      dateFrom,
      dateTo,
      reason: "maintenance",
      reducesAvailability: true,
      maintenanceIssueId: issueId,
      createdBy: ctx.userId,
    });
  for (const roomTypeId of new Set(units.map((u) => u.roomTypeId)))
    await recomputeAvailability(
      ctx.tx,
      ctx.orgId,
      propertyId,
      roomTypeId,
      dateFrom,
      dateTo,
      clock.now().epochMilliseconds,
      "maintenance_block",
    );
}

/** Somebody at the desk wrote it down: whoever gives the repairs out hears of it. */
async function tellWhoGivesThemOut(
  ctx: ActorCtx,
  issueId: string,
  propertyId: string,
  what: string,
): Promise<void> {
  const { clock } = await container();
  const [me] = await rawRows<{ name: string }>(
    ctx.tx,
    sql`select name from "user" where id = ${ctx.userId}`,
  );
  await notifyTeam(ctx.tx, ctx.orgId, clock.now().toString(), {
    kind: "problem_reported",
    to: null,
    propertyId,
    params: { name: me?.name ?? "", what },
    path: "/maintenance",
    text: `${me?.name ?? "The team"} reports a problem: ${what.slice(0, 200)}`,
    ref: { issueId },
    dedupeKey: issueId,
  });
}

/** How far it is, what it cost, and for whoever gives them out also who has it and who pays. */
export async function saveRepair(ctx: ActorCtx, fd: FormData): Promise<RepairAnswer> {
  const c = await container();
  const id = text(fd, "repairId");
  const [r] = await rawRows<{ currency: string }>(
    ctx.tx,
    sql`select p.currency from maintenance_issue i join property p on p.id = i.property_id where i.id = ${id}`,
  );
  if (!r) return { ok: false, code: "gone" };
  // a field that the form does not show stays as it is
  const costMinor = fd.has("cost") ? decimalToMinor(text(fd, "cost"), r.currency) : null;
  if (costMinor === undefined) return { ok: false, code: "amount" };
  const gives = ctx.may("maintenance:assign");
  const change: RepairChange = {
    step: REPAIR_STEPS.find((s): s is RepairStep => s === fd.get("step")),
    vendor: fd.has("vendor") ? text(fd, "vendor").slice(0, 120) || null : undefined,
    costMinor: fd.has("cost") ? costMinor : undefined,
    assigneeId: gives && fd.has("assigneeId") ? text(fd, "assigneeId") || null : undefined,
    rebillToOwner: gives && fd.has("mayBill") ? fd.get("bill") === "on" : undefined,
  };
  const by = { userId: ctx.userId, onlyOwn: ctx.rowFilter === "own" };
  const saved = await updateRepair(c, ctx.tx, ctx.orgId, id, change, by);
  if (saved.ok)
    for (const p of ["/maintenance", "/operations", "/owners/expenses"]) revalidatePath(p);
  // who pays is not the business of whoever repairs it
  return saved.ok ? { ok: true, billed: gives && saved.billed } : saved;
}
