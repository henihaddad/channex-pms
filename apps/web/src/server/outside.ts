import type { TxRunner } from "@pms/jobs";

/** The rest of a handler's work, done once its own is committed. */
export class Outside<O> {
  constructor(readonly finish: (run: TxRunner) => Promise<O>) {}
}

/**
 * Finish outside the handler's transaction. A handler that has to ask a card processor writes down
 * what it is about to do, returns `outside(async (run) => …)`, and there asks, then writes down the
 * answer with `run`, in a transaction of the same organization and actor. A slow answer then never
 * holds rows locked, and one that never comes leaves a record for the sweep to finish.
 */
export const outside = <O>(finish: (run: TxRunner) => Promise<O>): Outside<O> =>
  new Outside(finish);
