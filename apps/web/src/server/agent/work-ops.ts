import { z } from "zod";
import { cleaningHabits, isClean, LocalDate, REPAIR_SEVERITIES, withoutEnding } from "@pms/core";
import {
  DrizzleCleaningRepository,
  DrizzleOperationsRepository,
  DrizzleRepairRepository,
  type CleanPhoto,
  type RepairRow,
  type TaskRow,
} from "@pms/db";
import { given } from "@/api/given";
import { placeName } from "@/lib/place";
import type { ActorCtx } from "../with-permission";
import { cleanPage } from "../clean-page";
import { container } from "../container";
import { regularlyThere } from "../crews";
import { badRequest, forbidden, HttpProblem } from "../errors";
import { portfolioToday } from "../portfolio-day";
import { giveRepair, reportRepair, saveRepair } from "../repairs";
import { rightsOf } from "../rights";
import { cleanersNeed, endOf, giveClean, whoCleans } from "../today/cleans";
import { addClean, OWN_KINDS, skipClean, unskipClean } from "../today/own-cleans";
import { plus } from "../today/week";
import { byProperty, day, hour, id, op } from "./op";

/**
 * The work in the places, for the host's assistant (spec 04 §4.7a, spec 08 §8.6 and §8.8): "who
 * cleans the loft on Friday? Give it to Rui", "nobody needs to clean there", "the boiler in 201 is
 * broken, Tiago should look at it today". The checks are those of the board and the repairs page.
 */

const MAX_DAYS = 31;
const ops = (ctx: ActorCtx) => new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
const repairs = (ctx: ActorCtx) => new DrizzleRepairRepository(ctx.tx, ctx.orgId);
const cleaning = (ctx: ActorCtx) => new DrizzleCleaningRepository(ctx.tx, ctx.orgId);

const gone = (what: string, from: string) =>
  new HttpProblem(404, "not_found", `No such ${what} in this property`, `Use the ids from ${from}`);

/** A room by its name; a place that is one room needs none. */
async function roomNamed(
  ctx: ActorCtx,
  propertyId: string,
  name: string | undefined,
): Promise<{ id: string; name: string | null } | null> {
  const place = (await repairs(ctx).places()).find((p) => p.id === propertyId);
  if (!place) throw gone("property", "list_properties");
  if (place.only !== null) return { id: place.only, name: null };
  if (name === undefined) return null;
  const wanted = name.trim().toLowerCase();
  const room = place.rooms.find((r) => r.name.toLowerCase() === wanted);
  if (!room)
    throw new HttpProblem(
      404,
      "no_such_room",
      `No room called "${name}" here`,
      `Rooms: ${place.rooms.map((r) => r.name).join(", ")}`,
    );
  return room;
}

// ---- cleans ---------------------------------------------------------------------------------

/** Why somebody is suggested, in words that can be passed on. */
const WHY = {
  usual: "usually cleans this property",
  there: "already cleans at this property that day",
  near: "is close by that day",
  free: "has room for it that day",
} as const;
const NOBODY = {
  far: "no crew works in this town",
  no: "everybody who works there said that they cannot",
  full: "everybody who works there has a full day",
} as const;

const readClean = (t: TaskRow) => ({
  cleanId: t.id,
  propertyId: t.propertyId,
  place: placeName(t.propertyTitle, t.unitName),
  date: t.date,
  type: t.type,
  from: t.windowFrom,
  readyBy: endOf(t),
  guestsArriveThatDay: t.isSameDay,
  state: t.state,
  cleaner: t.assigneeId ? { cleanerId: t.assigneeId, name: t.assigneeName } : null,
  ...(t.departingBookingId ? { reservationLeaving: t.departingBookingId } : {}),
  ...(t.arrivingBookingId ? { reservationArriving: t.arrivingBookingId } : {}),
  ...(t.nextArrival && t.type !== "mid_stay"
    ? { nextGuests: { arrive: t.nextArrival, expectedAt: t.expectedAt } }
    : {}),
  ...(t.notes ? { note: t.notes } : {}),
  ...(t.told.length > 0 ? { toldToCleaner: t.told.map((n) => n.body) } : {}),
  addedByHand: t.addedBy !== null,
});

