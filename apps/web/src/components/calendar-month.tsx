"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import Link from "@/components/link";
import type { CalendarLabels } from "@/components/calendar-labels";
import {
  addDays,
  cellOn,
  covers,
  keptWhy,
  NOTHING_BOOKED,
  plural,
  type Block,
  type Elsewhere,
  type GridHoliday,
  type GridProperty,
  type OnTheBooks,
  type Stay,
  type Values,
} from "@/components/calendar-shared";
import { Dock, liftAboveDock } from "@/components/calendar/dock";
import { asItIsNow, gapFix, gapsOf, hasRooms, tipOn } from "@/components/calendar/model";
import { MonthSheet } from "@/components/calendar/month-sheet";
import { MonthWeeks } from "@/components/calendar/month-weeks";
import type { PutBackAnswer } from "@/components/calendar/night-history";
import { LinkedCard, whatLinkSays, type OpenLinked } from "@/components/calendar/linked-card";
import { BlockCard, type OpenBlock } from "@/components/calendar/room-panel";
import { StayCard } from "@/components/calendar/stay-card";
import { undoPrices } from "@/components/smart-pricing/undo";
import { Button, useToast } from "@/components/ui";
import { loadStaysAction, saveNightNotesAction } from "@/app/(console)/calendar/calendar.actions";
import {
  applyTipsAction,
  dismissTipsAction,
} from "@/app/(console)/calendar/pricing/pricing.actions";
import { moveRoomsAction, undoStayAction } from "@/app/(console)/calendar/rooms.actions";
import { useToday } from "@/lib/use-today";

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
 * One listing, one month (CAL-9): the calendar a phone opens. Guests' names lie over the nights
 * they sleep, free nights show their price and the better one waiting on it, and a tap picks
 * nights to price, close or open through the same path, undo and push as the strip.
 */
