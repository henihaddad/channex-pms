import { drainOutbox, type Db, type OutboxPublisher } from "@pms/db";

/** Poll loop: drain until empty, then sleep. Returns a stop function. */
export function startOutboxPublisher(
  db: Db,
  publisher: OutboxPublisher,
  opts: { intervalMs: number; onError: (e: unknown) => void },
): () => Promise<void> {
  let running = true;
  let current: Promise<void> = Promise.resolve();
  const tick = async () => {
    while (running) {
      try {
        let n = 0;
        do n = await drainOutbox(db, publisher);
        while (n > 0 && running);
      } catch (e) {
        opts.onError(e);
      }
      await new Promise((r) => setTimeout(r, opts.intervalMs));
    }
  };
  current = tick();
  return async () => {
    running = false;
    await current;
  };
}
