"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLocale, useTranslations } from "next-intl";
import { announce, Button, Label, TextareaField, cn } from "@/components/ui";
import { day, dotted } from "@/lib/format";
import {
  deliver,
  enqueue,
  ticked,
  withQueued,
  type Photo,
  type Progress,
  type Queued,
} from "./queue";

interface Task {
  id: string;
  propertyTitle: string;
  unitName: string;
  date: string;
  type: string;
  windowFrom: string;
  windowTo: string;
  isSameDay: boolean;
  state: string;
  address: Record<string, string>;
  arrivingBookingId: string | null;
  arrivalTime: string | null;
  /** When the guests who come next said they arrive; not in a day cached before this existed. */
  expectedAt?: string | null;
  /** After a departure: the day the next guests come. */
  nextArrival?: string | null;
  /** What the office wrote for the cleaners about the stays before and after. */
  told?: Array<{ id: string; body: string; about: "next" | "last" }>;
  notes: string | null;
  progress: Progress[];
  photos: Photo[];
  checklist: Array<{ key: string; label: string; requiresPhoto: boolean }>;
}
interface Day {
  date: string;
  tasks: Task[];
}

const KEY_DAY = "pms.cleaner.day";
const KEY_QUEUE = "pms.cleaner.queue";
const load = <T,>(k: string, fallback: T): T => {
  try {
    const v = localStorage.getItem(k);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
};
const subscribeOnline = (cb: () => void) => {
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener("offline", cb);
  };
};
const queueNow = () => load<Queued[]>(KEY_QUEUE, []);
/** The day as the server last told it, when it is this one. */
const cachedDay = (date: string): Task[] | null => {
  const cached = load<Day | null>(KEY_DAY, null);
  return cached?.date === date ? cached.tasks : null;
};
/**
 * A request that may come hours after the last one: without a signal the session's short token runs
 * out, and the thirty-day one buys a new one, as a page load does (spec 02 §2.6).
 */
async function call(url: string, init: RequestInit): Promise<Response> {
  const res = await fetch(url, init);
  if (res.status !== 401) return res;
  const renewed = await fetch("/api/v1/auth/refresh", { method: "POST" });
  return renewed.ok ? fetch(url, init) : res;
}
const nowIso = () => new Date().toISOString();
/**
 * Supplies a cleaner can flag with one tap; anything else goes through "Something else". A flag is
 * stored as the words the cleaner saw (`restock:Toilet paper`), as a typed one is, so the office
 * reads it back as written.
 */
const RESTOCK = ["toiletPaper", "dishwasherTabs", "coffeePods", "soap", "binBags"] as const;
/** A finger needs 44px: every control on this screen is at least that tall. */
const TAP = "min-h-11";
const FOCUS = "focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none";
const nowMs = () => Date.now();
const save = (k: string, v: unknown) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* storage unavailable */
  }
};

/** Ticks go out together once the cleaner pauses; a new step of the task goes at once. */
const TICKS_WAIT_MS = 1_500;
const TRY_AGAIN_MS = 30_000;

/**
 * OPS-6: the day is cached; every step and every tick is kept on the phone the moment it is made,
 * goes out when there is a signal, and stays until the office has it. Nothing here needs a signal.
 * Persona: the cleaner (spec 02), on a phone in a stairwell, in their own language.
 */
