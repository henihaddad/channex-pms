import { SCHEDULE } from "@pms/jobs";
import { QUEUES } from "@pms/runtime";
import { buildContainer } from "./container.js";
import { KEPT } from "./queue.js";
import { startWorker } from "./start.js";
import { wire } from "./wiring.js";

/**
 * BullMQ adapter around the shared job runtime (@pms/jobs/worker). The
 * processors, the system-job table and the schedule live in the package so
 * apps/worker-cf runs the same code on Cloudflare Queues and Cron Triggers.
 */
const c = await buildContainer();
const log = c.log;
const { wiring, provider, processor } = wire(c, process.env);
const stop = startWorker({
  wiring,
  redis: c.redis,
  queues: c.queues,
  concurrency: c.config.WORKER_CONCURRENCY,
  outboxEveryMs: 1000,
});

async function main(): Promise<void> {
  const system = c.queues[QUEUES.system];
  for (const s of SCHEDULE)
    await system.upsertJobScheduler(
      s.name,
      s.pattern ? { pattern: s.pattern } : { every: s.every ?? 60_000 },
      {
        name: s.name,
        // what runs once an hour or once a night is tried again; the rest comes back by itself
        opts: s.pattern
          ? { attempts: 4, backoff: { type: "exponential", delay: 30_000 }, ...KEPT }
          : KEPT,
      },
    );
  log.info(
    {
      queues: Object.values(QUEUES),
      driver: c.db.driver,
      provider,
      processor,
      concurrency: c.config.WORKER_CONCURRENCY,
    },
    "worker.started",
  );
}

async function shutdown(signal: string): Promise<void> {
  log.info({ signal }, "worker.shutdown");
  await stop();
  await c.close();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

main().catch((err: unknown) => {
  log.error({ err: err instanceof Error ? err.message : String(err) }, "worker.start.failed");
  process.exit(1);
});