/** Everybody a clean can be given to. */
const cleanersOf = async (ctx: ActorCtx) =>
  whoCleans(await ops(ctx).listCrews(), await ops(ctx).cleaners());

/** Whose new cleans of which places are theirs by themselves (CLN-2). */
async function regularlyAt(ctx: ActorCtx): Promise<Map<string, string[]>> {
  const { all, places } = await cleaning(ctx).habits();
  const at = new Map<string, string[]>();
  for (const { title, own } of places) {
    const { who } = cleaningHabits(all, own);
    if (who) at.set(who, [...(at.get(who) ?? []), title]);
  }
  return at;
}

/** A clean of this property, or a refusal that says where its id comes from. */
async function cleanIn(ctx: ActorCtx, i: { propertyId: string; cleanId: string }) {
  const t = await ops(ctx).task(i.cleanId);
  if (t?.propertyId !== i.propertyId) throw gone("clean", "list_cleans");
  return t;
}
const oneClean = (i: { cleanId: string }) => ({ kind: "turnover_task", id: i.cleanId });

export const listCleans = op({
  name: "list_cleans",
  title: "Cleans of the coming days",
  description:
    "Who cleans what and when: the cleans of the coming week, or of any days up to a month, each with the hour the room is free from, the hour it has to be ready by (null when nothing presses that day), and who has it. For a clean that nobody has it says who should take it (`suggested`) or why nobody fits, and who already said that they cannot (`cannot`: do not give it to them again without asking). type: changeover (guests leave and the next ones arrive the same day), departure, mid_stay (during a longer stay), deep, inspection, linen, extra (added by hand in an empty room). state: planned (nobody has it yet), assigned, accepted, on_site, done, inspected. `nextGuests` says on which day somebody sleeps there next and, when they said so, about what hour they come; `toldToCleaner` is what the team wrote for the cleaner about the stays before and after (tell_cleaners). `cleaners` lists everybody a clean can be given to; `regularlyAt` names the properties whose new cleans are theirs by themselves (set_regular_cleaner). get_clean says how one of them went.",
  permission: "turnover:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({
    firstDay: day.optional().describe("Omit for today"),
    lastDay: day.optional().describe("Included; omit for a week. At most 31 days in one call"),
    propertyId: id.optional().describe("One property; omit for all"),
    filter: z.enum(["all", "open"]).default("all").describe("open: only the ones nobody has"),
  }),
  rest: { method: "GET", path: "/api/v1/cleans" },
  run: async (ctx, i) => {
    const today = await portfolioToday(ctx);
    const first = i.firstDay ?? today;
    const last = i.lastDay ?? plus(first, 6);
    const days = LocalDate.parse(first).daysUntil(LocalDate.parse(last)) + 1;
    if (days < 1 || days > MAX_DAYS)
      throw badRequest(`Ask for 1 to ${MAX_DAYS} days, lastDay not before firstDay`);
    const from = first > today ? first : today;
    // days that are over need nobody any more: a suggestion starts today at the earliest
    const need =
      from <= last
        ? (
            await cleanersNeed(
              ctx,
              from,
              LocalDate.parse(from).daysUntil(LocalDate.parse(last)) + 1,
            )
          ).cleans
        : [];
    const crews = await ops(ctx).listCrews();
    const cleaners = await cleanersOf(ctx);
    const nameOf = new Map(cleaners.map((p) => [p.id, p.name]));
    const regular = await regularlyAt(ctx);
    const cleans = (await ops(ctx).tasksBetween(first, last))
      .filter((t) => i.propertyId === undefined || t.propertyId === i.propertyId)
      .filter((t) => i.filter === "all" || (t.assigneeId === null && t.state === "planned"));
    return {
      today,
      firstDay: first,
      lastDay: last,
      total: cleans.length,
      cleans: cleans.map((t) => {
        const n = need.find((x) => x.taskId === t.id);
        return {
          ...readClean(t),
          ...(t.assigneeId === null && t.declined.length > 0
            ? { cannot: t.declined.map((d) => ({ cleanerId: d.by, name: d.name })) }
            : {}),
          ...(n?.cleanerId
            ? {
                suggested: {
                  cleanerId: n.cleanerId,
                  name: nameOf.get(n.cleanerId) ?? null,
                  because: WHY[n.reason ?? "free"],
                },
              }
            : n?.nobody
              ? { nobodyFits: NOBODY[n.nobody] }
              : {}),
        };
      }),
      cleaners: cleaners.map((p) => {
        const mine = crews.filter((c) => c.members.some((m) => m.userId === p.id));
        return {
          cleanerId: p.id,
          name: p.name,
          crews: mine.map((c) => c.name),
          towns: mine.flatMap((c) => c.serviceArea?.split(",").map((x) => x.trim()) ?? []),
          regularlyAt: regular.get(p.id) ?? [],
        };
      }),
    };
  },
});

