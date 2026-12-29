"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import Link from "@/components/link";
import { elementScroll, useVirtualizer } from "@tanstack/react-virtual";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import type { RoomMove } from "@pms/core";
import { type CalendarLabels } from "@/components/calendar-labels";
import {
  addDays,
  cellOn,
  covers,
  fmt,
  HATCH,
  Kbd,
  keptWhy,
  mondayIndex,
  NoteMark,
  plural,
  rich,
  SyncMark,
  syncWord,
  NOTHING_BOOKED,
  type AvailCell,
  type Block,
  type Elsewhere,
  type GridHoliday,
  type GridProperty,
  type GridRatePlan,
  type Kept,
  type OnTheBooks,
  type RateCell,
  type Stay,
  type SyncState,
  type Values,
} from "@/components/calendar-shared";
import { ListingThumb } from "@/components/listing-thumb";
import { parseAmount } from "@pms/core";
import { priceFigure, priceInput, priceText } from "@/components/calendar-price";
import { Dock, DOCK_W, liftAboveDock } from "@/components/calendar/dock";
import { evaluateDrop, draggedDates } from "@/components/calendar/drop";
import { CalendarHints } from "@/components/calendar/hints";
import { RoomsOnSale } from "@/components/calendar/kept";
import { LinkedCard, whatLinkSays, type OpenLinked } from "@/components/calendar/linked-card";
import {
  asItIsNow,
  canStillMove,
  freeFor,
  gapFix,
  gapsOf,
  hasRooms,
  moveHref,
  roomPlanOf,
  seasonOf,
  tipOn,
  type GridGap,
} from "@/components/calendar/model";
import { NightCard } from "@/components/calendar/night-card";
import {
  goToHistory,
  useHistoryOpen,
  type PutBackAnswer,
} from "@/components/calendar/night-history";
import { useRemembered } from "@/lib/use-remembered";
import { useToday } from "@/lib/use-today";
import { BlockCard, RoomPanel, type OpenBlock } from "@/components/calendar/room-panel";
import {
  blockWords,
  guestWords,
  lanesOf,
  takenWords,
  whoHas,
  type RowBar,
} from "@/components/calendar/row-bars";
import {
  barsOnRow,
  blocksOnRow,
  buildRows,
  byRoomType,
  HEADER_H,
  LABEL_W,
  MIN_COL_W,
  plansOf,
  rowHeight,
  rowName as nameOfRow,
  type PlanRow,
  type Row,
  type UnitRow,
} from "@/components/calendar/rows";
import { SelectionPanel } from "@/components/calendar/selection-panel";
import {
  BlockBar,
  barSpan,
  barTop,
  LinkedBar,
  linkedLook,
  StayBar,
  TakenBar,
  type BarSpan,
} from "@/components/calendar/stay-bar";
import { StayCard } from "@/components/calendar/stay-card";
import type { DatesChanged } from "@/components/calendar/stay-dates";
import { useStayDrag, type StayDrag } from "@/components/calendar/use-stay-drag";
import { channelNameOf } from "@/lib/channels";
import { colon, day as dayLabel, dayMonth, money as moneyText, shortStay } from "@/lib/format";
import { loadStaysAction, saveNightNotesAction } from "@/app/(console)/calendar/calendar.actions";
import {
  applyTipsAction,
  dismissTipsAction,
} from "@/app/(console)/calendar/pricing/pricing.actions";
import {
  assignWaitingAction,
  blockRoomAction,
  moveRoomsAction,
  undoStayAction,
  unblockRoomAction,
} from "@/app/(console)/calendar/rooms.actions";

type Rect = { r1: number; r2: number; c1: number; c2: number };
type Target = { property: GridProperty; ratePlan: GridRatePlan; cell: RateCell };
/** Takes one step back; false when something else changed in between and it no longer can. */
type Undo = () => Promise<boolean>;

/** The id a focused cell answers to, for `aria-activedescendant` (only rendered cells have one). */
const cellId = (r: number, c: number): string => `c-${String(r)}-${String(c)}`;
const isWeekend = (iso: string): boolean => mondayIndex(iso) >= 4 && mondayIndex(iso) <= 5;

/** Someone asked their system for less movement. */
const calm = (): boolean => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A field has the keyboard: the calendar's letter keys stay out of its way. */
const typing = (e: KeyboardEvent | React.KeyboardEvent): boolean => {
  const t = e.target as HTMLElement | null;
  return !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
};

/**
 * Portfolio calendar, strip view (spec 06 §6.2): listings down, nights across, bookings as
 * bars in their channel's colour. Click a night or drag across nights (⌘-click adds another
 * range) and the panel under the strip edits price, open or blocked, stay limits, check-in
 * days and a private note, saved in one press. A room type with several rooms has a row per
 * room (CAL-12): press a booking for its card, carry it to another room, or pull its end to
 * change its dates. Better prices, holidays, seasons and gaps nobody can book are marked on the
 * nights themselves (CAL-11, CAL-13). Keyboard-first (CAL-1), optimistic with a sync dot per
 * night (CAL-3), server-backed undo (CAL-4), conflicts show both values (CAL-5), states resolve
 * over SSE.
 */
