import {
  cleanerLanguage,
  cleanSteps,
  phoneDigits,
  type ChecklistItem,
  type CleanerLanguage,
  type TaskState,
} from "@pms/core";
import {
  DrizzleCleaningRepository,
  DrizzleOperationsRepository,
  rawRows,
  sql,
  type CleanedHome,
  type CleanerListRow,
  type TaskRow,
} from "@pms/db";
import {
  cleanerUrl,
  giveClean,
  homeName,
  notifyTeam,
  photoPath,
  planCleans,
  reportFromClean,
  setHomeCleaning,
} from "@pms/jobs";
import { cleanWords } from "../components/clean-words";
import { day } from "../lib/format";
import { portfolioToday } from "./check-in-desk";
import { container } from "./container";
import { notFound } from "./errors";
import type { ActorCtx } from "./with-permission";

/**
 * Who cleans, for the console and the API (spec 08 §8.7a; personas: the operations coordinator
 * and the owner-operator). What a clean does by itself lives in `@pms/jobs`.
 */

/** Somebody a clean can be given to: a member of the team, or a cleaner with a link. */
export interface Person {
  id: string;
  name: string;
  byLink: boolean;
  /** Whether cleaning is what they do here; whoever is looking can take a clean too. */
  cleans: boolean;
}

/** The way to a cleaner's page, and the words to send along in a chat. */
export interface Share {
  url: string;
  text: string;
  /** Digits with the country code, when they have a telephone. */
  phone: string | null;
  email: boolean;
}

export interface CleanersDesk {
  cleaners: Array<CleanerListRow & { share: Share }>;
  homes: CleanedHome[];
  people: Person[];
  /** The language most likely spoken where the host is. */
  language: CleanerLanguage;
}

const depsOf = async () => {
  const { clock, config, crypto } = await container();
  return { clock, crypto, appUrl: config.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "") };
};
const today = async (ctx: ActorCtx) => (await portfolioToday(ctx, await container())).toString();

/** Everybody a clean can be given to: the crews, whoever asks, and the cleaners with a link. */
export const peopleWhoClean = (ctx: ActorCtx): Promise<Person[]> =>
  rawRows<Person>(
    ctx.tx,
    sql`select u.id, u.name, false as "byLink", u.id in (select user_id from crew_member) as cleans from "user" u
        where u.id = ${ctx.userId} or u.id in (select user_id from crew_member)
        union all
        select id, name, true, true from cleaner where archived_at is null
        order by 3 desc, 2, 1`,
  );

/** OPS-2: an order for the day's cleans; false when nobody cleans here yet. */
export const planDay = async (ctx: ActorCtx, date: string): Promise<boolean> =>
  planCleans(await depsOf(), ctx.tx, ctx.orgId, { date, by: ctx.userId });

export async function cleanersDesk(ctx: ActorCtx): Promise<CleanersDesk> {
  const deps = await depsOf();
  const repo = new DrizzleCleaningRepository(ctx.tx, ctx.orgId, deps.crypto);
  const [org] = await rawRows<{ name: string; country: string }>(
    ctx.tx,
    sql`select name, country from organization where id = ${ctx.orgId}`,
  );
  const day = await today(ctx);
  const [cleaners, homes, people] = await Promise.all([
    repo.list(day),
    repo.homes(day),
    peopleWhoClean(ctx),
  ]);
  return {
    cleaners: await Promise.all(
      cleaners.map(async (c) => {
        const url = (await cleanerUrl(deps, ctx.tx, ctx.orgId, c.id)) ?? "";
        const say = cleanWords(cleanerLanguage(c.language));
        return {
          ...c,
          share: {
            url,
            text: say("share", { name: c.name, host: org?.name ?? "", url }),
            phone: c.phone,
            email: c.email !== null,
          },
        };
      }),
    ),
    homes,
    people,
    language: spokenIn(org?.country ?? ""),
  };
}

/** Portugal speaks Portuguese: a good first guess, changed with one touch. */
function spokenIn(country: string): CleanerLanguage {
  try {
    return cleanerLanguage(new Intl.Locale(`und-${country}`).maximize().language);
  } catch {
    return "en";
  }
}

