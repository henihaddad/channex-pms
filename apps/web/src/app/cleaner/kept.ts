"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { CleanPhoto } from "@pms/db";
import { signedIn } from "@/lib/ask";
import { fromShelf, tidyShelf } from "@/lib/photo-shelf";
import type { ComingClean, MyDay } from "@/server/ops";
import type { MyRepair } from "@/server/repairs";

/**
 * What the phone keeps for when there is no signal (OPS-6): the days and the repairs as last
 * loaded, and what was done since, until the office has it. Everything carries whose it is: on a
 * phone two people share, one never sees or sends what the other did.
 */
export type Task = OnPhone<MyDay["tasks"][number]>;
/** A clean of the days to come, without its list, the way there and how to get in. */
export type Coming = OnPhone<ComingClean>;
/** One that was just turned down stays where it stood, until the page is opened again (CLN-5). */
type OnPhone<T extends { state: string }> = Omit<T, "state"> & { state: T["state"] | "declined" };

export interface Sent {
  id: string;
  /** Left out by the version before; then it is whoever opens the page. */
  by?: string;
  method: "PATCH" | "POST" | "PUT" | "DELETE";
  path: string;
  body: Record<string, unknown>;
  at: string;
  /** A photo on its way: the picture itself waits on the shelf (`photo-shelf.ts`). */
  photo?: CleanPhoto;
}

const KEY = {
  days: "pms.cleaner.days",
  ahead: "pms.cleaner.ahead",
  repairs: "pms.cleaner.repairs",
  queue: "pms.cleaner.queue",
  ticks: "pms.cleaner.ticks",
} as const;
/** The day before for a late finish, today, tomorrow, and one that was looked up. */
const KEEP_DAYS = 4;

