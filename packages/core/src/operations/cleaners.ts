import { haversineKm, travelMinutes } from "./routing.js";

/** A clean that needs a person, on one unit and one day (spec 08 §8.6, OPS-9). */
export interface CleaningJob {
  id: string;
  /** Local date at the property. */
  date: string;
  propertyId: string;
  unitId: string;
  /** Local "HH:MM": from when the unit is free, and until when it must be ready. */
  windowFrom: string;
  windowTo: string;
  minutes: number;
  /** Where the place is: its town as the address says it, and its position if anybody gave one. */
  town: string | null;
  lat: number | null;
  lng: number | null;
  /** Whoever said that they cannot do this one (CLN-5): they are not asked again. */
  declined?: readonly string[];
}
/** A clean somebody already has. */
export interface TakenJob extends CleaningJob {
  cleanerId: string;
}
/** A person who cleans, the towns they work in (null: anywhere), and where their day starts. */
export interface Cleaner {
  id: string;
  towns: readonly string[] | null;
  lat: number | null;
  lng: number | null;
}
/** How often a person has cleaned a unit. */
export interface CleanedBefore {
  cleanerId: string;
  unitId: string;
  propertyId: string;
  times: number;
}

/** Why this person: they usually do, they are there that day, it is near, or their day is free. */
export type CleanerReason = "usual" | "there" | "near" | "free";
export interface CleanerSuggestion {
  jobId: string;
  /** Null when there is nobody to suggest: see `nobody`. */
  cleanerId: string | null;
  reason: CleanerReason | null;
  /** Why nobody is suggested: nobody works there, all who do said no, or their day is full. */
  nobody: "far" | "no" | "full" | null;
  /** Everybody whose day has room for it, the best first. */
  fits: string[];
}

/** A person starts at eight at the earliest and is done by eight in the evening. */
const DAY_START = 8 * 60;
const DAY_END = 20 * 60;
/** Cleaning and travel in one day, together. */
export const CLEANER_DAY_MINUTES = 8 * 60;
/** Further than this from where somebody works is another town's crew, when only positions are known. */
export const CLEANER_REACH_KM = 50;
/** What each planned hour counts against a person, in minutes of travel: a fair share of the work. */
const LOAD_PER_MINUTE = 0.25;

const mins = (hhmm: string): number => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

interface Spot {
  lat: number | null;
  lng: number | null;
}
const located = (p: Spot): p is { lat: number; lng: number } => p.lat !== null && p.lng !== null;
/** Minutes from one job to the next; none inside one property, null where nobody can tell. */
function travelBetween(a: CleaningJob, b: CleaningJob): number | null {
  if (a.propertyId === b.propertyId) return 0;
  return located(a) && located(b) ? travelMinutes(a, b) : null;
}
/** What to plan with when nobody can tell: across town, or to another one. */
const between = (a: CleaningJob, b: CleaningJob): number =>
  travelBetween(a, b) ?? (a.town !== null && b.town !== null && a.town !== b.town ? 60 : 20);