export interface CleanerWish {
  id: string | null;
  name: string;
  phone: string;
  email: string;
  language: CleanerLanguage;
  /** The homes that are theirs as a rule; any other home of theirs becomes nobody's. */
  homes: readonly string[];
  /** Send them their link now. */
  mail: boolean;
}
export type CleanerAnswer =
  { ok: true; id: string; given: number } | { ok: false; problem: "phone" | "email" };

/** Adds somebody who cleans, or changes them. A new one has a page from this moment on. */
export async function saveCleaner(ctx: ActorCtx, w: CleanerWish): Promise<CleanerAnswer> {
  const phone = w.phone.trim() ? phoneDigits(w.phone) : null;
  if (w.phone.trim() && !phone) return { ok: false, problem: "phone" };
  const email = w.email.trim().toLowerCase() || null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, problem: "email" };
  const deps = await depsOf();
  const repo = new DrizzleCleaningRepository(ctx.tx, ctx.orgId, deps.crypto);
  const person = { name: w.name.trim(), email, phone, language: w.language };
  if (w.id && !(await repo.get(w.id))) throw notFound();
  if (w.id) await repo.change(w.id, person);
  const id = w.id ?? (await repo.create({ ...person, createdBy: ctx.userId }));
  let given = 0;
  for (const h of await repo.homes(await today(ctx))) {
    const theirs = w.homes.includes(h.propertyId);
    if (theirs === (h.assigneeId === id)) continue;
    given += await setHomeCleaning(deps, ctx.tx, ctx.orgId, {
      propertyId: h.propertyId,
      assigneeId: theirs ? id : null,
      by: ctx.userId,
    });
  }
  if (w.mail && email) await mailLink(ctx, id);
  return { ok: true, id, given };
}

/** Their link by e-mail, in their language. */
export async function mailLink(ctx: ActorCtx, cleanerId: string): Promise<void> {
  const deps = await depsOf();
  const who = await new DrizzleCleaningRepository(ctx.tx, ctx.orgId, deps.crypto).get(cleanerId);
  if (!who?.email) throw notFound();
  const now = deps.clock.now().toString();
  await notifyTeam(ctx.tx, ctx.orgId, now, {
    kind: "link",
    to: cleanerId,
    params: { name: who.name },
    dedupeKey: `${cleanerId}:${now}`,
  });
}

export const newLink = async (ctx: ActorCtx, cleanerId: string): Promise<void> =>
  new DrizzleCleaningRepository(ctx.tx, ctx.orgId, (await depsOf()).crypto).renewLink(cleanerId);

/** Somebody who no longer cleans here; what was theirs and is still to come is nobody's again. */
export async function removeCleaner(ctx: ActorCtx, cleanerId: string): Promise<number> {
  const deps = await depsOf();
  const repo = new DrizzleCleaningRepository(ctx.tx, ctx.orgId, deps.crypto);
  return (await repo.remove(cleanerId, await today(ctx))).length;
}

/** Who cleans a home as a rule, and how they get in. Returns how many open cleans found somebody. */
export const saveHome = async (
  ctx: ActorCtx,
  home: { propertyId: string; assigneeId: string | null; access: string },
): Promise<number> =>
  setHomeCleaning(await depsOf(), ctx.tx, ctx.orgId, { ...home, by: ctx.userId });

// ---- one clean ------------------------------------------------------------------------------

export interface CleanView {
  task: TaskRow;
  title: string;
  list: Array<ChecklistItem & { done: boolean; photos: string[] }>;
  /** Photos of the home that belong to no item; addresses the console can show. */
  photos: string[];
  /** What is running out there. */
  needed: string[];
  problems: Array<{ id: string; description: string; state: string; at: string; photos: string[] }>;
  moments: {
    acceptedAt: string | null;
    startedAt: string | null;
    doneAt: string | null;
    inspectedAt: string | null;
  };
  people: Person[];
  /** For a cleaner without an account: the question "can you?", ready to be sent. */
  share: Share | null;
}

const RUNNING_OUT = "restock:";
const iso = (column: string) =>
  sql.raw(`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`);