export function CalendarGrid({
  start: initialStart,
  days: initialDays,
  propertyId,
  groups,
  properties: allProperties,
  dayHere,
  tips: imports,
  viewSwitch,
  labels: L,
}: {
  start: string;
  days: number;
  propertyId?: string;
  groups: Array<{ id: string; name: string }>;
  properties: Array<{ id: string; title: string }>;
  dayHere: { today: string; zone: string };
  /** Proposals waiting in Pricing import; smart prices come with the nights. */
  tips: Array<{ propertyId: string | null; title: string; link: string }>;
  viewSwitch: ReactNode;
  labels: CalendarLabels;
}) {
  const locale = useLocale();
  const t = useTranslations("stays");
  const tn = useTranslations("nightCard");
  const tp = useTranslations("priceHistory");
  /** A free night that guests cannot book, in words for a screen reader. */
  const keptWords = (av: AvailCell | undefined): string | null => {
    const why = keptWhy(av);
    return why ? tn(`kept.short.${why}`) : null;
  };
  const th = useTranslations("holidays");
  const rtl = locale === "ar";
  const dateLocale = locale === "en" ? "en-GB" : locale;
  const [start, setStart] = useState(initialStart);
  const [days, setDays] = useState(initialDays);
  const [groupId, setGroupId] = useState<string>("");
  const [data, setData] = useState<GridProperty[]>([]);
  const [holidays, setHolidays] = useState<GridHoliday[]>([]);
  const [stays, setStays] = useState<OnTheBooks>(NOTHING_BOOKED);
  const [loadMs, setLoadMs] = useState<number | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [focus, setFocus] = useState<{ r: number; c: number } | null>(null);
  const [anchor, setAnchor] = useState<{ r: number; c: number } | null>(null);
  const [extra, setExtra] = useState<Rect[]>([]);
  const [editing, setEditing] = useState<string>("");
  const [isEditing, setIsEditing] = useState(false);
  const [toast, setToast] = useState<{ text: string; error: boolean } | null>(null);
  /** The toast; a screen reader hears it too, errors at once (role="alert"), the rest politely. */
  const setMessage = useCallback((text: string, error = false) => {
    setToast(text ? { text, error } : null);
  }, []);
  const [conflict, setConflict] = useState<{
    ratePlanId: string;
    date: string;
    mine: Values;
    theirs: Values;
    version: number;
  } | null>(null);
  const [undoStack, setUndoStack] = useState<Undo[]>([]);
  const pushUndo = (u: Undo) => setUndoStack((s) => [...s, u]);
  /** A row for every room of the types that have several; remembered in this browser. */
  const [showRooms, setShowRooms] = useRemembered("pms.calendar.rooms", true);
  const [, setHistoryOpen] = useHistoryOpen();
  /** The stay whose card is open, and the dates a drag proposed for it. */
  const [openStay, setOpenStay] = useState<{
    stay: Stay;
    dates?: { from: string; to: string; unitId?: string | undefined };
  } | null>(null);
  const [openBlock, setOpenBlock] = useState<OpenBlock | null>(null);
  const [openLinked, setOpenLinked] = useState<OpenLinked | null>(null);
  /** Counts what changed the selected nights from outside the panel, so it starts from them. */
  const [panelRev, setPanelRev] = useState(0);
  const [working, setWorking] = useState(false);
  const [bulk, setBulk] = useState<{
    preview?: { cellCount: number; warnings: string[]; blocked: string[] };
    /** The operation the preview was computed for; Apply re-runs exactly it (BULK-1). */
    ops?: unknown[];
  }>({});
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  /** The night card: under the pointer after a pause, or beside the cell the keyboard is on. */
  /** The grid was reached with the keyboard, not the pointer: only then is its focus ring drawn. */
  const [keyed, setKeyed] = useState(false);
  const byPointer = useRef(false);
  const [hover, setHover] = useState<{
    r: number;
    c: number;
    x: number;
    y: number;
    keyboard?: boolean;
  } | null>(null);
  /** The strip of suggestions: open while there are some, until it is closed. */
  const [hintsOpen, setHintsOpen] = useState<boolean | null>(null);
  const [clip, setClip] = useState<number | null>(null);
  const [width, setWidth] = useState(1100);
  const [maxH, setMaxH] = useState(640);
  /** The panel floats beside the grid from here up; below, it comes from the bottom. */
  const [wide, setWide] = useState(true);
  const dragging = useRef(false);
  /** A selection is still being drawn: the panel waits, or it would cover the nights ahead. */
  const [drawing, setDrawing] = useState(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const parentRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const dates = useMemo(
    () => Array.from({ length: days }, (_, i) => addDays(start, i)),
    [start, days],
  );
  const dateIndex = useMemo(() => new Map(dates.map((d, i) => [d, i])), [dates]);
  const holidayOn = useMemo(
    () => new Map(holidays.map((h) => [h.date, th.has(h.code) ? th(h.code) : h.code])),
    [holidays, th],
  );
  /** "Tue 24 Dec" per column, for the header's and the cells' accessible names. */
  const dayNames = useMemo(() => dates.map((d) => dayLabel(d, locale)), [dates, locale]);
  const end = dates[dates.length - 1] ?? start;
  const today = useToday(dayHere);
  // in a hand, the names give way to the nights
  const narrow = width < 600;
  const labelW = narrow ? 118 : LABEL_W;
  const colW = Math.max(MIN_COL_W, Math.floor((width - labelW - 2) / days));

  // the strip fills the width it is given; the page never scrolls sideways on 14 nights
  useLayoutEffect(() => {
    const el = parentRef.current;
    if (!el) return;
    const measure = () => {
      setWidth(el.clientWidth);
      setMaxH(Math.max(320, Math.round(window.innerHeight * 0.72)));
      setWide(window.innerWidth >= 1024);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const loadStays = useCallback(
    // the bars need booking:read; without it the strip still shows prices and availability
    (propertyIds: string[]) =>
      loadStaysAction({ from: start, to: end, propertyIds })
        .then(setStays)
        .catch(() => setStays(NOTHING_BOOKED)),
    [start, end],
  );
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
    const body = (await res.json()) as { properties: GridProperty[]; holidays?: GridHoliday[] };
    setData(body.properties);
    setHolidays(body.holidays ?? []);
    setLoadMs(Math.round(performance.now() - t0));
    await loadStays(body.properties.map((p) => p.id));
  }, [start, end, propertyId, groupId, L.loadFailed, setMessage, loadStays]);
  useEffect(() => {
    void load();
  }, [load]);

  // a drag ends wherever the mouse goes up
  useEffect(() => {
    const up = () => {
      dragging.current = false;
      setDrawing(false);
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
    let soon: ReturnType<typeof setTimeout> | undefined;
    es.addEventListener("cells", (ev) => {
      const changes = JSON.parse((ev as MessageEvent<string>).data) as Array<{
        kind: "rate" | "availability";
        id: string;
        date: string;
        state: SyncState;
        version: number;
        value: unknown;
        kept?: Kept;
      }>;
      // free rooms change because a stay or a block did: its bar appears without a reload
      if (changes.some((c) => c.kind === "availability")) {
        clearTimeout(soon);
        soon = setTimeout(() => void loadStays(streamIds.split(",")), 600);
      }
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
        next: (ch: (typeof changes)[number]) => C,
      ): C[] =>
        !m
          ? cells
          : cells.map((c) => {
              const ch = m.get(c[0]);
              return ch ? next(ch) : c;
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
                    ]),
                  }
                : rp;
            });
            if (!av && plans.every((rp, i) => rp === rt.ratePlans[i])) return rt;
            changed = true;
            const cells = patch<AvailCell>(rt.cells, av, (ch) => {
              const night = [ch.date, Number(ch.value), ch.state, ch.version] as const;
              return ch.kept ? [...night, ch.kept] : [...night];
            });
            return { ...rt, cells, ratePlans: plans };
          });
          return changed ? { ...p, roomTypes } : p;
        }),
      );
    });
    return () => {
      clearTimeout(soon);
      es.close();
    };
  }, [streamIds, loadStays]);

  const rows = useMemo(
    () => buildRows(data, stays, { collapsed, expanded, rooms: showRooms }),
    [data, stays, collapsed, expanded, showRooms],
  );
  /** The bars of every row that has any: a row is as high as those that share a night need. */
  const bars = useMemo(() => {
    const on = {
      stays: byRoomType(stays.stays),
      elsewhere: byRoomType(stays.elsewhere),
      taken: byRoomType(stays.taken),
    };
    const out = new Map<string, readonly RowBar[]>();
    for (const row of rows) {
      const here = barsOnRow(row, on);
      if (here.length > 0) out.set(row.key, here);
    }
    return out;
  }, [rows, stays]);
  const barsOf = (row: Row | undefined): readonly RowBar[] => bars.get(row?.key ?? "") ?? [];
  const heightOf = (row: Row | undefined): number => rowHeight(row, lanesOf(barsOf(row)));
  // rows come and go (a room opens, a stay gets its room): the selection stays on the listings
  // it was made on, or ends with them
  const [rowsSeen, setRowsSeen] = useState(rows);
  if (rowsSeen !== rows) {
    setRowsSeen(rows);
    if (focus && rowsSeen.some((r, i) => r.key !== rows[i]?.key)) {
      const at = new Map(rows.map((r, i) => [r.key, i]));
      const to = (r: number) => at.get(rowsSeen[r]?.key ?? "") ?? -1;
      const nextFocus = { r: to(focus.r), c: focus.c };
      const nextAnchor = anchor && { r: to(anchor.r), c: anchor.c };
      const nextExtra = extra.map((x) => ({ ...x, r1: to(x.r1), r2: to(x.r2) }));
      const lost = [nextFocus.r, nextAnchor?.r ?? 0, ...nextExtra.flatMap((x) => [x.r1, x.r2])];
      if (lost.includes(-1)) {
        setFocus(null);
        setAnchor(null);
        setExtra([]);
      } else {
        setFocus(nextFocus);
        setAnchor(nextAnchor);
        setExtra(nextExtra);
      }
    }
  }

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
  /** The nights of every rate under the selection; one that follows another is there to look at. */
  const picked = useMemo(() => {
    const out: Array<{ row: PlanRow; cell: RateCell }> = [];
    const seen = new Set<string>();
    for (const sel of rects)
      for (let r = sel.r1; r <= sel.r2; r++) {
        const row = rows[r];
        if (row?.kind !== "rate_plan") continue;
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
  const selected = useMemo(() => picked.filter((x) => !x.row.derived), [picked]);
  const selectedPlans = useMemo(() => plansOf(selected), [selected]);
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

  /** Rooms picked on their own rows: they are booked or blocked, not priced. */
  const selectedRooms = useMemo(() => {
    if (selected.length > 0) return [];
    const out = new Map<string, UnitRow>();
    for (const sel of rects)
      for (let r = sel.r1; r <= sel.r2; r++) {
        const row = rows[r];
        if (row?.kind === "unit") out.set(row.unit.id, row);
      }
    return [...out.values()];
  }, [rects, rows, selected.length]);

  const panelOpen =
    rects.length > 0 && (selected.length > 0 || derivedOnly || selectedRooms.length > 0);
  const docked = panelOpen && !drawing;
  const dockRoom = docked && wide ? DOCK_W : 0;
  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (i) => heightOf(rows[i]),
    getItemKey: (i) => rows[i]?.key ?? i,
    overscan: 8,
  });
  const colVirtualizer = useVirtualizer({
    horizontal: true,
    count: dates.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => colW,
    overscan: 4,
    isRtl: rtl,
    // the library reads a right-to-left scroll with its sign turned round, but writes it as it is
    scrollToFn: (offset, options, instance) =>
      elementScroll(rtl ? -offset : offset, options, instance),
    // nights under the row labels at one end, or under the panel at the other, are not "in view"
    scrollPaddingEnd: labelW + dockRoom,
  });
  useEffect(() => {
    colVirtualizer.measure();
  }, [colW, colVirtualizer]);
  // the panel comes up over the end of the grid: bring the nights it is about out from under it
  const lastPicked = current?.c2;
  const lastRow = current?.r2;
  useEffect(() => {
    if (!docked || lastPicked === undefined || lastRow === undefined) return;
    const behavior = calm() ? "auto" : "smooth";
    colVirtualizer.scrollToIndex(lastPicked, { behavior });
    liftAboveDock(document.getElementById(cellId(lastRow, lastPicked)));
  }, [docked, lastPicked, lastRow, colVirtualizer]);

  const blocksByRoomType = useMemo(() => byRoomType<Block>(stays.blocks), [stays]);
  const openThere = (x: Elsewhere | Block) => {
    setHover(null);
    setOpenLinked(whatLinkSays(data, x));
  };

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
                    c[0] !== date ? c : [c[0], { ...c[1], ...values }, state, version ?? c[3]],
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
  const joinList = (xs: string[]): string =>
    xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")}${L.and}${xs.at(-1)!}`;
  const savedMessage = (nights: number, props: GridProperty[]): string => {
    const head = plural(L.savedNights, { n: nights }, locale);
    const chans = channelsOf(props);
    return chans.length > 0 ? `${head} · ${fmt(L.sentTo, { channels: joinList(chans) })}` : head;
  };

  /**
   * Write edits grouped by property and kind; one undo entry covers the whole save, so
   * ⌘Z puts back everything a press of Save changed.
   */
  const writeTargets = async (
    list: Array<{ t: Target; kind: "rates" | "restrictions"; values: Values }>,
  ): Promise<boolean> => {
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
    const ids: Array<{ id: string; propertyId: string }> = [];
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
      if (id) ids.push({ id, propertyId: pid });
    }
    if (ids.length > 0) pushUndo(undoPrices(ids));
    return true;
  };
  /** Prices go back through the server, newest write first (CAL-4). */
  const undoPrices =
    (ids: ReadonlyArray<{ id: string; propertyId: string }>): Undo =>
    async () => {
      for (const u of [...ids].reverse()) {
        const res = await fetch(
          `/api/v1/ari/bulk/${u.id}/undo?propertyId=${encodeURIComponent(u.propertyId)}`,
          { method: "POST" },
        );
        if (!res.ok) return false;
      }
      await load();
      return true;
    };

  /** Write the same values to every selected night (keys, menu, paste). */
  const writeSelection = async (kind: "rates" | "restrictions", values: Values) => {
    const ok = await writeTargets(
      selected.map(({ row, cell }) => ({
        t: { property: row.property, ratePlan: row.ratePlan, cell },
        kind,
        values,
      })),
    );
    if (ok)
      setMessage(
        savedMessage(new Set(selected.map((s) => s.cell[0])).size, [
          ...new Set(selected.map((s) => s.row.property)),
        ]),
      );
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
      const ok = await writeTargets([
        {
          t: { property: row.property, ratePlan: row.ratePlan, cell },
          kind: "rates",
          values: { rate: n },
        },
      ]);
      if (ok) setMessage(savedMessage(1, [row.property]));
    }
  };

  const undo = async () => {
    const last = undoStack.at(-1);
    if (!last || working) return;
    setWorking(true);
    const done = await last().catch(() => null);
    setWorking(false);
    // no answer: the step is still there to try again; refused: it can never be taken back
    if (done === null) return setMessage(L.editFailed, true);
    setUndoStack((s) => s.slice(0, -1));
    setPanelRev((n) => n + 1);
    setMessage(done ? L.undone : t("undoLost"), !done);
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
      horizonEnd: addDays(start, 730),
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
      if (r.id) pushUndo(undoPrices([{ id: r.id, propertyId: pid }]));
      setMessage(plural(L.applied, { n: r.cellCount }, locale));
      await load();
    }
  };

  // ---- better prices and gaps ------------------------------------------------------------
  const planIds = data.flatMap((p) => p.roomTypes.flatMap((rt) => rt.ratePlans.map((rp) => rp.id)));
  const { tipCount, gains, smartOff } = useMemo(() => {
    let n = 0;
    let on = false;
    const byCurrency = new Map<string, number>();
    for (const p of data)
      for (const rt of p.roomTypes)
        for (const rp of rt.ratePlans) {
          on ||= rp.smart !== "off";
          for (const [date, price] of rp.tips) {
            n += 1;
            const now = cellOn(rp.cells, date)?.[1].rate ?? price;
            byCurrency.set(p.currency, (byCurrency.get(p.currency) ?? 0) + price - now);
          }
        }
    return {
      tipCount: n,
      gains: [...byCurrency].map(([currency, minor]) => ({ currency, minor })),
      smartOff: !on,
    };
  }, [data]);
  const gaps = useMemo<GridGap[]>(
    () =>
      data.flatMap((p) =>
        p.roomTypes.flatMap((rt) =>
          rt.ratePlans.flatMap((plan) => gapsOf(p, rt, plan, stays.blocks, dates, today)),
        ),
      ),
    [data, stays.blocks, dates, today],
  );
  const gapOn = (plan: GridRatePlan, date: string): GridGap | undefined =>
    gaps.find((g) => g.ratePlan.id === plan.id && g.from <= date && date <= g.to);

  /** Take better prices: every one on screen, or those of some nights (CAL-11). */
  const takeTips = async (only?: { ratePlanIds: string[]; dates: string[] }) => {
    if (working) return;
    setWorking(true);
    const r = await applyTipsAction(only ?? { ratePlanIds: planIds, from: start, to: end }).catch(
      () => null,
    );
    setWorking(false);
    if (!r) return setMessage(L.editFailed, true);
    if (r.undo.length > 0) pushUndo(undoPrices(r.undo));
    await load();
    setPanelRev((n) => n + 1);
    setMessage(tn("tips.applied", { n: r.nights }));
  };
  /** The selected nights that have a better price waiting, by rate plan. */
  const selectedTips = selected.filter((x) => tipOn(x.row.ratePlan, x.cell[0]));
  const takeSelectedTips = async () => {
    if (selectedTips.length === 0) return;
    await takeTips({
      ratePlanIds: [...new Set(selectedTips.map((x) => x.row.ratePlan.id))],
      dates: [...new Set(selectedTips.map((x) => x.cell[0]))],
    });
  };
  const dismissSelectedTips = async () => {
    const byPlan = new Map<string, string[]>();
    for (const x of selectedTips)
      byPlan.set(x.row.ratePlan.id, [...(byPlan.get(x.row.ratePlan.id) ?? []), x.cell[0]]);
    const ok = await Promise.all(
      [...byPlan].map(([ratePlanId, ds]) => dismissTipsAction({ ratePlanId, dates: ds })),
    )
      .then(() => true)
      .catch(() => false);
    if (!ok) return setMessage(L.editFailed, true);
    await load();
    setPanelRev((n) => n + 1);
    setMessage(tn("tips.dismissed"));
  };
  /** A price went back from the history of its night: like any other change, with its undo. */
  const putBack = async (r: PutBackAnswer) => {
    if (r.ok && r.undo) pushUndo(undoPrices([r.undo]));
    await load();
    setPanelRev((n) => n + 1);
    setMessage(r.text ?? L.editFailed, !r.ok);
    parentRef.current?.focus({ preventScroll: true });
  };
  /** Bring the minimum stay of every gap on screen down to what fits it (CAL-13). */
  const openGaps = async () => {
    setWorking(true);
    const ok = await writeTargets(
      gaps.flatMap((g) =>
        gapFix(g).map(({ cell, minStay }) => ({
          t: { property: g.property, ratePlan: g.ratePlan, cell },
          kind: "restrictions" as const,
          values: { minStay },
        })),
      ),
    );
    setWorking(false);
    if (ok) setMessage(tn("gapFixed", { n: gaps.length }));
  };

  // ---- stays, rooms and blocks -----------------------------------------------------------
  const reloadStays = () => loadStays(data.map((p) => p.id));
  const undoMoves =
    (pid: string, moves: RoomMove[]): Undo =>
    async () => {
      const r = await moveRoomsAction({ propertyId: pid, moves });
      if (r.ok) await reloadStays();
      return r.ok;
    };
  /** Move stays between rooms: on screen at once, and back if the server says no. */
  const moveStays = async (pid: string, moves: RoomMove[], done: string) => {
    const to = new Map(moves.map((m) => [m.bookingRoomId, m.unitId]));
    setStays((prev) => ({
      ...prev,
      stays: prev.stays.map((s) =>
        to.has(s.bookingRoomId) && !s.gone ? { ...s, unitId: to.get(s.bookingRoomId)! } : s,
      ),
    }));
    const r = await moveRoomsAction({ propertyId: pid, moves }).catch(() => null);
    if (!r?.ok) {
      setMessage(r ? t("refused.unknown") : t("failed"), true);
      await reloadStays();
      return;
    }
    pushUndo(undoMoves(pid, r.undo));
    setMessage(done);
  };
  const datesChanged = async (r: DatesChanged) => {
    setOpenStay(null);
    pushUndo(async () => {
      const back = await undoStayAction(r.undo);
      if (back.ok) await load();
      return back.ok;
    });
    setMessage(r.message);
    await load();
  };
  const giveRooms = async (pid: string) => {
    setWorking(true);
    const r = await assignWaitingAction({ propertyId: pid }).catch(() => null);
    setWorking(false);
    if (!r) return setMessage(t("failed"), true);
    if (r.undo.length > 0) pushUndo(undoMoves(pid, r.undo));
    await reloadStays();
    setMessage(
      [t("assigned", { n: r.assigned }), r.left > 0 ? t("assignedLeft", { n: r.left }) : ""]
        .filter(Boolean)
        .join(" "),
    );
  };
  const plans = useMemo(
    () => new Map(data.map((p) => [p.id, roomPlanOf(p, stays.stays, stays.blocks)])),
    [data, stays],
  );
  const dropOf = (d: StayDrag<Stay>) =>
    evaluateDrop(
      d,
      rows[d.row],
      {
        plan: plans.get(d.item.propertyId)!,
        today,
        fits: (rt, s) => freeFor(rt, s, stays.taken, dates, today),
      },
      t as never,
      locale,
    );
  const stayDrag = useStayDrag<Stay>({
    scroller: parentRef,
    rowAt: (y) =>
      rowVirtualizer.getVirtualItemForOffset(Math.max(0, y - HEADER_H))?.index ?? rows.length - 1,
    colW,
    rtl,
    onDrop: (d) => {
      const drop = dropOf(d);
      if (drop.kind === "refused") setMessage(drop.label, true);
      else if (drop.kind === "elsewhere") router.push(drop.href);
      else if (drop.kind === "rooms") void moveStays(d.item.propertyId, drop.moves, drop.done);
      else if (drop.kind === "dates")
        setOpenStay({
          stay: d.item,
          dates: { from: drop.from, to: drop.to, unitId: drop.unitId },
        });
    },
  });
  const carried = stayDrag.drag;
  const drop = carried ? dropOf(carried) : null;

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
    if (selectedRooms.length === 1) {
      q.set("roomTypeId", selectedRooms[0]!.roomType.id);
      q.set("unitId", selectedRooms[0]!.unit.id);
    }
    router.push(`/reservations/new?${q.toString()}`);
  };
  const focusPanel = (id: string) => {
    setMenu(null);
    requestAnimationFrame(() => document.getElementById(id)?.focus());
  };
  /** "H" and the menu: who or what changed the price of the night the keyboard is on (CAL-8). */
  const openHistory = () => {
    if (!focus || rows[focus.r]?.kind !== "rate_plan") return;
    setMenu(null);
    setAnchor(null);
    setExtra([]);
    setHistoryOpen(true);
    goToHistory();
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
  /** The night card for the cell the keyboard moved to, beside it, so a keyboard sees it too. */
  const showCardFor = (r: number, c: number) => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    if (rows[r]?.kind !== "rate_plan") {
      setHover(null);
      return;
    }
    requestAnimationFrame(() => {
      const rect = document.getElementById(cellId(r, c))?.getBoundingClientRect();
      if (rect)
        setHover({ r, c, x: rtl ? rect.left - 266 : rect.right, y: rect.top, keyboard: true });
    });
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
    // left and right follow the eye: in Arabic the nights run from right to left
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
    } else if (plain && e.key.toLowerCase() === "a") {
      handled();
      await takeSelectedTips();
    } else if (plain && /^[bomrpnh]$/i.test(e.key)) {
      // the same verbs as the right-click menu, one letter each
      const k = e.key.toLowerCase();
      handled();
      if (k === "r") newReservationHere();
      else if (k === "h") openHistory();
      else if (selected.length > 0) {
        if (k === "b") await writeSelection("restrictions", { stopSell: true });
        else if (k === "o") await writeSelection("restrictions", { stopSell: false });
        else if (k === "m") focusPanel("panel-min-stay");
        else if (k === "n") focusPanel("panel-note");
        else focusPanel("panel-price");
      }
    } else if (/^[0-9]$/.test(e.key) || e.key === "Enter") {
      const row = rows[focus.r];
      // Enter on a booked night opens the stay; a digit still sets the night's price
      const bar =
        e.key === "Enter" && row
          ? barsOf(row).find((x) => !x.taken && covers(x, dates[focus.c]!))
          : undefined;
      if (bar?.stay) {
        handled();
        setHover(null);
        setOpenStay({ stay: bar.stay });
      } else if (bar?.there) {
        handled();
        openThere(bar.there);
      } else if (row?.kind === "rate_plan" && !row.derived) {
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
  const monthLabel = new Intl.DateTimeFormat(dateLocale, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${dates[0] ?? start}T00:00:00Z`));
  const rangeLabel = (from: string, to: string): string => shortStay(from, to, locale);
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
  const hoverDate = hover ? dates[hover.c] : undefined;
  const hints = tipCount + gaps.length + imports.length;
  const showHints = hintsOpen ?? hints > 0;
  const anyRooms = data.some((p) => p.roomTypes.some(hasRooms));
  const holidaysInView = dates.flatMap((d) => {
    const name = holidayOn.get(d);
    return name ? [{ date: d, name }] : [];
  });
  const seasonsInView = [
    ...new Map(
      data.flatMap((p) =>
        p.seasons
          .filter((x) => x.ranges.some((r) => r.from <= end && r.to >= start))
          .map((x) => [x.name, x.colour] as const),
      ),
    ),
  ];
  /** Where a carried stay would land: its row, its first column and its nights. */
  const ghost = (() => {
    if (!carried) return null;
    const { from, to } = draggedDates(carried, rows[carried.row]);
    const day = (iso: string) =>
      Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000);
    const [a, b] = [Math.max(0, day(from)), Math.min(dates.length, day(to))];
    const at = drop?.kind === "none" ? carried.fromRow : carried.row;
    const top = rowVirtualizer.measurementsCache[at]?.start;
    return b > a && top !== undefined
      ? { top: top + HEADER_H, height: heightOf(rows[at]), col: a, nights: b - a }
      : null;
  })();
  /** Whoever sleeps on the night the menu was opened on, and what linked sites say about it. */
  const menuRow = menu && focus ? rows[focus.r] : undefined;
  const menuNight = (focus && dates[focus.c]) ?? "";
  const menuBars = barsOf(menuRow).filter((b) => covers(b, menuNight));
  const menuStays = menuBars.flatMap((b) => b.stay ?? []);
  const menuLinked = [
    ...menuBars.flatMap((b) => b.there ?? []),
    ...(menuRow ? blocksOnRow(menuRow, blocksByRoomType) : []).filter(
      (b) => b.link && covers(b, menuNight),
    ),
  ];
  /** What the right-click menu offers for that night, and for the nights selected. */
  const menuItems = ((): MenuItem[] => {
    const nights = selected.length > 0;
    const write = (stopSell: boolean) => void writeSelection("restrictions", { stopSell });
    return [
      ...menuStays.flatMap((s): MenuItem[] => {
        const who = menuStays.length > 1 ? ` · ${s.guest || t("guest")}` : "";
        return [
          {
            id: "open-stay",
            label: t("open") + who,
            leaves: true,
            run: () =>
              s.gone ? router.push(`/reservations/${s.bookingId}`) : setOpenStay({ stay: s }),
          },
          ...(canStillMove(s, today)
            ? [
                {
                  id: "move-stay",
                  label: t("move") + who,
                  leaves: true,
                  run: () => router.push(moveHref(s)),
                },
              ]
            : []),
        ];
      }),
      ...menuLinked.map((x): MenuItem => ({
        id: "open-linked",
        label: "reason" in x ? blockWords(x, L) : guestWords(x, L),
        leaves: true,
        run: () => openThere(x),
      })),
      ...(nights
        ? [
            {
              id: "price",
              label: L.setPrice,
              key: "P",
              run: () => focusPanel("panel-price"),
              leaves: true,
            },
            { id: "block", label: L.blockNights, key: "B", run: () => write(true) },
            { id: "open", label: L.open, key: "O", run: () => write(false) },
            {
              id: "min",
              label: L.minStayMenu,
              key: "M",
              run: () => focusPanel("panel-min-stay"),
              leaves: true,
            },
            {
              id: "note",
              label: L.addNote,
              key: "N",
              run: () => focusPanel("panel-note"),
              leaves: true,
            },
          ]
        : []),
      { id: "new", label: L.newReservationHere, key: "R", run: newReservationHere, leaves: true },
      ...(nights
        ? [
            { id: "copy", label: L.copyPrice, key: "⌘C", run: copyPrice },
            { id: "paste", label: L.pastePrice, key: "⌘V", run: pastePrice, off: clip === null },
          ]
        : []),
      ...(menuRow?.kind === "rate_plan"
        ? [{ id: "history", label: tp("title"), key: "H", run: openHistory, leaves: true }]
        : []),
    ];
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
          className="h-[34px] max-w-[200px] rounded-full border border-border bg-surface px-3 font-semibold text-muted"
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
        {anyRooms ? (
          <button
            type="button"
            aria-pressed={showRooms}
            onClick={() => setShowRooms(!showRooms)}
            title={t("roomsHint")}
            className={`h-[34px] rounded-full border px-3 font-semibold ${showRooms ? "border-accent bg-accent-soft text-accent-soft-foreground" : "border-border bg-surface text-muted hover:text-foreground"}`}
            data-testid="show-rooms"
          >
            {t("rooms")}
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => setHintsOpen(!showHints)}
          aria-expanded={showHints}
          className={`inline-flex h-[34px] items-center gap-1.5 rounded-full border px-3 font-semibold ${hints > 0 ? "border-amber-300 bg-amber-50 text-warning-soft-foreground dark:bg-warning-soft" : "border-border bg-surface text-muted hover:text-foreground"}`}
          data-testid="price-tips"
        >
          <span aria-hidden="true">✦</span>
          {tipCount > 0 ? tn("tips.button", { n: tipCount }) : L.priceTips}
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

      {showHints ? (
        <CalendarHints
          tips={{ n: tipCount, gains }}
          gaps={gaps.length}
          imports={imports}
          smartOff={smartOff}
          pricingHref="/calendar/pricing"
          busy={working}
          onUseTips={() => void takeTips()}
          onOpenGaps={() => void openGaps()}
          onClose={() => setHintsOpen(false)}
          closeLabel={L.dismiss}
          reviewLabel={L.tipsReview}
        />
      ) : null}

      {conflict ? (
        <div
          className="rounded-xl border border-warning/50 bg-warning-soft p-3 text-sm"
          role="alertdialog"
          data-testid="conflict"
        >
          <p className="font-medium">{L.conflictTitle}</p>
          <p className="text-xs">
            {L.mine + colon(locale) + describe(conflict.mine, data, L, locale)} ·{" "}
            {L.theirs + colon(locale) + describe(conflict.theirs, data, L, locale)}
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

      {/* the ARIA grid pattern: one tab stop, arrows move, the focused night is the active
          descendant; rows and columns not rendered (virtualised) still count in rowcount/colcount */}
      <div className="relative">
        <div
          ref={parentRef}
          role="grid"
          aria-label={fmt(L.gridLabel, { from: dayNames[0] ?? "", to: dayNames.at(-1) ?? "" })}
          aria-rowcount={rows.length + 1}
          aria-colcount={dates.length + 1}
          aria-multiselectable="true"
          aria-activedescendant={activeId}
          className="relative overflow-auto rounded-card border border-border bg-surface text-xs outline-none select-none"
          style={{ height: gridHeight }}
          tabIndex={0}
          onKeyDown={(e) => void onKeyDown(e)}
          // a press focuses the grid, and a browser scrolls what it focuses into view: on a grid
          // taller than the window the night would slide away from under the pointer
          onMouseDownCapture={() => {
            byPointer.current = true;
            parentRef.current?.focus({ preventScroll: true });
            setKeyed(false);
          }}
          onFocus={(e) => {
            if (e.target === e.currentTarget) setKeyed(!byPointer.current);
          }}
          onMouseLeave={dropCardSoon}
          onBlur={(e) => {
            // the keyboard's card goes with the keyboard
            if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
            setHover((h) => (h?.keyboard ? null : h));
            setKeyed(false);
            byPointer.current = false;
          }}
          data-testid="grid-scroller"
        >
          <div
            role="presentation"
            style={{
              height: rowVirtualizer.getTotalSize() + HEADER_H,
              width: colVirtualizer.getTotalSize() + labelW + dockRoom,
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
                const holiday = holidayOn.get(d);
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
                      title={holiday ?? L.selectNightEverywhere}
                      aria-label={[dayNames[col.index], holiday].filter(Boolean).join(" · ")}
                      aria-current={isToday ? "date" : undefined}
                      className={`relative flex size-full flex-col items-center justify-center border-b leading-tight hover:bg-default ${isToday ? "border-b-2 border-accent font-bold text-accent" : "border-border font-medium text-muted"} ${isWeekend(d) && !isToday ? "bg-default" : ""}`}
                    >
                      <span className="text-[10px]">
                        {L.weekdayNames.split(",")[mondayIndex(d)]}
                      </span>
                      <span className="text-xs">{Number(d.slice(8))}</span>
                      {holiday ? (
                        <span
                          aria-hidden="true"
                          className="absolute bottom-1 size-1.5 rounded-full bg-amber-500"
                          data-testid="holiday-mark"
                        />
                      ) : null}
                    </button>
                  </div>
                );
              })}
            </div>
            {virtualRows.map((vr) => {
              const row = rows[vr.index]!;
              const h = heightOf(row);
              const r = vr.index;
              const rowBars = barsOf(row);
              const rowBlocks = blocksOnRow(row, blocksByRoomType);
              /** Which row this is, for every cell's name: listing, then room type and plan. */
              const rowName = nameOfRow(row, { waiting: t("waiting"), linked: L.linkedRow });
              // a bar sits in the first rendered night it covers, so it is in a cell
              const firstCol = virtualCols[0]?.index ?? 0;
              const barsAt = new Map<number, ReactNode[]>();
              const place = (
                x: { from: string; to: string },
                draw: (at: { left: number; width: number; span: BarSpan }) => ReactNode,
              ) => {
                const span = barSpan(x, dates, dateIndex);
                if (!span || span.col + span.nights <= firstCol) return;
                const at = Math.max(span.col, firstCol);
                const node = draw({
                  left: (span.col - at) * colW + 4,
                  width: span.nights * colW - 8,
                  span,
                });
                barsAt.set(at, [...(barsAt.get(at) ?? []), node]);
              };
              const openCard = (x: Stay) => {
                setHover(null);
                setOpenStay({ stay: x });
              };
              for (const b of rowBars) {
                const top = barTop(h, b);
                const double = b.double ? L.doubleBooking : null;
                if (b.stay)
                  place(b, (at) => (
                    <StayBar
                      key={`${b.stay.bookingRoomId}|${b.from}`}
                      stay={b.stay}
                      {...at}
                      top={top}
                      double={double}
                      dimmed={!b.stay.gone && carried?.item.bookingRoomId === b.stay.bookingRoomId}
                      onOpen={openCard}
                      onPick={(e, x, mode) => stayDrag.start(e, x, mode, r)}
                      justDragged={stayDrag.justDragged}
                      onHover={() => setHover(null)}
                    />
                  ));
                else if (b.there) {
                  place(b, (at) => (
                    <LinkedBar
                      key={b.there.id}
                      {...at}
                      top={top}
                      double={double}
                      label={guestWords(b.there, L)}
                      site={b.there.link.site}
                      onOpen={() => openThere(b.there)}
                      onHover={() => setHover(null)}
                    />
                  ));
                } else {
                  const { only } = b.taken;
                  const there = stays.stays.find(
                    (s) => s.bookingRoomId === only?.bookingRoomId && !s.gone,
                  );
                  const guest = stays.elsewhere.find((x) => x.id === only?.entryId);
                  place(b, (at) => (
                    <TakenBar
                      key={`taken|${b.from}`}
                      {...at}
                      top={top}
                      double={double}
                      label={takenWords(b.taken, L, locale)}
                      bookingId={only?.bookingId ?? null}
                      onOpen={there ? () => openCard(there) : guest && (() => openThere(guest))}
                      onHover={() => setHover(null)}
                    />
                  ));
                }
              }
              if (row.kind === "unit" || row.kind === "linked")
                for (const b of rowBlocks)
                  place(b, (at) => (
                    <BlockBar
                      key={b.id}
                      {...at}
                      label={blockWords(b, L)}
                      onOpen={() =>
                        row.kind === "linked"
                          ? openThere(b)
                          : setOpenBlock({
                              propertyId: b.propertyId,
                              blockId: b.id,
                              unitId: b.unitId,
                              room: row.unit.name,
                              from: b.from,
                              to: b.to,
                              reason: b.reason,
                              note: b.note,
                            })
                      }
                    />
                  ));
              return (
                <div
                  key={vr.key}
                  role="row"
                  aria-rowindex={r + 2}
                  className="absolute start-0 flex"
                  style={{ top: vr.start + HEADER_H, height: h, width: "100%" }}
                  data-row-kind={row.kind}
                >
                  <div
                    role="rowheader"
                    aria-colindex={1}
                    className={`sticky start-0 z-10 flex items-center gap-2.5 border-b border-default bg-surface ${narrow ? "px-2.5" : "px-3.5"} ${row.kind === "room_type" ? (narrow ? "" : "ps-6") : (row.kind === "rate_plan" && !row.hero) || row.kind === "unit" || row.kind === "waiting" || row.kind === "linked" ? `${narrow ? "ps-4" : "ps-10"} text-muted` : ""}`}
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
                          narrow={narrow}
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
                        <span className="truncate font-semibold">{row.roomType.title}</span>
                        <span className="text-[11px] text-muted">
                          · {plural(L.rooms, { n: row.roomType.countOfRooms }, locale)}
                        </span>
                      </button>
                    ) : row.kind === "unit" ? (
                      <button
                        type="button"
                        className="flex min-w-0 flex-1 items-center gap-2 text-start"
                        onClick={() => selectRow(r)}
                        title={L.selectWholeRow}
                      >
                        <span className="truncate font-medium text-foreground">
                          {row.unit.name}
                        </span>
                        {row.unit.status === "clean" || row.unit.status === "inspected" ? null : (
                          <span
                            className={`shrink-0 rounded-full px-1.5 text-[10px] font-semibold ${row.unit.status === "dirty" ? "bg-warning-soft text-warning-soft-foreground" : "bg-danger-soft text-danger-soft-foreground"}`}
                          >
                            {t.has(`unit.${row.unit.status}`)
                              ? t(`unit.${row.unit.status}`)
                              : row.unit.status}
                          </span>
                        )}
                      </button>
                    ) : row.kind === "waiting" ? (
                      row.first ? (
                        <>
                          <span className="min-w-0 flex-1 truncate font-semibold text-warning-soft-foreground">
                            {t("waitingRow", { n: row.count })}
                          </span>
                          <button
                            type="button"
                            className="inline-flex min-h-6 shrink-0 items-center rounded-full bg-accent px-2.5 text-[11px] font-bold text-accent-foreground disabled:opacity-60"
                            disabled={working}
                            onClick={() => void giveRooms(row.property.id)}
                            aria-label={`${t("assignAll")} · ${row.property.title}`}
                            title={t("assignAll")}
                            data-testid="assign-all"
                          >
                            {t("assign")}
                          </button>
                        </>
                      ) : null
                    ) : row.kind === "linked" ? (
                      row.first ? (
                        <span className="min-w-0 flex-1 truncate text-muted">{L.linkedRow}</span>
                      ) : null
                    ) : row.hero ? (
                      <>
                        <button
                          type="button"
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-start"
                          onClick={() => selectRow(r)}
                          title={L.selectWholeRow}
                        >
                          <ListingLabel
                            narrow={narrow}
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
                        <span className="truncate">{row.ratePlan.title}</span>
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
                    const style = { insetInlineStart: labelW + col.start, width: colW, height: h };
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
                      if (!panelOpen) setDrawing(true);
                      if (e.metaKey || e.ctrlKey) setExtra((x) => (current ? [...x, current] : x));
                      else if (!e.shiftKey) setExtra([]);
                      setFocus({ r, c });
                      setAnchor(e.shiftKey ? (anchor ?? focus) : { r, c });
                      setIsEditing(false);
                      setBulk({});
                      if (hoverTimer.current) clearTimeout(hoverTimer.current);
                      setHover(null);
                    };
                    const enter = (e: React.MouseEvent) => {
                      if (dragging.current) {
                        setDrawing(true);
                        setFocus({ r, c });
                        return;
                      }
                      if (hoverTimer.current) clearTimeout(hoverTimer.current);
                      if (row.kind !== "rate_plan" || menu) return;
                      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                      hoverTimer.current = setTimeout(
                        () =>
                          setHover({ r, c, x: rtl ? rect.left - 266 : rect.right, y: rect.top }),
                        450,
                      );
                    };
                    const here = rowBars.filter((b) => covers(b, date));
                    const stayName = whoHas(here, L, t("direct"), locale);
                    if (row.kind === "property") {
                      // the whole place: how many rooms are still free, whatever their type
                      const free = row.property.roomTypes.reduce(
                        (n, x) => n + Math.max(0, cellOn(x.cells, date)?.[1] ?? 0),
                        0,
                      );
                      const words = t("freeOf", { n: free });
                      return (
                        <div
                          key={col.key}
                          {...aria}
                          aria-label={`${rowName} · ${dayNames[c]!} · ${words}`}
                          className={`${common} flex items-center justify-center text-[11px] ${free === 0 ? "font-semibold text-danger" : "text-muted"}`}
                          style={style}
                          onMouseDown={down}
                          onMouseEnter={enter}
                          onContextMenu={(e) => openMenu(e, r, c)}
                        >
                          {words}
                        </div>
                      );
                    }
                    if (row.kind === "unit" || row.kind === "waiting" || row.kind === "linked") {
                      const label = [
                        rowName,
                        dayNames[c],
                        stayName,
                        block ? blockWords(block, L) : null,
                        inSelection ? L.selected : null,
                      ];
                      return (
                        <div
                          key={col.key}
                          {...aria}
                          aria-label={label.filter(Boolean).join(" · ")}
                          className={common}
                          style={style}
                          onMouseDown={down}
                          onMouseEnter={enter}
                          onContextMenu={(e) => openMenu(e, r, c)}
                          data-testid={focused ? "focused-cell" : undefined}
                          data-room-night={
                            row.kind === "unit" ? `${row.unit.id}:${date}` : undefined
                          }
                        >
                          {barsAt.get(c)}
                        </div>
                      );
                    }
                    if (row.kind === "room_type") {
                      const av = cellOn(row.roomType.cells, date);
                      const label = [
                        rowName,
                        dayNames[c],
                        av ? fmt(L.left, { n: av[1] }) : null,
                        keptWords(av),
                        block ? blockWords(block, L) : null,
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
                          {av ? <RoomsOnSale cell={av} left={L.left} /> : null}
                          {barsAt.get(c)}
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
                    const booked = !multi && av !== undefined && av[1] <= 0 && !block;
                    const underBar = here.length > 0;
                    const kept = multi || booked ? null : keptWhy(av);
                    const sellable = !row.derived && !underBar && !hatched && !booked;
                    const tip = sellable ? tipOn(row.ratePlan, date) : undefined;
                    const gap = sellable ? gapOn(row.ratePlan, date) : undefined;
                    const season = row.derived ? undefined : seasonOf(row.property, date);
                    const blockWord = block ? blockWords(block, L) : L.blocked;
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
                      keptWords(av),
                      stayName,
                      tip
                        ? tn("smart") +
                          colon(locale) +
                          moneyText(tip[1], row.property.currency, locale)
                        : null,
                      gap ? tn("legendGap") : null,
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
                        title={note}
                      >
                        {season ? (
                          <span
                            aria-hidden="true"
                            className="absolute inset-x-0 top-0 h-[3px]"
                            style={{ background: season.colour }}
                          />
                        ) : null}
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
                            <span className="max-w-full truncate text-[10px] text-muted">
                              {blockWord}
                            </span>
                          </>
                        ) : (
                          <>
                            <span
                              className={`tabular-nums ${kept ? "font-normal text-muted" : "font-semibold"} ${inSelection ? "text-accent" : ""}`}
                            >
                              {v?.rate === undefined
                                ? "—"
                                : priceFigure(v.rate, row.property.currency, locale)}
                            </span>
                            {multi && av ? (
                              <RoomsOnSale cell={av} left={L.left} className="text-[10px]" />
                            ) : booked ? (
                              <span className="text-[10px] text-muted">{L.booked}</span>
                            ) : kept ? (
                              <span
                                className="max-w-full truncate text-[10px] text-muted"
                                data-testid="kept-mark"
                                data-why={kept}
                              >
                                {tn(`kept.short.${kept}`)}
                              </span>
                            ) : null}
                            {booked || !cell ? null : (
                              <span className="flex items-center gap-1 text-[10px] leading-none font-bold text-warning-soft-foreground tabular-nums">
                                {gap ? (
                                  <span data-testid="gap-mark">
                                    {tn("gapMark", { n: v?.minStay ?? 1 })}
                                  </span>
                                ) : tip ? (
                                  <span data-testid="tip-mark">
                                    <span aria-hidden="true">✦</span>
                                    {priceFigure(tip[1], row.property.currency, locale)}
                                  </span>
                                ) : null}
                                {/* sent is the quiet state: it gives way to something to read */}
                                {(gap || tip || multi || kept) && cell[2] === "synced" ? null : (
                                  <SyncMark state={cell[2]} />
                                )}
                                {note ? <NoteMark /> : null}
                              </span>
                            )}
                          </>
                        )}
                        {barsAt.get(c)}
                      </div>
                    );
                  })}
                </div>
              );
            })}
            {ghost && drop ? (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute z-[8] flex items-center"
                style={{
                  top: ghost.top,
                  height: ghost.height,
                  insetInlineStart: labelW + ghost.col * colW + 3,
                  width: ghost.nights * colW - 6,
                }}
                data-testid="drop-target"
                data-drop={drop.kind}
              >
                <span
                  className={`h-[27px] w-full rounded-full border-2 border-dashed ${drop.kind === "refused" ? "border-danger bg-danger-soft/70" : drop.kind === "none" ? "border-border-control bg-default/50" : "border-accent bg-accent-soft/70"}`}
                />
              </div>
            ) : null}
          </div>
        </div>
        {/* drawn over the grid: its own sticky header and labels would hide a ring on the box */}
        {keyed ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-40 rounded-card ring-2 ring-accent ring-inset"
          />
        ) : null}
      </div>

      {carried && drop && drop.kind !== "none" ? (
        <div
          ref={stayDrag.label}
          role="status"
          className={`pointer-events-none fixed top-0 left-0 z-50 max-w-[280px] rounded-xl px-3 py-2 text-xs font-semibold shadow-float ${drop.kind === "refused" ? "bg-danger text-white" : "bg-foreground text-background"}`}
          data-testid="drag-label"
        >
          {drop.label}
        </div>
      ) : null}

      {hover && hoverDate && !carried && hoverRow?.kind === "rate_plan" && !menu && !isEditing ? (
        <NightCard
          L={L}
          row={hoverRow}
          date={hoverDate}
          x={hover.x}
          y={hover.y}
          id={cardId}
          season={seasonOf(hoverRow.property, hoverDate)}
          holiday={holidayOn.get(hoverDate)}
          gap={gapOn(hoverRow.ratePlan, hoverDate)}
          onPointerEnter={holdCard}
          onPointerLeave={() => setHover(null)}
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
            top: Math.min(
              menu.y,
              (typeof window === "undefined" ? 0 : window.innerHeight) - 50 - 36 * menuItems.length,
            ),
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
          {menuItems.map((x) => (
            <button
              key={`${x.id}|${x.label}`}
              type="button"
              role="menuitem"
              tabIndex={-1}
              disabled={x.off}
              aria-keyshortcuts={x.key?.replace("⌘", "Meta+")}
              className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-start outline-none hover:bg-default focus-visible:bg-default focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 disabled:hover:bg-transparent"
              onClick={() => {
                closeMenu(!x.leaves);
                x.run();
              }}
              data-testid={`menu-${x.id}`}
            >
              <span className="min-w-0 truncate">{x.label}</span>
              {x.key ? <Kbd>{x.key}</Kbd> : null}
            </button>
          ))}
        </div>
      ) : null}

      <div className={docked ? "max-lg:pb-[56dvh]" : ""}>
        <div className="flex min-w-0 flex-col gap-3">
          <ul className="flex flex-wrap gap-4 px-0.5 py-1 text-xs text-muted" aria-label={L.legend}>
            {(["synced", "pending", "in_flight", "failed", "conflicted"] as const).map((s) => (
              <li key={s} className="flex items-center gap-1.5">
                <SyncMark state={s} />
                {s === "synced" ? L.legendSynced : syncWord(s, L)}
              </li>
            ))}
            <li className="flex items-center gap-1.5">
              <span
                className="h-2.5 w-3.5 rounded-sm text-foreground/60"
                style={{ backgroundImage: HATCH }}
                aria-hidden="true"
              />
              {L.blocked}
            </li>
            {stays.taken.length > 0 ? (
              <li className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="h-3 w-5 rounded-full border border-dashed border-border-control bg-surface text-muted"
                  style={{ backgroundImage: HATCH }}
                />
                {L.legendTaken}
              </li>
            ) : null}
            {[...new Map(stays.elsewhere.map((x) => [x.link.id, x.link])).values()]
              .slice(0, 3)
              .map((link) => (
                <li key={link.id} className="flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="h-3 w-5 rounded-full border-[1.5px]"
                    style={linkedLook(link.site)}
                  />
                  {guestWords({ link }, L)}
                </li>
              ))}
            <li className="flex items-center gap-1.5">
              <NoteMark />
              {L.privateNote}
            </li>
            {tipCount > 0 ? (
              <li className="flex items-center gap-1.5">
                <span aria-hidden="true" className="font-bold text-warning-soft-foreground">
                  ✦
                </span>
                {tn("legendTip")}
              </li>
            ) : null}
            {gaps.length > 0 ? (
              <li className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="text-[10px] font-bold text-warning-soft-foreground"
                >
                  {tn("gapMark", { n: 3 })}
                </span>
                {tn("legendGap")}
              </li>
            ) : null}
            {seasonsInView.map(([name, colour]) => (
              <li key={name} className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="h-1 w-3.5 rounded-full"
                  style={{ background: colour }}
                />
                {name}
              </li>
            ))}
          </ul>
          {holidaysInView.length > 0 ? (
            <p className="px-0.5 text-xs text-muted" data-testid="holidays-in-view">
              <span
                aria-hidden="true"
                className="me-1.5 inline-block size-1.5 rounded-full bg-amber-500 align-middle"
              />
              <strong className="font-semibold text-foreground">{tn("holidaysInView")}</strong>{" "}
              {holidaysInView.map((h) => `${dayMonth(h.date, locale)} ${h.name}`).join(" · ")}
            </p>
          ) : null}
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
                t("drag.trick"),
                tn("tips.trick"),
                L.trickMenu,
                L.trickHeader,
                L.trickKeys,
                L.trickCopy,
              ].map((x) => (
                <li key={x}>{rich(x)}</li>
              ))}
            </ul>
          </section>
        </div>
        {docked && selectedRooms.length > 0 ? (
          <Dock>
            <RoomPanel
              key={`${selectedRooms.map((r) => r.unit.id).join()}|${selectedDates.join()}`}
              L={L}
              rows={selectedRooms}
              from={selectedDates[0]!}
              lastNight={selectedDates.at(-1)!}
              rangeLabel={rangeLabel(selectedDates[0]!, selectedDates.at(-1)!)}
              nights={
                // one block runs from the first night picked to the last
                dates.indexOf(selectedDates.at(-1)!) - dates.indexOf(selectedDates[0]!) + 1
              }
              onClose={clearSelection}
              onBlocked={(placed, message) => {
                pushUndo(async () => {
                  for (const p of placed) await unblockRoomAction(p);
                  await load();
                  return true;
                });
                clearSelection();
                setMessage(message);
                void load();
              }}
            />
          </Dock>
        ) : docked && current ? (
          <Dock>
            <SelectionPanel
              key={`${rects
                .map((s) => `${String(s.r1)}-${String(s.r2)}-${String(s.c1)}-${String(s.c2)}`)
                .join("|")}#${String(panelRev)}`}
              L={L}
              nights={nightsCount}
              dates={selectedDates}
              rangeLabel={rangeLabel(selectedDates[0]!, selectedDates.at(-1)!)}
              plans={derivedOnly ? plansOf(picked) : selectedPlans}
              cells={derivedOnly ? picked : selected}
              data={data}
              derivedOnly={derivedOnly}
              bulk={bulk}
              onClose={clearSelection}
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
                const list: Array<{ t: Target; kind: "rates" | "restrictions"; values: Values }> =
                  [];
                for (const t of targets) {
                  if (s.rate !== undefined && t.cell[1].rate !== s.rate)
                    list.push({ t, kind: "rates", values: { rate: s.rate } });
                  const rv = s.restrictions(t.cell[0], t.cell[1]);
                  if (rv) list.push({ t, kind: "restrictions", values: rv });
                }
                const ok = list.length === 0 ? true : await writeTargets(list);
                if (!ok) return;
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
                setMessage(
                  savedMessage(new Set(targets.map((t) => t.cell[0])).size, [
                    ...new Set(targets.map((t) => t.property)),
                  ]),
                );
              }}
              onPreviewPercent={(pct) =>
                void runBulk(true, [
                  { op: "adjust_rate_percent", basisPoints: Math.round(pct * 100) },
                ])
              }
              onApply={() => void runBulk(false, bulk.ops ?? [])}
              onCancelPreview={() => setBulk({})}
              onUseTips={takeSelectedTips}
              onDismissTips={dismissSelectedTips}
              onPutBack={(r) => void putBack(r)}
            />
          </Dock>
        ) : null}
      </div>

      <StayCard
        stay={openStay && asItIsNow(stays.stays, openStay.stay)}
        today={today}
        dates={openStay?.dates ?? null}
        onClose={() => {
          setOpenStay(null);
          parentRef.current?.focus({ preventScroll: true });
        }}
        onMoved={(moves, message, pid) => {
          pushUndo(undoMoves(pid, moves));
          setMessage(message);
          void reloadStays();
        }}
        onDates={(r) => void datesChanged(r)}
        onChanged={() => void reloadStays()}
      />
      <LinkedCard L={L} open={openLinked} onClose={() => setOpenLinked(null)} />
      <BlockCard
        L={L}
        block={openBlock}
        rangeLabel={openBlock ? rangeLabel(openBlock.from, addDays(openBlock.to, -1)) : ""}
        onClose={() => setOpenBlock(null)}
        onFreed={(b, message) => {
          setOpenBlock(null);
          if (b.unitId) {
            const unitId = b.unitId;
            pushUndo(async () => {
              const r = await blockRoomAction({
                propertyId: b.propertyId,
                unitId,
                from: b.from,
                lastNight: addDays(b.to, -1),
                reason: b.reason as "maintenance",
                note: b.note ?? undefined,
              });
              if (r.ok) await load();
              return r.ok;
            });
          }
          setMessage(message);
          void load();
        }}
      />

      {/* both live regions stay mounted and only their text changes, so a screen reader
          hears every toast; an error interrupts (alert), the rest waits its turn (status) */}
      {(["status", "alert"] as const).map((role) => (
        <div
          key={role}
          role={role}
          className="fixed bottom-[calc(env(safe-area-inset-bottom)+4.5rem)] left-1/2 z-50 max-w-[calc(100vw-32px)] -translate-x-1/2 lg:bottom-6"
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
              {undoStack.length > 0 && !toast.error ? (
                <button
                  type="button"
                  className="inline-flex min-h-6 items-center font-bold text-teal-300 hover:underline pointer-coarse:min-h-11"
                  onClick={() => void undo()}
                >
                  {L.undo}
                </button>
              ) : null}
              {undoStack.length > 0 && !toast.error ? <Kbd>⌘Z</Kbd> : null}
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

interface MenuItem {
  id: string;
  label: string;
  key?: string;
  run: () => void;
  off?: boolean;
  /** It takes the keyboard elsewhere: focus does not come back to the calendar. */
  leaves?: boolean;
}

/** Restriction values in words, for the conflict prompt. */
function describe(v: Values, data: GridProperty[], L: CalendarLabels, locale: string): string {
  const cur = data[0]?.currency ?? "EUR";
  return [
    v.rate !== undefined ? moneyText(v.rate, cur, locale) : "",
    v.stopSell ? L.blocked : "",
    v.minStay ? L.minStay + colon(locale) + plural(L.nights, { n: v.minStay }, locale) : "",
  ]
    .filter(Boolean)
    .join(", ");
}

function ListingLabel({
  property,
  subtitle,
  narrow,
}: {
  property: GridProperty;
  subtitle: Array<string | null | undefined>;
  /** No room for a photo: the name takes two lines instead. */
  narrow: boolean;
}) {
  if (narrow)
    return <strong className="line-clamp-2 min-w-0 text-xs leading-tight">{property.title}</strong>;
  return (
    <>
      <ListingThumb property={property} />
      <span className="min-w-0">
        <strong className="block truncate text-[13px]">{property.title}</strong>
        <span className="block truncate text-[11px] font-normal text-muted">
          {subtitle.filter(Boolean).join(" · ")}
        </span>
      </span>
    </>
  );
}
