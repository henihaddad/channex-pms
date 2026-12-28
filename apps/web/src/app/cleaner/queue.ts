/** What a cleaner did on this phone and the server may not have heard of yet (OPS-6). */
export interface Progress {
  key: string;
  done: boolean;
  photoRef?: string;
}
export interface Photo {
  ref: string;
  takenAt: string;
}
export interface Queued {
  id: string;
  taskId: string;
  body: { state: string; progress?: Progress[]; photos?: Photo[] };
  at: string;
}

/** One more update. Ticks of one task that nobody has heard of yet are one update, not one each. */
export function enqueue(queue: readonly Queued[], next: Queued): Queued[] {
  const last = queue.filter((i) => i.taskId === next.taskId).at(-1);
  if (last?.body.state !== next.body.state) return [...queue, next];
  return [...queue.filter((i) => i !== last), { ...next, body: { ...last.body, ...next.body } }];
}

/** The tasks as they are once the server has heard everything. */
export function withQueued<
  T extends { id: string; state: string; progress: Progress[]; photos: Photo[] },
>(tasks: readonly T[], queue: readonly Queued[]): T[] {
  return tasks.map((task) =>
    queue
      .filter((i) => i.taskId === task.id)
      .reduce<T>(
        (so, { body }) => ({
          ...so,
          state: body.state,
          progress: body.progress ?? so.progress,
          photos: body.photos ?? so.photos,
        }),
        task,
      ),
  );
}

/**
 * Sends the updates one after the other and answers which are settled. When one does not get
 * through, the later ones of its task wait for it: "clean" means nothing before "on site".
 */
export async function deliver(
  queue: readonly Queued[],
  send: (item: Queued) => Promise<"settled" | "later">,
): Promise<Set<string>> {
  const settled = new Set<string>();
  const waiting = new Set<string>();
  for (const item of queue) {
    if (waiting.has(item.taskId)) continue;
    if ((await send(item)) === "settled") settled.add(item.id);
    else waiting.add(item.taskId);
  }
  return settled;
}

/** The checklist with one item ticked, or unticked again. A photo ticks its item. */
export function ticked(progress: readonly Progress[], key: string, photoRef?: string): Progress[] {
  const before = progress.find((p) => p.key === key);
  const photo = photoRef ?? before?.photoRef;
  return [
    ...progress.filter((p) => p.key !== key),
    {
      key,
      done: photoRef !== undefined || !before?.done,
      ...(photo === undefined ? {} : { photoRef: photo }),
    },
  ];
}