/** What the browser would not store (it is full, or keeps nothing): kept until the page closes. */
const unstored = new Map<string, string>();
const read = <T>(k: string, fallback: T): T => {
  try {
    const v = unstored.get(k) ?? localStorage.getItem(k);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
};
const write = (k: string, v: unknown) => {
  const text = JSON.stringify(v);
  try {
    localStorage.setItem(k, text);
    unstored.delete(k);
  } catch {
    unstored.set(k, text);
  }
};

/** A UUID made on the phone, also where the page came over plain http and `randomUUID` is missing. */
export const newId = (): string => {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
};

export const taskPath = (id: string) => `/api/v1/cleaner/tasks/${id}`;
export const repairPath = (id: string) => `/api/v1/cleaner/repairs/${id}`;
/** Where the list goes as it is ticked so far: the office sees how far they are (OPS-20). */
export const ticksPath = (id: string) => `${taskPath(id)}/ticks`;
/** It goes by itself, behind their back: nothing on the page speaks of it. */
const isTicks = (i: Pick<Sent, "path">): boolean => i.path.endsWith("/ticks");

/** Updates waiting on this phone; those of the version before had the clean's id instead of a path. */
const waiting = (): Sent[] =>
  read<Array<Sent & { taskId?: string }>>(KEY.queue, []).map(({ taskId, ...i }) =>
    taskId ? { ...i, method: "PATCH", path: taskPath(taskId) } : i,
  );
const mine = (me: string) => (i: Sent) => i.by === undefined || i.by === me;

/**
 * Updates the office took since this page was opened, in order. An answer to a question that was
 * asked before one of them may not know of it yet, so whoever asks remembers how many there were.
 */
const taken: Sent[] = [];
export const takenSoFar = (): number => taken.length;

/** What an earlier version kept has nothing of what came since: that part is empty. */
const filled = <T extends object>(missing: Partial<T>, row: T): T => ({ ...missing, ...row });
/** It also kept notes that there was a photo, which none can be shown from. */
const realPhotos = ({ photos }: { photos?: CleanPhoto[] }) => ({
  photos: (photos ?? []).filter((p) => p.id),
});
const cleanKept = (t: Task): Task => ({
  ...filled({ waysIn: [], nextCode: null, expectedAt: null, told: [], problems: [] }, t),
  ...realPhotos(t),
});
const repairKept = (r: MyRepair): MyRepair => ({ ...filled({ waysIn: [] }, r), ...realPhotos(r) });

/** A clean or a repair; one of the days to come has neither photos nor problems. */
interface Row {
  id: string;
  progress?: Task["progress"];
  photos?: CleanPhoto[];
  problems?: Task["problems"];
}
const plus = <P extends { id: string }>(rows: readonly P[], one: P): P[] => [
  ...rows.filter((x) => x.id !== one.id),
  one,
];
/** One of them after one update, as the office will see it. */
function after<T extends Row>(was: T, path: string, i: Sent): T {
  if (i.path === path) return i.method === "PATCH" ? { ...was, ...i.body } : was;
  if (!i.path.startsWith(`${path}/`)) return was;
  const below = i.path.slice(path.length + 1);
  if (below === "photos" && i.photo && was.photos)
    return { ...was, photos: plus(was.photos, i.photo) };
  if (below === "ticks" && was.progress) return { ...was, ...i.body };
  if (below === "problems" && was.problems)
    return { ...was, problems: plus(was.problems, i.body as Task["problems"][number]) };
  if (i.method === "DELETE" && was.photos)
    return { ...was, photos: was.photos.filter((p) => below !== `photos/${p.id}`) };
  return was;
}
/** What the office said, with updates it may not know of on top. */
const onTop = <T extends Row>(
  rows: readonly T[],
  path: (id: string) => string,
  updates: readonly Sent[],
): T[] => rows.map((r) => updates.reduce<T>((was, i) => after(was, path(r.id), i), r));

interface Ticks {
  by: string;
  tasks: Record<string, Task["progress"]>;
}
const ticksOf = (me: string): Ticks["tasks"] => {
  const kept = read<Ticks | null>(KEY.ticks, null);
  return kept?.by === me ? kept.tasks : {};
};
/** A change to a list, made to what is ticked by then. */
export type Ticking = (now: Task["progress"]) => Task["progress"];
/**
 * Ticked, not finished: still ticked when the phone has thrown the page away in the meantime.
 * Making a photo small takes a moment and nobody waits for it, so `task` may be older than the
 * last tick.
 */
export const changeTicks = (
  me: string,
  task: Pick<Task, "id" | "progress">,
  change: Ticking,
): Task["progress"] => {
  const tasks = ticksOf(me);
  const progress = change(tasks[task.id] ?? task.progress);
  write(KEY.ticks, { by: me, tasks: { ...tasks, [task.id]: progress } });
  return progress;
};
const dropTicks = (me: string, taskId: string) => {
  const tasks = { ...ticksOf(me) };
  delete tasks[taskId];
  write(KEY.ticks, { by: me, tasks });
};

interface Days {
  by: string;
  days: Array<{ date: string; tasks: Task[] }>;
}
const keptDays = (me: string): Days => {
  const d = read<Days | null>(KEY.days, null);
  return d?.by === me ? d : { by: me, days: [] };
};
/** A day as the office told it; `since` is `takenSoFar()` from before it was asked. */
export const keepDay = (me: string, date: string, tasks: Task[], since: number) => {
  const { days } = keptDays(me);
  const day = { date, tasks: onTop(tasks, taskPath, taken.slice(since).filter(mine(me))) };
  write(KEY.days, {
    by: me,
    days: [day, ...days.filter((d) => d.date !== date)].slice(0, KEEP_DAYS),
  });
};
/** The kept day as it is now, with what still waits on this phone. */
export const keptDay = (me: string, date: string): Task[] | null => {
  const day = keptDays(me).days.find((d) => d.date === date);
  if (!day) return null;
  const ticks = ticksOf(me);
  return onTop(
    day.tasks.map((t) => cleanKept(t)),
    taskPath,
    waiting().filter(mine(me)),
  ).map((t) => (t.state === "on_site" && ticks[t.id] ? { ...t, progress: ticks[t.id]! } : t));
};
const aheadOf = (me: string): Coming[] | null => {
  const a = read<{ by: string; cleans: Coming[] } | null>(KEY.ahead, null);
  return a?.by === me ? a.cleans : null;
};
export const keepAhead = (me: string, cleans: Coming[], since: number) =>
  write(KEY.ahead, {
    by: me,
    cleans: onTop(cleans, taskPath, taken.slice(since).filter(mine(me))),
  });
export const keptAhead = (me: string): Coming[] | null => {
  const kept = aheadOf(me);
  return kept && onTop(kept, taskPath, waiting().filter(mine(me)));
};
/** Whether the office has not heard yet what was said about this one. */
export const isWaiting = (path: string): boolean => waiting().some((i) => i.path === path);
/**
 * The office takes a clean off the list the moment it hears the no. On the page it stays where it
 * stood, as a line that says so: nothing disappears under somebody's thumb.
 */
export const withSaidNo = <T extends { id: string; state: string }>(
  was: readonly T[] | null,
  now: readonly T[],
): T[] => {
  const rows = [...now];
  was?.forEach((t, at) => {
    if (t.state === "declined" && !now.some((x) => x.id === t.id)) rows.splice(at, 0, t);
  });
  return rows;
};
const repairsOf = (me: string): MyRepair[] | null => {
  const r = read<{ by: string; repairs: MyRepair[] } | null>(KEY.repairs, null);
  return r?.by === me ? r.repairs : null;
};
export const keepRepairs = (me: string, repairs: MyRepair[], since: number) =>
  write(KEY.repairs, {
    by: me,
    repairs: onTop(repairs, repairPath, taken.slice(since).filter(mine(me))),
  });
/** The photos that wait to be sent, whoever took them. */
const photosWaiting = () => waiting().flatMap((i) => (i.photo ? [i.photo.id] : []));
/** The phone has room for the photos of the days it keeps, and for those the office has not got. */
export const tidyPhotos = () => {
  const days = read<Days | null>(KEY.days, null)?.days ?? [];
  const kept = days.flatMap((d) => d.tasks.flatMap((t) => realPhotos(t).photos.map((p) => p.id)));
  return tidyShelf(new Set([...kept, ...photosWaiting()])).catch(() => undefined);
};
/**
 * Whoever signs out leaves no door codes and no photos on the phone: the days and the repairs go.
 * What the office has not heard yet stays, and is sent when the same person is back.
 */
export const forgetDays = () => {
  void tidyShelf(new Set(photosWaiting()), 0).catch(() => undefined);
  for (const key of [KEY.days, KEY.ahead, KEY.repairs]) {
    unstored.delete(key);
    try {
      localStorage.removeItem(key);
    } catch {
      // a browser that keeps nothing has nothing to forget
    }
  }
};
export const keptRepairs = (me: string): MyRepair[] | null => {
  const kept = repairsOf(me);
  return (
    kept &&
    onTop(
      kept.map((r) => repairKept(r)),
      repairPath,
      waiting().filter(mine(me)),
    )
  );
};
/**
 * The office has it. What is kept on the phone has it from now on too: when the signal goes in
 * the same moment, before anything was loaded again, the work done is still shown as done.
 */
export const markTaken = (me: string, update: Sent) => {
  taken.push(update);
  // only now: whoever hears that a step is still open finds the others ticked
  if (update.body.state === "done" || update.body.state === "declined")
    dropTicks(me, update.path.slice(taskPath("").length));
  const { days } = keptDays(me);
  write(KEY.days, {
    by: me,
    days: days.map((d) => ({ ...d, tasks: onTop(d.tasks, taskPath, [update]) })),
  });
  const cleans = aheadOf(me);
  if (cleans) write(KEY.ahead, { by: me, cleans: onTop(cleans, taskPath, [update]) });
  const repairs = repairsOf(me);
  if (repairs) write(KEY.repairs, { by: me, repairs: onTop(repairs, repairPath, [update]) });
};

const subscribeOnline = (cb: () => void) => {
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener("offline", cb);
  };
};
export const useOnline = () =>
  useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );

