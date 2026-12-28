"use client";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import Link from "@/components/link";
import { elementScroll, useVirtualizer } from "@tanstack/react-virtual";
import { useRouter } from "next/navigation";
import { useLocale } from "next-intl";
import { cn } from "@/components/ui";
import { parseAmount, rulesAfterEdit, type NightRules } from "@pms/core";
import { type CalendarLabels } from "@/components/calendar-labels";
import {
  addDays,
  cellOn,
  covers,
  fmt,
  heroPlan,
  HATCH,
  HATCH_SWATCH,
  isWeekend,
  Kbd,
  ListingThumb,
  listOf,
  mondayIndex,
  NOTHING_BOOKED,
  NoteMark,
  plural,
  rich,
  SyncMark,
  syncWord,
  type AvailCell,
  type GridProperty,
  type GridRatePlan,
  type GridRoomType,
  type OnTheBooks,
  type RateCell,
  type Stay,
  type SyncState,
  type Values,
} from "@/components/calendar-shared";
import { inLanes, shutIn } from "@/components/calendar-bars";
import { useStayDrag } from "@/components/calendar-drag";
import { rowBars, takenWords } from "@/components/calendar-row-bars";
import { priceFigure, priceInput, priceText } from "@/components/calendar-price";
import { NightCard } from "@/components/calendar-night-card";
import { SelectionPanel } from "@/components/calendar-panel";
import { RuleMark, ruleMove, ruleMoveWords } from "@/components/calendar-why";
import { isRtl } from "@/i18n/direction";
import { channelName, channelNameOf } from "@/lib/channels";
import { day as dayLabel, money as moneyText, stay as stayDates } from "@/lib/format";
import { placeName } from "@/lib/place-name";
import { undoOperations } from "@/lib/undo";
import {
  keepNightPricesAction,
  loadStaysAction,
  saveNightNotesAction,
} from "@/app/(console)/calendar/calendar.actions";

type Row =
  | { kind: "property"; key: string; property: GridProperty }
  | { kind: "room_type"; key: string; property: GridProperty; roomType: GridRoomType }
  | {
      kind: "rate_plan";
      key: string;
      property: GridProperty;
      roomType: GridRoomType;
      ratePlan: GridRatePlan;
      derived: boolean;
      /** A listing with one room type and one base plan is one row: the plan row carries the listing. */
      hero: boolean;
    };
export type PlanRow = Extract<Row, { kind: "rate_plan" }>;
type Rect = { r1: number; r2: number; c1: number; c2: number };
type Target = { property: GridProperty; ratePlan: GridRatePlan; cell: RateCell };
/** One press of Undo: the operations a save wrote, and the nights it took from the price rules. */
type UndoEntry = { ops: Array<{ id: string; propertyId: string }>; kept: Target[] };

const HEADER_H = 50;
/** The names' column; narrower where the strip shares a small screen with the panel. */
const LABEL_W = 260;
const LABEL_W_NARROW = 176;
const MIN_COL_W = 62;
const ROW_H: Record<Row["kind"], number> = { property: 52, room_type: 34, rate_plan: 44 };
/** What two guests in one room need, each: a double booking makes its row as high as it takes. */
const LANE_H = 27;
const rowHeight = (row: Row | undefined, lanes: ReadonlyMap<string, number>): number => {
  const hero = row?.kind === "rate_plan" && row.hero;
  const bars = hero || row?.kind === "room_type" ? (lanes.get(row.roomType.id) ?? 1) : 1;
  return Math.max(hero ? 54 : ROW_H[row?.kind ?? "rate_plan"], bars > 1 ? bars * LANE_H : 0);
};
/** The id a focused cell answers to, for `aria-activedescendant` (only rendered cells have one). */
const cellId = (r: number, c: number): string => `c-${String(r)}-${String(c)}`;

/** A field has the keyboard: the calendar's letter keys stay out of its way. */
const typing = (e: KeyboardEvent | React.KeyboardEvent): boolean => {
  const t = e.target as HTMLElement | null;
  return !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
};

/**
 * Portfolio calendar, strip view (spec 06 §6.2): listings down, nights across, bookings as
 * bars in their channel's colour. Click a night or drag across nights (⌘-click adds another
 * range) and the panel under the strip edits price, open or blocked, stay limits, check-in
 * days and a private note, saved in one press. Keyboard-first (CAL-1), optimistic with a
 * sync dot per night (CAL-3), server-backed undo (CAL-4), conflicts show both values (CAL-5),
 * states resolve over SSE.
 */
