import { z } from "zod";
import { LocalDate } from "@pms/core";
import { DrizzleOperationsRepository, type TaskRow } from "@pms/db";
import { homeName } from "@pms/jobs";
import { portfolioToday } from "../check-in-desk";
import { assignClean, cleanersDesk, saveCleanNote } from "../cleaning";
import { container } from "../container";
import { HttpProblem } from "../errors";
import { op } from "./op";

/**
 * Cleaning for the host's assistant (spec 04 §4.7a, spec 08 §8.7a): what is to be done, who does
 * it, and giving a clean to somebody. How to get in and the cleaners' own links never leave the
 * console: whoever holds one of them can open a door.
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
const MAX_DAYS = 62;
const STATE: Record<TaskRow["state"], string> = {
  planned: "nobody is down for it",
  assigned: "given to somebody who has not said yes yet",
  accepted: "they said yes",
  on_site: "they are there now",
  done: "finished",
  inspected: "finished and checked",
  cancelled: "called off",
};

const cleanRow = (t: TaskRow) => ({
  id: t.id,
  propertyId: t.propertyId,
  home: homeName({ ...t, oneUnit: t.unitName === t.propertyTitle }),
  date: t.date,
  from: t.windowFrom,
  /** Null: no guests arrive that day, so there is no hour by which it has to be done. */
  until: t.windowTo >= "23:00" ? null : t.windowTo,
  kind: t.type,
  guestsArriveThatDay: t.isSameDay,
  status: STATE[t.state],
  cleaner: t.assigneeId ? { id: t.assigneeId, name: t.assigneeName } : null,
  cannot: t.declined.map((d) => ({ name: d.name, why: d.why ?? null })),
  guestsLeftAt: t.guestsLeftAt,
  photos: t.photoCount,
  note: t.notes,
});

export const listCleans = op({
  name: "list_cleans",
  title: "List cleans",
  description:
    "What has to be cleaned from one day to another: which home, from when until when, who does it and how far they are. until is null when no guests arrive that day. cannot lists who was asked and said no. Use show=nobody for the ones that still need somebody; list_cleaners says who there is.",
  permission: "turnover:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({
    from: day.optional().describe("First day, today when left out"),
    until: day.optional().describe("Last day (included), a week later when left out"),
    propertyId: z.string().uuid().optional().describe("Only this property"),
    show: z.enum(["all", "nobody"]).default("all"),
  }),
  rest: { method: "GET", path: "/api/v1/cleans" },
  run: async (ctx, i) => {
    const from = i.from ?? (await portfolioToday(ctx, await container())).toString();
    const until = i.until ?? LocalDate.parse(from).plusDays(6).toString();
    if (until < from || until > LocalDate.parse(from).plusDays(MAX_DAYS).toString())
      throw new HttpProblem(422, "invalid_range", `Pass at most ${String(MAX_DAYS)} days`);
    const all = await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).tasksBetween(from, until);
    const cleans = all.filter(
      (t) =>
        (!i.propertyId || t.propertyId === i.propertyId) &&
        (i.show === "all" || (!t.assigneeId && t.state === "planned")),
    );
    return { from, until, cleans: cleans.map(cleanRow) };
  },
});

export const listCleaners = op({
  name: "list_cleaners",
  title: "List cleaners",
  description:
    "Everybody a clean can be given to, and who cleans which home as a rule. Cleaners with a personal link show whether they have opened it, how many cleans they have in the next two weeks and how many they finished this month and last month. New cleans of a home go to its regular cleaner by themselves.",
  permission: "turnover:assign",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({}),
  rest: { method: "GET", path: "/api/v1/cleaners" },
  run: async (ctx) => {
    const desk = await cleanersDesk(ctx);
    return {
      cleaners: desk.people.map((p) => {
        const c = desk.cleaners.find((x) => x.id === p.id);
        return {
          id: p.id,
          name: p.name,
          ...(c
            ? {
                language: c.language,
                linkOpenedAt: c.seenAt,
                cleansInTwoWeeks: c.ahead,
                finished: c.finished,
              }
            : { member: true }),
        };
      }),
      homes: desk.homes.map((h) => ({
        propertyId: h.propertyId,
        home: h.title,
        cleaner: h.assigneeId ? { id: h.assigneeId, name: h.assigneeName } : null,
        cleansWithNobody: h.nobody,
        wayInWrittenDown: h.access !== null,
      })),
    };
  },
});

export const assignCleanOp = op({
  name: "assign_clean",
  title: "Give a clean to somebody",
  description:
    "Give one clean to a cleaner from list_cleaners, or to nobody, and leave a note that they read with the job. Whoever has it now and whoever had it before get an email when they have an address.",
  permission: "turnover:assign",
  scope: "property",
  write: true,
  resolveScope: (i) => ({ kind: "property", id: i.propertyId }),
  subject: (i) => ({ kind: "turnover_task", id: i.cleanId }),
  schema: z.object({
    propertyId: z.string().uuid().describe("Property id from list_cleans"),
    cleanId: z.string().uuid().describe("Clean id from list_cleans"),
    cleanerId: z
      .union([z.string().uuid(), z.literal("nobody")])
      .describe("Id from list_cleaners, or nobody"),
    note: z.string().max(2_000).optional().describe("Replaces the note; empty takes it away"),
  }),
  rest: { method: "POST", path: "/api/v1/cleans/{id}", idKey: "cleanId" },
  run: async (ctx, i) => {
    const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
    const clean = await ops.task(i.cleanId);
    if (clean?.propertyId !== i.propertyId)
      throw new HttpProblem(404, "not_found", "No such clean in this property");
    if (["done", "inspected", "cancelled"].includes(clean.state))
      throw new HttpProblem(422, "clean_over", `This clean is over: ${STATE[clean.state]}`);
    await assignClean(ctx, {
      taskId: i.cleanId,
      assigneeId: i.cleanerId === "nobody" ? null : i.cleanerId,
    });
    if (i.note !== undefined) await saveCleanNote(ctx, i.cleanId, i.note);
    return { clean: cleanRow((await ops.task(i.cleanId))!) };
  },
});