export const getClean = op({
  name: "get_clean",
  title: "Read a clean",
  description:
    'Read one clean in full, to answer "is the loft ready?" or "what did Ana find there?": who has it and whether they said yes (accepted) or have not answered yet (assigned), every step of the list and whether it is ticked, also while they are still at it, the photos they took, what they found broken, who said that they cannot do it and why, and when each thing happened. A photo is a JPEG at its `url`, read with the same key.',
  permission: "turnover:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({ cleanId: id.describe("From list_cleans") }),
  rest: { method: "GET", path: "/api/v1/cleans/{id}", idKey: "cleanId" },
  run: async (ctx, i) => {
    const { task, list, photos, problems, story } = await cleanPage(ctx, i.cleanId);
    const base = withoutEnding((await container()).config.NEXT_PUBLIC_APP_URL, "/");
    const shown = (all: readonly CleanPhoto[]) =>
      all.map((p) => ({ takenAt: p.takenAt, url: `${base}/api/v1/cleans/photos/${p.id}` }));
    return {
      ...readClean(task),
      steps: list.map((it) => ({
        step: it.label,
        done: it.done,
        ...(it.requiresPhoto ? { needsPhoto: true } : {}),
        photos: shown(it.photos),
      })),
      photosOfTheHome: shown(photos),
      foundBroken: problems.map((p) => ({
        ...{ repairId: p.id, description: p.description, state: p.state },
        photos: shown(p.photos),
      })),
      ...(task.declined.length > 0
        ? {
            cannot: task.declined.map((d) => ({ cleanerId: d.by, name: d.name, because: d.why })),
          }
        : {}),
      saidYesAt: story.acceptedAt,
      beganAt: story.startedAt,
      finishedAt: story.doneAt,
      inspectedAt: story.inspectedAt,
      takenOffAt: story.cancelledAt,
    };
  },
});

export const assignClean = op({
  name: "assign_clean",
  title: "Give a clean to somebody",
  description:
    "Give a clean to a cleaner, move it to another one, or take it back from whoever has it. The person is told on their phone. A clean that has begun stays with whoever is cleaning. `before` is who had it, to put it back.",
  permission: "turnover:assign",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: oneClean,
  schema: z.object({
    propertyId: id,
    cleanId: id.describe("From list_cleans"),
    cleanerId: id.nullable().describe("From `cleaners` in list_cleans; null: nobody has it"),
  }),
  rest: { method: "POST", path: "/api/v1/cleans/{id}/assign", idKey: "cleanId" },
  run: async (ctx, i) => {
    await cleanIn(ctx, i);
    const r = await giveClean(ctx, i.cleanId, i.cleanerId);
    if (!r)
      throw new HttpProblem(
        409,
        "begun",
        "This clean has begun or is done",
        "It stays with whoever cleaned it",
      );
    return { ...readClean(await cleanIn(ctx, i)), before: r.was };
  },
});