export function CalendarGrid({
  start: initialStart,
  days: initialDays,
  propertyId,
  groups,
  properties: allProperties,
  tips,
  canMove,
  viewSwitch,
  labels: L,
}: {
  start: string;
  days: number;
  propertyId?: string;
  groups: Array<{ id: string; name: string }>;
  properties: Array<{ id: string; title: string }>;
  tips: Array<{ propertyId: string | null; title: string; link: string }>;
  /** The person may move stays: a bar can be dragged onto another listing. */
  canMove: boolean;
  viewSwitch: ReactNode;
  labels: CalendarLabels;
}) {
  const locale = useLocale();
  const dateLocale = locale === "en" ? "en-GB" : locale;
  /** In Arabic the nights run from right to left, and the browser counts scrolling below zero. */
  const rtl = isRtl(locale);
  const [start, setStart] = useState(initialStart);
  const [days, setDays] = useState(initialDays);
  const [groupId, setGroupId] = useState<string>("");
  const [data, setData] = useState<GridProperty[]>([]);
  const [books, setBooks] = useState<OnTheBooks>(NOTHING_BOOKED);
  const [loadMs, setLoadMs] = useState<number | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [focus, setFocus] = useState<{ r: number; c: number } | null>(null);
  const [anchor, setAnchor] = useState<{ r: number; c: number } | null>(null);
  const [extra, setExtra] = useState<Rect[]>([]);
  const [editing, setEditing] = useState<string>("");
  const [isEditing, setIsEditing] = useState(false);
  const [toast, setToast] = useState<{ text: string; error: boolean; undo: boolean } | null>(null);
  /** The toast; a screen reader hears it too, errors at once (role="alert"), the rest politely. */
  const setMessage = useCallback((text: string, error = false) => {
    setToast(text ? { text, error, undo: false } : null);
  }, []);
  /** "Saved 3 nights", with the button that takes exactly that back. */
  const saidWithUndo = (text: string, entry: UndoEntry) => {
    setUndoStack((s) => [...s, entry]);
    setToast({ text, error: false, undo: true });
  };
  const [conflict, setConflict] = useState<{
    ratePlanId: string;
    date: string;
    mine: Values;
    theirs: Values;
    version: number;
  } | null>(null);
  const [undoStack, setUndoStack] = useState<UndoEntry[]>([]);
  const [bulk, setBulk] = useState<{
    preview?: { cellCount: number; warnings: string[]; blocked: string[] };
    /** The operation the preview was computed for; Apply re-runs exactly it (BULK-1). */
    ops?: unknown[];
  }>({});
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  /** The night card: under the pointer after a pause, or beside the cell the keyboard is on. */
  const [hover, setHover] = useState<{
    r: number;
    c: number;
    /** Where the night and the calendar around it are in the window. */
    night: DOMRect;
    inside: DOMRect;
    keyboard?: boolean;
  } | null>(null);
  const [tipsOpen, setTipsOpen] = useState(tips.length > 0);
  const [clip, setClip] = useState<number | null>(null);
  const [width, setWidth] = useState(1100);
  const [maxH, setMaxH] = useState(640);
  const dragging = useRef(false);
  /** A first drag is under way: the panel waits for its end, so no night moves under the mouse. */
  const [firstDrag, setFirstDrag] = useState(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const parentRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const dates = useMemo(
    () => Array.from({ length: days }, (_, i) => addDays(start, i)),
    [start, days],
  );
  /** "Tue 24 Dec" per column, for the header's and the cells' accessible names. */
  const dayNames = useMemo(() => dates.map((d) => dayLabel(d, locale)), [dates, locale]);
  const end = dates[dates.length - 1] ?? start;
  const today = useMemo(() => new Date().toISOString().slice(0, 10), []);
  const labelW = width < 640 ? LABEL_W_NARROW : LABEL_W;
  const colW = Math.max(MIN_COL_W, Math.floor((width - labelW - 2) / days));

  // the strip fills the width it is given; the page never scrolls sideways on 14 nights
  useLayoutEffect(() => {
    const el = parentRef.current;
    if (!el) return;
    const measure = () => {
      setWidth(el.clientWidth);
      setMaxH(Math.max(320, Math.round(window.innerHeight * 0.72)));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const load = useCallback(async () => {
    const t0 = performance.now();
    const q = new URLSearchParams({ from: start, to: end });
    if (propertyId) q.set("propertyId", propertyId);
    if (groupId) q.set("groupId", groupId);
    const res = await fetch(`/api/v1/ari/grid?${q.toString()}`, { cache: "no-store" }).catch(
      () => null,
    );
    if (!res?.ok) {
      setMessage(L.loadFailed, true);
      return;
    }
    const body = (await res.json()) as { properties: GridProperty[] };
    setData(body.properties);
    setLoadMs(Math.round(performance.now() - t0));
    // the bars need booking:read; without it the strip still shows prices and availability
    loadStaysAction({ from: start, to: end, propertyIds: body.properties.map((p) => p.id) })
      .then(setBooks)
      .catch(() => setBooks(NOTHING_BOOKED));
  }, [start, end, propertyId, groupId, L.loadFailed, setMessage]);
  useEffect(() => {
    void load();
  }, [load]);

  // a drag ends wherever the mouse goes up
  useEffect(() => {
    const up = () => {
      dragging.current = false;
      setFirstDrag(false);
    };
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  }, []);

  // the right-click menu closes on a press outside it, a scroll or a resize
  useEffect(() => {
    if (!menu) return;
    const press = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(null);
    };
    const close = () => setMenu(null);
    const scroller = parentRef.current;
    const sx = scroller?.scrollLeft ?? 0;
    const sy = scroller?.scrollTop ?? 0;
    const onScroll = () => {
      if (!scroller) return;
      if (Math.abs(scroller.scrollLeft - sx) > 4 || Math.abs(scroller.scrollTop - sy) > 4) close();
    };
    window.addEventListener("pointerdown", press);
    window.addEventListener("resize", close);
    scroller?.addEventListener("scroll", onScroll);
    return () => {
      window.removeEventListener("pointerdown", press);
      window.removeEventListener("resize", close);
      scroller?.removeEventListener("scroll", onScroll);
    };
  }, [menu]);

  // realtime: cell states resolve over SSE (CAL-3). One stream per set of listings: it
  // reconnects when the listings change, not when a price does.
  const streamIds = data.map((p) => p.id).join(",");
  useEffect(() => {
    if (streamIds === "") return;
    const q = new URLSearchParams();
    for (const id of streamIds.split(",")) q.append("propertyId", id);
    const es = new EventSource(`/api/v1/ari/events?${q.toString()}`);
    es.addEventListener("cells", (ev) => {
      const changes = JSON.parse((ev as MessageEvent<string>).data) as Array<{
        kind: "rate" | "availability";
        id: string;
        date: string;
        state: SyncState;
        version: number;
        value: unknown;
        rules?: NightRules;
      }>;
      // by row id, then night: one lookup per cell, and untouched rows keep their identity
      const byRow = new Map<string, Map<string, (typeof changes)[number]>>();
      for (const ch of changes) {
        const k = `${ch.kind}|${ch.id}`;
        const m = byRow.get(k) ?? new Map<string, (typeof changes)[number]>();
        m.set(ch.date, ch);
        byRow.set(k, m);
      }
      const patch = <C extends RateCell | AvailCell>(
        cells: C[],
        m: Map<string, (typeof changes)[number]> | undefined,
        fresh: (ch: (typeof changes)[number]) => C,
      ): C[] =>
        !m
          ? cells
          : cells.map((c) => {
              const ch = m.get(c[0]);
              return ch ? fresh(ch) : c;
            });
      setData((prev) =>
        prev.map((p) => {
          let changed = false;
          const roomTypes = p.roomTypes.map((rt) => {
            const av = byRow.get(`availability|${rt.id}`);
            const plans = rt.ratePlans.map((rp) => {
              const m = byRow.get(`rate|${rp.id}`);
              return m
                ? {
                    ...rp,
                    cells: patch<RateCell>(rp.cells, m, (ch) => [
                      ch.date,
                      ch.value as Values,
                      ch.state,
                      ch.version,
                      ch.rules,
                    ]),
                  }
                : rp;
            });
            if (!av && plans.every((rp, i) => rp === rt.ratePlans[i])) return rt;
            changed = true;
            return {
              ...rt,
              cells: patch<AvailCell>(rt.cells, av, (ch) => [
                ch.date,
                Number(ch.value),
                ch.state,
                ch.version,
              ]),
              ratePlans: plans,
            };
          });
          return changed ? { ...p, roomTypes } : p;
        }),
      );
    });
    return () => es.close();
  }, [streamIds]);

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    for (const p of data) {
      const hero = heroPlan(p);
      if (hero) {
        out.push({
          kind: "rate_plan",
          key: hero.plan.id,
          property: p,
          roomType: hero.rt,
          ratePlan: hero.plan,
          derived: false,
          hero: true,
        });
        if (expanded.has(p.id))
          for (const rp of hero.rt.ratePlans)
            if (rp.parentRatePlanId !== null)
              out.push({
                kind: "rate_plan",
                key: rp.id,
                property: p,
                roomType: hero.rt,
                ratePlan: rp,
                derived: true,
                hero: false,
              });
        continue;
      }
      out.push({ kind: "property", key: p.id, property: p });
      if (collapsed.has(p.id)) continue;
      for (const rt of p.roomTypes) {
        out.push({ kind: "room_type", key: rt.id, property: p, roomType: rt });
        if (collapsed.has(rt.id)) continue;
        for (const rp of rt.ratePlans)
          out.push({
            kind: "rate_plan",
            key: rp.id,
            property: p,
            roomType: rt,
            ratePlan: rp,
            derived: rp.parentRatePlanId !== null,
            hero: false,
          });
      }
    }
    return out;
  }, [data, collapsed, expanded]);

  const lanes = useMemo(() => {
    const bars = new Map<string, Array<{ from: string; to: string }>>();
    for (const x of [...books.stays, ...books.taken])
      if (x.roomTypeId) bars.set(x.roomTypeId, [...(bars.get(x.roomTypeId) ?? []), x]);
    const single = new Set(
      data.flatMap((p) => p.roomTypes.filter((rt) => rt.countOfRooms === 1).map((rt) => rt.id)),
    );
    return new Map(
      [...bars]
        .filter(([id]) => single.has(id))
        .map(([id, all]) => [id, Math.max(...inLanes(all).map((x) => x.of))]),
    );
  }, [books, data]);
  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (i) => rowHeight(rows[i], lanes),
    getItemKey: (i) => rows[i]?.key ?? i,
    overscan: 8,
    // the pinned header and names take room the virtualisers do not know about
    scrollPaddingEnd: HEADER_H,
  });
  const colVirtualizer = useVirtualizer({
    horizontal: true,
    count: dates.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => colW,
    overscan: 4,
    scrollPaddingEnd: labelW,
    isRtl: rtl,
    scrollToFn: (offset, options, instance) =>
      rtl
        ? elementScroll(-offset, { ...options, adjustments: -(options.adjustments ?? 0) }, instance)
        : elementScroll(offset, options, instance),
  });
  useEffect(() => {
    colVirtualizer.measure();
  }, [colW, colVirtualizer]);
  useEffect(() => {
    rowVirtualizer.measure();
  }, [lanes, rowVirtualizer]);

  const cellAt = (row: Row, c: number): RateCell | undefined =>
    row.kind === "rate_plan" && dates[c] ? cellOn(row.ratePlan.cells, dates[c]) : undefined;
  const current = useMemo<Rect | null>(() => {
    if (!focus) return null;
    const a = anchor ?? focus;
    return {
      r1: Math.min(a.r, focus.r),
      r2: Math.max(a.r, focus.r),
      c1: Math.min(a.c, focus.c),
      c2: Math.max(a.c, focus.c),
    };
  }, [focus, anchor]);
  const rects = useMemo(() => (current ? [...extra, current] : extra), [current, extra]);
  const inRects = (r: number, c: number): boolean =>
    rects.some((s) => r >= s.r1 && r <= s.r2 && c >= s.c1 && c <= s.c2);
  const selected = useMemo(() => {
    const out: Array<{ row: PlanRow; cell: RateCell }> = [];
    const seen = new Set<string>();
    for (const sel of rects)
      for (let r = sel.r1; r <= sel.r2; r++) {
        const row = rows[r];
        if (!row || row.kind !== "rate_plan" || row.derived) continue;
        for (let c = sel.c1; c <= sel.c2; c++) {
          const cell = cellOn(row.ratePlan.cells, dates[c]!);
          const k = `${row.ratePlan.id}|${String(c)}`;
          if (cell && !seen.has(k)) {
            seen.add(k);
            out.push({ row, cell });
          }
        }
      }
    return out;
  }, [rects, rows, dates]);
  const selectedPlans = useMemo(() => {
    const seen = new Map<string, PlanRow>();
    for (const t of selected) seen.set(t.row.ratePlan.id, t.row);
    return [...seen.values()];
  }, [selected]);
  const selectedDates = useMemo(() => {
    const s = new Set<string>();
    for (const sel of rects) for (let c = sel.c1; c <= sel.c2; c++) s.add(dates[c]!);
    return [...s].sort();
  }, [rects, dates]);
  const derivedOnly = useMemo(() => {
    if (rects.length === 0 || selected.length > 0) return false;
    return rects.some((sel) => {
      for (let r = sel.r1; r <= sel.r2; r++) if (rows[r]?.kind === "rate_plan") return true;
      return false;
    });
  }, [rects, selected.length, rows]);

  const byRoomType = useMemo(() => {
    const group = <T extends { roomTypeId: string | null }>(
      all: readonly T[],
    ): Map<string, T[]> => {
      const m = new Map<string, T[]>();
      for (const x of all)
        if (x.roomTypeId) m.set(x.roomTypeId, [...(m.get(x.roomTypeId) ?? []), x]);
      return m;
    };
    return {
      stays: group(books.stays),
      blocks: group(books.blocks),
      taken: group(books.taken),
    };
  }, [books]);
  /**
   * Free for this stay on every night that is on screen. A listing that only its own guest closed
   * counts as free: they would sleep in the same rooms.
   */
  const fitsIn = (rt: GridRoomType, stay: Stay): boolean => {
    const own = (byRoomType.taken.get(rt.id) ?? []).filter(
      (x) => x.only?.bookingRoomId === stay.bookingRoomId,
    );
    return dates.every(
      (d) =>
        d < today ||
        !covers(stay, d) ||
        (cellOn(rt.cells, d)?.[1] ?? 1) > 0 ||
        own.some((x) => covers(x, d)),
    );
  };
  const roomTypeNamed = (id: string) => {
    for (const p of data)
      for (const rt of p.roomTypes)
        if (rt.id === id)
          return { rt, place: placeName({ propertyTitle: p.title, roomTypeTitle: rt.title }) };
    return null;
  };
  /** Dropped on another listing: the move's own page says what it changes before it happens. */
  const { dragged, grab, swallow } = useStayDrag(parentRef, (stay, roomTypeId) => {
    const to = roomTypeNamed(roomTypeId);
    if (!to) return;
    if (fitsIn(to.rt, stay))
      router.push(
        `/reservations/${stay.bookingId}/move?room=${stay.bookingRoomId}&to=${roomTypeId}`,
      );
    else setMessage(fmt(L.moveNotFree, { place: to.place }), true);
  });

  const patchLocal = (
    ratePlanId: string,
    date: string,
    values: Values,
    state: SyncState,
    version?: number,
  ) =>
    setData((prev) =>
      prev.map((p) => ({
        ...p,
        roomTypes: p.roomTypes.map((rt) => ({
          ...rt,
          ratePlans: rt.ratePlans.map((rp) =>
            rp.id !== ratePlanId
              ? rp
              : {
                  ...rp,
                  cells: rp.cells.map((c) =>
                    c[0] !== date
                      ? c
                      : [
                          c[0],
                          { ...c[1], ...values },
                          state,
                          version ?? c[3],
                          rulesAfterEdit(c[4], values),
                        ],
                  ),
                },
          ),
        })),
      })),
    );

  /** One PATCH per property; returns the undo id, or null when nothing was written. */
  const submitEdits = async (
    kind: "rates" | "restrictions",
    pid: string,
    edits: Array<{ ratePlanId: string; date: string; values: Values; expectedVersion?: number }>,
  ): Promise<string | null | false> => {
    for (const e of edits) patchLocal(e.ratePlanId, e.date, e.values, "pending");
    const res = await fetch(`/api/v1/ari/${kind}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ propertyId: pid, edits }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      outcomes?: Array<{
        ok: boolean;
        ratePlanId: string;
        date: string;
        version?: number;
        reason?: string;
        current?: { values: Values; version: number };
      }>;
      undoId?: string | null;
    };
    if (res.status === 409 && body.outcomes) {
      const c = body.outcomes.find((o) => !o.ok && o.current);
      const mine = edits.find((e) => e.ratePlanId === c?.ratePlanId && e.date === c?.date);
      if (c?.current && mine) {
        patchLocal(c.ratePlanId, c.date, c.current.values, "synced", c.current.version);
        setConflict({
          ratePlanId: c.ratePlanId,
          date: c.date,
          mine: mine.values,
          theirs: c.current.values,
          version: c.current.version,
        });
      }
      return false;
    }
    if (!res.ok) {
      setMessage(L.editFailed, true);
      await load();
      return false;
    }
    for (const o of body.outcomes ?? [])
      if (o.ok && o.version) patchLocal(o.ratePlanId, o.date, {}, "pending", o.version);
    return body.undoId ?? null;
  };

  const channelsOf = (props: GridProperty[]): string[] => {
    const set = new Set<string>();
    for (const p of props) for (const c of p.channels) if (c !== "direct") set.add(c);
    return [...set].map((c) => channelNameOf(c as "airbnb"));
  };
  const savedMessage = (targets: readonly Target[]): string => {
    const nights = new Set(targets.map((t) => t.cell[0])).size;
    const chans = channelsOf([...new Set(targets.map((t) => t.property))]);
    const head = plural(L.savedNights, { n: nights }, locale);
    return chans.length > 0
      ? `${head} · ${fmt(L.sentTo, { channels: listOf(chans, locale) })}`
      : head;
  };

  /** Write edits grouped by property and kind; returns the operations to undo, or false. */
  const writeTargets = async (
    list: Array<{ t: Target; kind: "rates" | "restrictions"; values: Values }>,
  ): Promise<UndoEntry["ops"] | false> => {
    const groupsBy = new Map<
      string,
      Array<{ ratePlanId: string; date: string; values: Values; expectedVersion?: number }>
    >();
    for (const { t, kind, values } of list) {
      const k = `${kind}|${t.property.id}`;
      groupsBy.set(k, [
        ...(groupsBy.get(k) ?? []),
        { ratePlanId: t.ratePlan.id, date: t.cell[0], values, expectedVersion: t.cell[3] },
      ]);
    }
    const ops: UndoEntry["ops"] = [];
    // rates first; a night whose rate this save just wrote has a new version, so its
    // restriction edit goes without the stale one rather than tripping over ourselves
    const bumped = new Set<string>();
    for (const [k, edits] of [...groupsBy.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const [kind, pid] = k.split("|") as ["rates" | "restrictions", string];
      const fresh = edits.map((e) =>
        kind === "restrictions" && bumped.has(`${e.ratePlanId}|${e.date}`)
          ? { ratePlanId: e.ratePlanId, date: e.date, values: e.values }
          : e,
      );
      if (kind === "rates") for (const e of edits) bumped.add(`${e.ratePlanId}|${e.date}`);
      const id = await submitEdits(kind, pid, fresh);
      if (id === false) return false;
      if (id) ops.push({ id, propertyId: pid });
    }
    return ops;
  };
  const selectedTargets = (): Target[] =>
    selected.map(({ row, cell }) => ({ property: row.property, ratePlan: row.ratePlan, cell }));

  /** Write the same values to every selected night (keys, menu, paste). */
  const writeSelection = async (kind: "rates" | "restrictions", values: Values) => {
    const targets = selectedTargets();
    const ops = await writeTargets(targets.map((t) => ({ t, kind, values })));
    if (ops) saidWithUndo(savedMessage(targets), { ops, kept: [] });
  };

  /** Price rules have a say on the selection: they are on for a listing, or left their mark. */
  const rulesReach = selected.some(
    (s) => s.row.property.smartPricing.mode !== "off" || s.cell[4] !== undefined,
  );
  const allKept = selected.length > 0 && selected.every((s) => s.cell[4]?.pinned === true);
  /**
   * "Keep this price": out of the price rules' reach, or handed back to them (spec 06 §6.5).
   * Returns the nights that changed hands, as they are now, so an undo leaves alone the ones
   * that were kept before.
   */
  const keepPrices = async (all: readonly Target[], keep: boolean): Promise<Target[] | false> => {
    const targets = all.filter((t) => (t.cell[4]?.pinned === true) !== keep);
    const byProperty = new Map<string, Array<{ ratePlanId: string; date: string }>>();
    for (const t of targets) {
      const nights = byProperty.get(t.property.id) ?? [];
      nights.push({ ratePlanId: t.ratePlan.id, date: t.cell[0] });
      byProperty.set(t.property.id, nights);
    }
    try {
      for (const [pid, nights] of byProperty)
        await keepNightPricesAction({ propertyId: pid, nights, keep });
    } catch {
      setMessage(L.editFailed, true);
      return false;
    } finally {
      await load();
    }
    return targets.map((t) => ({ ...t, cell: withPin(t.cell, keep) }));
  };
  /** "K" and the menu: keep the selected prices, or let the rules set them again. */
  const toggleKeep = async () => {
    const targets = selectedTargets();
    const keep = !allKept;
    const changed = await keepPrices(targets, keep);
    if (!changed) return;
    const said = plural(keep ? L.pricesKept : L.pricesReleased, { n: targets.length }, locale);
    // the rules price a night handed back at once, so there is no old price to undo to
    if (keep) saidWithUndo(said, { ops: [], kept: changed });
    else setMessage(said);
  };

  const commitEdit = async () => {
    if (!focus || !isEditing) return;
    const row = rows[focus.r];
    const cell = row ? cellAt(row, focus.c) : undefined;
    setIsEditing(false);
    if (!row || row.kind !== "rate_plan" || !cell) return;
    // "120,50" is a price too: read in either decimal mark, with the currency's exponent
    const n = parseAmount(editing, row.property.currency);
    if (n === null) {
      if (editing.trim() !== "") setMessage(L.priceUnreadable, true);
      return;
    }
    if (selected.length > 1) await writeSelection("rates", { rate: n });
    else {
      const t: Target = { property: row.property, ratePlan: row.ratePlan, cell };
      const ops = await writeTargets([{ t, kind: "rates", values: { rate: n } }]);
      if (ops) saidWithUndo(savedMessage([t]), { ops, kept: [] });
    }
  };

  const undo = async () => {
    const last = undoStack[undoStack.length - 1];
    if (!last) return;
    if (!(await undoOperations(last.ops))) {
      setMessage(L.editFailed, true);
      return;
    }
    // the old prices first, then the rules: they price from what the night had before
    if (last.kept.length > 0 && !(await keepPrices(last.kept, false))) return;
    setUndoStack((s) => s.slice(0, -1));
    setMessage(L.undone);
    await load();
  };

  /** A percentage change goes through the bulk operation: preview first (BULK-1), then apply. */
  const runBulk = async (dryRun: boolean, ops: unknown[]) => {
    if (!current || selectedPlans.length === 0) return;
    const pid = selectedPlans[0]!.property.id;
    const body = {
      propertyId: pid,
      dateFrom: dates[current.c1],
      dateTo: dates[current.c2],
      ratePlanIds: selectedPlans.filter((p) => p.property.id === pid).map((p) => p.ratePlan.id),
      ops,
      dryRun,
    };
    const res = await fetch("/api/v1/ari/bulk", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const r = (await res.json().catch(() => ({}))) as {
      cellCount: number;
      warnings: string[];
      blocked: string[];
      applied: boolean;
      id: string | null;
    };
    if (!res.ok && !r.blocked) {
      setMessage(L.editFailed, true);
      return;
    }
    if (dryRun || !r.applied) setBulk({ preview: r, ops });
    else {
      setBulk({});
      const said = plural(L.applied, { n: r.cellCount }, locale);
      if (r.id) saidWithUndo(said, { ops: [{ id: r.id, propertyId: pid }], kept: [] });
      else setMessage(said);
      await load();
    }
  };

  const clearSelection = () => {
    setFocus(null);
    setAnchor(null);
    setExtra([]);
    setBulk({});
  };
  const todayIndex = dates.indexOf(today);
  /** "T" and the Today button: tonight in view, or the strip moved to start today. */
  const goToday = () => {
    if (todayIndex < 0) {
      clearSelection();
      setStart(today);
      return;
    }
    colVirtualizer.scrollToIndex(todayIndex, { align: "start" });
    if (focus) {
      setFocus({ r: focus.r, c: todayIndex });
      setAnchor(null);
    }
  };
  const shiftWeek = (dir: 1 | -1) => {
    clearSelection();
    setStart((s) => addDays(s, 7 * dir));
  };
  const focusProperty = (): string | undefined =>
    selectedPlans[0]?.property.id ??
    (current ? rows[current.r1]?.property.id : undefined) ??
    propertyId ??
    data[0]?.id;
  const goYear = () => {
    const pid = focusProperty();
    router.push(`/calendar?view=year${pid ? `&propertyId=${pid}` : ""}`);
  };
  /** "R" and the menu: a staff booking on the selected listing and nights, dates filled in. */
  const newReservationHere = () => {
    if (!current) return;
    const property = selectedPlans[0]?.property ?? rows[current.r1]?.property;
    const q = new URLSearchParams({
      arrivalDate: dates[current.c1]!,
      departureDate: addDays(dates[current.c2]!, 1),
    });
    if (property) q.set("propertyId", property.id);
    router.push(`/reservations/new?${q.toString()}`);
  };
  const focusPanel = (id: string) => {
    setMenu(null);
    requestAnimationFrame(() => document.getElementById(id)?.focus());
  };
  const copyPrice = () => {
    const row = focus ? rows[focus.r] : undefined;
    const rate = row && focus ? cellAt(row, focus.c)?.[1].rate : undefined;
    if (rate === undefined) return;
    setClip(rate);
    void navigator.clipboard
      ?.writeText(priceText(rate, row!.property.currency))
      .catch(() => undefined);
    setMessage(fmt(L.copied, { price: moneyText(rate, row!.property.currency, locale) }));
  };
  const pastePrice = () => {
    if (clip !== null && selected.length > 0) void writeSelection("rates", { rate: clip });
  };
  const openMenu = (e: React.MouseEvent, r: number, c: number) => {
    e.preventDefault();
    if (!inRects(r, c)) {
      setExtra([]);
      setFocus({ r, c });
      setAnchor({ r, c });
    }
    setIsEditing(false);
    setHover(null);
    setMenu({ x: e.clientX, y: e.clientY });
  };
  /** Shift+F10 or the menu key: the same menu, beside the night the keyboard is on. */
  const openMenuAtFocus = () => {
    if (!focus) return;
    const rect = document.getElementById(cellId(focus.r, focus.c))?.getBoundingClientRect();
    const box = parentRef.current?.getBoundingClientRect();
    setIsEditing(false);
    setHover(null);
    setMenu({
      x: rect ? rect.left + rect.width / 2 : (box?.left ?? 0) + labelW,
      y: rect ? rect.bottom : (box?.top ?? 0) + HEADER_H,
    });
  };
  const closeMenu = (refocus: boolean) => {
    setMenu(null);
    if (refocus) parentRef.current?.focus({ preventScroll: true });
  };
  // an open menu takes the keyboard: its first action has focus
  useEffect(() => {
    if (!menu) return;
    requestAnimationFrame(() =>
      menuRef.current?.querySelector<HTMLButtonElement>("[role=menuitem]:not(:disabled)")?.focus(),
    );
  }, [menu]);
  const onMenuKeyDown = (e: React.KeyboardEvent) => {
    const items = [
      ...(menuRef.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not(:disabled)") ??
        []),
    ];
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    const go = (n: number) => {
      e.preventDefault();
      items[(n + items.length) % items.length]?.focus();
    };
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(items.length - 1);
    else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeMenu(true);
    } else if (e.key === "Tab") closeMenu(true);
  };
  const openCard = (r: number, c: number, night: Element | null, keyboard = false) => {
    const inside = parentRef.current?.getBoundingClientRect();
    if (night && inside) setHover({ r, c, night: night.getBoundingClientRect(), inside, keyboard });
  };
  /** The night card for the cell the keyboard moved to, beside it, so a keyboard sees it too. */
  const showCardFor = (r: number, c: number) => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    if (rows[r]?.kind !== "rate_plan") {
      setHover(null);
      return;
    }
    requestAnimationFrame(() => openCard(r, c, document.getElementById(cellId(r, c)), true));
  };
  /** The card stays while the pointer is on it (WCAG 1.4.13); leaving both closes it. */
  const holdCard = () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
  };
  const dropCardSoon = () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => setHover((h) => (h?.keyboard ? h : null)), 200);
  };
  const selectRow = (r: number) => {
    setExtra([]);
    setAnchor({ r, c: 0 });
    setFocus({ r, c: dates.length - 1 });
    parentRef.current?.focus({ preventScroll: true });
  };
  const selectColumn = (c: number) => {
    setExtra([]);
    setAnchor({ r: 0, c });
    setFocus({ r: rows.length - 1, c });
    parentRef.current?.focus({ preventScroll: true });
  };

  // The calendar's letter and arrow keys live on the grid, not the window (WCAG 2.1.4): they
  // act only while the grid has focus, so they never fire under a screen reader's own keys.
  const onKeyDown = async (e: React.KeyboardEvent) => {
    if (typing(e) && !isEditing) return;
    const handled = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
    if (!isEditing && (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) {
      handled();
      openMenuAtFocus();
      return;
    }
    if (!isEditing && plain && e.key === "?") {
      handled();
      focusPanel("shortcuts");
      return;
    }
    if (!isEditing && plain && e.key.toLowerCase() === "t") {
      handled();
      goToday();
      return;
    }
    if (!isEditing && plain && e.key.toLowerCase() === "y") {
      handled();
      goYear();
      return;
    }
    if (!focus) {
      if (plain && /^[1-4]$/.test(e.key)) {
        handled();
        setDays([14, 30, 60, 90][Number(e.key) - 1]!);
      } else if (plain && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        handled();
        shiftWeek((e.key === "ArrowLeft") === rtl ? 1 : -1);
      } else if (plain && (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home")) {
        // the keyboard's way in: the first listing's night, tonight when it is in view
        const r = rows.findIndex((x) => x.kind === "rate_plan");
        if (r >= 0) {
          handled();
          const c = Math.max(0, todayIndex);
          setFocus({ r, c });
          setAnchor(null);
          rowVirtualizer.scrollToIndex(r);
          colVirtualizer.scrollToIndex(c);
          showCardFor(r, c);
        }
      }
      return;
    }
    const move = (dr: number, dc: number) => {
      const r = Math.max(0, Math.min(rows.length - 1, focus.r + dr));
      const c = Math.max(0, Math.min(dates.length - 1, focus.c + dc));
      setFocus({ r, c });
      if (!e.shiftKey) {
        setAnchor(null);
        setExtra([]);
      } else setAnchor((a) => a ?? focus);
      rowVirtualizer.scrollToIndex(r);
      colVirtualizer.scrollToIndex(c);
      showCardFor(r, c);
    };
    if (isEditing) {
      if (e.key === "Enter" || e.key === "Tab") {
        handled();
        await commitEdit();
        move(0, e.key === "Tab" ? 1 : 0);
      } else if (e.key === "Escape") setIsEditing(false);
      e.stopPropagation();
      return;
    }
    const arrows: Record<string, [number, number]> = {
      ArrowRight: [0, rtl ? -1 : 1],
      ArrowLeft: [0, rtl ? 1 : -1],
      ArrowDown: [1, 0],
      ArrowUp: [-1, 0],
    };
    if (arrows[e.key]) {
      handled();
      move(...arrows[e.key]!);
    } else if (e.key === "Escape") {
      e.stopPropagation();
      if (menu || hover) {
        setMenu(null);
        setHover(null);
        return;
      }
      clearSelection();
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      handled();
      await undo();
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c") {
      handled();
      copyPrice();
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "v") {
      handled();
      pastePrice();
    } else if (plain && e.key.toLowerCase() === "k" && rulesReach) {
      handled();
      await toggleKeep();
    } else if (plain && /^[bomrpn]$/i.test(e.key)) {
      // the same verbs as the right-click menu, one letter each
      const k = e.key.toLowerCase();
      handled();
      if (k === "r") newReservationHere();
      else if (selected.length > 0) {
        if (k === "b") await writeSelection("restrictions", { stopSell: true });
        else if (k === "o") await writeSelection("restrictions", { stopSell: false });
        else if (k === "m") focusPanel("panel-min-stay");
        else if (k === "n") focusPanel("panel-note");
        else focusPanel("panel-price");
      }
    } else if (/^[0-9]$/.test(e.key) || e.key === "Enter") {
      const row = rows[focus.r];
      if (row?.kind === "rate_plan" && !row.derived) {
        handled();
        const cell = cellAt(row, focus.c);
        setEditing(
          e.key === "Enter"
            ? priceInput(cell?.[1].rate ?? 0, row.property.currency, locale)
            : e.key,
        );
        setIsEditing(true);
        setHover(null);
      }
    }
  };

  const nightsCount = selectedDates.length;
  /** Any listing on screen the price rules touch: the marks and their key need explaining. */
  const rulesOn = data.some((p) => p.smartPricing.mode !== "off");
  const panelOpen = !firstDrag && rects.length > 0 && (selected.length > 0 || derivedOnly);
  const monthLabel = new Intl.DateTimeFormat(dateLocale, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${dates[colVirtualizer.range?.startIndex ?? 0] ?? start}T00:00:00Z`));
  const shortDate = (iso: string) =>
    new Intl.DateTimeFormat(dateLocale, { day: "numeric", month: "short", timeZone: "UTC" }).format(
      new Date(`${iso}T00:00:00Z`),
    );
  const rangeLabel = (from: string, to: string): string => {
    if (from === to) return shortDate(from);
    const a = new Date(`${from}T00:00:00Z`);
    const b = new Date(`${to}T00:00:00Z`);
    return a.getUTCMonth() === b.getUTCMonth()
      ? `${String(a.getUTCDate())}–${shortDate(to)}`
      : `${shortDate(from)} – ${shortDate(to)}`;
  };
  // the panel takes room beside the strip: the nights it edits stay in view
  const showSelection = useEffectEvent(() => {
    const box = parentRef.current;
    if (!box || !current) return;
    const left = current.c1 * colW;
    const right = (current.c2 + 1) * colW;
    const room = box.clientWidth - labelW;
    const at = Math.abs(box.scrollLeft);
    const to = right > at + room ? Math.min(left, right - room) : Math.min(left, at);
    if (to !== at) box.scrollLeft = rtl ? -to : to;
  });
  useEffect(() => {
    if (panelOpen) showSelection();
  }, [panelOpen, width]);
  const gridHeight = Math.min(rowVirtualizer.getTotalSize() + HEADER_H + 2, maxH);
  const hoverRow = hover ? rows[hover.r] : undefined;
  const virtualRows = rowVirtualizer.getVirtualItems();
  const virtualCols = colVirtualizer.getVirtualItems();
  // the focused night is named to assistive tech only while it is rendered
  const activeId =
    focus &&
    virtualRows.some((v) => v.index === focus.r) &&
    virtualCols.some((v) => v.index === focus.c)
      ? cellId(focus.r, focus.c)
      : undefined;
  const cardId = hover?.keyboard ? "night-card" : undefined;
  /** Whose night the menu is open on, when it is open on one night of one listing. */
  const menuStay = (() => {
    if (!menu || !current || current.r1 !== current.r2 || current.c1 !== current.c2)
      return undefined;
    const row = rows[current.r1];
    if (!row || row.kind === "property" || row.roomType.countOfRooms !== 1) return undefined;
    return byRoomType.stays.get(row.roomType.id)?.find((x) => covers(x, dates[current.c1]!));
  })();
  const filterValue = propertyId ? `p:${propertyId}` : groupId ? `g:${groupId}` : "";
  const settingsHref = `/calendar/settings${focusProperty() ? `?propertyId=${focusProperty()!}` : ""}`;

  return (
    <div className="space-y-4" data-testid="calendar">
      <div className="flex flex-wrap items-center gap-2.5 text-[13px]">
        {viewSwitch}
        <div
          className="inline-flex overflow-hidden rounded-full border border-border bg-surface"
          role="group"
          aria-label={L.range}
        >
          {(
            [
              [14, L.horizon14],
              [30, L.horizon30],
              [60, L.horizon60],
              [90, L.horizon90],
            ] as const
          ).map(([d, label]) => (
            <button
              key={d}
              type="button"
              aria-pressed={d === days}
              onClick={() => setDays(d)}
              className={`px-3 py-[7px] font-semibold transition-colors ${d === days ? "bg-foreground text-background" : "text-muted hover:text-foreground"}`}
            >
              {label}
            </button>
          ))}
        </div>
        <select
          aria-label={L.allProperties}
          className="h-[34px] rounded-full border border-border bg-surface px-3 font-semibold text-muted"
          value={filterValue}
          onChange={(e) => {
            const v = e.target.value;
            clearSelection();
            if (v.startsWith("p:")) router.push(`/calendar?view=strip&propertyId=${v.slice(2)}`);
            else {
              if (propertyId) router.push("/calendar?view=strip");
              setGroupId(v.startsWith("g:") ? v.slice(2) : "");
            }
          }}
          data-testid="calendar-filter"
        >
          <option value="">{L.allProperties}</option>
          {groups.length > 0 ? (
            <optgroup label={L.groupsLabel}>
              {groups.map((g) => (
                <option key={g.id} value={`g:${g.id}`}>
                  {g.name}
                </option>
              ))}
            </optgroup>
          ) : null}
          {allProperties.length > 1 ? (
            <optgroup label={L.propertiesLabel}>
              {allProperties.map((p) => (
                <option key={p.id} value={`p:${p.id}`}>
                  {p.title}
                </option>
              ))}
            </optgroup>
          ) : null}
        </select>
        <button
          type="button"
          className="h-[34px] rounded-full border border-border bg-surface px-3 font-semibold hover:bg-default"
          onClick={goToday}
          data-testid="go-today"
        >
          {L.today}
        </button>
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => setTipsOpen((v) => !v)}
          aria-expanded={tipsOpen}
          className={`inline-flex h-[34px] items-center gap-1.5 rounded-full border px-3 font-semibold ${tips.length > 0 ? "border-amber-300 bg-amber-50 text-warning-soft-foreground" : "border-border bg-surface text-muted hover:text-foreground"}`}
          data-testid="price-tips"
        >
          <span aria-hidden="true">✦</span>
          {tips.length > 0 ? plural(L.priceTipsCount, { n: tips.length }, locale) : L.priceTips}
        </button>
        <Link
          href={settingsHref}
          aria-label={L.pricingSettings}
          title={L.pricingSettings}
          className="inline-flex h-[34px] w-[34px] items-center justify-center rounded-full border border-border bg-surface font-semibold hover:bg-default"
          data-testid="pricing-settings"
        >
          <span aria-hidden="true">⚙</span>
        </Link>
        <a
          href="#shortcuts"
          aria-label={L.shortcuts}
          className="inline-flex h-[34px] w-[34px] items-center justify-center rounded-full border border-border bg-surface font-semibold hover:bg-default"
        >
          ?
        </a>
        {/* for the load-time check (CAL-7), not for people: hidden from sight and from AT */}
        <span hidden data-testid="grid-stats">
          {loadMs === null
            ? ""
            : `${String(rows.length)} rows · ${String(dates.length)} days · loaded in ${String(loadMs)} ms`}
        </span>
      </div>

      {tipsOpen ? (
        <div
          className="flex flex-wrap items-center gap-3 rounded-card border border-amber-300 bg-amber-50 px-4 py-2.5 text-[13px] dark:bg-warning-soft"
          data-testid="price-tips-banner"
        >
          <strong>{L.priceTips}</strong>
          {tips.length > 0 ? (
            <>
              <span className="text-muted">{tips.map((t) => t.title).join(" · ")}</span>
              <span className="flex-1" />
              <Link
                href={tips[0]!.link}
                className="inline-flex h-8 items-center rounded-full bg-accent px-3 font-bold text-accent-foreground"
              >
                {L.tipsReview}
              </Link>
            </>
          ) : (
            <>
              <span className="text-muted">{L.tipsNone}</span>
              <span className="flex-1" />
              <Link
                href="/calendar/rules"
                className="inline-flex h-8 items-center rounded-full bg-accent px-3 font-bold text-accent-foreground"
              >
                {L.tipsSetRules}
              </Link>
              <button
                type="button"
                className="h-8 rounded-full border border-border bg-surface px-3 font-semibold"
                onClick={() => setTipsOpen(false)}
              >
                {L.close}
              </button>
            </>
          )}
        </div>
      ) : null}

      {conflict ? (
        <div
          className="rounded-xl border border-warning/50 bg-warning-soft p-3 text-sm"
          role="alertdialog"
          data-testid="conflict"
        >
          <p className="font-medium">{L.conflictTitle}</p>
          <p className="text-xs">
            {L.mine}: {describe(conflict.mine, data, L, locale)} · {L.theirs}:{" "}
            {describe(conflict.theirs, data, L, locale)}
          </p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              className="h-7 rounded-full bg-accent px-3 text-xs font-semibold text-accent-foreground"
              onClick={() => {
                const c = conflict;
                setConflict(null);
                const row = rows.find(
                  (r) => r.kind === "rate_plan" && r.ratePlan.id === c.ratePlanId,
                );
                if (row?.kind === "rate_plan")
                  void submitEdits("rates", row.property.id, [
                    {
                      ratePlanId: c.ratePlanId,
                      date: c.date,
                      values: c.mine,
                      expectedVersion: c.version,
                    },
                  ]);
              }}
            >
              {L.keepMine}
            </button>
            <button
              type="button"
              className="h-7 rounded-full border border-border px-3 text-xs font-semibold"
              onClick={() => setConflict(null)}
            >
              {L.keepTheirs}
            </button>
          </div>
        </div>
      ) : null}

      {hover && hoverRow?.kind === "rate_plan" && !menu && !isEditing && !dragged ? (
        <NightCard
          L={L}
          row={hoverRow}
          date={dates[hover.c]!}
          night={hover.night}
          inside={hover.inside}
          id={cardId}
          onPointerEnter={holdCard}
          onPointerLeave={() => setHover(null)}
        />
      ) : null}

      {dragged ? (
        <DragGhost
          L={L}
          stay={dragged.stay}
          x={dragged.x}
          y={dragged.y}
          to={
            dragged.over && dragged.over !== dragged.stay.roomTypeId
              ? roomTypeNamed(dragged.over)
              : null
          }
          fits={fitsIn}
          locale={locale}
        />
      ) : null}

      {menu && current ? (
        <div
          ref={menuRef}
          role="menu"
          aria-label={fmt(L.actionsFor, {
            what: `${(selectedPlans[0]?.property ?? rows[current.r1]?.property)?.title ?? ""} · ${rangeLabel(dates[current.c1]!, dates[current.c2]!)}`,
          })}
          className="fixed z-50 w-[230px] overflow-hidden rounded-card border border-border bg-surface p-1.5 text-[13px] shadow-float"
          style={{
            left: Math.min(menu.x, (typeof window === "undefined" ? 0 : window.innerWidth) - 240),
            top: Math.min(menu.y, (typeof window === "undefined" ? 0 : window.innerHeight) - 366),
          }}
          onKeyDown={onMenuKeyDown}
          data-testid="context-menu"
        >
          <p
            aria-hidden="true"
            className="truncate px-2.5 pt-1.5 pb-2 text-[11px] font-bold tracking-wider text-muted uppercase"
          >
            {(selectedPlans[0]?.property ?? rows[current.r1]?.property)?.title} ·{" "}
            {rangeLabel(dates[current.c1]!, dates[current.c2]!)}
          </p>
          {(
            [
              ["stay", L.openStay, "", menuStay !== undefined],
              ["move", L.moveStay, "", canMove && menuStay !== undefined && menuStay.to > today],
              ["price", L.setPrice, "P", selected.length > 0],
              ["block", L.blockNights, "B", selected.length > 0],
              ["open", L.open, "O", selected.length > 0],
              ["min", L.minStayMenu, "M", selected.length > 0],
              ["keep", allKept ? L.releasePrice : L.keepPrice, "K", rulesReach],
              ["note", L.addNote, "N", selected.length > 0],
              ["new", L.newReservationHere, "R", true],
              ["copy", L.copyPrice, "⌘C", selected.length > 0],
              ["paste", L.pastePrice, "⌘V", selected.length > 0],
            ] as const
          )
            .filter(([, , , show]) => show)
            .map(([id, label, key]) => (
              <button
                key={id}
                type="button"
                role="menuitem"
                tabIndex={-1}
                disabled={id === "paste" && clip === null}
                aria-keyshortcuts={key ? key.replace("⌘", "Meta+") : undefined}
                className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-start outline-none hover:bg-default focus-visible:bg-default focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 disabled:hover:bg-transparent"
                onClick={() => {
                  const keepsFocus =
                    id === "price" || id === "min" || id === "note" || id === "new";
                  closeMenu(!keepsFocus);
                  if (id === "stay") router.push(`/reservations/${menuStay!.bookingId}`);
                  else if (id === "move")
                    router.push(
                      `/reservations/${menuStay!.bookingId}/move?room=${menuStay!.bookingRoomId}`,
                    );
                  else if (id === "price") focusPanel("panel-price");
                  else if (id === "min") focusPanel("panel-min-stay");
                  else if (id === "note") focusPanel("panel-note");
                  else if (id === "block") void writeSelection("restrictions", { stopSell: true });
                  else if (id === "open") void writeSelection("restrictions", { stopSell: false });
                  else if (id === "keep") void toggleKeep();
                  else if (id === "copy") copyPrice();
                  else if (id === "paste") pastePrice();
                  else newReservationHere();
                }}
              >
                <span>{label}</span>
                {key ? <Kbd>{key}</Kbd> : null}
              </button>
            ))}
        </div>
      ) : null}

      <div
        className={`grid items-start gap-5 ${panelOpen ? "md:grid-cols-[minmax(0,1fr)_320px] xl:grid-cols-[minmax(0,1fr)_340px]" : ""}`}
      >
        <div className="flex min-w-0 flex-col gap-3">
          {/* the ARIA grid pattern: one tab stop, arrows move, the focused night is the active
              descendant; rows and columns not rendered (virtualised) still count in rowcount/colcount */}
          <div
            ref={parentRef}
            role="grid"
            aria-label={fmt(L.gridLabel, { from: dayNames[0] ?? "", to: dayNames.at(-1) ?? "" })}
            aria-rowcount={rows.length + 1}
            aria-colcount={dates.length + 1}
            aria-multiselectable="true"
            aria-activedescendant={activeId}
            className="relative overflow-auto rounded-card border border-border bg-surface text-xs outline-none select-none focus-visible:ring-2 focus-visible:ring-accent"
            style={{ height: gridHeight }}
            tabIndex={0}
            onKeyDown={(e) => void onKeyDown(e)}
            onMouseLeave={dropCardSoon}
            onClickCapture={(e) => {
              if (!swallow.current) return;
              e.preventDefault();
              e.stopPropagation();
            }}
            onBlur={(e) => {
              // the keyboard's card goes with the keyboard
              if (!e.currentTarget.contains(e.relatedTarget as Node | null))
                setHover((h) => (h?.keyboard ? null : h));
            }}
            data-testid="grid-scroller"
          >
            <div
              role="presentation"
              style={{
                height: rowVirtualizer.getTotalSize() + HEADER_H,
                width: colVirtualizer.getTotalSize() + labelW,
                position: "relative",
              }}
            >
              <div
                role="row"
                aria-rowindex={1}
                className="sticky top-0 z-20 flex bg-surface-secondary"
                style={{ height: HEADER_H }}
              >
                <div
                  role="columnheader"
                  aria-colindex={1}
                  className="sticky start-0 z-30 flex items-center border-b border-border bg-surface-secondary px-3.5 text-xs font-semibold text-muted"
                  style={{ width: labelW }}
                >
                  {monthLabel}
                </div>
                {virtualCols.map((col) => {
                  const d = dates[col.index]!;
                  const isToday = d === today;
                  return (
                    <div
                      key={col.key}
                      role="columnheader"
                      aria-colindex={col.index + 2}
                      className="absolute top-0"
                      style={{
                        insetInlineStart: labelW + col.start,
                        width: colW,
                        height: HEADER_H,
                      }}
                    >
                      <button
                        type="button"
                        tabIndex={-1}
                        onClick={() => selectColumn(col.index)}
                        title={L.selectNightEverywhere}
                        aria-label={dayNames[col.index]}
                        aria-current={isToday ? "date" : undefined}
                        className={`flex size-full flex-col items-center justify-center border-b leading-tight hover:bg-default ${isToday ? "border-b-2 border-accent font-bold text-accent" : "border-border font-medium text-muted"} ${isWeekend(d) && !isToday ? "bg-default" : ""}`}
                      >
                        <span className="text-[10px]">
                          {L.weekdayNames.split(",")[mondayIndex(d)]}
                        </span>
                        <span className="text-xs">{Number(d.slice(8))}</span>
                      </button>
                    </div>
                  );
                })}
              </div>
              {virtualRows.map((vr) => {
                const row = rows[vr.index]!;
                const h = rowHeight(row, lanes);
                const r = vr.index;
                const rt = row.kind === "property" ? undefined : row.roomType;
                const single =
                  rt !== undefined &&
                  rt.countOfRooms === 1 &&
                  (row.kind === "room_type" || (row.kind === "rate_plan" && row.hero));
                const rowStays = single ? (byRoomType.stays.get(rt.id) ?? []) : [];
                const rowTaken = single ? (byRoomType.taken.get(rt.id) ?? []) : [];
                const rowBlocks = rt ? (byRoomType.blocks.get(rt.id) ?? []) : [];
                /** Which row this is, for every cell's name: listing, then room type and plan. */
                const rowName =
                  row.kind === "property"
                    ? row.property.title
                    : row.kind === "room_type"
                      ? `${row.property.title} · ${row.roomType.title}`
                      : row.hero
                        ? `${row.property.title} · ${row.ratePlan.title}`
                        : `${row.property.title} · ${row.roomType.title} · ${row.ratePlan.title}`;
                const bars = rowBars({
                  stays: rowStays,
                  taken: rowTaken,
                  dates,
                  firstCol: virtualCols[0]?.index ?? 0,
                  colW,
                  labelW,
                  height: h,
                  L,
                  onEnter: () => setHover(null),
                  grab: canMove ? grab : undefined,
                  held: dragged?.stay.bookingRoomId ?? null,
                  today,
                  locale,
                });
                // free nights between two stays that no guest can book
                const gaps =
                  row.kind === "rate_plan" && !row.derived && row.roomType.countOfRooms === 1
                    ? shutIn(
                        dates.map((d) => {
                          const v = cellOn(row.ratePlan.cells, d)?.[1];
                          return v && !v.stopSell && (cellOn(row.roomType.cells, d)?.[1] ?? 0) > 0
                            ? v
                            : null;
                        }),
                        dates[0] === today,
                      )
                    : null;
                /** While a stay is dragged: could it sleep here? */
                const takes =
                  dragged && rt && rt.id !== dragged.stay.roomTypeId
                    ? fitsIn(rt, dragged.stay)
                    : null;
                return (
                  <div
                    key={vr.key}
                    role="row"
                    aria-rowindex={r + 2}
                    className={cn(
                      "absolute start-0 flex",
                      takes === true && "bg-selected",
                      takes === false && "opacity-45",
                      takes &&
                        dragged?.over === rt?.id &&
                        "outline-2 -outline-offset-2 outline-accent",
                    )}
                    style={{ top: vr.start + HEADER_H, height: h, width: "100%" }}
                    data-row-kind={row.kind}
                    data-room-type={rt?.id}
                  >
                    <div
                      role="rowheader"
                      aria-colindex={1}
                      className={`sticky start-0 z-10 flex items-center gap-2.5 border-b border-default bg-surface px-3.5 ${row.kind === "room_type" ? "ps-6" : row.kind === "rate_plan" && !row.hero ? "ps-10 text-muted" : ""}`}
                      style={{ width: labelW }}
                    >
                      {row.kind === "property" ? (
                        <button
                          type="button"
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-start"
                          onClick={() =>
                            setCollapsed((s) => {
                              const n = new Set(s);
                              if (n.has(row.property.id)) n.delete(row.property.id);
                              else n.add(row.property.id);
                              return n;
                            })
                          }
                          aria-expanded={!collapsed.has(row.property.id)}
                        >
                          <ListingLabel
                            property={row.property}
                            subtitle={[
                              row.property.city,
                              plural(L.roomTypes, { n: row.property.roomTypes.length }, locale),
                            ]}
                          />
                        </button>
                      ) : row.kind === "room_type" ? (
                        <button
                          type="button"
                          className="flex min-w-0 flex-1 items-center gap-1 text-start"
                          onClick={() =>
                            setCollapsed((s) => {
                              const n = new Set(s);
                              if (n.has(row.roomType.id)) n.delete(row.roomType.id);
                              else n.add(row.roomType.id);
                              return n;
                            })
                          }
                          aria-expanded={!collapsed.has(row.roomType.id)}
                        >
                          <span className="truncate-name font-semibold">{row.roomType.title}</span>
                          <span className="text-[11px] text-muted">
                            · {plural(L.rooms, { n: row.roomType.countOfRooms }, locale)}
                          </span>
                        </button>
                      ) : row.hero ? (
                        <>
                          <button
                            type="button"
                            className="flex min-w-0 flex-1 items-center gap-2.5 text-start"
                            onClick={() => selectRow(r)}
                            title={L.selectWholeRow}
                          >
                            <ListingLabel
                              property={row.property}
                              subtitle={[
                                row.property.city,
                                row.ratePlan.title,
                                row.roomType.countOfRooms > 1
                                  ? plural(L.rooms, { n: row.roomType.countOfRooms }, locale)
                                  : null,
                              ]}
                            />
                          </button>
                          {row.roomType.ratePlans.length > 1 ? (
                            <button
                              type="button"
                              className="inline-flex min-h-6 min-w-6 shrink-0 items-center justify-center rounded-full border border-border-control px-1.5 text-[10px] font-semibold text-muted hover:text-foreground"
                              aria-expanded={expanded.has(row.property.id)}
                              onClick={() =>
                                setExpanded((s) => {
                                  const n = new Set(s);
                                  if (n.has(row.property.id)) n.delete(row.property.id);
                                  else n.add(row.property.id);
                                  return n;
                                })
                              }
                              aria-label={plural(
                                L.showDerived,
                                { n: row.roomType.ratePlans.length - 1 },
                                locale,
                              )}
                              title={plural(
                                L.showDerived,
                                { n: row.roomType.ratePlans.length - 1 },
                                locale,
                              )}
                            >
                              +{row.roomType.ratePlans.length - 1}
                            </button>
                          ) : null}
                        </>
                      ) : (
                        <>
                          <span className="truncate-name">{row.ratePlan.title}</span>
                          {row.derived ? (
                            <span className="rounded-full bg-default px-1.5 text-[10px]">
                              {L.derived}
                            </span>
                          ) : null}
                        </>
                      )}
                    </div>
                    {virtualCols.map((col) => {
                      const date = dates[col.index]!;
                      const c = col.index;
                      const inSelection = inRects(r, c);
                      const focused = focus?.r === r && focus.c === c;
                      const block = rowBlocks.find((b) => covers(b, date));
                      const common = `absolute border-b border-default text-center ${isWeekend(date) ? "bg-default/70" : ""} ${inSelection ? "!bg-accent-soft/60 outline-2 -outline-offset-2 outline-accent" : ""} ${focused ? "ring-2 ring-inset ring-accent" : ""}`;
                      const style = {
                        insetInlineStart: labelW + col.start,
                        width: colW,
                        height: h,
                      };
                      const aria = {
                        role: "gridcell",
                        id: cellId(r, c),
                        "aria-colindex": c + 2,
                        "aria-selected": inSelection,
                      } as const;
                      const down = (e: React.MouseEvent) => {
                        if (e.button !== 0) return;
                        e.preventDefault();
                        dragging.current = true;
                        setFirstDrag(!panelOpen);
                        if (e.metaKey || e.ctrlKey)
                          setExtra((x) => (current ? [...x, current] : x));
                        else if (!e.shiftKey) setExtra([]);
                        setFocus({ r, c });
                        setAnchor(e.shiftKey ? (anchor ?? focus) : { r, c });
                        setIsEditing(false);
                        setBulk({});
                        setHover(null);
                        parentRef.current?.focus();
                      };
                      const enter = (e: React.MouseEvent) => {
                        if (dragging.current) {
                          setFocus({ r, c });
                          return;
                        }
                        if (hoverTimer.current) clearTimeout(hoverTimer.current);
                        if (row.kind !== "rate_plan" || menu) return;
                        const night = e.currentTarget;
                        hoverTimer.current = setTimeout(() => openCard(r, c, night), 450);
                      };
                      const staysHere = rowStays.filter((st) => covers(st, date));
                      const takenHere = rowTaken.filter((x) => covers(x, date));
                      const stayName =
                        [
                          staysHere.length + takenHere.length > 1 ? L.doubleBooking : null,
                          ...staysHere.map(
                            (st) => `${st.guest || L.guest} · ${channelName(st.otaName)}`,
                          ),
                          ...takenHere.map((x) => takenWords(x, L, locale)),
                        ]
                          .filter(Boolean)
                          .join(" · ") || null;
                      if (row.kind === "property") {
                        return (
                          <div
                            key={col.key}
                            {...aria}
                            aria-label={`${rowName} · ${dayNames[c]!}`}
                            className={common}
                            style={style}
                            onMouseDown={down}
                            onMouseEnter={enter}
                            onContextMenu={(e) => openMenu(e, r, c)}
                          />
                        );
                      }
                      if (row.kind === "room_type") {
                        const av = cellOn(row.roomType.cells, date);
                        const label = [
                          rowName,
                          dayNames[c],
                          av ? fmt(L.left, { n: av[1] }) : null,
                          block
                            ? (L[`block_${block.reason}` as keyof CalendarLabels] ?? L.blocked)
                            : null,
                          stayName,
                          inSelection ? L.selected : null,
                        ];
                        return (
                          <div
                            key={col.key}
                            {...aria}
                            aria-label={label.filter(Boolean).join(" · ")}
                            className={`${common} flex flex-col items-center justify-center text-[11px] ${av && av[1] < 0 ? "bg-danger-soft text-danger" : ""}`}
                            style={{ ...style, ...(block ? { backgroundImage: HATCH } : {}) }}
                            onMouseDown={down}
                            onMouseEnter={enter}
                            onContextMenu={(e) => openMenu(e, r, c)}
                          >
                            {av ? (
                              <span
                                className={av[1] <= 0 ? "font-semibold text-danger" : "text-muted"}
                              >
                                {fmt(L.left, { n: av[1] })}
                              </span>
                            ) : null}
                            {bars.get(c)}
                          </div>
                        );
                      }
                      const cell = cellOn(row.ratePlan.cells, date);
                      const ed = focused && isEditing;
                      const v = cell?.[1];
                      const av = row.hero ? cellOn(row.roomType.cells, date) : undefined;
                      const multi = row.hero && row.roomType.countOfRooms > 1;
                      const blocked = v?.stopSell === true;
                      const hatched = !multi && (blocked || block !== undefined);
                      const note = row.property.notes[`${row.ratePlan.id}|${date}`];
                      const ruled = v ? ruleMove(v, cell![4]) : null;
                      const booked = !multi && av !== undefined && av[1] <= 0 && !block;
                      const underBar = staysHere.length + takenHere.length > 0;
                      const gap = hatched || booked ? undefined : gaps?.get(c);
                      const blockWord = block
                        ? (L[`block_${block.reason}` as keyof CalendarLabels] ?? L.blocked)
                        : L.blocked;
                      // "Sea View · Standard · Tue 24 Dec · €120 · Sent · Note: owner's cousin"
                      const label = [
                        rowName,
                        dayNames[c],
                        hatched
                          ? blockWord
                          : v?.rate === undefined
                            ? null
                            : moneyText(v.rate, row.property.currency, locale),
                        multi && av ? fmt(L.left, { n: av[1] }) : booked ? L.booked : null,
                        stayName,
                        gap ? plural(L.gapNote, { n: gap }, locale) : null,
                        hatched || booked ? null : ruleMoveWords(ruled, L),
                        cell ? syncWord(cell[2], L) : null,
                        note ? fmt(L.noteLabel, { note }) : null,
                        inSelection ? L.selected : null,
                      ];
                      return (
                        <div
                          key={col.key}
                          {...aria}
                          aria-label={label.filter(Boolean).join(" · ")}
                          aria-readonly={row.derived || undefined}
                          aria-describedby={focused && cardId ? cardId : undefined}
                          className={`${common} flex flex-col items-center justify-center gap-0.5 px-1 ${row.derived ? "text-muted" : ""}`}
                          style={{ ...style, ...(hatched ? { backgroundImage: HATCH } : {}) }}
                          onMouseDown={down}
                          onMouseEnter={enter}
                          onContextMenu={(e) => openMenu(e, r, c)}
                          onDoubleClick={() => {
                            if (!row.derived) {
                              setEditing(
                                priceInput(cell?.[1].rate ?? 0, row.property.currency, locale),
                              );
                              setIsEditing(true);
                            }
                          }}
                          data-testid={focused ? "focused-cell" : undefined}
                          data-state={cell?.[2]}
                          data-cell={`${row.ratePlan.id}:${date}`}
                          title={note ?? (gap ? plural(L.gapNote, { n: gap }, locale) : undefined)}
                        >
                          {ed ? (
                            <input
                              autoFocus
                              aria-label={`${L.pricePerNight} · ${rowName} · ${dayNames[c]!}`}
                              inputMode="decimal"
                              className="w-full border-0 bg-surface p-0 text-center text-[13px] font-semibold outline-none"
                              value={editing}
                              onChange={(e) => setEditing(e.target.value)}
                              onBlur={() => void commitEdit()}
                              data-testid="cell-editor"
                            />
                          ) : underBar ? null : hatched ? (
                            <>
                              <span className="font-semibold text-muted">—</span>
                              <span className="text-[10px] text-muted">{blockWord}</span>
                            </>
                          ) : (
                            <>
                              <span
                                className={`font-semibold tabular-nums ${inSelection ? "text-accent" : ""}`}
                              >
                                {v?.rate === undefined
                                  ? "—"
                                  : priceFigure(v.rate, row.property.currency, locale)}
                              </span>
                              {multi && av ? (
                                <span
                                  className={`flex items-center gap-1 text-[10px] ${av[1] <= 0 ? "font-semibold text-danger" : "text-muted"}`}
                                >
                                  {fmt(L.left, { n: av[1] })}
                                  {ruled ? <RuleMark move={ruled} /> : null}
                                </span>
                              ) : booked ? (
                                <span className="text-[10px] text-muted">{L.booked}</span>
                              ) : cell ? (
                                <span className="flex items-center gap-1">
                                  <SyncMark state={cell[2]} />
                                  {gap ? (
                                    <span
                                      className="rounded-sm bg-warning-soft px-1 text-[10px] leading-3.5 font-semibold text-warning-soft-foreground"
                                      data-testid="gap-night"
                                    >
                                      {L.gap}
                                    </span>
                                  ) : ruled ? (
                                    <RuleMark move={ruled} />
                                  ) : null}
                                  {note ? <NoteMark /> : null}
                                </span>
                              ) : null}
                            </>
                          )}
                          {bars.get(c)}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
          <ul className="flex flex-wrap gap-4 px-0.5 py-1 text-xs text-muted" aria-label={L.legend}>
            {(["synced", "pending", "in_flight", "failed", "conflicted"] as const).map((s) => (
              <li key={s} className="flex items-center gap-1.5">
                <SyncMark state={s} />
                {s === "synced" ? L.legendSynced : syncWord(s, L)}
              </li>
            ))}
            <li className="flex items-center gap-1.5">
              <span
                className="h-3 w-4 rounded-sm border border-border-control"
                style={{ backgroundImage: HATCH_SWATCH }}
                aria-hidden="true"
              />
              {L.blocked}
            </li>
            {books.taken.length > 0 ? (
              <li className="flex items-center gap-1.5">
                <span
                  className="h-3 w-5 rounded-full border border-dashed border-border-control"
                  style={{ backgroundImage: HATCH_SWATCH }}
                  aria-hidden="true"
                />
                {L.legendTaken}
              </li>
            ) : null}
            <li className="flex items-center gap-1.5">
              <NoteMark />
              {L.privateNote}
            </li>
            {rulesOn
              ? (
                  [
                    ["raised", L.legendRaised],
                    ["lowered", L.legendLowered],
                    ["kept", L.legendKept],
                  ] as const
                ).map(([move, words]) => (
                  <li key={move} className="flex items-center gap-1.5">
                    <RuleMark move={move} />
                    {words}
                  </li>
                ))
              : null}
          </ul>
          <section
            id="shortcuts"
            tabIndex={-1}
            aria-label={L.shortcuts}
            className="rounded-card border border-border bg-surface px-[18px] py-3.5 outline-none focus-visible:ring-2 focus-visible:ring-accent"
            data-testid="calendar-tips-sheet"
          >
            <h2 className="font-sans text-sm font-bold">{L.tipsTitle}</h2>
            <ul className="mt-2.5 grid gap-x-5 gap-y-2 text-[13px] sm:grid-cols-2">
              {[
                L.trickDrag,
                L.trickType,
                L.trickMenu,
                L.trickHeader,
                L.trickKeys,
                L.trickCopy,
                ...(rulesOn ? [L.trickKeep] : []),
              ].map((t) => (
                <li key={t}>{rich(t)}</li>
              ))}
            </ul>
          </section>
        </div>
        {panelOpen && current ? (
          <SelectionPanel
            key={rects
              .map((s) => `${String(s.r1)}-${String(s.r2)}-${String(s.c1)}-${String(s.c2)}`)
              .join("|")}
            L={L}
            nights={nightsCount}
            dates={selectedDates}
            rangeLabel={rangeLabel(selectedDates[0]!, selectedDates.at(-1)!)}
            plans={selectedPlans}
            cells={selected}
            data={data}
            derivedOnly={derivedOnly}
            bulk={bulk}
            onClose={() => {
              clearSelection();
              // the panel leaves the page: the keyboard goes back to the nights, not to the top
              parentRef.current?.focus({ preventScroll: true });
            }}
            onSave={async (s) => {
              const targets: Target[] = [];
              const plansFor = (p: GridProperty) =>
                p.roomTypes.flatMap((rt) =>
                  rt.ratePlans.filter((rp) => rp.parentRatePlanId === null),
                );
              if (s.scope === "selection")
                for (const t of selected)
                  targets.push({
                    property: t.row.property,
                    ratePlan: t.row.ratePlan,
                    cell: t.cell,
                  });
              else {
                const props =
                  s.scope === "all" ? data : [...new Set(selectedPlans.map((p) => p.property))];
                for (const p of props)
                  for (const rp of plansFor(p))
                    for (const d of selectedDates) {
                      const cell = cellOn(rp.cells, d);
                      if (cell) targets.push({ property: p, ratePlan: rp, cell });
                    }
              }
              const list: Array<{ t: Target; kind: "rates" | "restrictions"; values: Values }> = [];
              for (const t of targets) {
                if (s.rate !== undefined && t.cell[1].rate !== s.rate)
                  list.push({ t, kind: "rates", values: { rate: s.rate } });
                const rv = s.restrictions(t.cell[0], t.cell[1]);
                if (rv) list.push({ t, kind: "restrictions", values: rv });
              }
              const ops = await writeTargets(list);
              if (!ops) return;
              const kept = s.keep === null ? [] : await keepPrices(targets, s.keep);
              if (!kept) return;
              if (s.note !== null) {
                const byProp = new Map<
                  string,
                  Array<{ ratePlanId: string; date: string; body: string }>
                >();
                for (const t of targets)
                  byProp.set(t.property.id, [
                    ...(byProp.get(t.property.id) ?? []),
                    { ratePlanId: t.ratePlan.id, date: t.cell[0], body: s.note },
                  ]);
                for (const [pid, notes] of byProp)
                  await saveNightNotesAction({ propertyId: pid, notes });
                await load();
              }
              const said = savedMessage(targets);
              if (ops.length > 0 || (s.keep && kept.length > 0))
                saidWithUndo(said, { ops, kept: s.keep ? kept : [] });
              else setMessage(said);
            }}
            onPreviewPercent={(pct) =>
              void runBulk(true, [
                { op: "adjust_rate_percent", basisPoints: Math.round(pct * 100) },
              ])
            }
            onApply={() => void runBulk(false, bulk.ops ?? [])}
            onCancelPreview={() => setBulk({})}
          />
        ) : null}
      </div>

      {/* both live regions stay mounted and only their text changes, so a screen reader
          hears every toast; an error interrupts (alert), the rest waits its turn (status) */}
      {(["status", "alert"] as const).map((role) => (
        <div
          key={role}
          role={role}
          className="fixed bottom-[calc(env(safe-area-inset-bottom)+4.5rem)] left-1/2 z-40 max-w-[calc(100vw-32px)] -translate-x-1/2 lg:bottom-6 lg:translate-x-0 ltr:lg:left-[268px] rtl:lg:right-[268px] rtl:lg:left-auto"
        >
          {toast && toast.error === (role === "alert") ? (
            <div
              className="inline-flex items-center gap-3 rounded-xl bg-foreground px-3.5 py-2.5 text-[13px] text-background shadow-float"
              data-testid="calendar-toast"
            >
              <span
                className={`size-2 shrink-0 rounded-full ${toast.error ? "bg-red-400" : "bg-emerald-400"}`}
                aria-hidden="true"
              />
              <span>{toast.text}</span>
              {toast.undo && undoStack.length > 0 ? (
                <button
                  type="button"
                  className="inline-flex min-h-6 items-center font-bold text-teal-300 hover:underline pointer-coarse:min-h-11"
                  onClick={() => void undo()}
                >
                  {L.undo}
                </button>
              ) : null}
              {toast.undo && undoStack.length > 0 ? <Kbd>⌘Z</Kbd> : null}
              <button
                type="button"
                aria-label={L.dismiss}
                className="ms-1 inline-grid size-6 shrink-0 place-items-center rounded-full text-background/70 hover:text-background pointer-coarse:size-11"
                onClick={() => setMessage("")}
              >
                <span aria-hidden="true">✕</span>
              </button>
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

const withPin = ([date, values, state, version, rules]: RateCell, pinned: boolean): RateCell => [
  date,
  values,
  state,
  version,
  { base: {}, steps: [], ...rules, pinned },
];

/** What follows the pointer while a stay is dragged: who, and what letting go would do. */
function DragGhost({
  L,
  stay,
  x,
  y,
  to,
  fits,
  locale,
}: {
  L: CalendarLabels;
  stay: Stay;
  x: number;
  y: number;
  to: { rt: GridRoomType; place: string } | null;
  fits: (rt: GridRoomType, stay: Stay) => boolean;
  locale: string;
}) {
  const free = to ? fits(to.rt, stay) : null;
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed z-50 max-w-72 rounded-xl bg-foreground px-3.5 py-2.5 text-xs text-background shadow-float"
      style={{ left: x + 14, top: y + 12 }}
      data-testid="drag-ghost"
    >
      <p className="truncate font-semibold">
        <bdi>{stay.guest || L.guest}</bdi> · {stayDates(stay.from, stay.to, locale)}
      </p>
      <p className={free === false ? "text-red-300" : free ? "text-teal-300" : "opacity-80"}>
        {to ? fmt(free ? L.moveTo : L.moveNotFree, { place: to.place }) : L.moveHint}
      </p>
    </div>
  );
}

/** Restriction values in words, for the conflict prompt. */
function describe(v: Values, data: GridProperty[], L: CalendarLabels, locale: string): string {
  const cur = data[0]?.currency ?? "EUR";
  return [
    v.rate !== undefined ? moneyText(v.rate, cur, locale) : "",
    v.stopSell ? L.blocked : "",
    v.minStay ? `${L.minStay}: ${plural(L.nights, { n: v.minStay }, locale)}` : "",
  ]
    .filter(Boolean)
    .join(", ");
}

function ListingLabel({
  property,
  subtitle,
}: {
  property: GridProperty;
  subtitle: Array<string | null | undefined>;
}) {
  return (
    <>
      <ListingThumb property={property} />
      <span className="min-w-0">
        <strong className="truncate-name block text-[13px]">{property.title}</strong>
        <span className="block truncate text-[11px] font-normal text-muted">
          {subtitle.filter(Boolean).join(" · ")}
        </span>
      </span>
    </>
  );
}
