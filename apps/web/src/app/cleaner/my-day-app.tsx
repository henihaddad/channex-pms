"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { CLEANS_AHEAD_DAYS, LocalDate, localTime } from "@pms/core";
import type { CleanPhoto } from "@pms/db";
import { navIcons } from "@/app/(console)/nav-icons";
import Link from "@/components/link";
import { NoticeBell } from "@/components/notices/bell";
import { ARRIVED_EVENT } from "@/components/notices/center";
import { DeviceOffer } from "@/components/notices/device-card";
import { announce, Button, buttonClasses, cn } from "@/components/ui";
import { ask } from "@/lib/ask";
import { unshelve } from "@/lib/photo-shelf";
import { useClosingMenus } from "@/lib/use-closing-menus";
import type { MyDay } from "@/server/ops";
import type { MyRepair } from "@/server/repairs";
import type { MyWork } from "@/server/my-work";
import { CleanCard, type CleanStep } from "./clean-card";
import { SaidNo } from "./clean-parts";
import { ComingUp } from "./coming-up";
import {
  changeTicks,
  keepAhead,
  keepDay,
  keepRepairs,
  keptAhead,
  keptDay,
  keptRepairs,
  repairPath,
  takenSoFar,
  taskPath,
  ticksPath,
  tidyPhotos,
  useOnline,
  useOutbox,
  withSaidNo,
  type Coming,
  type Task,
  type Ticking,
} from "./kept";
import { FOCUS, TAP } from "./phone";
import { RepairCard } from "./repair-card";

/** A page left open in a pocket hears of new work without being touched. */
const LOOK_AGAIN_MS = 3 * 60_000;
/** Ticks come several at a time: they go to the office together, this long after the last one. */
const TICKS_GO_MS = 1_500;
const plus = (iso: string, days: number) => LocalDate.parse(iso).plusDays(days).toString();
const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

/** Answers overtake each other: one that comes after the answer to a later question is old news. */
function useNewest() {
  const turns = useRef({ asked: 0, answered: 0 });
  return useCallback(() => {
    const turn = ++turns.current.asked;
    return (): boolean => {
      if (turn < turns.current.answered) return false;
      turns.current.answered = turn;
      return true;
    };
  }, []);
}

/**
 * Somebody's own cleans of a day and their open repairs (spec 08 §8.7). OPS-6: both are kept on
 * the phone; what is done without a signal shows at once, waits, and goes to the office later.
 */
