import type { JobsOptions, Queue } from "bullmq";

/**
 * How much is left of a job that is over. BullMQ keeps every one of them for ever unless it is told
 * otherwise, and the timetable alone runs some twenty thousand a day.
 */
export const KEPT = {
  removeOnComplete: { count: 500 },
  removeOnFail: { count: 5_000 },
} satisfies JobsOptions;

/**
 * What runs by the hour or by the night is tried again after 1, 2, 4, 8 and 16 minutes, for a
 * restart of the database would otherwise cost a night. What runs every few minutes comes back
 * by itself.
 */
const TRIED_AGAIN = {
  attempts: 6,
  backoff: { type: "exponential", delay: 60_000 },
} satisfies JobsOptions;

/**
 * An installation that has run for a while holds all it ever did. That goes a few thousand at a
 * time, because Redis answers nobody else while it takes something away.
 */
export async function tidy(
  system: Queue,
  { olderThanMs = 3_600_000, portion = 5_000 } = {},
): Promise<number> {
  let gone = 0;
  for (;;) {
    const n = (await system.clean(olderThanMs, portion, "completed")).length;
    gone += n;
    if (n < portion) return gone;
  }
}

/** Puts the timetable into Redis, and takes out what is no longer on it. */
export async function keepSchedule(
  system: Queue,
  timetable: ReadonlyArray<{ name: string; every?: number; pattern?: string }>,
): Promise<void> {
  for (const s of timetable)
    await system.upsertJobScheduler(
      s.name,
      s.pattern ? { pattern: s.pattern } : { every: s.every ?? 60_000 },
      { name: s.name, opts: s.pattern ? { ...KEPT, ...TRIED_AGAIN } : KEPT },
    );
  const known = new Set(timetable.map((s) => s.name));
  for (const { key } of await system.getJobSchedulers())
    if (!known.has(key)) await system.removeJobScheduler(key);
}