/** Which clean or which repair an update is about: what is said about one stays in order. */
const about = (i: Sent): string => i.path.split("/", 6).join("/");

/**
 * The next one to send: in the order they were made, except that "done" does not wait for photos
 * that prove no step, because the next guests may stand at the door. Whoever gives a clean away can
 * send nothing about it afterwards, so that waits for all of them.
 */
export function nextToSend(q: readonly Sent[], held: ReadonlySet<string>): Sent | undefined {
  const photos: Sent[] = [];
  for (const i of q) {
    if (held.has(about(i))) continue;
    if (i.photo && i.photo.itemKey === null) photos.push(i);
    else return (i.body.state === "declined" && photos.find((p) => about(p) === about(i))) || i;
  }
  return photos[0];
}

type Answer = "taken" | "refused" | "signed_out" | "later";
interface Hears {
  /** The office said no, in its own words. */
  onRefused: (why: string) => void;
  /** A photo the browser has thrown away before it was sent. */
  onLost: () => void;
}

/** What goes with a photo: the step or the problem it shows, and when it was taken. */
const said = (p: CleanPhoto) =>
  new URLSearchParams({
    ...{ photo: p.id, taken: p.takenAt },
    ...(p.itemKey ? { item: p.itemKey } : {}),
    ...(p.issueId ? { problem: p.issueId } : {}),
  }).toString();

