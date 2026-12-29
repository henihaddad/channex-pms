"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import { ask, Unanswered } from "@/lib/ask";
import type { Look, NoticeItem, NoticePage } from "@/server/notices";
import { NoticeToast } from "./toast";
import { deviceId, stillOn, turnOff, turnOn, type DeviceState, type Me } from "./this-device";

/** An open page looks this often; coming back to it looks at once. */
const EVERY_MS = 30_000;
/** Somebody is at the page: it is in front, and was touched this recently. */
const ACTIVE_MS = 2 * 60_000;
/** Two reasons to look at the same moment are one. */
const APART_MS = 2_000;

/** Which one an address on a phone is about; it may stand below somebody's own link. */
const noticeIn = (path: string): string | null => /\/n\/([0-9a-f-]{36})$/.exec(path)?.[1] ?? null;

/** Something new arrived while this page was open. */
export const ARRIVED_EVENT = "pms:arrived";

export interface ThisDevice {
  state: DeviceState;
  /** This browser said no although it was asked: nothing somebody can put right here. */
  failed: boolean;
  busy: boolean;
  /** To be called straight from a click. Answers with the device's id once it is on. */
  on(): Promise<string | null>;
  off(): Promise<void>;
  /** Ask the server now: it may have been switched off from another device a moment ago. */
  check(): Promise<void>;
  /** What the server calls it, while it is on. */
  id(): string | null;
}

export interface Notices {
  /** The figure on the bell. */
  unseen: number;
  /** Null until the bell was opened. */
  items: NoticeItem[] | null;
  more: boolean;
  failed: boolean;
  /** The bell was opened: the list as it is now, and all of it counts as seen. */
  load(): Promise<void>;
  older(): Promise<void>;
  /** They opened this one, or are done with all of them. */
  read(id: string): void;
  readAll(): void;
  /** Open the bell from elsewhere on the page; the bell that is in sight does it. */
  open(): void;
  /** For the bell: be told when to open. */
  whenAsked(open: () => void): () => void;
  device: ThisDevice;
}

const Context = createContext<Notices | null>(null);
/** Null where nobody is told anything: an operator who looks into an organization. */
export const useNotices = (): Notices | null => useContext(Context);

const post = <T,>(path: string, body: unknown, keepalive = false) =>
  ask<T>(`/api/v1/notices/${path}`, { body, keepalive });

/** The figure on the icon of an installed app, where the browser has one. */
const badge = (n: number): void => {
  if (!("setAppBadge" in navigator)) return;
  void (n > 0 ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => undefined);
};

/** What this device still shows of what was looked at here. */
const clearDevice = async (): Promise<void> => {
  const reg = await navigator.serviceWorker?.getRegistration("/");
  for (const n of (await reg?.getNotifications()) ?? []) n.close();
};

/**
 * Keeps the bell current while a page is open, shows what comes in on the page itself, and speaks
 * with the worker that shows it while no page is open.
 */
