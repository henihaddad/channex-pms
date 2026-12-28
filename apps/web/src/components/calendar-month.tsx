"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "@/components/link";
import type { HistoryOf } from "@/components/night-history";
import { useRouter } from "next/navigation";
import { useLocale } from "next-intl";
import { cn } from "@/components/ui/cn";
import type { CalendarLabels } from "@/components/calendar-labels";
import {
  addDays,
  blockWords,
  cellOn,
  covers,
  fmt,
  HATCH,
  mondayIndex,
  plural,
  type Block,
  type GridProperty,
  type GridRoomType,
  type Stay,
  type Values,
  stayHref,
} from "@/components/calendar-shared";
import { monthBars } from "@/components/month-bars";
import { channelColour, channelInk, channelName } from "@/lib/channels";
import { nightRange } from "@/components/opportunity-text";
import { parsePrice, priceInput } from "@/components/calendar-price";
import { May, useMay } from "@/components/doors";
import { day, money, nightsBetween, stay as stayDates } from "@/lib/format";
import { useToday } from "@/lib/use-today";
import { loadStaysAction, saveNightNotesAction } from "@/app/(console)/calendar/calendar.actions";

/** Loaded when somebody asks what happened to a price, not with the calendar. */
const NightHistory = dynamic(
  () => import("@/components/night-history").then((m) => m.NightHistory),
  { ssr: false },
);

