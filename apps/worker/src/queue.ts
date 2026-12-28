import { DelayedError, type Job, type Queue } from "bullmq";
import type { Enqueue, JobControl } from "@pms/jobs";
import type { QueueName } from "@pms/runtime";

/** How many finished jobs stay to be looked at; without a limit Redis keeps every one of them. */
export const KEPT = { removeOnComplete: 500, removeOnFail: 500 } as const;

/**
 * The name a job has in the queue: the queue does nothing with a second job of the same name.
 * BullMQ builds its Redis keys with colons and refuses a name that has one (or three, or four; two
 * it lets pass for old times' sake), and an event it refuses is never followed.
 */
export const jobIdOf = (key: string): string => key.replaceAll(":", "_");

/** Put a job of our own on a queue; it is tried three times unless the caller says otherwise. */
export const bullEnqueue =
  (queues: Record<QueueName, Queue>): Enqueue =>
  async (queue, name, data, opts = {}) => {
    await queues[queue].add(name, data, {
      ...(opts.jobId ? { jobId: jobIdOf(opts.jobId) } : {}),
      ...(opts.delayMs ? { delay: opts.delayMs } : {}),
      attempts: opts.attempts ?? 3,
      backoff: { type: "exponential", delay: 5_000 },
      ...KEPT,
    });
  };

/** Run one job. One that asks for later goes back to the queue, which costs it no attempt. */
export async function runJob(
  job: Job,
  token: string | undefined,
  handle: (ctl: JobControl) => Promise<void>,
): Promise<void> {
  let until: number | null = null;
  await handle({
    id: String(job.id ?? job.name),
    delay: (ms) => {
      until = Date.now() + ms;
      return Promise.resolve();
    },
  });
  if (until === null) return;
  await job.moveToDelayed(until, token);
  throw new DelayedError(); // tells BullMQ that the job is not finished
}