/** One update to the office. A lapsed sign-in is renewed once before anybody is asked to sign in. */
async function deliver(i: Sent, { onRefused, onLost }: Hears): Promise<Answer> {
  try {
    const picture = i.photo ? await fromShelf(i.photo.id) : null;
    if (i.photo && !picture) {
      onLost();
      return "refused";
    }
    const res = await signedIn((way) =>
      fetch(i.photo ? `${i.path}?${said(i.photo)}` : i.path, {
        method: i.method,
        headers: { ...way, "content-type": picture ? "image/jpeg" : "application/json" },
        body: picture ?? (i.method === "DELETE" ? null : JSON.stringify(i.body)),
      }),
    );
    if (res.ok) return "taken";
    if (res.status === 401) return "signed_out";
    // the office is not there, or busy: the update waits, it is never thrown away for that
    if (res.status >= 500 || res.status === 408 || res.status === 429) return "later";
    const p = (await res.json().catch(() => ({}))) as { detail?: string };
    onRefused(p.detail ?? "");
    return "refused";
  } catch {
    return "later";
  }
}

type ToSend = Pick<Sent, "method" | "path" | "body" | "photo">;
export interface Outbox {
  /** How many updates of this person still wait, the list as it is ticked so far left out. */
  count: number;
  /** Which photos and which problems are among them, by their ids. */
  waits: ReadonlySet<string>;
  signedOut: boolean;
  put(...items: ToSend[]): Promise<void>;
  flush(): Promise<void>;
}

/** The photo a "delete it" is about does not have to be sent any more. */
const deletes = (i: ToSend, w: Sent): boolean =>
  i.method === "DELETE" && w.photo !== undefined && i.path === `${w.path}/${w.photo.id}`;
/** Nor what was ticked before the next tick, or before "finished", which takes the list along. */
const outdates = (i: ToSend, w: Sent): boolean =>
  isTicks(w) && (i.path === w.path || (i.body.state === "done" && w.path === `${i.path}/ticks`));
/** What waits, with these behind it, and without what they make needless. */
export const lineUp = (q: readonly Sent[], more: readonly Sent[]): Sent[] => [
  ...q.filter((w) => !more.some((i) => deletes(i, w) || outdates(i, w))),
  ...more,
];
const idOf = (i: Sent): string | undefined =>
  i.photo?.id ?? (i.path.endsWith("/problems") ? String(i.body.id) : undefined);

/**
 * Updates go out one after the other, in the order they were made; those that find nobody stay.
 * `onSent` runs when nothing is left.
 */
export function useOutbox(me: string, hears: Hears & { onSent: () => Promise<void> }): Outbox {
  const [own, setOwn] = useState<Sent[]>([]);
  const [signedOut, setSignedOut] = useState(false);
  const then = useRef(hears);
  useEffect(() => {
    then.current = hears;
  });
  const running = useRef<Promise<void> | null>(null);
  const store = useCallback(
    (all: Sent[]) => {
      write(KEY.queue, all);
      setOwn(all.filter(mine(me)));
    },
    [me],
  );

  /** Everything that waits, also what is done while it is on its way. */
  const send = useCallback(async () => {
    const held = new Set<string>();
    let sent = false;
    while (navigator.onLine) {
      const next = nextToSend(waiting().filter(mine(me)), held);
      if (!next) break;
      const a = await deliver(next, then.current);
      setSignedOut(a === "signed_out");
      if (a === "signed_out") return;
      // a step is never sent before the step it follows
      if (a === "later") held.add(about(next));
      else {
        if (a === "taken") markTaken(me, next);
        store(waiting().filter((i) => i.id !== next.id));
        // the page has its own ticks already: nothing to load again for them
        sent ||= !isTicks(next);
      }
    }
    if (sent && waiting().filter(mine(me)).length === 0) await then.current.onSent();
  }, [me, store]);

  const flush = useCallback(async () => {
    // one at a time: a second one would send again what the first still has on its way
    while (running.current) await running.current;
    const run = send();
    running.current = run;
    try {
      await run;
    } finally {
      if (running.current === run) running.current = null;
    }
  }, [send]);

  const put = useCallback(
    async (...items: ToSend[]) => {
      const at = new Date().toISOString();
      const more = items.map((i) => ({ ...i, id: newId(), by: me, at }));
      store(lineUp(waiting(), more));
      if (navigator.onLine) await flush();
    },
    [flush, me, store],
  );

  // what an earlier visit left behind is known only in the browser
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOwn(waiting().filter(mine(me)));
  }, [me]);
  const waits = useMemo(() => new Set(own.flatMap((i) => idOf(i) ?? [])), [own]);
  const count = own.filter((i) => !isTicks(i)).length;
  return { count, waits, signedOut, put, flush };
}