export const addCleanOp = op({
  name: "add_clean",
  title: "Add a clean",
  description:
    "Put one more clean on the plan: a clean in the middle of a stay or of a room that stood empty, a deep clean, an inspection, fresh linen. Cleans after a departure are planned by themselves: do not add those. Without hours it gets the ones that suit the day, after whoever leaves and before whoever comes. Refused when the room already has one like it that day.",
  permission: "turnover:assign",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: (i) => ({ kind: "property", id: i.propertyId }),
  schema: z.object({
    propertyId: id,
    room: z
      .string()
      .min(1)
      .max(60)
      .optional()
      .describe('The room\'s name, "201"; omit where the property is one home'),
    date: day,
    kind: z.enum(OWN_KINDS).default("clean"),
    from: hour.optional().describe("HH:MM, property time; omit for the hours that suit the day"),
    to: hour.optional(),
    cleanerId: id
      .nullable()
      .optional()
      .describe("From list_cleans; null: nobody yet; omit for whoever cleans there regularly"),
    note: z.string().trim().max(2000).optional().describe("What the cleaner should know"),
  }),
  rest: { method: "POST", path: "/api/v1/cleans", status: 201 },
  run: async (ctx, i) => {
    const room = await roomNamed(ctx, i.propertyId, i.room);
    if (!room) throw badRequest("This property has several rooms: say which one in `room`");
    const regular = isClean({ type: i.kind }) ? await cleaning(ctx).regularOf(i.propertyId) : null;
    const cleanerId = i.cleanerId === undefined ? regular?.id : i.cleanerId;
    const { taskId } = await addClean(ctx, { ...i, unitId: room.id, cleanerId });
    return readClean(await cleanIn(ctx, { propertyId: i.propertyId, cleanId: taskId }));
  },
});

export const skipCleanOp = op({
  name: "skip_clean",
  title: "No clean needed",
  description:
    "Take a clean off the plan because it is not needed (nobody slept there, the owner did it). It is not planned again for that departure; the person who had it is told. needed true puts it back, with whoever had it. A clean that has begun cannot be taken off.",
  permission: "turnover:assign",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: oneClean,
  schema: z.object({
    propertyId: id,
    cleanId: id.describe("From list_cleans"),
    needed: z.boolean().default(false).describe("false: no clean needed. true: needed after all"),
  }),
  rest: { method: "POST", path: "/api/v1/cleans/{id}/skip", idKey: "cleanId" },
  run: async (ctx, i) => {
    await cleanIn(ctx, i);
    if (i.needed) await unskipClean(ctx, i.cleanId);
    else await skipClean(ctx, i.cleanId);
    return { cleanId: i.cleanId, needed: i.needed };
  },
});

