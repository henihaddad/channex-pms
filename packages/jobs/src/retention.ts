import type { Clock, Crypto } from "@pms/core";
import type { Db } from "@pms/db";
import type { Logger } from "@pms/runtime";
import { forgetOldCalendarEntries } from "./calendar-links.js";
import { forgetAnswers } from "./check-in.js";
import { forgetCleanPhotos } from "./cleaning.js";
import { purgeCardMetadata } from "./operations.js";
import { forgetOldRings } from "./phone.js";
import { forgetPriceHistory } from "./pricing.js";
import { forgetOldQuotes } from "./stay-quotes.js";

export interface RetentionDeps {
  db: Db;
  clock: Clock;
  crypto: Crypto;
  log: Logger;
}

/** What is kept for a time and no longer (spec 13 §13.4). Each answers how many it let go. */
const KINDS = {
  cards: async (d: RetentionDeps) => (await purgeCardMetadata(d)).purged,
  answers: async (d: RetentionDeps) => (await forgetAnswers(d)).stays,
  calendarEntries: forgetOldCalendarEntries,
  quotes: forgetOldQuotes,
  photos: forgetCleanPhotos,
  priceChanges: forgetPriceHistory,
  rings: forgetOldRings,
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