export function NoticeCenter({
  me,
  initial,
  children,
}: {
  me: Me;
  /** What was new when the server drew the page. */
  initial: number;
  children: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  // the server's figure wins when it draws the page again
  const [count, setCount] = useState({ from: initial, n: initial });
  if (count.from !== initial) setCount({ from: initial, n: initial });
  const unseen = count.n;
  const setUnseen = useCallback((n: number) => {
    setCount((c) => (c.n === n ? c : { ...c, n }));
    badge(n);
  }, []);

  const [items, setItems] = useState<NoticeItem[] | null>(null);
  const [more, setMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [arrived, setArrived] = useState<NoticeItem[]>([]);
  const quiet = useCallback(() => setArrived([]), []);

  const bells = useRef(new Set<() => void>());
  const whenAsked = useCallback((open: () => void) => {
    bells.current.add(open);
    return () => void bells.current.delete(open);
  }, []);
  const open = useCallback(() => {
    for (const bell of bells.current) bell();
  }, []);

  // ---- looking ----------------------------------------------------------------------------------

  const opened = useRef(0);
  const touched = useRef(0);
  /** Something was typed on this page: it is not taken away under somebody's hands. */
  const typed = useRef(false);
  const signedOut = useRef(false);
  const running = useRef<Promise<NoticeItem[]> | null>(null);
  const lookedAt = useRef(0);
  const shown = useRef(new Set<string>());

  const look = useCallback((): Promise<NoticeItem[]> => {
    if (document.visibilityState !== "visible" || signedOut.current) return Promise.resolve([]);
    if (running.current) return running.current;
    lookedAt.current = Date.now();
    const run = (async () => {
      try {
        const got = await post<Look>("look", {
          active: document.hasFocus() && Date.now() - touched.current < ACTIVE_MS,
          at: window.location.pathname + window.location.search,
          openFor: Math.round((Date.now() - opened.current) / 1000),
        });
        setUnseen(got.unseen);
        if (got.arrived.length === 0) return [];
        for (const n of got.arrived) shown.current.add(n.id);
        setArrived(got.arrived);
        window.dispatchEvent(new Event(ARRIVED_EVENT));
        // the page behind shows it too, unless somebody is writing on it
        if (!typed.current) router.refresh();
        return got.arrived;
      } catch (e) {
        if (e instanceof Unanswered && (e.status === 401 || e.status === 403))
          signedOut.current = true;
        return [];
      } finally {
        running.current = null;
      }
    })();
    running.current = run;
    return run;
  }, [router, setUnseen]);

  useEffect(() => {
    opened.current = Date.now();
  }, []);
  useEffect(() => {
    typed.current = false;
    touched.current = Date.now();
  }, [pathname]);
  useEffect(() => {
    const touch = () => {
      touched.current = Date.now();
    };
    const type = () => {
      typed.current = true;
    };
    const back = () => {
      if (document.visibilityState !== "visible") return;
      touch();
      if (Date.now() - lookedAt.current > APART_MS) void look();
    };
    const hands = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;
    for (const e of hands) window.addEventListener(e, touch, { passive: true });
    document.addEventListener("input", type, true);
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    // at once: what comes in from now on is shown here, and the phone of whoever is here stays quiet
    void look();
    const timer = window.setInterval(() => void look(), EVERY_MS);
    return () => {
      for (const e of hands) window.removeEventListener(e, touch);
      document.removeEventListener("input", type, true);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
      window.clearInterval(timer);
    };
  }, [look]);
  useEffect(() => badge(initial), [initial]);

  // ---- the list -----------------------------------------------------------------------------------

  const load = useCallback(async () => {
    setArrived([]);
    try {
      const page = await ask<NoticePage>("/api/v1/notices");
      setItems(page.items);
      setMore(page.more);
      setFailed(false);
      const first = page.items[0];
      if (!first) return;
      setUnseen((await post<{ unseen: number }>("seen", { upTo: first.id })).unseen);
      await clearDevice();
    } catch {
      setFailed(true);
    }
  }, [setUnseen]);

  const last = items?.at(-1)?.id;
  const older = useCallback(async () => {
    if (!last) return;
    try {
      const page = await ask<NoticePage>(`/api/v1/notices?before=${last}`);
      setItems((was) => [...(was ?? []), ...page.items]);
      setMore(page.more);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [last]);

  const read = useCallback(
    (id: string) => {
      setItems((was) => was?.map((n) => (n.id === id ? { ...n, read: true } : n)) ?? null);
      setArrived((was) => was.filter((n) => n.id !== id));
      // the browser may leave the page before the answer is here
      void post<{ unseen: number }>("seen", { ids: [id], read: true }, true).then(
        (r) => setUnseen(r.unseen),
        () => undefined,
      );
    },
    [setUnseen],
  );
  const first = items?.[0]?.id;
  const readAll = useCallback(() => {
    if (!first) return;
    setItems((was) => was?.map((n) => ({ ...n, read: true })) ?? null);
    void post<{ unseen: number }>("seen", { upTo: first, read: true }).then(
      (r) => setUnseen(r.unseen),
      () => undefined,
    );
  }, [first, setUnseen]);

  // ---- from a phone or a mail -----------------------------------------------------------------------

  // `/?notices=1`: a mail about several leads to the list
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("notices")) return;
    url.searchParams.delete("notices");
    window.history.replaceState(null, "", url);
    open();
  }, [open, pathname]);

  const known = useRef<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    known.current = new Map([...arrived, ...(items ?? [])].map((n) => [n.id, n.path]));
  }, [arrived, items]);
  useEffect(() => {
    const worker = navigator.serviceWorker;
    if (!worker) return;
    const heard = (e: MessageEvent<{ type?: string; path?: string }>) => {
      const answer = (yes: boolean) => e.ports[0]?.postMessage(yes);
      const { type, path = "/" } = e.data ?? {};
      if (type === "look") void look();
      else if (type === "free") answer(!typed.current);
      else if (type === "shown") {
        // on its way to this device, while somebody is working here: once is enough
        const one = noticeIn(path);
        const here = () => one !== null && shown.current.has(one);
        if (here()) answer(true);
        else void look().then((got) => answer(here() || (one === null && got.length > 0)));
      } else if (type === "go") {
        const one = noticeIn(path);
        const to = one && known.current.get(one);
        if (one && to) {
          read(one);
          router.push(to);
        } else {
          // an address that leads on to a page, perhaps of another organization: no page itself
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination
          window.location.assign(path);
        }
      }
    };
    worker.addEventListener("message", heard);
    return () => worker.removeEventListener("message", heard);
  }, [look, read, router]);

  // ---- this device -----------------------------------------------------------------------------------

  const [state, setState] = useState<DeviceState>("checking");
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);
  const { user, session } = me;
  useEffect(() => {
    let live = true;
    void stillOn({ user, session }).then(
      (s) => live && setState(s),
      () => live && setState("unsupported"),
    );
    return () => {
      live = false;
    };
  }, [user, session]);
  const device = useMemo<ThisDevice>(
    () => ({
      state,
      busy,
      failed: refused,
      on: async () => {
        setBusy(true);
        setRefused(false);
        try {
          const done = await turnOn({ user, session });
          setState(done.state);
          return done.id;
        } catch {
          setRefused(true);
          return null;
        } finally {
          setBusy(false);
        }
      },
      off: async () => {
        setBusy(true);
        try {
          await turnOff();
          setState("off");
        } finally {
          setBusy(false);
        }
      },
      check: async () => setState(await stillOn({ user, session }, true)),
      id: deviceId,
    }),
    [state, busy, refused, user, session],
  );

  const value = useMemo<Notices>(
    () => ({
      unseen,
      items,
      more,
      failed,
      load,
      older,
      read,
      readAll,
      open,
      whenAsked,
      device,
    }),
    [unseen, items, more, failed, load, older, read, readAll, open, whenAsked, device],
  );
  return (
    <Context.Provider value={value}>
      {children}
      <NoticeToast items={arrived} onRead={read} onMore={open} onClose={quiet} />
    </Context.Provider>
  );
}