const monthStart = (iso: string): string => `${iso.slice(0, 7)}-01`;
const monthEnd = (first: string): string => {
  const d = new Date(`${first}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
};
const basePlan = (r: GridRoomType) => r.ratePlans.find((p) => p.parentRatePlanId === null);
const shiftMonth = (first: string, n: number): string => {
  const d = new Date(`${first}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
};

/** So many stays are listed beside the month before the rest is asked for. */
const LIST = 8;

/**
 * One listing, one month (CAL-9, design "Calendar · phone"): a tile per night with its price, and
 * the guests as bars across the nights they stay, in the colour of their channel. Tap a night and
 * tap or swipe to another to select the nights between; the sheet sets price, open or blocked,
 * minimum stay and a note and saves them in one press, through the same ARI path, undo and push as
 * the strip. Beside the month, or under it on a phone, stands who stays and why nights are closed.
 */
export function CalendarMonth({
  properties,
  propertyId: initialProperty,
  start,
  dayHere,
  labels: L,
}: {
  properties: Array<{ id: string; title: string; timezone: string }>;
  propertyId?: string;
  start: string;
  dayHere: { today: string; zone: string };
  /** How many price tips wait (none yet: the sheet then offers no tip). */
  tipsCount?: number;
  labels: CalendarLabels;
}) {
  const locale = useLocale();
  const dateLocale = locale === "en" ? "en-GB" : locale;
  const router = useRouter();
  /** Finance and a viewer read the nights: they have nothing to select them for. */
  const edits = useMay()("ari:update_rate");
  const [pid, setPid] = useState(initialProperty ?? properties[0]?.id ?? "");
  const [roomId, setRoomId] = useState("");
  const [first, setFirst] = useState(monthStart(start));
  const [property, setProperty] = useState<GridProperty | null>(null);
  const [{ stays, blocks }, setStays] = useState<{ stays: Stay[]; blocks: Block[] }>({
    stays: [],
    blocks: [],
  });
  const [sel, setSel] = useState<{ a: string; b: string; open: boolean } | null>(null);
  const [toast, setToast] = useState<{ text: string; error: boolean } | null>(null);
  const setMessage = useCallback((text: string, error = false) => {
    setToast(text ? { text, error } : null);
  }, []);
  const [undoIds, setUndoIds] = useState<string[]>([]);
  /** The month and room type whose whole list of stays was asked for. */
  const [wholeOf, setWholeOf] = useState("");
  const [history, setHistory] = useState<HistoryOf | null>(null);
  /** Where a finger or the mouse went down, and the night it has been moved to. */
  const dragging = useRef<{ from: string; to: string } | null>(null);
  const last = monthEnd(first);
  /** The listing's own day: the month shows one home, wherever the others are. */
  const today = useToday({
    today: dayHere.today,
    zone: properties.find((p) => p.id === pid)?.timezone ?? dayHere.zone,
  });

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
          .then(setStays)
          .catch(() => setStays({ stays: [], blocks: [] }));
      })
      .catch(() => setMessage(L.loadFailed, true));
  }, [pid, first, last, L.loadFailed, setMessage]);
  useEffect(() => {
    void load();
  }, [load]);

  // a hotel has several kinds of rooms, each with nights of its own
  const rooms = property?.roomTypes.filter((r) => basePlan(r)) ?? [];
  const rt = rooms.find((r) => r.id === roomId) ?? rooms[0];
  const plan = rt && basePlan(rt);
  /** Several rooms of one kind: a night is taken when the last of them is. */
  const many = (rt?.countOfRooms ?? 1) > 1;
  const dates = useMemo(() => {
    const out: string[] = [];
    for (let d = first; d <= last; d = addDays(d, 1)) out.push(d);
    return out;
  }, [first, last]);
  const lo = sel ? (sel.a < sel.b ? sel.a : sel.b) : null;
  const hi = sel ? (sel.a < sel.b ? sel.b : sel.a) : null;
  const picked = lo && hi ? dates.filter((d) => d >= lo && d <= hi) : [];
  const cellOf = (d: string) => (plan ? cellOn(plan.cells, d) : undefined);
  const guests = stays.filter((s) => (!rt || s.roomTypeId === rt.id) && s.to > first);
  // a hotel has sixty stays in a month: who is here or still comes leads, the rest is one press away
  const ahead = first <= today && today <= last ? guests.filter((s) => s.to >= today) : guests;
  const listKey = `${pid}~${rt?.id ?? ""}~${first}`;
  const listed = wholeOf === listKey || guests.length <= LIST ? guests : ahead.slice(0, LIST);
  const stayOn = (d: string) => (many ? undefined : guests.find((s) => covers(s, d)));
  const roomsLeft = (d: string) => (rt ? cellOn(rt.cells, d)?.[1] : undefined);
  const soldOut = (d: string) => (roomsLeft(d) ?? 1) <= 0;
  const here = blocks.filter((b) => !rt || b.roomTypeId === rt.id);
  /** What closes a night that nobody has booked here: an owner, a repair, the rest of the house. */
  const shutBy = (d: string) =>
    soldOut(d) && !stayOn(d) ? here.find((b) => covers(b, d)) : undefined;
  const closed = here.filter((b) => dates.some((d) => shutBy(d) === b));
  const bars = monthBars<Stay | Block>(many ? closed : [...guests, ...closed], first, last);
  /** Whoever may not know the guests reads their stays as nights that are booked, without a name. */
  const nameless = here.some((b) => b.reason === "booked");
  const taken = many
    ? 0
    : dates.filter((d) => stayOn(d) !== undefined || shutBy(d)?.reason === "booked").length;

  const tileAt = (x: number, y: number): string | null =>
    (document.elementFromPoint(x, y)?.closest("[data-day]") as HTMLElement | null)?.dataset.day ??
    null;
  /** A tap (or Enter / Space) on a night: the first picks it, the next one closes the range. */
  const pick = (d: string) => {
    if (sel?.open && sel.a === sel.b) setSel({ a: sel.a, b: d, open: false });
    else setSel({ a: d, b: d, open: true });
  };
  const down = (d: string, e: React.PointerEvent) => {
    if (e.button === 0) dragging.current = { from: d, to: d };
  };
  const move = (e: React.PointerEvent) => {
    const drag = dragging.current;
    const d = drag && tileAt(e.clientX, e.clientY);
    if (!drag || !d || d === drag.to) return;
    drag.to = d;
    setSel({ a: drag.from, b: d, open: false });
  };
  // a press that did not move picks its night; one the browser took for scrolling picks nothing
  const up = () => {
    if (dragging.current && dragging.current.from === dragging.current.to)
      pick(dragging.current.from);
    dragging.current = null;
  };
  const drop = () => {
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

  const save = async (s: { rate?: number; values: Values; note: string | null }) => {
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
    setUndoIds(ids);
    setMessage(plural(L.savedNights, { n: picked.length }, locale));
    setSel(null);
    await load();
  };
  const undo = async () => {
    for (const id of [...undoIds].reverse())
      await fetch(`/api/v1/ari/bulk/${id}/undo?propertyId=${encodeURIComponent(pid)}`, {
        method: "POST",
      });
    setUndoIds([]);
    setMessage(L.undone);
    await load();
  };

  const monthLong = new Intl.DateTimeFormat(dateLocale, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${first}T00:00:00Z`));
  const lead = mondayIndex(first);
  const weekdays = L.weekdayShort.split(",");
  const currency = property?.currency ?? "EUR";

  return (
    <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start lg:gap-6">
      <div className="flex flex-col gap-3" data-testid="calendar-month">
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={L.propertiesLabel}
            className="h-9 min-w-0 flex-1 rounded-full border border-border bg-surface px-3.5 text-[13px] lg:max-w-80"
            value={pid}
            onChange={(e) => {
              if (e.target.value === "__strip") {
                router.push("/calendar?view=strip");
                return;
              }
              setSel(null);
              setRoomId("");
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
          <span className="flex-1 max-lg:hidden" />
          <button
            type="button"
            aria-label={L.prevMonth}
            className="h-9 rounded-full border border-border bg-surface px-3 text-[13px] font-semibold"
            onClick={() => {
              setSel(null);
              setFirst((f) => shiftMonth(f, -1));
            }}
          >
            <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
              ‹
            </span>
          </button>
          <strong className="min-w-22 text-center text-[13px] lg:min-w-32 lg:text-sm">
            {monthLong}
          </strong>
          <button
            type="button"
            aria-label={L.nextMonth}
            className="h-9 rounded-full border border-border bg-surface px-3 text-[13px] font-semibold"
            onClick={() => {
              setSel(null);
              setFirst((f) => shiftMonth(f, 1));
            }}
          >
            <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
              ›
            </span>
          </button>
        </div>
        {rooms.length > 1 ? (
          <div
            role="group"
            aria-label={plural(L.roomTypes, { n: rooms.length }, locale)}
            className="flex flex-wrap gap-1.5"
            data-testid="month-rooms"
          >
            {rooms.map((r) => (
              <button
                key={r.id}
                type="button"
                aria-pressed={r === rt}
                onClick={() => {
                  setSel(null);
                  setRoomId(r.id);
                }}
                className={cn(
                  "inline-flex h-8 items-center rounded-full border px-3 text-[13px] font-semibold pointer-coarse:h-11",
                  r === rt
                    ? "border-foreground bg-foreground text-background"
                    : "border-border-control text-muted hover:text-foreground",
                )}
              >
                {r.title}
              </button>
            ))}
          </div>
        ) : null}
        <div
          className="grid grid-cols-7 gap-1 text-center text-[10px] text-muted lg:gap-1.5 lg:text-xs"
          aria-hidden="true"
        >
          {weekdays.map((d) => (
            <span key={d}>{d}</span>
          ))}
        </div>
        <div
          // a swipe across selects nights, a swipe up or down scrolls the page
          className="grid touch-pan-y grid-cols-7 gap-1 select-none lg:gap-1.5"
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={drop}
          onPointerLeave={drop}
          role="group"
          aria-label={monthLong}
        >
          {dates.map((d, i) => {
            const at = {
              gridRow: Math.floor((lead + i) / 7) + 1,
              gridColumn: ((lead + i) % 7) + 1,
            };
            const cell = cellOf(d);
            const stay = stayOn(d);
            const shut = shutBy(d);
            const booked = !!stay || (soldOut(d) && !shut);
            const blocked = cell?.[1].stopSell === true;
            const isSel = lo !== null && hi !== null && d >= lo && d <= hi;
            const price = money(cell?.[1].rate, currency, locale);
            const left = many && d >= today ? fmt(L.left, { n: roomsLeft(d) ?? 0 }) : null;
            const inner = (
              <>
                <span
                  className={cn(
                    "text-[13px] leading-none font-semibold lg:text-sm",
                    !isSel && d === today && "text-accent underline",
                  )}
                >
                  {Number(d.slice(8))}
                </span>
                {stay || shut ? null : (
                  <span className="text-[10px] leading-tight opacity-80 lg:text-[13px]">
                    {booked && !many ? L.booked : blocked ? L.blocked : price}
                  </span>
                )}
                {left && !shut ? (
                  <span className="mt-auto text-[10px] leading-tight opacity-80 lg:text-xs">
                    {left}
                  </span>
                ) : null}
              </>
            );
            const cls = cn(
              "flex h-[62px] min-w-0 flex-col items-start gap-1 overflow-hidden rounded-[10px] border p-1.5 text-start focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:outline-none lg:h-[92px] lg:p-2.5",
              isSel
                ? "border-accent bg-accent text-accent-foreground"
                : booked || shut
                  ? "border-default bg-surface-secondary"
                  : "border-default bg-surface hover:border-accent",
              !isSel && d < today && "text-muted",
            );
            // the whole night in words: the tile's figures alone do not say which night or why
            const name = [
              day(d, locale),
              ...(stay
                ? [L.booked, stay.guest || channelName(stay.otaName)]
                : shut
                  ? [blockWords(shut, L)]
                  : booked && !many
                    ? [L.booked]
                    : [blocked ? L.blocked : price, left]),
            ]
              .filter(Boolean)
              .join(" · ");
            return stay && !isSel ? (
              <Link
                key={d}
                href={stayHref(stay)}
                className={cls}
                style={at}
                data-day={d}
                title={stay.guest || channelName(stay.otaName)}
                aria-label={name}
              >
                {inner}
              </Link>
            ) : (
              <button
                key={d}
                type="button"
                className={cls}
                style={{ ...at, ...(blocked && !isSel ? { backgroundImage: HATCH } : {}) }}
                title={shut ? blockWords(shut, L) : undefined}
                data-day={d}
                aria-pressed={isSel}
                aria-label={name}
                onPointerDown={(e) => down(d, e)}
                onClick={(e) => {
                  // a pointer has picked it already; Enter and Space arrive as a click alone
                  if (e.detail === 0) pick(d);
                }}
              >
                {inner}
              </button>
            );
          })}
          {/* over the tiles, which say the same in words and take the taps */}
          {bars.map(({ item, ...bar }) => {
            const guest = "guest" in item && "otaName" in item ? (item as Stay) : null;
            return (
              <span
                key={`${item.from}-${String(bar.week)}-${String(bar.lane)}`}
                aria-hidden="true"
                className={cn(
                  "pointer-events-none z-[1] h-[18px] min-w-0 self-end px-1.5 text-[11px] leading-[18px] font-semibold whitespace-nowrap lg:h-[26px] lg:px-2.5 lg:text-xs lg:leading-[26px]",
                  // two guests on the same night: one above the other
                  bar.lane === 0 ? "mb-[5px] lg:mb-[9px]" : "mb-6 lg:mb-9",
                  bar.starts ? "ms-1 rounded-s-full" : "-ms-0.5 lg:-ms-1",
                  bar.ends ? "me-1 rounded-e-full" : "-me-0.5 lg:-me-1",
                  !guest && "border border-border bg-default text-muted",
                )}
                style={{
                  gridRow: bar.week + 1,
                  gridColumn: `${String(bar.column + 1)} / span ${String(bar.nights)}`,
                  ...(guest
                    ? { background: channelColour(guest.otaName), color: channelInk(guest.otaName) }
                    : { backgroundImage: HATCH }),
                }}
                data-testid="month-bar"
              >
                {/* a name is cut at its own end, in whichever direction it runs */}
                <bdi className="block overflow-hidden lg:text-ellipsis rtl:text-right">
                  {guest ? guest.guest || channelName(guest.otaName) : blockWords(item as Block, L)}
                </bdi>
              </span>
            );
          })}
        </div>
        <p className="text-xs text-muted">{edits ? L.monthHint : L.monthHintRead}</p>
      </div>
      <div className="flex flex-col gap-5">
        {picked.length > 0 && plan && property ? (
          <MonthSheet
            key={`${lo!}-${hi!}`}
            L={L}
            property={property}
            planId={plan.id}
            dates={picked}
            currency={currency}
            cells={picked.map((d) => cellOf(d)?.[1] ?? {})}
            onClose={() => setSel(null)}
            onHistory={() =>
              setHistory({
                propertyId: property.id,
                ratePlanId: plan.id,
                night: picked[0]!,
                listing: property.title,
                plan: plan.title,
                onChannels: property.channels.some((c) => c !== "direct"),
              })
            }
            onSave={save}
          />
        ) : null}
        <section className="flex flex-col gap-2" aria-labelledby="month-stays">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="month-stays" className="text-base font-bold">
              <bdi>{property?.title}</bdi>
            </h2>
            {many ? null : (
              <span className="text-xs text-muted">
                {plural(L.nightsTaken, { n: taken, of: dates.length }, locale)}
              </span>
            )}
          </div>
          {guests.length === 0 ? (
            nameless ? null : (
              <p className="text-[13px] text-muted">{L.noStays}</p>
            )
          ) : (
            <ul
              className="scrollbar -mx-2 flex flex-col lg:max-h-[420px] lg:overflow-y-auto"
              data-testid="month-stays"
            >
              {listed.map((s) => (
                <li key={`${s.bookingId ?? s.linkId ?? ""}-${s.from}`}>
                  <Link
                    href={stayHref(s)}
                    className="flex items-center gap-2.5 rounded-xl px-2 py-2 hover:bg-default"
                  >
                    <span
                      aria-hidden="true"
                      className="h-8 w-1 shrink-0 rounded-full"
                      style={{ background: channelColour(s.otaName) }}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-semibold">
                        <bdi>{s.guest || L.guest}</bdi>
                      </span>
                      <span className="block truncate text-xs text-muted">
                        {stayDates(s.from, s.to, locale)} ·{" "}
                        {plural(L.nights, { n: nightsBetween(s.from, s.to) }, locale)}
                      </span>
                    </span>
                    <bdi className="shrink-0 text-xs text-muted">{channelName(s.otaName)}</bdi>
                  </Link>
                </li>
              ))}
              {listed.length < guests.length ? (
                <li>
                  <button
                    type="button"
                    className="w-full rounded-xl px-2 py-2 text-start text-[13px] font-semibold text-accent hover:bg-default"
                    onClick={() => setWholeOf(listKey)}
                    data-testid="month-stays-all"
                  >
                    {plural(L.allStays, { n: guests.length }, locale)}
                  </button>
                </li>
              ) : null}
            </ul>
          )}
        </section>
        {closed.length > 0 ? (
          <ul className="flex flex-col gap-1 text-xs" data-testid="closed-nights">
            {closed.map((b) => (
              <li key={`${b.reason}-${b.quoteId ?? b.site ?? ""}-${b.from}`} className="flex gap-2">
                <span
                  className="mt-0.5 size-3 shrink-0 rounded-[3px] border border-default"
                  style={{ backgroundImage: HATCH }}
                  aria-hidden
                />
                <span>
                  <bdi className="font-semibold">
                    {nightRange(
                      b.from < first ? first : b.from,
                      addDays(b.to, -1) > last ? last : addDays(b.to, -1),
                      locale,
                    )}
                  </bdi>{" "}
                  {b.quoteId ? (
                    <Link
                      href={`/reservations/quotes/${b.quoteId}`}
                      className="font-semibold text-accent hover:underline"
                    >
                      {blockWords(b, L)}
                    </Link>
                  ) : (
                    <bdi className="text-muted">{blockWords(b, L)}</bdi>
                  )}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        <May do="ari:bulk_execute">
          <Link
            href="/calendar?view=day"
            className="self-start text-xs font-semibold text-accent hover:underline"
          >
            {L.closeOutLink}{" "}
            <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
              →
            </span>
          </Link>
        </May>
      </div>
      {history ? (
        <NightHistory
          of={history}
          versionOf={(night) => cellOf(night)?.[3]}
          onClose={() => setHistory(null)}
          onPutBack={(undo) => {
            // the sheet still shows the price it was opened with
            setSel(null);
            setUndoIds([undo.id]);
            setMessage(L.putBackDone);
            void load();
          }}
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

/** The bottom sheet (design): dates and nights, price, open or block, minimum stay and note, save. */
function MonthSheet({
  L,
  property,
  planId,
  dates,
  currency,
  cells,
  onClose,
  onHistory,
  onSave,
}: {
  L: CalendarLabels;
  property: GridProperty;
  planId: string;
  dates: string[];
  currency: string;
  cells: Values[];
  onClose: () => void;
  onHistory: () => void;
  onSave: (s: { rate?: number; values: Values; note: string | null }) => Promise<void>;
}) {
  const locale = useLocale();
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const edits = useMay()("ari:update_rate");
  const symbol = money(0, currency, locale).replace(/[\d.,\s−-]/g, "") || currency;
  /** What the nights have in common, in words. */
  const read = <K extends keyof Values>(k: K, words: (v: NonNullable<Values[K]>) => string) => {
    const v = same(k);
    return v != null ? words(v) : cells.some((c) => c[k] != null) ? L.mixed : "—";
  };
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
    const r = price.trim() === "" ? undefined : parsePrice(price, currency);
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
    });
    setBusy(false);
  };

  return (
    <section
      className="fixed inset-x-0 bottom-0 z-40 flex flex-col gap-2.5 rounded-t-[20px] bg-surface px-4 pt-2.5 pb-[calc(env(safe-area-inset-bottom)+4rem)] shadow-[0_-12px_32px_rgba(20,23,22,.12)] lg:static lg:rounded-card lg:border lg:border-border lg:pb-5 lg:shadow-none"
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
      {edits ? (
        <>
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
        </>
      ) : (
        <dl
          className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 text-sm"
          data-testid="month-read"
        >
          {(
            [
              [L.pricePerNight, read("rate", (v) => money(v, currency, locale))],
              [
                L.status,
                blocked0
                  ? L.blocked
                  : same("stopSell") === undefined && cells.some((c) => c.stopSell)
                    ? L.mixed
                    : L.open,
              ],
              [L.minNights, read("minStay", String)],
              [L.privateNote, note0 || (notes.some(Boolean) ? L.mixed : "—")],
            ] as const
          ).map(([term, words]) => (
            <Fragment key={term}>
              <dt className="text-muted">{term}</dt>
              <dd className="text-end font-semibold tabular-nums">{words}</dd>
            </Fragment>
          ))}
        </dl>
      )}
      <button
        type="button"
        onClick={onHistory}
        aria-haspopup="dialog"
        className="inline-flex min-h-6 items-center self-center text-[13px] font-semibold text-accent hover:underline pointer-coarse:min-h-11"
        data-testid="month-history"
      >
        {L.history}
      </button>
    </section>
  );
}