export function CleanerApp({ today }: { today: string }) {
  const t = useTranslations("cleaner");
  const locale = useLocale();
  const [date, setDate] = useState(today);
  /** Null while this day is not known. */
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [queue, setQueue] = useState<Queued[]>([]);
  /** Something could not be sent when it was done, and is waiting since. */
  const [behind, setBehind] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const online = useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );
  const [status, setStatus] = useState("");
  /** Why the office did not take an update; it stays until the next one is taken. */
  const [refused, setRefused] = useState("");
  const [issueFor, setIssueFor] = useState<string | null>(null);

  // what is on the screen, for whatever ends later than it began: reading a photo takes a while,
  // and the item ticked meanwhile must stay ticked
  const shown = useRef<Task[] | null>(null);
  const show = useCallback((next: Task[] | null) => {
    shown.current = next;
    setTasks(next);
  }, []);

  // a day picked before the page became interactive (a slow phone) is in the field, not in state
  const dayInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const typed = dayInput.current?.value;
    if (typed && typed !== today) setDate(typed);
  }, [today]);
  // an answer for a day the cleaner has already moved away from is dropped,
  // so a slow reply for today can never overwrite tomorrow's tasks
  const shownDate = useRef(date);
  useEffect(() => {
    shownDate.current = date;
  }, [date]);
  const refresh = useCallback(async () => {
    try {
      const res = await call(`/api/v1/cleaner/day?date=${date}`, { cache: "no-store" });
      setSignedOut(res.status === 401);
      if (res.status === 401) {
        setStatus("");
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as { tasks: Task[] };
      if (shownDate.current !== date) return;
      save(KEY_DAY, { date, tasks: body.tasks } satisfies Day);
      // what the office has not heard of yet stays on the screen, whatever it says meanwhile
      show(withQueued(body.tasks, queueNow()));
      setStatus("");
    } catch {
      if (shownDate.current === date)
        setStatus(shown.current === null ? t("dayNotLoaded") : t("cachedDay"));
    }
  }, [date, show, t]);

  /** Send what is queued; returns how many were settled. Updates made meanwhile are kept. */
  const flushOnce = useCallback(async (): Promise<number> => {
    const before = queueNow();
    if (before.length === 0 || !navigator.onLine) return 0;
    const taken: Queued[] = [];
    const settled = await deliver(before, async (item) => {
      try {
        const res = await call(`/api/v1/cleaner/tasks/${item.taskId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(item.body),
        });
        setSignedOut(res.status === 401);
        // no answer to the update itself: it stays, and is sent again
        if (res.status >= 500 || [401, 408, 429].includes(res.status)) return "later";
        if (res.ok) taken.push(item);
        const why = res.ok ? null : ((await res.json()) as { detail?: string });
        setRefused(why ? t("rejected", { detail: why.detail ?? "" }) : "");
        return "settled";
      } catch {
        return "later";
      }
    });
    const remaining = queueNow().filter((i) => !settled.has(i.id));
    // the office has it now, and the next answer from there may be long in coming
    const known = load<Day | null>(KEY_DAY, null);
    if (known) save(KEY_DAY, { ...known, tasks: withQueued(known.tasks, taken) });
    save(KEY_QUEUE, remaining);
    setQueue(remaining);
    return settled.size;
  }, [t]);
  const flushing = useRef<Promise<void> | null>(null);
  const flush = useCallback(async () => {
    // one flush at a time: a second one would resend what the first still has in flight
    while (flushing.current) await flushing.current;
    const run = (async () => {
      // keep going while deliveries succeed and new updates arrived during the previous pass
      for (let pass = 0; pass < 10; pass++) if ((await flushOnce()) === 0) break;
      await refresh();
    })();
    flushing.current = run;
    try {
      await run;
    } finally {
      if (flushing.current === run) flushing.current = null;
      setBehind(queueNow().length > 0);
    }
  }, [flushOnce, refresh]);

  // fetch-on-mount and sync-on-reconnect set state after awaits; the compiler heuristic cannot tell
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    // left over from when the app was closed
    setQueue(queueNow());
    setBehind(queueNow().length > 0);
  }, []);
  useEffect(() => {
    const cached = cachedDay(date);
    show(cached && withQueued(cached, queueNow()));
  }, [date, show]);
  useEffect(() => {
    void (online ? flush() : refresh());
  }, [online, flush, refresh]);
  /* eslint-enable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!online || !behind) return;
    const again = window.setInterval(() => void flush(), TRY_AGAIN_MS);
    return () => window.clearInterval(again);
  }, [online, behind, flush]);
  // say what changed without moving focus: the connection, and what waits for it (WCAG 4.1.3)
  const seenOnline = useRef(online);
  useEffect(() => {
    if (seenOnline.current === online) return;
    seenOnline.current = online;
    announce(online ? t("backOnline") : t("wentOffline"));
  }, [online, t]);
  // what goes out at once is nobody's concern; what had to wait is, until it has arrived
  const waiting = behind ? queue.length : 0;
  const seenWaiting = useRef(waiting);
  useEffect(() => {
    const before = seenWaiting.current;
    seenWaiting.current = waiting;
    if (before > 0 && queue.length === 0) announce(t("synced"));
    else if (waiting > before) announce(t("waiting", { n: waiting }));
  }, [waiting, queue.length, t]);
  useEffect(() => {
    if ("serviceWorker" in navigator)
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  }, []);

  const pause = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(pause.current), []);
  const update = (taskId: string, change: (task: Task) => Queued["body"]) => {
    const task = shown.current?.find((x) => x.id === taskId);
    if (!task || !shown.current) return;
    const body = change(task);
    const item: Queued = {
      id: `${taskId}:${body.state}:${String(nowMs())}`,
      taskId,
      body,
      at: nowIso(),
    };
    const q = enqueue(queueNow(), item);
    save(KEY_QUEUE, q);
    setQueue(q);
    show(withQueued(shown.current, [item]));
    if (!navigator.onLine) {
      setBehind(true);
      return;
    }
    window.clearTimeout(pause.current);
    if (body.state !== task.state) void flush();
    else pause.current = window.setTimeout(() => void flush(), TICKS_WAIT_MS);
  };
  const toggle = (task: Task, key: string, photoRef?: string) =>
    update(task.id, (now) => ({
      state: now.state,
      progress: ticked(now.progress, key, photoRef),
    }));
  const attachPhoto = (task: Task, key: string, file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      toggle(
        task,
        key,
        `data:${file.type};name=${file.name};len=${String(reader.result?.toString().length ?? 0)}`,
      );
      announce(t("photoAdded"));
    };
    reader.readAsDataURL(file);
  };

  const typeLabel = (type: string) => (t.has(`type.${type}`) ? t(`type.${type}`) : type);
  const stateLabel = (state: string) => (t.has(`state.${state}`) ? t(`state.${state}`) : state);
  const restockLabels: string[] = RESTOCK.map((k) => t(`supply.${k}`));
  const restock = (task: Task) =>
    task.progress.filter((p) => p.key.startsWith("restock:") && p.done).map((p) => p.key.slice(8));
  const toggleRestock = (task: Task, item: string) => toggle(task, `restock:${item}`);

  return (
    <main
      className="mx-auto flex min-h-dvh max-w-md flex-col gap-3 bg-background p-3 text-sm"
      data-testid="cleaner-app"
      data-online={online ? "1" : "0"}
      data-queued={queue.length}
    >
      <header className="flex items-center justify-between gap-2">
        <h1 className="text-lg font-bold">{t("title")}</h1>
        <div className="flex items-center gap-2">
          <input
            ref={dayInput}
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className={cn(TAP, FOCUS, "rounded-input border border-border-control bg-surface px-2")}
            aria-label={t("day")}
          />
          <span
            className={`rounded-full px-2 py-0.5 text-xs font-medium ${online ? "bg-success-soft text-success-soft-foreground" : "bg-warning-soft text-warning-soft-foreground"}`}
            data-testid="online-state"
          >
            {online ? t("online") : t("offline")}
          </span>
        </div>
      </header>
      {waiting > 0 ? (
        <p
          className="rounded-card bg-warning-soft p-2 text-xs text-warning-soft-foreground"
          data-testid="pending-sync"
        >
          {t("waiting", { n: waiting })}
          {online ? "…" : ` ${t("waitingOffline")}`}
        </p>
      ) : null}
      {signedOut ? (
        <div className="rounded-card bg-warning-soft px-3 pt-3 text-xs text-warning-soft-foreground">
          <p>{t("signedOut")}</p>
          <a
            href="/login?next=/cleaner"
            className={cn(TAP, FOCUS, "inline-flex items-center text-sm font-semibold underline")}
          >
            {t("signIn")}
          </a>
        </div>
      ) : null}
      <p
        className={
          refused ? "rounded-card bg-danger-soft p-3 text-danger-soft-foreground" : "sr-only"
        }
        role="alert"
        data-testid="refused"
      >
        {refused}
      </p>
      {/* always mounted, so a message written into it is announced (WCAG 4.1.3) */}
      <p className={status ? "text-xs text-muted" : "sr-only"} role="status">
        {status}
      </p>
      {tasks?.length === 0 ? (
        <p className="rounded-card border border-default bg-surface p-4 text-muted">
          {t("noTasks")}
        </p>
      ) : null}
      {tasks?.map((task) => {
        // the server's rule (checklistBlockers): every item ticked, and a photo where one is required
        const complete = (c: Task["checklist"][number]) => {
          const p = task.progress.find((x) => x.key === c.key);
          return Boolean(p?.done && (!c.requiresPhoto || p.photoRef));
        };
        const done = task.checklist.filter(complete).length;
        const left = task.checklist.length - done;
        const needed = restock(task);
        const extra = needed.filter((n) => !restockLabels.includes(n));
        const supplyId = `supply-${task.id}`;
        return (
          <section
            key={task.id}
            className="overflow-hidden rounded-card border border-default bg-surface shadow-sm"
            data-testid="cleaner-task"
            data-state={task.state}
          >
            <div className="border-t-4 border-accent bg-foreground p-4 text-background">
              <div className="flex items-center justify-between text-xs text-background/75">
                <span>
                  {day(task.date, locale)} · {task.windowFrom}–{task.windowTo}
                </span>
                {task.checklist.length ? (
                  <span className="font-medium text-background">
                    {t("progress", { done, total: task.checklist.length })}
                  </span>
                ) : null}
              </div>
              <h2 className="mt-1 text-xl font-bold">
                {task.unitName && task.unitName !== task.propertyTitle
                  ? `${task.propertyTitle} · ${task.unitName}`
                  : task.propertyTitle}
              </h2>
              <p className="mt-1 text-xs text-background/75">
                {dotted(
                  locale,
                  typeLabel(task.type),
                  task.isSameDay && task.type !== "changeover" && t("sameDay"),
                  task.arrivingBookingId &&
                    task.arrivalTime &&
                    t("nextArrives", { time: task.arrivalTime }),
                  task.arrivingBookingId &&
                    task.expectedAt &&
                    t("nextExpected", { time: task.expectedAt }),
                  task.nextArrival && t("nextOn", { day: day(task.nextArrival, locale) }),
                )}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-info-soft px-2 py-0.5 text-xs font-medium text-info-soft-foreground">
                  {stateLabel(task.state)}
                </span>
                {task.address.city ? (
                  <a
                    className={cn(
                      TAP,
                      "inline-flex items-center px-1 text-xs text-background underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-background focus-visible:outline-none",
                    )}
                    href={`https://maps.google.com/?q=${encodeURIComponent(Object.values(task.address).join(" "))}`}
                  >
                    {t("navigate")}
                  </a>
                ) : null}
              </div>
            </div>
            <div className="flex flex-col gap-3 p-3">
              {(["next", "last"] as const).map((about) => {
                const told = task.told?.filter((n) => n.about === about) ?? [];
                return told.length === 0 ? null : (
                  <div
                    key={about}
                    className="rounded-card border border-info/30 bg-info-soft p-3 text-sm text-info-soft-foreground"
                    data-testid={`told-${about}`}
                  >
                    <p className="text-xs font-semibold">
                      {t(about === "next" ? "tellsNext" : "tellsLast")}
                    </p>
                    {told.map((n) => (
                      <p key={n.id} className="as-written mt-1 whitespace-pre-wrap wrap-anywhere">
                        {n.body}
                      </p>
                    ))}
                  </div>
                );
              })}
              {task.notes ? (
                <div className="rounded-card border border-warning/40 bg-warning-soft p-3 text-xs text-warning-soft-foreground">
                  <p className="font-semibold">{t("note")}</p>
                  <p>{task.notes}</p>
                </div>
              ) : null}
              {task.state === "assigned" ? (
                <Button
                  className="w-full"
                  variant="primary"
                  size="lg"
                  onClick={() => update(task.id, () => ({ state: "accepted" }))}
                  data-testid="accept"
                >
                  {t("accept")}
                </Button>
              ) : null}
              {task.state === "accepted" ? (
                <Button
                  className="w-full"
                  variant="primary"
                  size="lg"
                  onClick={() => update(task.id, () => ({ state: "on_site" }))}
                  data-testid="on-site"
                >
                  {t("onSite")}
                </Button>
              ) : null}
              {task.state === "on_site" ? (
                <>
                  <ul className="flex flex-col rounded-card border border-default">
                    {task.checklist.map((c) => {
                      const p = task.progress.find((x) => x.key === c.key);
                      return (
                        <li
                          key={c.key}
                          className="flex items-center gap-3 border-b border-default px-3 py-1.5 last:border-b-0"
                        >
                          <Label className={cn(TAP, "flex flex-1 items-center gap-3")}>
                            <input
                              type="checkbox"
                              checked={p?.done ?? false}
                              onChange={() => toggle(task, c.key)}
                              data-testid={`item-${c.key}`}
                              className="h-6 w-6 shrink-0 accent-accent"
                            />
                            <span className={p?.done ? "text-muted line-through" : ""}>
                              {c.label}
                            </span>
                          </Label>
                          {c.requiresPhoto ? (
                            p?.photoRef ? (
                              <span className="text-xs font-medium text-success">
                                {t("photoDone")}
                              </span>
                            ) : (
                              <label
                                className={cn(
                                  TAP,
                                  "inline-flex shrink-0 cursor-pointer items-center rounded-full border border-border-control px-3 text-xs font-medium hover:bg-default focus-within:ring-2 focus-within:ring-accent",
                                )}
                              >
                                {t("addPhoto")}
                                <input
                                  type="file"
                                  accept="image/*"
                                  capture="environment"
                                  className="sr-only"
                                  aria-label={t("photoFor", { item: c.label })}
                                  onChange={(e) => attachPhoto(task, c.key, e.target.files?.[0])}
                                  data-testid={`photo-${c.key}`}
                                />
                              </label>
                            )
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                  <div className="rounded-card border border-default p-3">
                    <p className="font-semibold">{t("restockTitle")}</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {[...restockLabels, ...extra].map((item) => {
                        const on = needed.includes(item);
                        return (
                          <button
                            key={item}
                            type="button"
                            aria-pressed={on}
                            onClick={() => toggleRestock(task, item)}
                            className={cn(
                              TAP,
                              FOCUS,
                              "rounded-full px-3 text-xs",
                              on
                                ? "bg-accent text-accent-foreground"
                                : "bg-default text-foreground",
                            )}
                          >
                            {item}
                          </button>
                        );
                      })}
                    </div>
                    <form
                      className="mt-3 flex flex-col gap-1.5"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const input = e.currentTarget.elements.namedItem(
                          "item",
                        ) as HTMLInputElement;
                        const v = input.value.trim();
                        if (v && !needed.includes(v)) {
                          toggleRestock(task, v);
                          announce(t("supplyAdded", { item: v }));
                        }
                        input.value = "";
                      }}
                    >
                      <Label htmlFor={supplyId}>{t("otherSupply")}</Label>
                      <div className="flex gap-2">
                        <input
                          id={supplyId}
                          name="item"
                          autoComplete="off"
                          className={cn(
                            TAP,
                            FOCUS,
                            "min-w-0 flex-1 rounded-input border border-border-control bg-surface px-2 text-sm",
                          )}
                        />
                        <Button type="submit" variant="secondary" size="lg">
                          {t("add")}
                        </Button>
                      </div>
                    </form>
                  </div>
                  <button
                    type="button"
                    className={cn(
                      TAP,
                      FOCUS,
                      "rounded-full text-center text-xs font-semibold text-danger underline-offset-2 hover:underline",
                    )}
                    aria-expanded={issueFor === task.id}
                    onClick={() => setIssueFor(issueFor === task.id ? null : task.id)}
                  >
                    {t("reportProblem")}
                  </button>
                  {issueFor === task.id ? (
                    <IssueForm
                      taskId={task.id}
                      onDone={(ok) => {
                        if (ok) setIssueFor(null);
                        setStatus(ok ? t("issueSent") : t("issueFailed"));
                      }}
                    />
                  ) : null}
                  <Button
                    className="sticky bottom-3 w-full"
                    variant="primary"
                    size="lg"
                    onClick={() =>
                      update(task.id, ({ progress }) => ({
                        state: "done",
                        progress,
                        photos: progress
                          .filter((p) => p.photoRef)
                          .map((p) => ({ ref: p.photoRef!, takenAt: nowIso() })),
                      }))
                    }
                    data-testid="done"
                    disabled={left > 0}
                  >
                    {left > 0
                      ? t("markCleanLeft", { left, total: task.checklist.length })
                      : t("markClean")}
                  </Button>
                </>
              ) : null}
              {(task.state === "done" || task.state === "inspected") && needed.length ? (
                <p className="text-xs text-muted">
                  {t("restockList", { items: needed.join(", ") })}
                </p>
              ) : null}
            </div>
          </section>
        );
      })}
    </main>
  );
}

function IssueForm({ taskId, onDone }: { taskId: string; onDone: (ok: boolean) => void }) {
  const t = useTranslations("cleaner");
  const [sending, setSending] = useState(false);
  return (
    <form
      className="mt-2 flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const description = String(new FormData(e.currentTarget).get("description") ?? "").trim();
        if (!description) return;
        setSending(true);
        void import("@/app/(console)/operations/operations.actions")
          .then((m) => m.reportIssueFromTaskAction({ taskId, description, severity: "normal" }))
          .then(
            () => onDone(true),
            () => onDone(false),
          )
          .finally(() => setSending(false));
      }}
    >
      <TextareaField
        id={`issue-${taskId}`}
        name="description"
        label={t("issueLabel")}
        description={t("issueHint")}
        rows={3}
        required
      />
      <Button
        type="submit"
        variant="danger"
        size="lg"
        className="w-full"
        disabled={sending}
        aria-busy={sending || undefined}
        data-testid="report-issue"
      >
        {sending ? t("sendingIssue") : t("sendIssue")}
      </Button>
    </form>
  );
}
