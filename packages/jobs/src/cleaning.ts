import {
  addressLine,
  byCharacter,
  checklistBlockers,
  cleanSteps,
  dayIn,
  DomainError,
  Id,
  LocalDate,
  localToInstant,
  suggestRoute,
  wayIn,
  type ChecklistItem,
  type Clock,
  type Crypto,
  type TaskState,
} from "@pms/core";
import {
  asSystem,
  cleanerByToken,
  DrizzleCleaningRepository,
  DrizzleOperationsRepository,
  eraseOldCleanPhotos,
  portfolioToday,
  rawRows,
  sql,
  withoutTenant,
  type CleanerJobRow,
  type CleanerRow,
  type CleanPhotoRow,
  type FinishedCleans,
  type TaskRow,
  type Db,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { eachOrg, oneByOne } from "./each-org.js";
import { notifyTeam } from "./notifications.js";

/**
 * People who clean, with an account or with nothing but a link (spec 08 §8.7a): who gets a job,
 * who hears about it, and what they can do on their page.
 */
export interface CleaningDeps {
  clock: Clock;
  crypto: Crypto;
}

/** How far ahead a new job is worth a mail of its own; later ones wait on the page and in the calendar. */
const SOON_DAYS = 14;
/** What a cleaner's page looks ahead. */
export const PAGE_DAYS = 60;
/** Photos of one clean: enough for every room, too few to fill somebody else's disk. */
export const MAX_PHOTOS = 40;
export const MAX_PHOTO_BYTES = 1_500_000;
/** OPS-8: long enough for any site's complaints, then gone. */
const KEEP_PHOTOS_DAYS = 90;

const cleaningOf = (deps: Pick<CleaningDeps, "crypto">, tx: Tx, orgId: string) =>
  new DrizzleCleaningRepository(tx, orgId, deps.crypto);

/** "Chiado Loft", and which of its rooms when it has more than one. */
export const homeName = (j: {
  propertyTitle: string;
  unitName: string;
  oneUnit: boolean;
}): string =>
  j.oneUnit || !j.unitName || j.unitName === j.propertyTitle
    ? j.propertyTitle
    : `${j.propertyTitle} · ${j.unitName}`;

// ---- who does it (CLN-2, CLN-3) ---------------------------------------------------------

interface JobNotice {
  id: string;
  date: string;
  windowFrom: string;
  windowTo: string;
}

/** Tells people about jobs that are theirs since now, when they are close enough to matter today. */
export async function tellOfNewJobs(
  deps: CleaningDeps,
  tx: Tx,
  orgId: string,
  propertyId: string,
  assigneeId: string,
  jobs: readonly JobNotice[],
  withinDays = SOON_DAYS,
): Promise<number> {
  const [p] = await rawRows<{ timezone: string; address: Record<string, string> }>(
    tx,
    sql`select timezone, address from property where id = ${propertyId}`,
  );
  const now = deps.clock.now().toString();
  const today = dayIn(now, p?.timezone ?? "UTC");
  const last = LocalDate.parse(today).plusDays(withinDays).toString();
  const near = jobs.filter((j) => j.date >= today && j.date <= last);
  for (const j of near)
    await notifyTeam(tx, orgId, now, {
      kind: "task_new",
      to: assigneeId,
      propertyId,
      params: {
        date: j.date,
        from: j.windowFrom,
        to: j.windowTo,
        address: addressLine(p!.address),
      },
      path: "/cleaner",
      text: `A clean on ${j.date} from ${j.windowFrom} is yours`,
      ref: { taskId: j.id },
      dedupeKey: `${j.id}:${assigneeId}:${now}`,
    });
  return near.length;
}

/**
 * Gives a clean to somebody, or to nobody. Whoever has it now hears about it, and so does whoever
 * had it before; the person who presses the button does not get a mail about their own decision.
 */
export async function giveClean(
  deps: CleaningDeps,
  tx: Tx,
  orgId: string,
  i: {
    taskId: string;
    assigneeId: string | null;
    by: string | null;
    crewId?: string | null;
    sequence?: number;
    travelMinutes?: number;
  },
): Promise<void> {
  const [t] = await rawRows<{
    assignee_id: string | null;
    property_id: string;
    timezone: string;
    date: string;
    window_from: string;
    window_to: string;
  }>(
    tx,
    sql`select t.assignee_id, t.property_id, p.timezone, t.date::text, t.window_from, t.window_to
        from turnover_task t join property p on p.id = t.property_id where t.id = ${i.taskId} for update of t`,
  );
  if (!t) throw new DomainError("clean_gone", "this clean no longer exists");
  // the same person again: what they said and did stays
  if (t.assignee_id === i.assigneeId && i.sequence === undefined) return;
  if (i.assigneeId && !(await canClean(tx, orgId, i.assigneeId)))
    throw new DomainError("cleaner_gone", "this person does not clean here any more");
  await new DrizzleOperationsRepository(tx, orgId).assign(
    i.taskId,
    i.assigneeId,
    i.crewId ?? null,
    i.sequence,
    i.travelMinutes,
  );
  if (t.assignee_id === i.assigneeId) return;
  const now = deps.clock.now().toString();
  const today = dayIn(now, t.timezone);
  if (i.assigneeId && i.assigneeId !== i.by)
    await tellOfNewJobs(deps, tx, orgId, t.property_id, i.assigneeId, [
      { id: i.taskId, date: t.date, windowFrom: t.window_from, windowTo: t.window_to },
    ]);
  if (t.assignee_id && t.assignee_id !== i.by && t.date >= today)
    await notifyTeam(tx, orgId, now, {
      kind: "task_given_away",
      to: t.assignee_id,
      propertyId: t.property_id,
      params: { date: t.date },
      path: "/cleaner",
      text: `Somebody else does the clean on ${t.date}`,
      ref: { taskId: i.taskId },
      dedupeKey: `${i.taskId}:${t.assignee_id}:${now}`,
    });
}

/** Minutes a clean takes, and those one person cleans in a day. */
const CLEAN_MINUTES = { changeover: 120, other: 90 };
const DAY_MINUTES = 480;
const coordinate = (text: string | null | undefined): number | null =>
  text && Number.isFinite(Number(text)) ? Number(text) : null;

/**
 * OPS-2: an order for the day's cleans. What is somebody's already stays theirs and finds its
 * place in their day; what is nobody's goes to whoever can be there soonest. False when nobody
 * cleans here yet.
 */
export async function planCleans(
  deps: CleaningDeps,
  tx: Tx,
  orgId: string,
  i: { date: string; by: string | null },
): Promise<boolean> {
  const ops = new DrizzleOperationsRepository(tx, orgId);
  const tasks = (await ops.tasksOn(i.date)).filter(
    (t) => t.state === "planned" || t.state === "assigned",
  );
  const crews = await ops.listCrews();
  const crewOf = (id: string) => crews.find((c) => c.members.some((m) => m.userId === id));
  const onMap = (await ops.homesOnMap()).filter((home) => home.lat && home.lng);
  // where the crew starts, or else a home they look after anyway
  const spotOf = (id: string) => {
    const crew = crewOf(id);
    const spot = crew?.lat && crew.lng ? crew : onMap.find((home) => home.cleanerId === id);
    return { lat: coordinate(spot?.lat), lng: coordinate(spot?.lng) };
  };
  const byLink = await rawRows<{ id: string }>(
    tx,
    sql`select id from cleaner where archived_at is null order by id`,
  );
  const people = new Set([
    ...crews.flatMap((c) => c.members.map((m) => m.userId)),
    ...byLink.map((c) => c.id),
    ...tasks.flatMap((t) => (t.assigneeId ? [t.assigneeId] : [])),
  ]);
  if (people.size === 0) return false;
  const at = (t: TaskRow, time: string) =>
    new Date(localToInstant(t.date, time, t.timezone)).toISOString();
  // the day begins when the first guests have left
  const starts =
    tasks.map((t) => at(t, t.windowFrom)).sort(byCharacter)[0] ?? `${i.date}T09:00:00.000Z`;
  const { plans } = suggestRoute(
    tasks.map((t) => ({
      id: t.id,
      lat: coordinate(t.lat),
      lng: coordinate(t.lng),
      place: t.propertyId,
      deadline: at(t, t.windowTo),
      durationMinutes: t.type === "changeover" ? CLEAN_MINUTES.changeover : CLEAN_MINUTES.other,
      workerId: t.assigneeId,
      declinedBy: t.declined.map((d) => d.by),
    })),
    [...people].map((id) => ({
      id,
      ...spotOf(id),
      startsAt: starts,
      capacityMinutes: DAY_MINUTES,
    })),
  );
  for (const p of plans)
    for (const s of p.stops)
      await giveClean(deps, tx, orgId, {
        taskId: s.taskId,
        assigneeId: p.workerId,
        by: i.by,
        crewId: crewOf(p.workerId)?.id ?? null,
        sequence: s.sequence,
        travelMinutes: s.travelMinutesEstimate,
      });
  return true;
}

/** A member of the team, or a cleaner whose link still works. */
async function canClean(tx: Tx, orgId: string, id: string): Promise<boolean> {
  const rows = await rawRows(
    tx,
    sql`select 1 from cleaner where id = ${id} and archived_at is null
        union all select 1 from org_membership where user_id = ${id} and org_id = ${orgId} limit 1`,
  );
  return rows.length > 0;
}

/**
 * Who cleans a home as a rule, and how they get in (CLN-2). The cleans nobody is down for are
 * theirs at once; only those of today and tomorrow are worth a mail each. Returns how many.
 */
export async function setHomeCleaning(
  deps: CleaningDeps,
  tx: Tx,
  orgId: string,
  home: {
    propertyId: string;
    assigneeId: string | null;
    /** Left out: what is written down stays. */
    access?: string | null;
    by: string | null;
  },
): Promise<number> {
  const repo = cleaningOf(deps, tx, orgId);
  if (home.assigneeId && !(await canClean(tx, orgId, home.assigneeId)))
    throw new DomainError("cleaner_gone", "this person does not clean here any more");
  await repo.saveHome(home.propertyId, {
    assigneeId: home.assigneeId,
    access:
      home.access === undefined
        ? (await repo.home(home.propertyId)).access
        : home.access?.trim() || null,
  });
  if (!home.assigneeId) return 0;
  const [p] = await rawRows<{ timezone: string }>(
    tx,
    sql`select timezone from property where id = ${home.propertyId}`,
  );
  const today = dayIn(deps.clock.now().toString(), p?.timezone ?? "UTC");
  const given = await repo.giveOpen(home.propertyId, home.assigneeId, today);
  if (home.assigneeId !== home.by)
    await tellOfNewJobs(deps, tx, orgId, home.propertyId, home.assigneeId, given, 1);
  return given.length;
}

// ---- the link ----------------------------------------------------------------------------

export async function cleanerUrl(
  deps: Pick<CleaningDeps, "crypto"> & { appUrl: string },
  tx: Tx,
  orgId: string,
  cleanerId: string,
): Promise<string | null> {
  const token = await cleaningOf(deps, tx, orgId).token(cleanerId);
  return token ? `${deps.appUrl}/clean/${token}` : null;
}

/** The person behind an address; null for one that is wrong, replaced or taken back. */
export async function cleanerAt(
  deps: Pick<CleaningDeps, "crypto"> & { db: Db },
  token: string,
): Promise<{ orgId: string; id: string } | null> {
  if (!/^[\w-]{16,128}$/.test(token)) return null;
  const hash = deps.crypto.sha256Hex(token);
  return withoutTenant(deps.db, (tx) => cleanerByToken(tx, hash));
}

export interface CleanerJob {
  id: string;
  title: string;
  address: string;
  timezone: string;
  /** "Today" where the home is. */
  today: string;
  date: string;
  type: string;
  windowFrom: string;
  /** Null when nobody is waiting for it that day. */
  windowTo: string | null;
  state: TaskState;
  note: string | null;
  guestsLeftAt: string | null;
  arrival: CleanerJobRow["arrival"];
  /** How to get in, the day before and on the day; "later" when it is written down and not yet time. */
  access: { state: "open"; text: string } | { state: "later" } | null;
  checklist: Array<ChecklistItem & { done: boolean; photos: string[] }>;
  /** What is running out there, in the words of whoever wrote it down. */
  needed: string[];
  /** Photos that belong to no item of the list. */
  photos: string[];
  problems: string[];
  canDecline: boolean;
}

export interface CleanerPage {
  cleaner: CleanerRow;
  host: string;
  /** Finished this month and in the one before it. */
  finished: FinishedCleans[];
  jobs: CleanerJob[];
}

/** What a cleaner sees (CLN-4): their jobs, and of the guests only how many come and when. */
export async function cleanerPage(
  deps: CleaningDeps,
  tx: Tx,
  orgId: string,
  cleanerId: string,
  only?: string,
): Promise<CleanerPage | null> {
  const repo = cleaningOf(deps, tx, orgId);
  const cleaner = await repo.get(cleanerId);
  if (!cleaner) return null;
  const now = deps.clock.now().toString();
  const utc = LocalDate.parse(dayIn(now, "UTC"));
  const rows = (
    await repo.jobs(
      cleanerId,
      // yesterday where it is still the day before
      utc.minusDays(2).toString(),
      utc.plusDays(PAGE_DAYS).toString(),
      only,
    )
  )
    .map((r) => ({ r, today: dayIn(now, r.timezone) }))
    // yesterday's is still there while it is not finished: somebody forgot to say so
    .filter(
      ({ r, today }) =>
        r.date >= today ||
        (r.date === LocalDate.parse(today).minusDays(1).toString() &&
          !["done", "inspected"].includes(r.state)),
    );
  const ids = rows.map(({ r }) => r.id);
  const ops = new DrizzleOperationsRepository(tx, orgId);
  const lists = new Map<string, readonly ChecklistItem[]>();
  for (const type of new Set(rows.map(({ r }) => r.type)))
    lists.set(type, (await ops.checklistFor(type))?.items ?? []);
  const homes = new Map<string, string | null>();
  for (const { r, today } of rows)
    if (!homes.has(r.propertyId) && wayIn(r, today) !== "closed")
      homes.set(r.propertyId, (await repo.home(r.propertyId)).access);
  const [photos, problems, finished, [org]] = await Promise.all([
    repo.photos(ids),
    repo.problems(ids),
    portfolioToday(tx, orgId, deps.clock).then((day) => repo.finished([cleanerId], day.toString())),
    rawRows<{ name: string }>(tx, sql`select name from organization where id = ${orgId}`),
  ]);
  return {
    cleaner,
    host: org?.name ?? "",
    finished: finished.get(cleanerId) ?? [],
    jobs: rows.map(({ r, today }) => {
      const mine = photos.filter((ph) => ph.taskId === r.id);
      const items = lists.get(r.type) ?? [];
      const way = wayIn(r, today);
      const access = homes.get(r.propertyId) ?? null;
      return {
        id: r.id,
        title: homeName(r),
        address: addressLine(r.address),
        timezone: r.timezone,
        today,
        date: r.date,
        type: r.type,
        windowFrom: r.windowFrom,
        windowTo: r.windowTo >= "23:00" ? null : r.windowTo,
        state: r.state,
        note: r.notes,
        guestsLeftAt: r.guestsLeftAt,
        arrival: r.type === "mid_stay" ? null : r.arrival,
        access:
          !access || way === "closed"
            ? null
            : way === "open"
              ? { state: "open", text: access }
              : { state: "later" },
        checklist: items.map((it) => {
          const taken = mine.filter((ph) => ph.itemKey === it.key).map((ph) => ph.id);
          // a photo of it says that it is done
          const done = taken.length > 0 || r.progress.some((x) => x.key === it.key && x.done);
          return { ...it, done, photos: taken };
        }),
        needed: r.progress
          .filter((x) => x.done && x.key.startsWith(NEEDED))
          .map((x) => x.key.slice(NEEDED.length)),
        photos: mine
          .filter((ph) => !ph.issueId && !items.some((it) => it.key === ph.itemKey))
          .map((ph) => ph.id),
        problems: problems.filter((x) => x.taskId === r.id).map((x) => x.description),
        canDecline: r.date >= today && ["assigned", "accepted", "on_site"].includes(r.state),
      } satisfies CleanerJob;
    }),
  };
}

/** What is running out stands beside the list, as the cleaner's app has always written it. */
const NEEDED = "restock:";

/** What is ticked and what is running out, as `turnover_task.progress`. */
const ticks = (
  items: readonly ChecklistItem[],
  done: readonly string[],
  before: readonly { key: string; done: boolean; photoRef?: string }[],
  photos: readonly CleanPhotoRow[],
  needed?: readonly string[],
): TaskRow["progress"] => [
  ...before.filter(
    (x) => !items.some((it) => it.key === x.key) && (!needed || !x.key.startsWith(NEEDED)),
  ),
  ...[...new Set((needed ?? []).map((x) => x.trim().slice(0, 80)))]
    .filter(Boolean)
    .slice(0, 20)
    .map((x) => ({ key: `${NEEDED}${x}`, done: true })),
  ...items.map((it) => {
    const photo = photos.filter((ph) => ph.itemKey === it.key).at(-1);
    return {
      key: it.key,
      done: done.includes(it.key) || Boolean(photo),
      ...(photo ? { photoRef: photo.id } : {}),
    };
  }),
];

interface Ticked {
  done: readonly string[] | undefined;
  /** What is running out; left out, it stays as it is. */
  needed: readonly string[] | undefined;
}

export type CleanOutcome =
  | { ok: true; state: TaskState }
  /** Not theirs any more, called off, or already looked at by the team. */
  | { ok: false; code: "gone" }
  | { ok: false; code: "checklist"; left: string[] };

/** CLN-4: "I'll do it", "I'm there", "Finished". Pressing twice, or skipping a step, is fine. */
export async function stepClean(
  deps: CleaningDeps,
  tx: Tx,
  orgId: string,
  cleanerId: string,
  i: Partial<Ticked> & { taskId: string; to: "accepted" | "on_site" | "done" },
): Promise<CleanOutcome> {
  const repo = cleaningOf(deps, tx, orgId);
  const job = await repo.lockJob(i.taskId, cleanerId);
  const steps = job ? cleanSteps(job.state, i.to) : null;
  if (!job || !steps) return { ok: false, code: "gone" };
  const ops = new DrizzleOperationsRepository(tx, orgId);
  if (i.done)
    await tickClean(deps, tx, orgId, cleanerId, {
      taskId: i.taskId,
      done: i.done,
      needed: i.needed,
    });
  if (i.to === "done" && steps.length > 0) {
    const items = (await ops.checklistFor(job.type))?.items ?? [];
    const kept = (await ops.task(i.taskId))?.progress ?? [];
    const ticked = kept.filter((x) => x.done).map((x) => x.key);
    const progress = ticks(items, ticked, kept, await repo.photos([i.taskId]));
    if (checklistBlockers(items, progress).length > 0) {
      const at = new Map(progress.map((x) => [x.key, x]));
      const left = items
        .filter((it) => !at.get(it.key)?.done || (it.requiresPhoto && !at.get(it.key)?.photoRef))
        .map((it) => it.label);
      return { ok: false, code: "checklist", left };
    }
    await ops.setUnitStatus(job.unitId, "clean");
  }
  let state = job.state;
  for (const next of steps) state = await ops.setState(i.taskId, next);
  return { ok: true, state };
}

/**
 * "Yes to all": to the cleans that stood on the page when it was pressed, which may have been in a
 * cellar an hour ago, and to none that came since. False when some of them are not theirs any more.
 */
export async function acceptCleans(
  deps: CleaningDeps,
  tx: Tx,
  orgId: string,
  cleanerId: string,
  taskIds: readonly string[],
): Promise<boolean> {
  let all = true;
  for (const taskId of taskIds)
    if (!(await stepClean(deps, tx, orgId, cleanerId, { taskId, to: "accepted" })).ok) all = false;
  return all;
}

/** Keeps what is ticked while the work goes on, so that a phone that dies loses nothing. */
export async function tickClean(
  deps: CleaningDeps,
  tx: Tx,
  orgId: string,
  cleanerId: string,
  i: { taskId: string; done: readonly string[]; needed?: readonly string[] | undefined },
): Promise<boolean> {
  const repo = cleaningOf(deps, tx, orgId);
  const job = await repo.lockJob(i.taskId, cleanerId);
  if (!job || !["assigned", "accepted", "on_site"].includes(job.state)) return false;
  const ops = new DrizzleOperationsRepository(tx, orgId);
  const task = await ops.task(i.taskId);
  const items = (await ops.checklistFor(job.type))?.items ?? [];
  await ops.saveProgress(
    i.taskId,
    ticks(items, i.done, task?.progress ?? [], await repo.photos([i.taskId]), i.needed),
    task?.photos ?? [],
  );
  return true;
}

/**
 * CLN-5: "I can't." The clean is nobody's again at once, the same person is not asked for it a
 * second time, and whoever looks after the home hears it now and not on the morning of the day.
 */
export async function declineClean(
  deps: CleaningDeps,
  tx: Tx,
  orgId: string,
  cleaner: Pick<CleanerRow, "id" | "name">,
  i: { taskId: string; why?: string },
): Promise<boolean> {
  const repo = cleaningOf(deps, tx, orgId);
  const job = await repo.lockJob(i.taskId, cleaner.id);
  if (!job || !["assigned", "accepted", "on_site"].includes(job.state)) return false;
  const now = deps.clock.now().toString();
  const why = i.why?.trim().slice(0, 500) ?? "";
  await repo.decline(i.taskId, {
    by: cleaner.id,
    name: cleaner.name,
    at: now,
    ...(why ? { why } : {}),
  });
  await notifyTeam(tx, orgId, now, {
    kind: "clean_declined",
    to: null,
    propertyId: job.propertyId,
    params: {
      name: cleaner.name,
      date: job.date,
      ...(why
        ? {
            why: `\nThey wrote: “${why}”`,
            why_fr: `\nMessage : « ${why} »`,
            why_ar: `\nالرسالة: «${why}»`,
          }
        : {}),
    },
    path: `/operations/cleans/${i.taskId}`,
    text: `${cleaner.name} cannot do the clean on ${job.date}`,
    ref: { taskId: i.taskId },
    dedupeKey: `${i.taskId}:${cleaner.id}:${now}`,
  });
  return true;
}

/** OPS-8: keeps a photo of a clean; JPEG only, made small on the phone that took it. */
export async function addCleanPhoto(
  deps: CleaningDeps,
  tx: Tx,
  orgId: string,
  i: { taskId: string; itemKey: string | null; bytes: Uint8Array },
): Promise<{ ok: true; id: string } | { ok: false; code: "not_a_photo" | "too_many" }> {
  // what the file is, not what it says it is: this is served to the host's browser again
  const jpeg = i.bytes[0] === 0xff && i.bytes[1] === 0xd8 && i.bytes[2] === 0xff;
  if (!jpeg || i.bytes.length > MAX_PHOTO_BYTES) return { ok: false, code: "not_a_photo" };
  const repo = cleaningOf(deps, tx, orgId);
  if ((await repo.countPhotos(i.taskId)) >= MAX_PHOTOS) return { ok: false, code: "too_many" };
  const id = await repo.addPhoto({
    ...i,
    sha256: deps.crypto.sha256Hex(Buffer.from(i.bytes).toString("base64")),
    takenAt: deps.clock.now().toString(),
  });
  return { ok: true, id };
}

/** Where the team sees a photo; also what a maintenance issue keeps of it. */
export const photoPath = (id: string): string => `/api/v1/cleans/photos/${id}`;

/** A problem found while cleaning is on the maintenance list, with its photos, and the team knows. */
export async function reportFromClean(
  deps: CleaningDeps,
  tx: Tx,
  orgId: string,
  who: { id: string; name: string },
  i: { taskId: string; what: string; photos?: readonly string[]; severity?: string },
): Promise<string | null> {
  const ops = new DrizzleOperationsRepository(tx, orgId);
  const task = await ops.task(i.taskId);
  const what = i.what.trim().slice(0, 2_000);
  if (!task || !what) return null;
  const id = Id.next();
  const repo = cleaningOf(deps, tx, orgId);
  const photos = (await repo.photos([i.taskId]))
    .filter((ph) => !ph.issueId && i.photos?.includes(ph.id))
    .map((ph) => ph.id);
  await ops.insertIssue({
    id,
    propertyId: task.propertyId,
    unitId: task.unitId,
    taskId: task.id,
    reportedBy: who.id,
    reportedVia: "cleaner",
    severity: i.severity ?? "normal",
    category: "general",
    description: what,
    photos: photos.map(photoPath),
  });
  await repo.photosOfProblem(i.taskId, id, photos);
  await notifyTeam(tx, orgId, deps.clock.now().toString(), {
    kind: "cleaner_problem",
    to: null,
    propertyId: task.propertyId,
    params: { name: who.name, what },
    path: `/operations/cleans/${task.id}`,
    text: `${who.name} found a problem: ${what}`,
    ref: { taskId: task.id, issueId: id },
    dedupeKey: id,
  });
  return id;
}

// ---- in the evening, and at night ----------------------------------------------------------

/** From five to eight in the evening where the home is: late enough to be true, early enough to plan. */
const EVENING = { from: 17, to: 20 };

/**
 * CLN-3: the evening before, everybody who cleans tomorrow gets one mail with all of it: which
 * homes, in which order, from when until when. Runs often; each person hears once per day.
 */
export async function tellOfTomorrow(
  deps: CleaningDeps & { db: Db; log: Logger },
): Promise<number> {
  const now = deps.clock.now();
  const utc = LocalDate.parse(now.toString().slice(0, 10));
  const rows = await withoutTenant(deps.db, (tx) =>
    rawRows<{
      org_id: string;
      assignee_id: string;
      date: string;
      windowFrom: string;
      windowTo: string;
      timezone: string;
      address: Record<string, string>;
      propertyTitle: string;
      unitName: string;
      oneUnit: boolean;
    }>(
      tx,
      sql`select t.org_id, t.assignee_id, t.date::text, t.window_from as "windowFrom", t.window_to as "windowTo", p.timezone, p.address,
            p.title as "propertyTitle", u.name as "unitName",
            (select count(*) = 1 from unit x where x.property_id = p.id and x.archived_at is null) as "oneUnit"
          from turnover_task t join property p on p.id = t.property_id join unit u on u.id = t.unit_id
          where t.assignee_id is not null and t.state in ('assigned', 'accepted') and p.archived_at is null
            and t.date between ${utc.toString()}::date and ${utc.plusDays(2).toString()}::date
          order by t.org_id, t.assignee_id, t.date, t.sequence nulls last, t.is_same_day desc, t.window_to, p.title`,
    ),
  );
  const lists = new Map<string, { orgId: string; to: string; date: string; lines: string[] }>();
  for (const r of rows) {
    const here = now.toZonedDateTimeISO(r.timezone);
    if (here.hour < EVENING.from || here.hour >= EVENING.to) continue;
    if (r.date !== here.toPlainDate().add({ days: 1 }).toString()) continue;
    const key = `${r.org_id}|${r.assignee_id}|${r.date}`;
    const l = lists.get(key) ?? { orgId: r.org_id, to: r.assignee_id, date: r.date, lines: [] };
    const hours = r.windowTo >= "23:00" ? `${r.windowFrom} –` : `${r.windowFrom} – ${r.windowTo}`;
    // names and streets keep their own direction in an Arabic mail
    l.lines.push(
      [hours, homeName(r), addressLine(r.address)]
        .filter(Boolean)
        .map((x) => `\u2068${x}\u2069`)
        .join(" · "),
    );
    lists.set(key, l);
  }
  const tell = (l: { orgId: string; to: string; date: string; lines: string[] }) =>
    asSystem(deps.db, l.orgId, (tx) =>
      notifyTeam(tx, l.orgId, now.toString(), {
        kind: "cleans_tomorrow",
        to: l.to,
        params: { date: l.date, list: l.lines.join("\n") },
        path: "/cleaner",
        text: `Cleans on ${l.date}: ${String(l.lines.length)}`,
        dedupeKey: `${l.to}:${l.date}`,
      }),
    );
  const told = await oneByOne([...lists.values()], tell, (l, err) => {
    deps.log.error({ orgId: l.orgId, userId: l.to, err }, "ops.tomorrow.failed");
  });
  return told.length;
}

/** OPS-8: photos go when nobody can complain any more; those of an open problem stay with it. */
export async function forgetCleanPhotos(deps: {
  db: Db;
  clock: Clock;
  log: Logger;
}): Promise<number> {
  const before = deps.clock
    .now()
    .subtract({ hours: KEEP_PHOTOS_DAYS * 24 })
    .toString();
  const orgs = await withoutTenant(deps.db, (tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`select distinct org_id as id from clean_photo where created_at < ${before}`,
    ),
  );
  const gone = await eachOrg(
    deps.log,
    "retention.photos",
    orgs.map((o) => o.id),
    (orgId) => asSystem(deps.db, orgId, (tx) => eraseOldCleanPhotos(tx, before)),
  );
  return gone.reduce((n, k) => n + k, 0);
}
