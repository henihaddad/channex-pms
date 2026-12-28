"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { MyDay } from "@/server/ops";
import type { MyRepair } from "@/server/repairs";

/**
 * What the phone keeps for when there is no signal (OPS-6): the days and the repairs as last
 * loaded, and what was done since, until the office has it. Everything carries whose it is: on a
 * phone two people share, one never sees or sends what the other did.
 */
export type Task = MyDay["tasks"][number];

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
  repairs: "pms.cleaner.repairs",
  queue: "pms.cleaner.queue",
  ticks: "pms.cleaner.ticks",
} as const;
/** The day before for a late finish, today, tomorrow, and one that was looked up. */
const KEEP_DAYS = 4;

const read = <T>(k: string, fallback: T): T => {
  try {
    const v = localStorage.getItem(k);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
};
const write = (k: string, v: unknown) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* storage unavailable */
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

/** What the office last said, with what this phone has not sent yet on top. */
const onTop = <T extends { id: string }>(
  rows: readonly T[],
  path: (id: string) => string,
  me: string,
): T[] => {
  const q = waiting().filter(mine(me));
  return rows.map((r) =>
    q
      .filter((i) => i.path === path(r.id) && i.method === "PATCH")
      .reduce<T>((was, i) => ({ ...was, ...i.body }), r),
  );
};

interface Ticks {
  by: string;
  tasks: Record<string, Task["progress"]>;
}
const ticksOf = (me: string): Ticks["tasks"] => {
  const kept = read<Ticks | null>(KEY.ticks, null);
  return kept?.by === me ? kept.tasks : {};
};
/** Ticked, not finished: still ticked when the phone has thrown the page away in the meantime. */
export const keepTicks = (me: string, taskId: string, progress: Task["progress"]) =>
  write(KEY.ticks, { by: me, tasks: { ...ticksOf(me), [taskId]: progress } });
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
export const keepDay = (me: string, date: string, tasks: Task[]) => {
  const { days } = keptDays(me);
  write(KEY.days, {
    by: me,
    days: [{ date, tasks }, ...days.filter((d) => d.date !== date)].slice(0, KEEP_DAYS),
  });
};
export const withUnsentTasks = (me: string, tasks: Task[]): Task[] => {
  const ticks = ticksOf(me);
  return onTop(tasks, taskPath, me).map((t) =>
    t.state === "on_site" && ticks[t.id] ? { ...t, progress: ticks[t.id]! } : t,
  );
};
export const keptDay = (me: string, date: string): Task[] | null => {
  const day = keptDays(me).days.find((d) => d.date === date);
  return day ? withUnsentTasks(me, day.tasks) : null;
};
export const keepRepairs = (me: string, repairs: MyRepair[]) =>
  write(KEY.repairs, { by: me, repairs });
export const keptRepairs = (me: string): MyRepair[] | null => {
  const r = read<{ by: string; repairs: MyRepair[] } | null>(KEY.repairs, null);
  return r?.by === me ? onTop(r.repairs, repairPath, me) : null;
};
export const withUnsentRepairs = (me: string, repairs: MyRepair[]) =>
  onTop(repairs, repairPath, me);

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
  const send = () =>
    fetch(i.path, {
      method: i.method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(i.body),
    });
  try {
    let res = await send();
    if (res.status === 401) {
      await fetch("/api/v1/auth/refresh", { method: "POST" });
      res = await send();
    }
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

export interface Outbox {
  /** How many updates of this person still wait. */
  count: number;
  signedOut: boolean;
  put(item: Pick<Sent, "method" | "path" | "body">): Promise<void>;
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
    async (item: Pick<Sent, "method" | "path" | "body">) => {
      const all = [...waiting(), { ...item, id: newId(), by: me, at: new Date().toISOString() }];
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
