import type { Tx } from "@pms/db";

/** Says "do not keep any of this" to the transaction around it. */
class OnlyLooking extends Error {}

/**
 * What would come of it, before anybody decides: done for real, looked at, and taken back. So what
 * somebody is shown beforehand is worked out by the very same code as what happens afterwards.
 */
export async function onlyLooking<T>(tx: Tx, fn: (inner: Tx) => Promise<T>): Promise<T> {
  let seen: { it: T } | undefined;
  try {
    await tx.transaction(async (inner) => {
      seen = { it: await fn(inner) };
      throw new OnlyLooking();
    });
  } catch (e) {
    if (!(e instanceof OnlyLooking)) throw e;
  }
  return seen!.it;
}
