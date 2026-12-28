"use client";

import { parseAmount } from "@pms/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "@/components/link";
import { useRouter } from "next/navigation";
import { useLocale } from "next-intl";
import type { CalendarLabels } from "@/components/calendar-labels";
import {
  addDays,
  cellOn,
  covers,
  fmt,
  HATCH,
  mondayIndex,
  NOTHING_BOOKED,
  plural,
  type GridProperty,
  type OnTheBooks,
  type RateCell,
  type Values,
} from "@/components/calendar-shared";
import { takenWords } from "@/components/calendar-row-bars";
import { priceInput } from "@/components/calendar-price";
import { KeepPrice, RuleMark, ruleMove, ruleMoveWords, WhyPanel } from "@/components/calendar-why";
import { channelName } from "@/lib/channels";
import { arrow, day, money, stay as stayDates } from "@/lib/format";
import { undoOperations } from "@/lib/undo";
import {
  keepNightPricesAction,
  loadStaysAction,
  saveNightNotesAction,
} from "@/app/(console)/calendar/calendar.actions";

const monthStart = (iso: string): string => `${iso.slice(0, 7)}-01`;
const monthEnd = (first: string): string => {
  const d = new Date(`${first}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
};
const shiftMonth = (first: string, n: number): string => {
  const d = new Date(`${first}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
};

/**
 * One listing, one month (CAL-9, design "Calendar · phone"): a tile per night with its
 * price, booked nights dark, the selection teal. A listing with several kinds of room shows one
 * kind at a time; of a kind with several rooms each night says how many are left. Tap a night and tap or swipe to another to
 * select the nights between; the sheet sets price, open or blocked, minimum stay and a note
 * and saves them in one press, through the same ARI path, undo and push as the strip.
 */
export function CalendarMonth({
  properties,
  propertyId: initialProperty,
  start,
  labels: L,
}: {
  properties: Array<{ id: string; title: string }>;
  propertyId?: string;
  start: string;
  /** How many price tips wait (none yet: the sheet then offers no tip). */
  tipsCount?: number;
  labels: CalendarLabels;
}) {
  const locale = useLocale();
  const dateLocale = locale === "en" ? "en-GB" : locale;
  const router = useRouter();
  const [pid, setPid] = useState(initialProperty ?? properties[0]?.id ?? "");
  const [first, setFirst] = useState(monthStart(start));
  const [property, setProperty] = useState<GridProperty | null>(null);
  const [planId, setPlanId] = useState<string | null>(null);
  const [books, setBooks] = useState<OnTheBooks>(NOTHING_BOOKED);
  const [sel, setSel] = useState<{ a: string; b: string; open: boolean } | null>(null);
  const [toast, setToast] = useState<{ text: string; error: boolean } | null>(null);
  const setMessage = useCallback((text: string, error = false) => {
    setToast(text ? { text, error } : null);
  }, []);
  const [undoIds, setUndoIds] = useState<string[]>([]);
  const dragging = useRef<{ moved: boolean } | null>(null);
  const last = monthEnd(first);
  const today = useMemo(() => new Date().toISOString().slice(0, 10), []);

  const load = useCallback(() => {
    if (!pid) return Promise.resolve();
    const q = new URLSearchParams({ from: first, to: last, propertyId: pid });
    return fetch(`/api/v1/ari/grid?${q.toString()}`, { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) {
          setMessage(L.loadFailed, true);
          return;
        }
        const body = (await res.json()) as { properties: GridProperty[] };
        setProperty(body.properties[0] ?? null);
        loadStaysAction({ from: first, to: last, propertyIds: [pid] })
          .then(setBooks)
          .catch(() => setBooks(NOTHING_BOOKED));
      })
      .catch(() => setMessage(L.loadFailed, true));
  }, [pid, first, last, L.loadFailed, setMessage]);
  useEffect(() => {
    void load();
  }, [load]);

  /** What a month can show: each kind of room, at each price of its own. */
  const views = (property?.roomTypes ?? []).flatMap((rt) => {
    const plans = rt.ratePlans.filter((rp) => rp.parentRatePlanId === null);
    return plans.map((plan) => ({
      rt,
      plan,
      name: [
        rt.title,
        plans.length > 1 ? plan.title : null,
        rt.countOfRooms > 1 ? plural(L.rooms, { n: rt.countOfRooms }, locale) : null,
      ]
        .filter(Boolean)
        .join(" · "),
    }));
  });
  const { rt, plan } = views.find((v) => v.plan.id === planId) ??
    views[0] ?? { rt: undefined, plan: undefined };
  /** Several rooms sold under one name: a guest in one of them leaves the others free. */
  const many = rt !== undefined && rt.countOfRooms > 1;
  const dates = useMemo(() => {
    const out: string[] = [];
    for (let d = first; d <= last; d = addDays(d, 1)) out.push(d);
    return out;
  }, [first, last]);
  const lo = sel ? (sel.a < sel.b ? sel.a : sel.b) : null;
  const hi = sel ? (sel.a < sel.b ? sel.b : sel.a) : null;
  const picked = lo && hi ? dates.filter((d) => d >= lo && d <= hi) : [];
  const cellOf = (d: string) => (plan ? cellOn(plan.cells, d) : undefined);
  const here = <T extends { roomTypeId: string | null; from: string; to: string }>(
    all: readonly T[],
    d: string,
  ): T[] => all.filter((x) => (!rt || x.roomTypeId === rt.id) && covers(x, d));
  const leftOn = (d: string): number | undefined => (rt ? cellOn(rt.cells, d)?.[1] : undefined);
  /** Who sleeps there on the picked nights, or took them under another name. */
  const staying = [
    ...books.stays
      .filter((x) => x.roomTypeId === rt?.id && picked.some((d) => covers(x, d)))
      .map((x) => ({
        key: x.bookingRoomId,
        bookingId: x.bookingId as string | null,
        words: `${x.guest || L.guest} · ${channelName(x.otaName)}`,
        dates: stayDates(x.from, x.to, locale),
      })),
    ...books.taken
      .filter((x) => x.roomTypeId === rt?.id && picked.some((d) => covers(x, d)))
      .map((x) => ({
        key: `${x.from}|${x.to}`,
        bookingId: x.only?.bookingId ?? null,
        words: takenWords(x, L, locale),
        dates: stayDates(x.from, x.to, locale),
      })),
  ];

  const tileAt = (x: number, y: number): string | null =>
    (document.elementFromPoint(x, y)?.closest("[data-day]") as HTMLElement | null)?.dataset.day ??
    null;
  /** A tap (or Enter / Space) on a night: the first picks it, the next one closes the range. */
  const pick = (d: string) => {
    if (sel?.open && sel.a === sel.b) setSel({ a: sel.a, b: d, open: false });
    else setSel({ a: d, b: d, open: true });
  };
  const down = (d: string, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    dragging.current = { moved: false };
    pick(d);
  };
  const move = (e: React.PointerEvent) => {
    if (!dragging.current) return;
    const d = tileAt(e.clientX, e.clientY);
    if (d && sel && d !== sel.b) {
      dragging.current.moved = true;
      setSel({ a: sel.a, b: d, open: false });
    }
  };
  const up = () => {
    dragging.current = null;
  };

  const write = async (
    kind: "rates" | "restrictions",
    edits: Array<{ ratePlanId: string; date: string; values: Values }>,
  ): Promise<string | null | false> => {
    if (edits.length === 0) return null;
    const res = await fetch(`/api/v1/ari/${kind}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ propertyId: pid, edits }),
    });
    const body = (await res.json().catch(() => ({}))) as { undoId?: string | null };
    if (!res.ok) {
      setMessage(L.editFailed, true);
      return false;
    }
    return body.undoId ?? null;
  };

  const save = async (s: SheetSave) => {
    if (!plan) return;
    const ids: string[] = [];
    const rate = s.rate;
    if (rate !== undefined) {
      const id = await write(
        "rates",
        picked.map((date) => ({ ratePlanId: plan.id, date, values: { rate } })),
      );
      if (id === false) return;
      if (id) ids.push(id);
    }
    if (Object.keys(s.values).length > 0) {
      const id = await write(
        "restrictions",
        picked.map((date) => ({ ratePlanId: plan.id, date, values: s.values })),
      );
      if (id === false) return;
      if (id) ids.push(id);
    }
    if (s.note !== null)
      await saveNightNotesAction({
        propertyId: pid,
        notes: picked.map((date) => ({ ratePlanId: plan.id, date, body: s.note! })),
      });
    if (s.keep !== null)
      await keepNightPricesAction({
        propertyId: pid,
        nights: picked.map((date) => ({ ratePlanId: plan.id, date })),
        keep: s.keep,
      });
    setUndoIds(ids);
    setMessage(plural(L.savedNights, { n: picked.length }, locale));
    setSel(null);
    await load();
  };
  const undo = async () => {
    if (!(await undoOperations(undoIds.map((id) => ({ id, propertyId: pid }))))) {
      setMessage(L.editFailed, true);
      return;
    }
    setUndoIds([]);
    setMessage(L.undone);
    await load();
  };

  const monthName = new Intl.DateTimeFormat(dateLocale, { month: "short", timeZone: "UTC" }).format(
    new Date(`${first}T00:00:00Z`),
  );
  const monthLong = new Intl.DateTimeFormat(dateLocale, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${first}T00:00:00Z`));
  const lead = mondayIndex(first);
  const weekdays = L.weekdayShort.split(",");
  const currency = property?.currency ?? "EUR";

  return (
    <div className="flex flex-col gap-3 lg:grid lg:grid-cols-[minmax(0,560px)_340px] lg:items-start lg:gap-5">
      <div className="flex flex-col gap-3" data-testid="calendar-month">
        <div className="flex items-center gap-2">
          <select
            aria-label={L.propertiesLabel}
            className="h-9 min-w-0 flex-1 rounded-full border border-border bg-surface px-3.5 text-[13px]"
            value={pid}
            onChange={(e) => {
              if (e.target.value === "__strip") {
                router.push("/calendar?view=strip");
                return;
              }
              setSel(null);
              setPlanId(null);
              setPid(e.target.value);
            }}
          >
            {properties.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
            <option value="__strip">{L.allPropertiesStrip}</option>
          </select>
          <button
            type="button"
            aria-label={L.prevMonth}
            className="h-9 rounded-full border border-border bg-surface px-3 text-[13px] font-semibold"
            onClick={() => {
              setSel(null);
              setFirst((f) => shiftMonth(f, -1));
            }}
          >
            ‹
          </button>
          <strong className="w-9 text-center text-[13px]">{monthName}</strong>
          <button
            type="button"
            aria-label={L.nextMonth}
            className="h-9 rounded-full border border-border bg-surface px-3 text-[13px] font-semibold"
            onClick={() => {
              setSel(null);
              setFirst((f) => shiftMonth(f, 1));
            }}
          >
            ›
          </button>
        </div>
        {views.length > 1 ? (
          <select
            aria-label={L.roomType}
            className="h-9 w-full rounded-full border border-border bg-surface px-3.5 text-[13px]"
            value={plan?.id}
            onChange={(e) => {
              setSel(null);
              setPlanId(e.target.value);
            }}
            data-testid="month-room-type"
          >
            {views.map((v) => (
              <option key={v.plan.id} value={v.plan.id}>
                {v.name}
              </option>
            ))}
          </select>
        ) : null}
        <div
          className="grid grid-cols-7 gap-1 text-center text-[10px] text-muted"
          aria-hidden="true"
        >
          {weekdays.map((d) => (
            <span key={d}>{d}</span>
          ))}
        </div>
        <div
          className="grid touch-none grid-cols-7 gap-1 select-none"
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onPointerLeave={up}
          role="group"
          aria-label={monthLong}
        >
          {Array.from({ length: lead }, (_, i) => (
            <span key={`lead-${String(i)}`} />
          ))}
          {dates.map((d) => {
            const cell = cellOf(d);
            const guests = here(books.stays, d);
            const taken = here(books.taken, d);
            /** The reservation a press on the night opens. */
            const opens = many ? undefined : (guests[0]?.bookingId ?? taken[0]?.only?.bookingId);
            // gone, and nobody to look up: only its place in the month is left
            if (d < today && !opens)
              return (
                <span
                  key={d}
                  className="flex aspect-square items-center justify-center text-[13px] text-muted"
                >
                  {Number(d.slice(8))}
                </span>
              );
            const left = leftOn(d);
            const booked =
              (!many && guests.length + taken.length > 0) || (left !== undefined && left <= 0);
            // two that want the same rooms on one night
            const double = many ? left !== undefined && left < 0 : guests.length + taken.length > 1;
            const free = many && left !== undefined ? fmt(L.left, { n: left }) : null;
            const blocked = cell?.[1].stopSell === true;
            const isSel = lo !== null && hi !== null && d >= lo && d <= hi;
            const ruled = cell && !booked && !blocked ? ruleMove(cell[1], cell[4]) : null;
            const tone = isSel
              ? "bg-accent text-accent-foreground border-accent"
              : double
                ? "bg-danger-soft text-danger border-danger"
                : booked && !many && guests.length === 0 && taken.length > 0
                  ? "bg-default text-muted border-dashed border-border-control"
                  : booked
                    ? "bg-foreground text-background border-foreground"
                    : "bg-surface border-default";
            const inner = (
              <>
                <span
                  className={`text-[13px] font-semibold ${d === today && !isSel && !booked ? "text-accent underline" : ""}`}
                >
                  {Number(d.slice(8))}
                </span>
                <span className="flex items-center gap-0.5 text-[9px]">
                  <span className="opacity-80">
                    {booked && !isSel
                      ? ""
                      : blocked
                        ? L.blocked
                        : money(cell?.[1].rate, currency, locale)}
                  </span>
                  {ruled && !isSel ? <RuleMark move={ruled} /> : null}
                </span>
                {free ? <span className="text-[9px] leading-none">{free}</span> : null}
              </>
            );
            const cls = `flex aspect-square flex-col items-center justify-center ${free ? "leading-4" : "gap-0.5"} rounded-[10px] border focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:outline-none ${tone}`;
            // the whole night in words: the tile's figures alone do not say which night or why
            const name = [
              day(d, locale),
              booked
                ? [
                    double ? L.doubleBooking : null,
                    ...(guests.length > 0
                      ? [L.booked, ...guests.map((s) => s.guest || L.guest)]
                      : taken.length > 0
                        ? []
                        : [L.booked]),
                    ...taken.map((x) => takenWords(x, L, locale)),
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : blocked
                  ? L.blocked
                  : money(cell?.[1].rate, currency, locale),
              free,
              ruleMoveWords(ruled, L),
            ]
              .filter(Boolean)
              .join(" · ");
            return booked && opens && !isSel ? (
              <Link
                key={d}
                href={`/reservations/${opens}`}
                className={cls}
                data-day={d}
                title={name}
                aria-label={name}
              >
                {inner}
              </Link>
            ) : (
              <button
                key={d}
                type="button"
                className={cls}
                style={blocked && !isSel ? { backgroundImage: HATCH } : undefined}
                data-day={d}
                aria-pressed={isSel}
                aria-label={name}
                onPointerDown={(e) => down(d, e)}
                onClick={(e) => {
                  // a pointer already picked on press; Enter and Space arrive as a click alone
                  if (e.detail === 0) pick(d);
                }}
              >
                {inner}
              </button>
            );
          })}
        </div>
        <p className="text-xs text-muted">{L.monthHint}</p>
        <Link
          href="/calendar?view=day"
          className="self-start text-xs font-semibold text-accent hover:underline"
        >
          {L.closeOutLink} {arrow(locale)}
        </Link>
      </div>
      {picked.length > 0 && plan && property ? (
        <MonthSheet
          key={`${lo!}-${hi!}`}
          L={L}
          property={property}
          planId={plan.id}
          dates={picked}
          currency={currency}
          cells={picked.map((d) => cellOf(d) ?? [d, {}, "synced", 0])}
          staying={staying}
          onClose={() => setSel(null)}
          onSave={save}
        />
      ) : null}
      {/* above the phone's tab bar; both live regions stay mounted and only their text changes,
          an error interrupting (alert), the rest waiting its turn (status) */}
      {(["status", "alert"] as const).map((role) => (
        <div
          key={role}
          role={role}
          className="fixed bottom-[calc(env(safe-area-inset-bottom)+4.5rem)] left-1/2 z-50 max-w-[calc(100vw-32px)] -translate-x-1/2 lg:bottom-6"
        >
          {toast && toast.error === (role === "alert") ? (
            <div
              className="inline-flex items-center gap-3 rounded-xl bg-foreground px-3.5 py-2.5 text-[13px] text-background shadow-float"
              data-testid="month-toast"
            >
              <span>{toast.text}</span>
              {undoIds.length > 0 && !toast.error ? (
                <button
                  type="button"
                  className="inline-flex min-h-6 items-center font-bold text-teal-300 pointer-coarse:min-h-11"
                  onClick={() => void undo()}
                >
                  {L.undo}
                </button>
              ) : null}
              <button
                type="button"
                aria-label={L.dismiss}
                className="inline-grid size-6 shrink-0 place-items-center rounded-full text-background/70 hover:text-background pointer-coarse:size-11"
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

type SheetSave = {
  rate?: number;
  values: Values;
  note: string | null;
  /** "Keep my price": out of the price rules' reach, back to them, or null to leave it. */
  keep: boolean | null;
};

/** The bottom sheet (design): dates and nights, price, open or block, minimum stay and note, save. */
function MonthSheet({
  L,
  property,
  planId,
  dates,
  currency,
  cells: nights,
  staying,
  onClose,
  onSave,
}: {
  L: CalendarLabels;
  property: GridProperty;
  planId: string;
  dates: string[];
  currency: string;
  cells: RateCell[];
  /** The guests on these nights, each with the way to their reservation. */
  staying: Array<{ key: string; bookingId: string | null; words: string; dates: string }>;
  onClose: () => void;
  onSave: (s: SheetSave) => Promise<void>;
}) {
  const locale = useLocale();
  const cells = nights.map((c) => c[1]);
  const same = <K extends keyof Values>(k: K) =>
    cells.every((c) => c[k] === cells[0]?.[k]) ? cells[0]?.[k] : undefined;
  const rate0 = same("rate");
  const blocked0 = same("stopSell") === true;
  const min0 = same("minStay");
  const notes = dates.map((d) => property.notes[`${planId}|${d}`] ?? "");
  const note0 = notes.every((n) => n === notes[0]) ? (notes[0] ?? "") : "";
  const [price, setPrice] = useState(priceInput(rate0, currency, locale));
  const [blocked, setBlocked] = useState(blocked0);
  const [more, setMore] = useState(false);
  const [min, setMin] = useState(min0 !== undefined ? String(min0) : "");
  const [note, setNote] = useState(note0);
  const rulesReach = property.smartPricing.mode !== "off" || nights.some((c) => c[4] !== undefined);
  const keep0 = nights.every((c) => c[4]?.pinned === true);
  const [keep, setKeep] = useState(keep0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const symbol = money(0, currency, locale).replace(/[\d.,\s−-]/g, "") || currency;
  const label = (iso: string, withMonth: boolean) =>
    new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
      day: "numeric",
      ...(withMonth ? { month: "short" } : {}),
      timeZone: "UTC",
    }).format(new Date(`${iso}T00:00:00Z`));
  const range =
    dates.length === 1
      ? label(dates[0]!, true)
      : `${label(dates[0]!, false)}–${label(dates.at(-1)!, true)}`;
  const n = dates.length;

  const save = async () => {
    const r = price.trim() === "" ? undefined : parseAmount(price, currency);
    if (r === null) {
      setError(L.priceUnreadable);
      return;
    }
    const m = Number(min);
    if (min !== (min0 !== undefined ? String(min0) : "") && (!Number.isInteger(m) || m < 1)) {
      setError(L.invalidStay);
      return;
    }
    setBusy(true);
    const values: Values = {};
    if (blocked !== blocked0) values.stopSell = blocked;
    if (min !== (min0 !== undefined ? String(min0) : "")) values.minStay = m;
    await onSave({
      rate: r !== undefined && r !== rate0 ? r : undefined,
      values,
      note: note !== note0 ? note : null,
      keep: keep !== keep0 ? keep : null,
    });
    setBusy(false);
  };

  return (
    <section
      className="fixed inset-x-0 bottom-0 z-40 flex max-h-[85dvh] flex-col gap-2.5 overflow-y-auto rounded-t-[20px] bg-surface px-4 pt-2.5 pb-[calc(env(safe-area-inset-bottom)+4.25rem)] shadow-[0_-12px_32px_rgba(20,23,22,.12)] lg:static lg:max-h-none lg:rounded-card lg:border lg:border-border lg:pb-5 lg:shadow-none"
      data-testid="month-sheet"
      aria-label={range}
    >
      <span className="h-1 w-9 self-center rounded-full bg-border lg:hidden" aria-hidden="true" />
      <div className="flex items-baseline justify-between">
        <strong className="text-[15px]">
          {range} · {plural(L.nights, { n }, locale)}
        </strong>
        <button
          type="button"
          className="inline-flex min-h-6 items-center rounded-full px-2 text-[13px] font-semibold text-muted hover:text-foreground pointer-coarse:min-h-11"
          onClick={onClose}
        >
          {L.close}
        </button>
      </div>
      {staying.length > 0 ? (
        <section aria-label={L.guestsOnNights} data-testid="month-staying">
          <h3 className="text-xs font-semibold text-muted">{L.guestsOnNights}</h3>
          <ul className="mt-1 max-h-36 overflow-y-auto text-[13px]">
            {staying.map((x) => (
              <li key={x.key} className="flex items-baseline justify-between gap-3 py-1">
                {x.bookingId ? (
                  <Link
                    href={`/reservations/${x.bookingId}`}
                    className="min-w-0 truncate font-semibold hover:underline pointer-coarse:py-1.5"
                  >
                    <bdi>{x.words}</bdi>
                  </Link>
                ) : (
                  <bdi className="min-w-0 truncate">{x.words}</bdi>
                )}
                <span className="shrink-0 text-xs text-muted">{x.dates}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <label className="flex items-center overflow-hidden rounded-xl border border-border focus-within:ring-2 focus-within:ring-accent">
        <span className="px-3 text-muted">{symbol}</span>
        <input
          inputMode="decimal"
          aria-label={L.pricePerNight}
          className="h-[46px] min-w-0 flex-1 bg-transparent text-xl font-bold outline-none"
          value={price}
          placeholder={rate0 === undefined ? L.mixed : ""}
          onChange={(e) => setPrice(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void save();
          }}
        />
      </label>
      <WhyPanel
        nights={nights.map((c) => ({ values: c[1], rules: c[4] }))}
        currency={currency}
        href={`/calendar/rules/listing/${property.id}`}
        L={L}
        locale={locale}
      />
      {rulesReach ? (
        <KeepPrice
          checked={keep}
          onChange={setKeep}
          holdHours={property.smartPricing.holdHours}
          L={L}
          locale={locale}
        />
      ) : null}
      <div className="flex gap-1.5">
        <button
          type="button"
          aria-pressed={!blocked}
          onClick={() => setBlocked(false)}
          className={`flex-1 rounded-[10px] py-[11px] text-[13px] font-semibold ${!blocked ? "bg-foreground text-background" : "border border-border text-muted"}`}
        >
          {L.open}
        </button>
        <button
          type="button"
          aria-pressed={blocked}
          onClick={() => setBlocked(true)}
          className={`flex-1 rounded-[10px] py-[11px] text-[13px] font-semibold ${blocked ? "bg-foreground text-background" : "border border-border text-muted"}`}
        >
          {L.block}
        </button>
        <button
          type="button"
          aria-expanded={more}
          onClick={() => setMore((v) => !v)}
          className={`flex-1 rounded-[10px] py-[11px] text-[13px] font-semibold ${more ? "bg-default text-foreground" : "border border-border text-muted"}`}
        >
          {L.minStayNote}
        </button>
      </div>
      {more ? (
        <div className="grid grid-cols-[96px_1fr] gap-2">
          <input
            inputMode="numeric"
            aria-label={L.minNights}
            placeholder={L.minNights}
            className="h-10 rounded-[10px] border border-border bg-surface text-center font-semibold"
            value={min}
            onChange={(e) => setMin(e.target.value)}
          />
          <input
            aria-label={L.privateNote}
            placeholder={L.privateNotePlaceholder}
            className="h-10 rounded-[10px] border border-border bg-surface px-3 text-[13px]"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
          />
        </div>
      ) : null}
      {error ? <p className="text-xs text-danger">{error}</p> : null}
      <button
        type="button"
        disabled={busy}
        onClick={() => void save()}
        className="h-12 rounded-full bg-accent text-[15px] font-bold text-accent-foreground disabled:opacity-60"
        data-testid="month-save"
      >
        {plural(L.saveNights, { n }, locale)}
      </button>
    </section>
  );
}