/** Everything about one clean: who does it, what was ticked and photographed, what went wrong. */
export async function cleanView(ctx: ActorCtx, taskId: string): Promise<CleanView> {
  const deps = await depsOf();
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  const repo = new DrizzleCleaningRepository(ctx.tx, ctx.orgId, deps.crypto);
  const task = await ops.task(taskId);
  if (!task) throw notFound();
  const [checklist, photos, problems, people, [moments], [home]] = await Promise.all([
    ops.checklistFor(task.type),
    repo.photos([taskId]),
    repo.problems([taskId]),
    peopleWhoClean(ctx),
    rawRows<CleanView["moments"]>(
      ctx.tx,
      sql`select ${iso("accepted_at")} as "acceptedAt", ${iso("started_at")} as "startedAt",
            ${iso("done_at")} as "doneAt", ${iso("inspected_at")} as "inspectedAt"
          from turnover_task where id = ${taskId}`,
    ),
    rawRows<{ one: boolean }>(
      ctx.tx,
      sql`select count(*) = 1 as one from unit where property_id = ${task.propertyId} and archived_at is null`,
    ),
  ]);
  const items = checklist?.items ?? [];
  const of = (fit: (p: (typeof photos)[number]) => boolean) =>
    photos.filter(fit).map((p) => photoPath(p.id));
  const title = homeName({ ...task, oneUnit: home?.one ?? true });
  return {
    task,
    title,
    list: items.map((it) => ({
      ...it,
      done: task.progress.some((p) => p.key === it.key && p.done),
      photos: of((p) => p.itemKey === it.key),
    })),
    photos: of((p) => !p.issueId && !items.some((it) => it.key === p.itemKey)),
    needed: task.progress
      .filter((p) => p.done && p.key.startsWith(RUNNING_OUT))
      .map((p) => p.key.slice(RUNNING_OUT.length)),
    problems: problems.map((x) => ({ ...x, photos: of((p) => p.issueId === x.id) })),
    moments: moments!,
    people,
    share: task.byLink && task.assigneeId ? await askFor(ctx, task, title) : null,
  };
}

/** "Can you clean …?", in the language of whoever is asked. */
async function askFor(ctx: ActorCtx, task: TaskRow, home: string): Promise<Share | null> {
  const deps = await depsOf();
  const who = await new DrizzleCleaningRepository(ctx.tx, ctx.orgId, deps.crypto).get(
    task.assigneeId!,
  );
  const url = who ? await cleanerUrl(deps, ctx.tx, ctx.orgId, who.id) : null;
  if (!who || !url) return null;
  const locale = cleanerLanguage(who.language);
  const say = cleanWords(locale);
  const hours =
    task.windowTo >= "23:00"
      ? say("hoursFrom", { from: task.windowFrom })
      : say("hours", { from: task.windowFrom, to: task.windowTo });
  const text = say("ask", { name: who.name, home, date: day(task.date, locale), hours, url });
  return { url, text, phone: who.phone, email: who.email !== null };
}

export async function saveCleanNote(ctx: ActorCtx, taskId: string, note: string): Promise<void> {
  const { crypto } = await depsOf();
  const repo = new DrizzleCleaningRepository(ctx.tx, ctx.orgId, crypto);
  await repo.saveNote(taskId, note.trim() || null);
}

/** Gives a clean to somebody or to nobody; they and whoever had it are told. */
export const assignClean = async (
  ctx: ActorCtx,
  i: Omit<Parameters<typeof giveClean>[3], "by">,
): Promise<void> => giveClean(await depsOf(), ctx.tx, ctx.orgId, { ...i, by: ctx.userId });

/**
 * The host says it is finished, because somebody told them so. The list is not asked for: they
 * answer for it themselves. Null when nobody is down for the clean or it is over already.
 */
export async function finishClean(ctx: ActorCtx, taskId: string): Promise<TaskState | null> {
  const ops = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
  const task = await ops.task(taskId);
  if (!task) throw notFound();
  const steps = cleanSteps(task.state, "done");
  if (!steps?.length) return null;
  for (const to of steps) await ops.setState(taskId, to);
  await ops.setUnitStatus(task.unitId, "clean");
  return "done";
}

/** Something wrong with the home, found while cleaning by a member of the team. */
export async function reportProblem(
  ctx: ActorCtx,
  i: { taskId: string; what: string; severity?: string; photos: readonly string[] },
): Promise<string | null> {
  const [me] = await rawRows<{ name: string }>(
    ctx.tx,
    sql`select name from "user" where id = ${ctx.userId}`,
  );
  const who = { id: ctx.userId, name: me?.name ?? "" };
  return reportFromClean(await depsOf(), ctx.tx, ctx.orgId, who, i);
}