export const setRegularCleaner = op({
  name: "set_regular_cleaner",
  title: "Who cleans a property regularly",
  description:
    'Say who cleans one property regularly ("Ana does the loft from now on"). Its new cleans are theirs by themselves from then on, and so are at once the cleans to come that nobody has, and those that whoever cleaned there before had by themselves and never said yes to: `cleansFollowed`. What somebody gave out by hand or agreed to stays with whoever has it: `cleansStayed`. They are told on their phone what comes in the next two weeks, and can still say that they cannot do one. Inspections and linen are not given out like this. null: nobody regularly, each clean is given out one by one. `before` is who it was, to put it back.',
  permission: "turnover:assign",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: (i) => ({ kind: "cleaning_habits", id: i.propertyId }),
  schema: z.object({
    propertyId: id,
    cleanerId: id.nullable().describe("From `cleaners` in list_cleans; null: nobody regularly"),
  }),
  rest: {
    method: "PUT",
    path: "/api/v1/properties/{id}/regular-cleaner",
    idKey: "propertyId",
  },
  run: async (ctx, i) => {
    const people = await cleanersOf(ctx);
    const person = (who: string | null) =>
      who === null
        ? null
        : { cleanerId: who, name: people.find((p) => p.id === who)?.name ?? null };
    if (i.cleanerId !== null && !people.some((p) => p.id === i.cleanerId))
      throw new HttpProblem(
        404,
        "no_such_cleaner",
        "Nobody by that id cleans here",
        "Use a cleanerId from `cleaners` in list_cleans",
      );
    const { place, before, moved, stay } = await regularlyThere(ctx, i.propertyId, i.cleanerId);
    return {
      ...{ propertyId: i.propertyId, place, cleaner: person(i.cleanerId), before: person(before) },
      ...{ cleansFollowed: moved, cleansStayed: stay },
    };
  },
});

// ---- repairs --------------------------------------------------------------------------------

const readRepair = (r: RepairRow) => ({
  repairId: r.id,
  propertyId: r.propertyId,
  place: placeName(r.propertyTitle, r.unitName),
  description: r.description,
  severity: r.severity,
  state: r.state,
  reportedAt: r.createdAt,
  reportedBy: r.reportedVia,
  assignedTo: r.assigneeId ? { personId: r.assigneeId, name: r.assigneeName } : null,
  contractor: r.vendor,
  outcome: r.outcome,
  costMinor: r.costMinor,
  currency: r.currency,
  ownerPays: r.rebillToOwner,
  roomOffSaleUntil: r.block?.until ?? null,
  ...(r.stays
    ? {
        guests: r.stays.map((s) => ({
          arrives: s.arrivalDate,
          leaves: s.departureDate,
          checkIn: s.checkIn,
          checkOut: s.checkOut,
        })),
      }
    : {}),
  ...(r.threadId ? { conversationId: r.threadId } : {}),
});

async function repairIn(ctx: ActorCtx, i: { propertyId: string; repairId: string }) {
  const r = await repairs(ctx).hold(i.repairId);
  if (r?.propertyId !== i.propertyId) throw gone("repair", "list_repairs");
  return r;
}

export const listRepairs = op({
  name: "list_repairs",
  title: "Repairs",
  description:
    "What is broken, the pressing first, then what was fixed in the last month: where, how urgent, who has it or which contractor was called, what it cost, until when the room is off sale, and when guests are in the room, so that a visit can be planned around them. `people` lists everybody a repair can be given to.",
  permission: "maintenance:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({
    propertyId: id.optional().describe("One property; omit for all"),
    filter: z
      .enum(["open", "all"])
      .default("open")
      .describe("all: also what was fixed in the last 30 days"),
  }),
  rest: { method: "GET", path: "/api/v1/repairs" },
  run: async (ctx, i) => {
    const rows = (await repairs(ctx).list())
      .filter((r) => i.propertyId === undefined || r.propertyId === i.propertyId)
      .filter((r) => i.filter === "all" || r.state !== "closed");
    return {
      today: await portfolioToday(ctx),
      total: rows.length,
      repairs: rows.map(readRepair),
      people: (await repairs(ctx).people()).map((p) => ({ personId: p.id, name: p.name })),
    };
  },
});