export function CalendarMonth({
  properties,
  propertyId: initialProperty,
  start,
  dayHere,
  viewSwitch,
  labels: L,
}: {
  properties: Array<{ id: string; title: string; timezone: string }>;
  propertyId?: string;
  start: string;
  dayHere: { today: string; zone: string };
  viewSwitch: ReactNode;
  labels: CalendarLabels;
}) {
  const locale = useLocale();
  const t = useTranslations("stays");
  const tn = useTranslations("nightCard");
  const th = useTranslations("holidays");
  const dateLocale = locale === "en" ? "en-GB" : locale;
  const router = useRouter();
  const [pid, setPid] = useState(initialProperty ?? properties[0]?.id ?? "");
  const [first, setFirst] = useState(monthStart(start));
  const [property, setProperty] = useState<GridProperty | null>(null);
  const [holidays, setHolidays] = useState<GridHoliday[]>([]);
  const [typeId, setTypeId] = useState<string | null>(null);
  const [stays, setStays] = useState<OnTheBooks>(NOTHING_BOOKED);
  /** The two ends picked, in the order they were; `open` while the second is still to come. */
  const [sel, setSel] = useState<{ a: string; b: string; open: boolean } | null>(null);
  const [openStay, setOpenStay] = useState<Stay | null>(null);
  const [openBlock, setOpenBlock] = useState<OpenBlock | null>(null);
  const [openLinked, setOpenLinked] = useState<OpenLinked | null>(null);
  const [toast, show] = useToast();
  const last = monthEnd(first);
  /** The listing's own day: the month shows one home, wherever the others are. */
  const today = useToday({
    today: dayHere.today,
    zone: properties.find((p) => p.id === pid)?.timezone ?? dayHere.zone,
  });

  const load = useCallback(async () => {
    if (!pid) return;
    const q = new URLSearchParams({ from: first, to: last, propertyId: pid });
    const res = await fetch(`/api/v1/ari/grid?${q.toString()}`, { cache: "no-store" }).catch(
      () => null,
    );
    if (!res?.ok) return show({ text: L.loadFailed, error: true });
    const body = (await res.json()) as { properties: GridProperty[]; holidays?: GridHoliday[] };
    setProperty(body.properties[0] ?? null);
    setHolidays(body.holidays ?? []);
    // the bars need booking:read; without it the month still shows prices and availability
    setStays(
      await loadStaysAction({ from: first, to: last, propertyIds: [pid] }).catch(
        () => NOTHING_BOOKED,
      ),
    );
  }, [pid, first, last, L.loadFailed, show]);
  useEffect(() => {
    const h = setTimeout(() => void load(), 0);
    return () => clearTimeout(h);
  }, [load]);

  const lastPicked = sel?.b;
  useEffect(() => {
    if (lastPicked) liftAboveDock(document.querySelector(`[data-day="${lastPicked}"]`));
  }, [lastPicked]);

  /** What a change says afterwards, with its way back. */
  const done = (text: string, back?: () => Promise<boolean>) =>
    show({
      text,
      ...(back
        ? {
            action: {
              label: L.undo,
              run: async () => {
                const ok = await back();
                await load();
                show(ok ? { text: L.undone } : { text: L.editFailed, error: true });
              },
            },
          }
        : {}),
    });

  const base = (rt: GridProperty["roomTypes"][number]) =>
    rt.ratePlans.find((rp) => rp.parentRatePlanId === null);
  const types = property?.roomTypes.filter((rt) => base(rt)) ?? [];
  const rt = types.find((x) => x.id === typeId) ?? types[0];
  const plan = rt && base(rt);
  const dates = useMemo(() => {
    const out: string[] = [];
    for (let d = first; d <= last; d = addDays(d, 1)) out.push(d);
    return out;
  }, [first, last]);
  const picked = sel
    ? sel.a < sel.b
      ? { from: sel.a, to: sel.b }
      : { from: sel.b, to: sel.a }
    : null;
  const nights = picked ? dates.filter((d) => picked.from <= d && d <= picked.to) : [];
  const names = useMemo(
    () => new Map(holidays.map((h) => [h.date, th.has(h.code) ? th(h.code) : h.code])),
    [holidays, th],
  );
  const ahead = dates.filter((d) => d >= today);
  const free = rt ? ahead.filter((d) => (cellOn(rt.cells, d)?.[1] ?? 0) > 0).length : 0;
  const kept = rt ? ahead.filter((d) => keptWhy(cellOn(rt.cells, d)) !== null).length : 0;
  const tips = plan ? ahead.filter((d) => tipOn(plan, d)) : [];
  const gaps = property && rt && plan ? gapsOf(property, rt, plan, stays.blocks, dates, today) : [];

  const openThere = (x: Elsewhere | Block) =>
    setOpenLinked(whatLinkSays(property ? [property] : [], x));
  /** A stay's card; nights slept here before a move belong to a stay that is elsewhere now. */
  const openBar = (s: Stay) =>
    s.gone ? router.push(`/reservations/${s.bookingId}`) : setOpenStay(s);

  /** A tap picks a night; the next one closes the range, and a third starts again. */
  const pick = (d: string) =>
    setSel((s) =>
      s?.open && s.a === s.b && s.a !== d
        ? { a: s.a, b: d, open: false }
        : { a: d, b: d, open: true },
    );
  const go = (n: number) => {
    setSel(null);
    setFirst((f) => shiftMonth(f, n));
  };

  const write = async (
    kind: "rates" | "restrictions",
    edits: Array<{ ratePlanId: string; date: string; values: Values }>,
  ): Promise<Array<{ id: string; propertyId: string }> | null> => {
    if (edits.length === 0) return [];
    const res = await fetch(`/api/v1/ari/${kind}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ propertyId: pid, edits }),
    }).catch(() => null);
    if (!res?.ok) {
      show({ text: L.editFailed, error: true });
      return null;
    }
    const body = (await res.json().catch(() => ({}))) as { undoId?: string | null };
    return body.undoId ? [{ id: body.undoId, propertyId: pid }] : [];
  };

  const save = async (s: { rate?: number; values: Values; note: string | null }) => {
    if (!plan) return;
    const { rate } = s;
    const forEach = (values: Values) =>
      nights.map((date) => ({ ratePlanId: plan.id, date, values }));
    const rates = await write("rates", rate === undefined ? [] : forEach({ rate }));
    if (!rates) return;
    const rules = await write(
      "restrictions",
      Object.keys(s.values).length > 0 ? forEach(s.values) : [],
    );
    if (!rules) return;
    if (s.note !== null)
      await saveNightNotesAction({
        propertyId: pid,
        notes: nights.map((date) => ({ ratePlanId: plan.id, date, body: s.note! })),
      });
    const undo = [...rates, ...rules];
    setSel(null);
    await load();
    done(
      plural(L.savedNights, { n: nights.length }, locale),
      undo.length > 0 ? () => undoPrices(undo) : undefined,
    );
  };

  const takeTips = async (on: string[]) => {
    if (!plan) return;
    const r = await applyTipsAction({ ratePlanIds: [plan.id], dates: on }).catch(() => null);
    if (!r) return show({ text: L.editFailed, error: true });
    setSel(null);
    await load();
    done(
      tn("tips.applied", { n: r.nights }),
      r.undo.length > 0 ? () => undoPrices(r.undo) : undefined,
    );
  };
  /** A price went back from the history of its night: like any other change, with its undo. */
  const putBack = async (r: PutBackAnswer) => {
    if (r.ok) setSel(null);
    await load();
    if (!r.ok) return show({ text: r.text ?? L.editFailed, error: true });
    const { undo } = r;
    done(r.text, undo ? () => undoPrices([undo]) : undefined);
  };
  const openGaps = async () => {
    const undo = await write(
      "restrictions",
      gaps.flatMap((g) =>
        gapFix(g).map(({ cell, minStay }) => ({
          ratePlanId: g.ratePlan.id,
          date: cell[0],
          values: { minStay },
        })),
      ),
    );
    if (!undo) return;
    await load();
    done(tn("gapFixed", { n: gaps.length }), () => undoPrices(undo));
  };

  const monthLong = new Intl.DateTimeFormat(dateLocale, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${first}T00:00:00Z`));
  const arrow =
    "grid size-9 shrink-0 place-items-center rounded-full border border-border bg-surface text-base font-semibold hover:bg-default pointer-coarse:size-11";
  const field =
    "h-9 min-w-0 rounded-full border border-border bg-surface px-3.5 text-[13px] font-semibold pointer-coarse:h-11";

  return (
    <div
      className={`flex flex-col gap-3 lg:max-w-[760px] ${nights.length > 0 ? "max-lg:pb-[52dvh]" : ""}`}
      data-testid="calendar-month"
    >
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label={L.propertiesLabel}
          className={`${field} flex-1 basis-32`}
          value={pid}
          onChange={(e) => {
            if (e.target.value === "__strip") {
              router.push("/calendar?view=strip");
              return;
            }
            setSel(null);
            setTypeId(null);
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
        {viewSwitch}
        {types.length > 1 && rt ? (
          <select
            aria-label={t("roomType")}
            className={`${field} flex-1 basis-32`}
            value={rt.id}
            onChange={(e) => {
              setSel(null);
              setTypeId(e.target.value);
            }}
            data-testid="month-room-type"
          >
            {types.map((x) => (
              <option key={x.id} value={x.id}>
                {x.title}
              </option>
            ))}
          </select>
        ) : null}
        <div className="flex items-center gap-1.5 max-sm:w-full">
          <button type="button" aria-label={L.prevMonth} className={arrow} onClick={() => go(-1)}>
            <span aria-hidden="true">‹</span>
          </button>
          <h2
            className="min-w-32 flex-1 text-center font-sans text-[15px] font-bold"
            aria-live="polite"
          >
            {monthLong}
          </h2>
          <button type="button" aria-label={L.nextMonth} className={arrow} onClick={() => go(1)}>
            <span aria-hidden="true">›</span>
          </button>
        </div>
      </div>
      {property && rt && plan ? (
        <>
          {ahead.length > 0 ? (
            <div className="flex min-h-8 flex-wrap items-center gap-2 text-[13px] text-muted">
              <span className="me-auto">
                {t("nightsFree", { n: free })}
                {kept > 0 ? ` · ${tn("kept.count", { n: kept })}` : null}
              </span>
              {gaps.length > 0 ? (
                <Button size="sm" variant="secondary" onClick={() => void openGaps()}>
                  {tn("gapsShort", { n: gaps.length })}
                </Button>
              ) : null}
              {tips.length > 0 ? (
                <Button
                  size="sm"
                  variant="soft"
                  onClick={() => void takeTips(tips)}
                  data-testid="month-use-tips"
                >
                  <span aria-hidden="true">✦</span> {tn("tips.applySelected", { n: tips.length })}
                </Button>
              ) : null}
            </div>
          ) : null}
          <MonthWeeks
            L={L}
            first={first}
            dates={dates}
            today={today}
            rt={rt}
            plan={plan}
            books={stays}
            holidays={names}
            currency={property.currency}
            label={`${property.title} · ${monthLong}`}
            picked={picked}
            onPick={pick}
            onRange={(a, b) => setSel({ a, b, open: false })}
            onOpenStay={openBar}
            onOpenTaken={(bookingId) => router.push(`/reservations/${bookingId}`)}
            onOpenLinked={openThere}
            onOpenBlock={(b) =>
              b.link
                ? openThere(b)
                : setOpenBlock({
                    propertyId: b.propertyId,
                    blockId: b.id,
                    unitId: b.unitId,
                    room: rt.units.find((u) => u.id === b.unitId)?.name ?? property.title,
                    from: b.from,
                    to: b.to,
                    reason: b.reason,
                    note: b.note,
                  })
            }
          />
        </>
      ) : (
        <div className="h-[420px] animate-pulse rounded-card bg-default" aria-hidden="true" />
      )}
      {names.size > 0 ? (
        <p className="text-xs text-muted">
          <span
            aria-hidden="true"
            className="me-1.5 inline-block size-1.5 rounded-full bg-amber-500 align-middle"
          />
          {[...names].map(([d, name]) => `${String(Number(d.slice(8)))} ${name}`).join(" · ")}
        </p>
      ) : null}
      <p className="text-xs text-muted">{L.monthHint}</p>
      <Link
        href="/calendar?view=day"
        className="self-start text-xs font-semibold text-accent hover:underline"
      >
        {L.closeOutLink} <span className="inline-block rtl:-scale-x-100">→</span>
      </Link>

      {nights.length > 0 && plan && property && rt ? (
        <Dock>
          <MonthSheet
            key={nights.join()}
            L={L}
            property={property}
            roomType={rt}
            plan={plan}
            dates={nights}
            cells={nights.map((d) => cellOn(plan.cells, d)?.[1] ?? {})}
            version={cellOn(plan.cells, nights[0]!)?.[3] ?? 0}
            guests={
              hasRooms(rt)
                ? stays.stays.filter(
                    (s) => s.roomTypeId === rt.id && nights.some((d) => covers(s, d)),
                  )
                : []
            }
            elsewhere={
              hasRooms(rt)
                ? stays.elsewhere.filter(
                    (x) => x.roomTypeId === rt.id && nights.some((d) => covers(x, d)),
                  )
                : []
            }
            onClose={() => setSel(null)}
            onSave={save}
            onUseTips={() => takeTips(nights)}
            onDismissTips={async () => {
              await dismissTipsAction({ ratePlanId: plan.id, dates: nights }).catch(() => null);
              setSel(null);
              await load();
              done(tn("tips.dismissed"));
            }}
            onPutBack={(r) => void putBack(r)}
            onOpenStay={openBar}
            onOpenLinked={openThere}
          />
        </Dock>
      ) : null}
      <StayCard
        stay={openStay && asItIsNow(stays.stays, openStay)}
        today={today}
        onClose={() => setOpenStay(null)}
        onMoved={(moves, message, propertyId) => {
          void load();
          done(message, async () => (await moveRoomsAction({ propertyId, moves })).ok);
        }}
        onDates={(r) => {
          setOpenStay(null);
          void load();
          done(r.message, async () => (await undoStayAction(r.undo)).ok);
        }}
        onChanged={() => void load()}
      />
      <LinkedCard L={L} open={openLinked} onClose={() => setOpenLinked(null)} />
      <BlockCard
        L={L}
        block={openBlock}
        rangeLabel={openBlock ? t("nights", { n: nightsIn(openBlock) }) : ""}
        onClose={() => setOpenBlock(null)}
        onFreed={(_, message) => {
          setOpenBlock(null);
          void load();
          done(message);
        }}
      />
      {toast}
    </div>
  );
}

const nightsIn = (x: { from: string; to: string }): number =>
  Math.round((Date.parse(`${x.to}T00:00:00Z`) - Date.parse(`${x.from}T00:00:00Z`)) / 86_400_000);