/** One stop of a person's day (OPS-2): when they can start there, and how far it was. */
export interface DayStop {
  jobId: string;
  /** Minutes from the stop before; null for the first one and where nobody can tell. */
  travel: number | null;
  /** Local "HH:MM". */
  start: string;
  end: string;
  /** It is ready only after it had to be. */
  late: boolean;
}
interface Walk {
  stops: DayStop[];
  lateMinutes: number;
  endsAt: number;
  work: number;
}
const hhmm = (m: number): string =>
  `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** Longer days than this are not tried in every order: their work is too much for a day anyway. */
const TRY_ALL = 6;

function walk(order: readonly CleaningJob[]): Walk {
  const w: Walk = { stops: [], lateMinutes: 0, endsAt: DAY_START, work: 0 };
  let last: CleaningJob | null = null;
  for (const j of order) {
    const travel: number = last ? between(last, j) : 0;
    const start = Math.max(w.endsAt + travel, mins(j.windowFrom), DAY_START);
    const end = start + j.minutes;
    const late = Math.max(0, end - Math.min(mins(j.windowTo), DAY_END));
    w.stops.push({
      jobId: j.id,
      travel: last ? travelBetween(last, j) : null,
      start: hhmm(start),
      end: hhmm(end),
      late: late > 0,
    });
    w.lateMinutes += late;
    w.work += travel + j.minutes;
    w.endsAt = end;
    last = j;
  }
  return w;
}
const better = (a: Walk, b: Walk): boolean =>
  a.lateMinutes !== b.lateMinutes
    ? a.lateMinutes < b.lateMinutes
    : a.endsAt !== b.endsAt
      ? a.endsAt < b.endsAt
      : a.work < b.work;

function orders(jobs: readonly CleaningJob[]): CleaningJob[][] {
  if (jobs.length <= 1) return [[...jobs]];
  return jobs.flatMap((j) => orders(jobs.filter((x) => x !== j)).map((rest) => [j, ...rest]));
}
/** The best order for a day: nothing late if that can be, then done earliest, then least travel. */
function bestWalk(jobs: readonly CleaningJob[]): Walk {
  const by = (a: string, b: string) => mins(a) - mins(b);
  const deadlineFirst = [...jobs].sort(
    (a, b) =>
      by(a.windowTo, b.windowTo) ||
      by(a.windowFrom, b.windowFrom) ||
      a.propertyId.localeCompare(b.propertyId) ||
      a.id.localeCompare(b.id),
  );
  if (jobs.length > TRY_ALL) return walk(deadlineFirst);
  return orders(deadlineFirst)
    .map(walk)
    .reduce((best, w) => (better(w, best) ? w : best), walk(deadlineFirst));
}

/** OPS-2: one person's day in the order that works best, by deadline and by the way there. */
export const dayRoute = (jobs: readonly CleaningJob[]): DayStop[] =>
  jobs.length === 0 ? [] : bestWalk(jobs).stops;

/** Whether one person can do all these jobs of one day, in time and in a normal day's work. */
export function dayFits(jobs: readonly CleaningJob[]): boolean {
  if (jobs.length === 0) return true;
  if (jobs.reduce((sum, j) => sum + j.minutes, 0) > CLEANER_DAY_MINUTES) return false;
  if (jobs.length > TRY_ALL) return inTime(bestWalk(jobs));
  // the order that ends earliest is not always the one with the least travel: any order will do
  return orders(jobs).some((o) => inTime(walk(o)));
}
const inTime = (w: Walk): boolean => w.lateMinutes === 0 && w.work <= CLEANER_DAY_MINUTES;

const words = (s: string): string[] =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
/**
 * Which of these towns a crew's area names ("Lisbon, Sintra" or "Greater Lisbon"). Null when it
 * names none of them: then nothing is known, and they may be asked anywhere.
 */
export function coveredTowns(
  area: string | null | undefined,
  towns: readonly string[],
): string[] | null {
  const text = ` ${words(area ?? "").join(" ")} `;
  const named = towns.filter((t) => {
    const w = words(t);
    return w.length > 0 && text.includes(` ${w.join(" ")} `);
  });
  return named.length > 0 ? named : null;
}

/**
 * Where to ask somebody who is in no crew. Without any crew, anywhere (null); beside crews, only in
 * the towns none of them covers: `crews` are the towns of each crew that has people.
 */
export function townsWithoutCrew(
  crews: ReadonlyArray<readonly string[] | null>,
  towns: readonly string[],
): string[] | null {
  if (crews.length === 0) return null;
  return towns.filter((t) => !crews.some((covers) => covers === null || covers.includes(t)));
}

const outOfReach = (c: Cleaner, job: CleaningJob): boolean =>
  c.towns !== null && job.town !== null
    ? !c.towns.includes(job.town)
    : located(c) && located(job) && haversineKm(c, job) > CLEANER_REACH_KM;

/**
 * OPS-9: who should do the cleans that have nobody. For each, tightest deadline first, the person
 * who usually cleans that unit, then that property; else whoever is least out of their way, with
 * the day's work counted so one person does not end up with all of it. A day that would not fit is
 * never suggested. The same input gives the same answer, in whatever order it arrives.
 */
export function planCleaners(i: {
  jobs: readonly CleaningJob[];
  cleaners: readonly Cleaner[];
  taken?: readonly TakenJob[];
  history?: readonly CleanedBefore[];
}): CleanerSuggestion[] {
  const unitTimes = new Map<string, number>();
  const propertyTimes = new Map<string, number>();
  for (const h of i.history ?? []) {
    const u = `${h.cleanerId}|${h.unitId}`;
    const p = `${h.cleanerId}|${h.propertyId}`;
    unitTimes.set(u, (unitTimes.get(u) ?? 0) + h.times);
    propertyTimes.set(p, (propertyTimes.get(p) ?? 0) + h.times);
  }
  const days = new Map<string, CleaningJob[]>();
  const dayOf = (cleanerId: string, date: string): CleaningJob[] =>
    days.get(`${cleanerId}|${date}`) ?? [];
  const give = (cleanerId: string, job: CleaningJob): void => {
    days.set(`${cleanerId}|${job.date}`, [...dayOf(cleanerId, job.date), job]);
  };
  for (const t of i.taken ?? []) give(t.cleanerId, t);

  const ordered = [...i.jobs].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      mins(a.windowTo) - mins(b.windowTo) ||
      mins(a.windowFrom) - mins(b.windowFrom) ||
      a.propertyId.localeCompare(b.propertyId) ||
      a.id.localeCompare(b.id),
  );
  const answer = new Map<string, CleanerSuggestion>();
  for (const job of ordered) {
    const inReach = i.cleaners.filter((c) => !outOfReach(c, job));
    const near = inReach.filter((c) => !job.declined?.includes(c.id));
    const candidates = near.flatMap((c) => {
      const day = dayOf(c.id, job.date);
      if (!dayFits([...day, job])) return [];
      const there = day.some((j) => j.propertyId === job.propertyId);
      const hops = day.map((j) => between(j, job));
      const fromHome = located(c) && located(job) ? travelMinutes(c, job) : null;
      const travel = there ? 0 : Math.min(...hops, fromHome ?? 20);
      const work = day.reduce((sum, j) => sum + j.minutes, 0);
      return [
        {
          id: c.id,
          unit: unitTimes.get(`${c.id}|${job.unitId}`) ?? 0,
          property: propertyTimes.get(`${c.id}|${job.propertyId}`) ?? 0,
          there,
          near: fromHome !== null,
          cost: travel + work * LOAD_PER_MINUTE,
        },
      ];
    });
    candidates.sort(
      (a, b) =>
        b.unit - a.unit || b.property - a.property || a.cost - b.cost || a.id.localeCompare(b.id),
    );
    const best = candidates[0];
    if (best) give(best.id, job);
    answer.set(job.id, {
      jobId: job.id,
      cleanerId: best?.id ?? null,
      reason: !best
        ? null
        : best.unit > 0 || best.property > 0
          ? "usual"
          : best.there
            ? "there"
            : best.near
              ? "near"
              : "free",
      nobody: best ? null : inReach.length === 0 ? "far" : near.length === 0 ? "no" : "full",
      fits: candidates.map((c) => c.id),
    });
  }
  return i.jobs.map((j) => answer.get(j.id)!);
}
