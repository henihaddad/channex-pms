"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { signedIn } from "@/lib/ask";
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
  method: "PATCH" | "POST";
  path: string;
  body: Record<string, unknown>;
  at: string;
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
const cleanKept = (t: Task) =>
  filled({ waysIn: [], nextCode: null, expectedAt: null, told: [] }, t);
const repairKept = (r: MyRepair) => filled({ waysIn: [] }, r);

/** What the office said, with updates it may not know of on top. */
const onTop = <T extends { id: string }>(
  rows: readonly T[],
  path: (id: string) => string,
  updates: readonly Sent[],
): T[] =>
  rows.map((r) =>
    updates
      .filter((i) => i.path === path(r.id) && i.method === "PATCH")
      .reduce<T>((was, i) => ({ ...was, ...i.body }), r),
  );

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
 * Reading a photo takes a moment and nobody waits for it, so `task` may be older than the last tick.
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
export const dropTicks = (me: string, taskId: string) => {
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
/**
 * Whoever signs out leaves no door codes on the phone: the days and the repairs go. What the office
 * has not heard yet stays, and is sent when the same person is back.
 */
export const forgetDays = () => {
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

type Answer = "taken" | "refused" | "signed_out" | "later";

/** One update to the office. A lapsed sign-in is renewed once before anybody is asked to sign in. */
async function deliver(i: Sent, onRefused: (why: string) => void): Promise<Answer> {
  try {
    const res = await signedIn((way) =>
      fetch(i.path, {
        method: i.method,
        headers: { ...way, "content-type": "application/json" },
        body: JSON.stringify(i.body),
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

type ToSend = Pick<Sent, "method" | "path" | "body">;
export interface Outbox {
  /** How many updates of this person still wait. */
  count: number;
  signedOut: boolean;
  put(...items: ToSend[]): Promise<void>;
  flush(): Promise<void>;
}

/**
 * Updates go out one after the other, in the order they were made; those that find nobody stay.
 * `onSent` runs when nothing is left, `onRefused` with the office's own words when it says no.
 */
export function useOutbox(
  me: string,
  { onSent, onRefused }: { onSent: () => Promise<void>; onRefused: (why: string) => void },
): Outbox {
  const [count, setCount] = useState(0);
  const [signedOut, setSignedOut] = useState(false);
  const then = useRef({ onSent, onRefused });
  useEffect(() => {
    then.current = { onSent, onRefused };
  });
  const running = useRef<Promise<void> | null>(null);

  /** One pass; how many the office has now. Updates made meanwhile are kept. */
  const pass = useCallback(async (): Promise<number> => {
    const q = waiting().filter(mine(me));
    if (q.length === 0 || !navigator.onLine) return 0;
    const gone = new Set<string>();
    const held = new Set<string>();
    for (const item of q) {
      // a step is never sent before the step it follows
      if (held.has(item.path)) continue;
      const a = await deliver(item, (why) => then.current.onRefused(why));
      setSignedOut(a === "signed_out");
      if (a === "signed_out") break;
      if (a === "taken") markTaken(me, item);
      if (a === "later") held.add(item.path);
      else gone.add(item.id);
    }
    const left = waiting().filter((i) => !gone.has(i.id));
    write(KEY.queue, left);
    const own = left.filter(mine(me)).length;
    setCount(own);
    if (own === 0) await then.current.onSent();
    return gone.size;
  }, [me]);

  const flush = useCallback(async () => {
    // one at a time: a second one would send again what the first still has on its way
    while (running.current) await running.current;
    const run = (async () => {
      for (let i = 0; i < 10; i++) if ((await pass()) === 0) break;
    })();
    running.current = run;
    try {
      await run;
    } finally {
      if (running.current === run) running.current = null;
    }
  }, [pass]);

  const put = useCallback(
    async (...items: ToSend[]) => {
      const at = new Date().toISOString();
      const all = [...waiting(), ...items.map((i) => ({ ...i, id: newId(), by: me, at }))];
      write(KEY.queue, all);
      setCount(all.filter(mine(me)).length);
      if (navigator.onLine) await flush();
    },
    [flush, me],
  );

  // what an earlier visit left behind is known only in the browser
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCount(waiting().filter(mine(me)).length);
  }, [me]);
  return { count, signedOut, put, flush };
}
