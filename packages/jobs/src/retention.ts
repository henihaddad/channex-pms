import type { Clock } from "@pms/core";
import type { Db } from "@pms/db";
import type { Logger } from "@pms/runtime";
import { forgetOldCalendarEntries } from "./calendar-links.js";
import { forgetOldNotices } from "./notices.js";
import { purgeCardMetadata } from "./operations.js";

export interface RetentionDeps {
  db: Db;
  clock: Clock;
  log: Logger;
}

/** What is kept for a time and no longer (spec 13 §13.4). Each answers how many it let go. */
const KINDS = {
  cards: async (d: RetentionDeps) => (await purgeCardMetadata(d)).purged,
  notices: (d: RetentionDeps) => forgetOldNotices(d),
  calendars: (d: RetentionDeps) => forgetOldCalendarEntries(d),
};

export type Forgotten = Partial<Record<keyof typeof KINDS, number>>;

/**
 * `retention.purge`, every night: every kind has its turn, whatever became of the one before it.
 * If any of them went wrong the job has failed all the same, because what stays behind is what
 * should no longer be here (PCI-4).
 */
export async function forgetWhatIsOver(deps: RetentionDeps): Promise<Forgotten> {
  const gone: Forgotten = {};
  const failed: string[] = [];
  for (const [kind, forget] of Object.entries(KINDS))
    try {
      gone[kind as keyof Forgotten] = await forget(deps);
    } catch (err) {
      failed.push(kind);
      deps.log.error({ kind, err }, "retention.purge.failed");
    }
  deps.log.info(gone, "retention.purge.run");
  if (failed.length > 0) throw new Error(`not purged: ${failed.join(", ")}`);
  return gone;
}