export function MyDayApp({ work }: { work: MyWork }) {
  const t = useTranslations("cleaner");
  const ts = useTranslations("system");
  const { me, zone, page } = work;
  const online = useOnline();
  useClosingMenus(usePathname());
  const [today, setToday] = useState(work.today);
  const [date, setDate] = useState(work.today);
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [ahead, setAhead] = useState<Coming[] | null>(null);
  const [repairs, setRepairs] = useState<MyRepair[] | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  /** Whether what they see is what the office has; and what the office could not take, and why. */
  const [status, setStatus] = useState("");
  const [refused, setRefused] = useState<string[]>([]);

  // an answer for a day that is no longer on the screen is dropped: a slow reply for today
  // never overwrites tomorrow's cleans
  const shown = useRef(date);
  useEffect(() => {
    shown.current = date;
  }, [date]);

  const dayAsked = useNewest();
  const loadDay = useCallback(async () => {
    if (!work.cleans) return;
    const isNews = dayAsked();
    const since = takenSoFar();
    try {
      const got = await ask<MyDay>(
        `/api/v1/cleaner/day?date=${date}&ahead=${String(date === today ? CLEANS_AHEAD_DAYS : 0)}`,
      );
      if (!isNews()) return;
      keepDay(me, date, got.tasks, since);
      void tidyPhotos();
      if (got.ahead) {
        keepAhead(me, got.ahead, since);
        setAhead((was) => withSaidNo(was, keptAhead(me) ?? []));
      }
      if (shown.current !== date) return;
      setTasks((was) => withSaidNo(was, keptDay(me, date) ?? []));
      setStatus("");
    } catch {
      if (!isNews() || shown.current !== date) return;
      const kept = keptDay(me, date);
      setTasks((was) => kept && withSaidNo(was, kept));
      setAhead((was) => was ?? keptAhead(me));
      setStatus(kept ? t("cachedDay") : t("notLoaded"));
    }
  }, [date, dayAsked, me, t, today, work.cleans]);
  const repairsAsked = useNewest();
  const loadRepairs = useCallback(async () => {
    if (!work.repairs) return;
    const isNews = repairsAsked();
    const since = takenSoFar();
    try {
      const { repairs: got } = await ask<{ repairs: MyRepair[] }>("/api/v1/cleaner/repairs");
      if (!isNews()) return;
      keepRepairs(me, got, since);
      setRepairs(keptRepairs(me));
    } catch {
      setRepairs((was) => was ?? keptRepairs(me) ?? []);
    }
  }, [me, repairsAsked, work.repairs]);
  const refresh = useCallback(async () => {
    await Promise.all([loadDay(), loadRepairs()]);
  }, [loadDay, loadRepairs]);

  const tell = (why: string) => setRefused((was) => [...was.filter((x) => x !== why), why]);
  const outbox = useOutbox(me, {
    onSent: refresh,
    onRefused: (why) => tell(t("rejected", { detail: why })),
    onLost: () => tell(t("photos.lost")),
  });
  const { flush, put, count, waits } = outbox;

  // fetching on arrival and sending on reconnect set state after awaits; the rule cannot tell
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    if (online) void flush();
  }, [online, flush]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // tomorrow is on the phone before somebody walks into a stairwell without a signal
  useEffect(() => {
    if (!work.cleans || !online) return;
    const next = plus(today, 1);
    const since = takenSoFar();
    void ask<MyDay>(`/api/v1/cleaner/day?date=${next}`).then(
      (d) => keepDay(me, next, d.tasks, since),
      () => undefined,
    );
  }, [me, today, online, work.cleans]);

  // the clock moves on, and the day with it: a page opened last night shows this morning's work
  useEffect(() => {
    const look = () => {
      if (document.visibilityState !== "visible") return;
      const ms = Date.now();
      setNowMs(ms);
      const now = localTime(ms, zone).date;
      setToday(now);
      setDate((d) => (d === today && now !== today ? now : d));
      if (navigator.onLine) void flush().then(refresh);
    };
    const timer = window.setInterval(look, LOOK_AGAIN_MS);
    document.addEventListener("visibilitychange", look);
    window.addEventListener("focus", look);
    // told of new work a moment ago: it is on the page before they look for it
    window.addEventListener(ARRIVED_EVENT, look);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", look);
      window.removeEventListener("focus", look);
      window.removeEventListener(ARRIVED_EVENT, look);
    };
  }, [flush, refresh, today, zone]);

  // said without moving focus: the connection, and the last update leaving (WCAG 4.1.3)
  const wasOnline = useRef(online);
  useEffect(() => {
    if (wasOnline.current === online) return;
    wasOnline.current = online;
    announce(online ? t("backOnline") : t("wentOffline"));
  }, [online, t]);
  const wasWaiting = useRef(count);
  useEffect(() => {
    const before = wasWaiting.current;
    wasWaiting.current = count;
    if (count === before) return;
    if (count === 0) announce(t("synced"));
    else if (!online) announce(t("waiting", { n: count }));
  }, [count, online, t]);

  useEffect(() => {
    // the page and its scripts open without a signal too; nothing outside this page is kept
    if ("serviceWorker" in navigator)
      navigator.serviceWorker.register("/sw.js", { scope: page }).catch(() => undefined);
  }, [page]);

  const field = useRef<HTMLInputElement>(null);
  const go = (to: string) => {
    if (!isDay(to) || to === date) return;
    setTasks(null);
    setDate(to);
  };
  // a notification names the day of the clean it is about; a day picked before the page became
  // interactive (a slow phone) is in the field, not in state
  const search = useSearchParams();
  useEffect(() => {
    const named = new URLSearchParams(window.location.search).get("date");
    const asked = named ?? field.current?.value;
    // the address keeps no day: the next notification about the same one is a new address again
    if (named) window.history.replaceState(null, "", window.location.pathname);
    if (!asked || !isDay(asked) || asked === shown.current) return;
    setTasks(null);
    setDate(asked);
  }, [search]);

  const changeTask = (id: string, change: (was: Task) => Partial<Task>) =>
    setTasks((rows) => rows?.map((x) => (x.id === id ? { ...x, ...change(x) } : x)) ?? null);
  const show = (id: string, step: { state: Task["state"] }) => {
    changeTask(id, () => step);
    setAhead((rows) => rows?.map((x) => (x.id === id ? { ...x, state: step.state } : x)) ?? null);
  };
  const ticksGo = useRef(new Map<string, number>());
  const tick = (task: Task, change: Ticking) => {
    const progress = changeTicks(me, task, change);
    changeTask(task.id, () => ({ progress }));
    window.clearTimeout(ticksGo.current.get(task.id));
    const go = () => void put({ method: "PUT", path: ticksPath(task.id), body: { progress } });
    ticksGo.current.set(task.id, window.setTimeout(go, TICKS_GO_MS));
  };
  const say = (id: string, step: CleanStep) => {
    // "finished" takes the list along, and after "I can't do it" there is none
    window.clearTimeout(ticksGo.current.get(id));
    show(id, step);
    void put({ method: "PATCH", path: taskPath(id), body: { ...step } });
  };
  const upload = (id: string, photo: CleanPhoto) => ({
    ...{ method: "POST" as const, path: `${taskPath(id)}/photos`, body: {}, photo },
  });
  // an address below their own page, because a picture cannot send along whose link it is
  const photosAt = work.byLink ? page : "/api/v1/cleaner";
  const later = date === today ? (ahead ?? []) : [];
  const fresh = [...(tasks ?? []), ...later].filter((c) => c.state === "assigned");
  /** Yes to every one that is on the page now, not to one that comes while they press. */
  const yesToAll = () => {
    for (const c of fresh) show(c.id, { state: "accepted" });
    announce(t("ahead.allAccepted", { n: fresh.length }));
    void put(
      ...fresh.map((c) => ({
        method: "PATCH" as const,
        path: taskPath(c.id),
        body: { state: "accepted" },
      })),
    );
  };

  const name =
    date === today ? t("today") : date === plus(today, 1) ? t("tomorrow") : t("backToToday");
  const open = repairs?.filter((r) => r.state !== "closed") ?? [];
  const mended = repairs?.filter((r) => r.state === "closed") ?? [];
  const pressing = open.some((r) => r.severity === "urgent" || r.severity === "high");

  const cleansPart = work.cleans ? (
    <section key="cleans" className="flex flex-col gap-3" aria-labelledby="my-cleans">
      <h2 id="my-cleans" className={repairs?.length ? "mt-1 font-semibold" : "sr-only"}>
        {t("cleans")}
      </h2>
      {fresh.length > 1 ? (
        <Button
          variant="primary"
          size="lg"
          className="w-full"
          onClick={yesToAll}
          data-testid="yes-to-all"
        >
          {t("ahead.allYes", { n: fresh.length })}
        </Button>
      ) : null}
      {tasks === null ? (
        status ? null : (
          <p className="p-4 text-muted">{t("loading")}</p>
        )
      ) : tasks.length === 0 ? (
        <p className="rounded-card border border-default bg-surface p-4 text-muted">
          {t("noTasks")}
        </p>
      ) : (
        tasks.map((task) =>
          task.state === "declined" ? (
            <SaidNo key={task.id} clean={task} />
          ) : (
            <CleanCard
              key={task.id}
              task={task}
              nowMs={nowMs}
              photosAt={`${photosAt}/photos`}
              waits={waits}
              onTicks={(change) => tick(task, change)}
              onStep={(step) => say(task.id, step)}
              onCode={(codeId, set) =>
                void put({
                  method: "POST",
                  path: `${taskPath(task.id)}/code`,
                  body: { codeId, set },
                })
              }
              onProblem={(problem, photos) => {
                announce(online ? t("issueSent") : t("issueKept"));
                changeTask(task.id, (was) => ({
                  problems: [...was.problems, problem],
                  photos: [...was.photos, ...photos],
                }));
                void put(
                  {
                    method: "POST",
                    path: `${taskPath(task.id)}/problems`,
                    body: { ...problem },
                  },
                  ...photos.map((p) => upload(task.id, p)),
                );
              }}
              onPhoto={(photo) => {
                changeTask(task.id, (was) => ({ photos: [...was.photos, photo] }));
                void put(upload(task.id, photo));
              }}
              onRemovePhoto={(id) => {
                changeTask(task.id, (was) => ({ photos: was.photos.filter((p) => p.id !== id) }));
                void unshelve(id);
                void put({ method: "DELETE", path: `${taskPath(task.id)}/photos/${id}`, body: {} });
              }}
            />
          ),
        )
      )}
    </section>
  ) : null;

  const repairsPart =
    work.repairs && repairs !== null && (repairs.length > 0 || !work.cleans) ? (
      <section key="repairs" className="flex flex-col gap-3" aria-labelledby="my-repairs">
        <h2 id="my-repairs" className="mt-1 font-semibold">
          {t("repairs")}
        </h2>
        {open.length === 0 && mended.length === 0 ? (
          <p className="rounded-card border border-default bg-surface p-4 text-muted">
            {t("noRepairs")}
          </p>
        ) : null}
        {[...open, ...mended].map((r) => (
          <RepairCard
            key={r.id}
            r={r}
            nowMs={nowMs}
            photosAt={`${photosAt}/repairs/photos`}
            onStep={(step) => {
              setRepairs(
                (rows) => rows?.map((x) => (x.id === r.id ? { ...x, ...step } : x)) ?? null,
              );
              void put({ method: "PATCH", path: repairPath(r.id), body: { ...step } });
            }}
          />
        ))}
      </section>
    ) : null;

  return (
    <main
      className="mx-auto flex min-h-dvh max-w-md flex-col gap-3 bg-background p-3 text-sm"
      data-testid="cleaner-app"
      data-online={online ? "1" : "0"}
      data-queued={count}
    >
      <header className="flex flex-col gap-2">
        <div className="flex min-h-11 items-center gap-2">
          <h1 className="min-w-0 flex-1 truncate text-lg font-bold">{t("title")}</h1>
          <span
            className={cn(
              "rounded-full px-2 py-0.5 text-xs font-medium",
              online
                ? "bg-success-soft text-success-soft-foreground"
                : "bg-warning-soft text-warning-soft-foreground",
            )}
            data-testid="online-state"
          >
            {online ? t("online") : t("offline")}
          </span>
          {/* without a signal the phone keeps this page only */}
          {online ? (
            <Link
              href={`${page}/settings`}
              aria-label={t("settings.title")}
              className={cn(
                FOCUS,
                "grid size-11 shrink-0 place-items-center rounded-full text-muted hover:bg-default",
              )}
              data-testid="my-settings"
            >
              {navIcons.settings}
            </Link>
          ) : null}
          <NoticeBell settings={null} own />
        </div>
        {work.cleans ? (
          <div className="flex items-center gap-1.5">
            <Step label={t("dayBefore")} onClick={() => go(plus(date, -1))} back />
            <input
              ref={field}
              type="date"
              value={date}
              onChange={(e) => go(e.target.value)}
              className={cn(
                TAP,
                FOCUS,
                "min-w-0 flex-1 rounded-control border border-border-control bg-surface px-2 text-center",
              )}
              aria-label={t("day")}
            />
            <Step label={t("dayAfter")} onClick={() => go(plus(date, 1))} />
            <button
              type="button"
              onClick={() => go(today)}
              disabled={date === today}
              className={cn(
                TAP,
                FOCUS,
                "shrink-0 rounded-full px-3 text-xs font-semibold",
                date === today ? "bg-accent-soft text-accent-soft-foreground" : "bg-default",
              )}
            >
              {name}
            </button>
          </div>
        ) : null}
      </header>
      {outbox.signedOut ? (
        <div className="rounded-card bg-warning-soft p-3 text-warning-soft-foreground" role="alert">
          {work.byLink ? (
            <p>{t("linkEnded")}</p>
          ) : (
            <>
              <p>{t("signedOut")}</p>
              <a href="/login?next=/cleaner" className={cn(buttonClasses("primary", "md"), "mt-2")}>
                {t("signIn")}
              </a>
            </>
          )}
        </div>
      ) : count > 0 ? (
        <p
          className="rounded-card bg-warning-soft p-2 text-xs text-warning-soft-foreground"
          data-testid="pending-sync"
        >
          {t("waiting", { n: count })}
          {online ? "…" : ` ${t("waitingOffline")}`}
        </p>
      ) : null}
      {/* seen wherever they are on the page, and there until they have read it */}
      {refused.length > 0 ? (
        <div
          role="alert"
          className="sticky top-2 z-20 flex items-start gap-2 rounded-card bg-danger-soft p-3 text-danger-soft-foreground shadow-float"
          data-testid="refused"
        >
          <ul className="flex min-w-0 flex-1 flex-col gap-1">
            {refused.map((why) => (
              <li key={why}>{why}</li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => setRefused([])}
            aria-label={ts("close")}
            className={cn(FOCUS, "-m-2 grid size-11 shrink-0 place-items-center rounded-full")}
          >
            <svg
              viewBox="0 0 24 24"
              aria-hidden
              className="size-4.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            >
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
      ) : null}
      {/* always mounted, so a message written into it is announced (WCAG 4.1.3) */}
      <p className={status ? "text-xs text-muted" : "sr-only"} role="status">
        {status}
      </p>
      <DeviceOffer own />
      {pressing ? [repairsPart, cleansPart] : [cleansPart, repairsPart]}
      <ComingUp
        cleans={later}
        tomorrow={plus(today, 1)}
        onStep={(c, step) => say(c.id, step)}
        onDay={(to) => {
          go(to);
          window.scrollTo({ top: 0 });
        }}
      />
    </main>
  );
}

function Step({
  label,
  onClick,
  back = false,
}: {
  label: string;
  onClick: () => void;
  back?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className={cn(
        FOCUS,
        "grid size-11 shrink-0 place-items-center rounded-full bg-default hover:bg-default/70",
      )}
    >
      <svg
        viewBox="0 0 24 24"
        aria-hidden
        className={cn("size-5 rtl:-scale-x-100", back && "rotate-180")}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="m9 6 6 6-6 6" />
      </svg>
    </button>
  );
}