export const openRepair = op({
  name: "open_repair",
  title: "Report something broken",
  description:
    "Open a repair at a property: what is broken, how urgent, and who should look at it, who is told on their phone. offSale keeps the room free of guests for those nights on every channel; it is refused when somebody has booked it. For something a guest wrote, use report_problem, which keeps the conversation with it.",
  permission: "maintenance:create",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: (i) => ({ kind: "property", id: i.propertyId }),
  schema: z.object({
    propertyId: id,
    room: z
      .string()
      .min(1)
      .max(60)
      .optional()
      .describe('The room\'s name, "201"; omit for the whole property'),
    description: z.string().trim().min(1).max(2000),
    severity: z
      .enum(REPAIR_SEVERITIES)
      .default("normal")
      .describe("urgent: guests cannot stay or get in; high: today; normal: this week"),
    assignTo: id.optional().describe("From `people` in list_repairs; omit to leave it open"),
    offSale: z
      .object({ firstNight: day, lastNight: day })
      .optional()
      .describe("Nights to keep the room free of guests, both included"),
  }),
  rest: { method: "POST", path: "/api/v1/repairs", status: 201 },
  run: async (ctx, i) => {
    const room = await roomNamed(ctx, i.propertyId, i.room);
    if (i.offSale && !room)
      throw badRequest(
        "This property has several rooms: say which one in `room` to take it off sale",
      );
    if (i.offSale && i.offSale.lastNight < i.offSale.firstNight)
      throw badRequest("lastNight is before firstNight");
    const repairId = await reportRepair(ctx, {
      propertyId: i.propertyId,
      unitId: room?.id ?? null,
      severity: i.severity,
      description: i.description,
      assigneeId: i.assignTo ?? null,
      offSale: i.offSale ? { from: i.offSale.firstNight, lastNight: i.offSale.lastNight } : null,
    });
    return readRepair(await repairIn(ctx, { propertyId: i.propertyId, repairId }));
  },
});

const minor = given(z.number().int().min(0).max(1_000_000_000));

export const updateRepair = op({
  name: "update_repair",
  title: "Update a repair",
  description:
    "Give a repair to somebody, name the contractor who was called, write down what was done and what it cost, or say that it is fixed. Only what is given changes; null clears it. ownerPays puts the cost on the owner's next statement once somebody has approved the expense. fixed true closes it, and backOnSale sells the room it was kept free for again from tonight; fixed false opens it again.",
  permission: "maintenance:update",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: (i) => ({ kind: "maintenance_issue", id: i.repairId }),
  schema: z.object({
    propertyId: id,
    repairId: id.describe("From list_repairs"),
    assignTo: id.nullable().optional().describe("From `people` in list_repairs; null: nobody"),
    contractor: z.string().trim().min(1).max(200).nullable().optional(),
    outcome: z.string().trim().min(1).max(2000).nullable().optional().describe("What was done"),
    costMinor: minor.nullable().optional().describe("In the property's currency, minor units"),
    ownerPays: z.boolean().optional(),
    fixed: z.boolean().optional(),
    backOnSale: z.boolean().default(false).describe("With fixed true: sell the room again"),
  }),
  rest: { method: "POST", path: "/api/v1/repairs/{id}", idKey: "repairId" },
  run: async (ctx, i) => {
    const had = await repairIn(ctx, i);
    await saveRepair(ctx, {
      issueId: had.id,
      vendor: i.contractor === undefined ? had.vendor : i.contractor,
      outcome: i.outcome === undefined ? had.outcome : i.outcome,
      costMinor: i.costMinor === undefined ? had.costMinor : i.costMinor,
      rebillToOwner: i.ownerPays ?? had.rebillToOwner,
      fixed: i.fixed,
      backOnSale: i.backOnSale,
    });
    if (i.assignTo !== undefined) {
      if (!(await rightsOf(ctx))("maintenance:assign"))
        throw forbidden("maintenance:assign", "no_grant");
      if (!(await giveRepair(ctx, { issueId: had.id, to: i.assignTo })))
        throw new HttpProblem(
          409,
          "fixed",
          "This repair is fixed",
          "Open it again with fixed false to give it to somebody",
        );
    }
    return readRepair(await repairIn(ctx, i));
  },
});

export const WORK_OPS = [
  listCleans,
  getClean,
  assignClean,
  addCleanOp,
  skipCleanOp,
  setRegularCleaner,
  listRepairs,
  openRepair,
  updateRepair,
] as const;
