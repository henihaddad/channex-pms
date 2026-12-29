"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { TaskState } from "@pms/core";
import { DrizzleOperationsRepository, DrizzleReservationRepository, rawRows, sql } from "@pms/db";
import { withPermission } from "@/server/with-permission";
import { container } from "@/server/container";
import { listingToday } from "@/server/portfolio-day";
import { giveClean } from "@/server/today/cleans";
import {
  addClean,
  OWN_KINDS,
  roomOnDay,
  skipClean,
  unskipClean,
  type OwnClean,
  type RoomDay,
  type RoomOnDay,
} from "@/server/today/own-cleans";
import { weekBoard, type WeekBoard } from "@/server/cleaning-board";
import { dayToSend, type LinkToSend } from "@/server/links";

/** Operations: a week of turnovers from a day (today when null), the issues and the people. */
export const loadWeekBoard = withPermission<[string | null], WeekBoard>(
  "turnover:read",
  { scope: "organization", audit: false },
  async (ctx, from) => weekBoard(ctx, from),
);

/** One clean to one person, or back to nobody; null when somebody was faster (OPS-2). */
export const assignCleanAction = withPermission<
  [{ taskId: string; cleanerId: string | null }],
  { was: string | null } | null
>(
  "turnover:assign",
  {
    scope: "organization",
    schema: z.object({ taskId: z.uuid(), cleanerId: z.uuid().nullable() }),
    subject: (i) => ({ kind: "turnover_task", id: i.taskId }),
  },
  async (ctx, i) => {
    const r = await giveClean(ctx, i.taskId, i.cleanerId);
    revalidatePath("/operations");
    return r;
  },
);

const uuid = z.uuid();
const roomDay = z.object({ propertyId: uuid, unitId: uuid, date: z.iso.date() });
const inPlace = {
  scope: "property" as const,
  resolveScope: (i: { propertyId: string }) => ({ kind: "property" as const, id: i.propertyId }),
};
const refused = (error: string) => ({ error });

/** What somebody has on a day, with their link: the log says whose link was opened. */
export const sendDayAction = withPermission<
  [{ userId: string; date: string }],
  { link: LinkToSend; error?: undefined } | { error: string }
>(
  "turnover:assign",
  {
    scope: "organization",
    schema: z.object({ userId: uuid, date: z.iso.date() }),
    subject: (i) => ({ kind: "personal_link", id: i.userId }),
    refused,
  },
  async (ctx, i) => ({ link: await dayToSend(ctx, i) }),
);
const oneClean = {
  scope: "organization" as const,
  schema: uuid,
  subject: (taskId: string) => ({ kind: "turnover_task", id: taskId }),
  refused,
};

/** Who is in a room on a day, what is planned there, and when a clean would fit (OPS-12). */
export const roomOnDayAction = withPermission<[RoomDay], RoomOnDay>(
  "turnover:assign",
  { ...inPlace, schema: roomDay, audit: false },
  (ctx, i) => roomOnDay(ctx, i),
);

const hour = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const addCleanAction = withPermission<
  [OwnClean],
  { taskId: string; type: string } | { error: string }
>(
  "turnover:assign",
  {
    ...inPlace,
    schema: roomDay.extend({
      kind: z.enum(OWN_KINDS),
      from: hour.optional(),
      to: hour.optional(),
      cleanerId: uuid.nullable().optional(),
      note: z.string().trim().max(2000).nullable().optional(),
    }),
    subject: (i) => ({ kind: "unit", id: i.unitId }),
    refused,
  },
  async (ctx, i) => {
    const r = await addClean(ctx, i);
    revalidatePath("/operations");
    return r;
  },
);

/** No clean needed here, or one that was added is taken off the board again. */
export const skipCleanAction = withPermission<[string], { error: string } | null>(
  "turnover:assign",
  oneClean,
  async (ctx, taskId) => {
    await skipClean(ctx, taskId);
    revalidatePath("/operations");
    return null;
  },
);
export const unskipCleanAction = withPermission<[string], { error: string } | null>(
  "turnover:assign",
  oneClean,
  async (ctx, taskId) => {
    await unskipClean(ctx, taskId);
    revalidatePath("/operations");
    return null;
  },
);

export const taskStateAction = withPermission<[FormData], void>(
  "turnover:update",
  {
    scope: "organization",
    subject: (fd) => ({ kind: "turnover_task", id: String(fd.get("taskId")) }),
  },
  async (ctx, fd) => {
    await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).setState(
      String(fd.get("taskId")),
      String(fd.get("state")) as TaskState,
    );
    revalidatePath("/operations");
  },
);

// ---- front desk (spec 08 §8.10) -----------------------------------------------------------

interface DeskGuest {
  bookingId: string;
  propertyTitle: string;
  unitName: string | null;
  guest: string;
}
export interface DeskArrival extends DeskGuest {
  checkInTime: string;
  credentials: number;
  unitStatus: string | null;
}
export interface DeskDeparture extends DeskGuest {
  checkOutTime: string;
}

export const loadFrontDesk = withPermission<
  [{ propertyId: string; date?: string | undefined }],
  {
    /** The day that was asked for, else today at the hotel. */
    date: string;
    rack: Awaited<ReturnType<DrizzleReservationRepository["roomRack"]>>;
    today: { arrivals: DeskArrival[]; departures: DeskDeparture[]; inHouse: number };
  }
>(
  "booking:read",
  {
    scope: "property",
    resolveScope: (i) => ({ kind: "property", id: i.propertyId }),
    audit: false,
  },
  async (ctx, { propertyId, date: asked }) => {
    const c = await container();
    const date = asked ?? (await listingToday(ctx, propertyId));
    const rack = await new DrizzleReservationRepository(ctx.tx, ctx.orgId, c.crypto).roomRack(
      propertyId,
      date,
      addDays(date, 13),
    );
    const board = await loadBoardFor(ctx.tx, propertyId, date);
    return { date, rack, today: board };
  },
);

async function loadBoardFor(tx: Parameters<typeof rawRows>[0], propertyId: string, date: string) {
  const arrivals = await rawRows<DeskArrival>(
    tx,
    sql`select b.id as "bookingId", p.title as "propertyTitle", u.name as "unitName", coalesce(br.guest_names->0->>'surname', '') as guest, coalesce(b.agreed_checkin, (select check_in_time from policy where property_id = p.id limit 1), '15:00') as "checkInTime", 0 as credentials, u.status as "unitStatus" from booking b join property p on p.id = b.property_id join booking_room br on br.booking_id = b.id left join unit u on u.id = br.assigned_unit_id where b.property_id = ${propertyId} and b.arrival_date = ${date} and b.status <> 'cancelled'`,
  );
  const departures = await rawRows<DeskDeparture>(
    tx,
    sql`select b.id as "bookingId", p.title as "propertyTitle", u.name as "unitName", coalesce(br.guest_names->0->>'surname', '') as guest, coalesce(b.agreed_checkout, (select check_out_time from policy where property_id = p.id limit 1), '11:00') as "checkOutTime" from booking b join property p on p.id = b.property_id join booking_room br on br.booking_id = b.id left join unit u on u.id = br.assigned_unit_id where b.property_id = ${propertyId} and b.departure_date = ${date} and b.status <> 'cancelled'`,
  );
  const [inHouse] = await rawRows<{ n: number }>(
    tx,
    sql`select count(*)::int as n from booking b where b.property_id = ${propertyId} and b.arrival_date <= ${date} and b.departure_date > ${date} and b.status <> 'cancelled'`,
  );
  return { arrivals, departures, inHouse: inHouse?.n ?? 0 };
}
function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
