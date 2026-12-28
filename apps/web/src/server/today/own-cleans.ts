import { getTranslations } from "next-intl/server";
import { cleanWindow, LocalDate, whoIsThere, type GuestsThere, type TaskType } from "@pms/core";
import { DrizzleOperationsRepository, rawRows, sql } from "@pms/db";
import type { ActorCtx } from "../with-permission";
import { container } from "../container";
import { notFound, Refusal } from "../errors";
import { replanProperty } from "../rooms";
import { crewOf, endOf } from "./cleans";

/** Cleans a person adds, and those they say are not needed (spec 08 OPS-12). */

/** What can be added. A plain clean is one during the stay when somebody is there that day. */
export const OWN_KINDS = ["clean", "deep", "inspection", "linen"] as const;
export type OwnKind = (typeof OWN_KINDS)[number];

export interface RoomDay {
  propertyId: string;
  unitId: string;
  date: string;
}
export interface RoomOnDay {
  /** Who is in the room, from that day on. */
  stays: GuestsThere[];
  /** The hours that suit the day. */
  from: string;
  to: string;
  /** What is on the board for it already. */
  planned: Array<{ type: string; from: string; to: string | null; who: string | null }>;
}

const no = async (
  status: number,
  code: string,
  key: "taken" | "day" | "hours" | "begun" | "replaced",
) => new Refusal(status, code, (await getTranslations("operations.board.own"))(key));

const at = async (ctx: ActorCtx, r: RoomDay) =>
  (
    await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).tasksOn(r.date, {
      propertyId: r.propertyId,
    })
  ).filter((t) => t.unitId === r.unitId);

/** A room on one day: who is there, what is planned, and when a clean would fit. */
export async function roomOnDay(ctx: ActorCtx, r: RoomDay): Promise<RoomOnDay> {
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  const stays = await ops.guestsIn(r.propertyId, r.unitId, r.date);
  return {
    stays,
    ...cleanWindow(stays, r.date),
    planned: (await at(ctx, r)).map((t) => ({
      type: t.type,
      from: t.windowFrom,
      to: endOf(t),
      who: t.assigneeName,
    })),
  };
}

export interface OwnClean extends RoomDay {
  kind: OwnKind;
  /** Left out: the hours that suit the day. */
  from?: string | undefined;
  to?: string | undefined;
  cleanerId?: string | null | undefined;
  note?: string | null | undefined;
}

/** Put one more clean on the board. Refused in words when the room has one like it that day. */
export async function addClean(
  ctx: ActorCtx,
  i: OwnClean,
): Promise<{ taskId: string; type: string; from: string; to: string }> {
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  const [place] = await rawRows<{ timezone: string }>(
    ctx.tx,
    sql`select p.timezone from property p join unit u on u.property_id = p.id
      where p.id = ${i.propertyId} and u.id = ${i.unitId} and u.archived_at is null and p.archived_at is null`,
  );
  if (!place) throw notFound();
  const today = (await container()).clock.today(place.timezone);
  const date = LocalDate.parse(i.date);
  if (date.isBefore(today) || date.isAfter(today.plusDays(400))) throw await no(422, "day", "day");
  const stays = await ops.guestsIn(i.propertyId, i.unitId, i.date);
  const usual = cleanWindow(stays, i.date);
  const from = i.from ?? usual.from;
  const to = i.to ?? (usual.to > from ? usual.to : "23:00");
  if (to <= from) throw await no(422, "hours", "hours");
  const crews = await crewOf(ctx, ops, i.cleanerId ? [i.cleanerId] : []);
  const crewId = i.cleanerId ? (crews.get(i.cleanerId) ?? null) : null;

  if (i.kind === "clean") {
    if ((await at(ctx, i)).some((t) => t.type === "changeover" || t.type === "departure"))
      throw await no(409, "already_planned", "taken");
    // somebody said that the room needs no clean when this guest leaves: now it does
    const skipped = await ops.skippedTurnover(i.unitId, i.date);
    if (skipped && (await ops.unskipClean(skipped))) {
      await ops.reassign(skipped, i.cleanerId ?? null, crewId);
      await replanProperty(ctx, i.propertyId);
      const back = (await ops.task(skipped))!;
      return { taskId: skipped, type: back.type, from: back.windowFrom, to: back.windowTo };
    }
  }
  const type: TaskType =
    i.kind !== "clean"
      ? i.kind
      : whoIsThere(stays, { date: i.date, time: from }).guestsUntil
        ? "mid_stay"
        : "extra";
  const taskId = await ops.addClean({
    ...i,
    type,
    from,
    to,
    notes: i.note?.trim() || null,
    assigneeId: i.cleanerId ?? null,
    crewId,
  });
  if (!taskId) throw await no(409, "already_planned", "taken");
  return { taskId, type, from, to };
}

/** "No clean needed" for a planned one, and the end of one that was added. */
export async function skipClean(ctx: ActorCtx, taskId: string): Promise<void> {
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  if (!(await ops.skipClean(taskId))) throw await no(409, "begun", "begun");
}

/** Needed after all: back with whoever had it, at the hours the bookings ask for now. */
export async function unskipClean(ctx: ActorCtx, taskId: string): Promise<void> {
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  const back = await ops.unskipClean(taskId);
  if (!back) throw await no(409, "replaced", "replaced");
  await replanProperty(ctx, back.propertyId);
}
