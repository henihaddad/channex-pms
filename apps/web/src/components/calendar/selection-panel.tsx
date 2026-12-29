"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { guestPrice, Money, parseAmount } from "@pms/core";
import type { CalendarLabels } from "@/components/calendar-labels";
import {
  cellOn,
  fmt,
  Kbd,
  mondayIndex,
  plural,
  type GridProperty,
  type RateCell,
  type Values,
} from "@/components/calendar-shared";
import { priceInput } from "@/components/calendar-price";
import { channelNameOf } from "@/lib/channels";
import { money as moneyText } from "@/lib/format";
import { KeptNote } from "./kept";
import { SmartNight, useNight } from "./night-details";
import { NightHistory, type PutBackAnswer } from "./night-history";
import { hasRooms, tipOn } from "./model";
import type { PlanRow } from "./rows";

export type SaveSpec = {
  scope: "selection" | "plans" | "all";
  rate?: number;
  /** Restriction values for one night, or null to leave it as it is. */
  restrictions: (date: string, current: Values) => Values | null;
  /** The note for every night, or null to leave notes alone. */
  note: string | null;
};

/** The editor for the selected nights (design: the side panel), saved with one press. */
export function SelectionPanel({
  L,
  nights,
  dates,
  rangeLabel,
  plans,
  cells,
  data,
  derivedOnly,
  bulk,
  onClose,
  onSave,
  onPreviewPercent,
  onApply,
  onCancelPreview,
  onUseTips,
  onDismissTips,
  onPutBack,
}: {
  L: CalendarLabels;
  nights: number;
  dates: string[];
  rangeLabel: string;
  plans: PlanRow[];
  cells: Array<{ row: PlanRow; cell: RateCell }>;
  data: GridProperty[];
  derivedOnly: boolean;
  bulk: { preview?: { cellCount: number; warnings: string[]; blocked: string[] }; ops?: unknown[] };
  onClose: () => void;
  onSave: (s: SaveSpec) => Promise<void>;
  onPreviewPercent: (pct: number) => void;
  onApply: () => void;
  onCancelPreview: () => void;
  /** Take the better prices waiting on the selected nights, or say no to them. */
  onUseTips: () => Promise<void>;
  onDismissTips: () => Promise<void>;
  onPutBack: (answer: PutBackAnswer) => void;
}) {
  const locale = useLocale();
  const tn = useTranslations("nightCard");
  const first = cells[0]?.cell[1];
  const currency = plans[0]?.property.currency ?? "EUR";
  const symbol = moneyText(0, currency, locale).replace(/[\d.,\s−-]/g, "") || currency;
  const uniform = <K extends keyof Values>(k: K): Values[K] | undefined => {
    const v = first?.[k];
    return cells.every((c) => c.cell[1][k] === v) ? v : undefined;
  };
  const listing = plans.length === 1 ? plans[0]! : null;
  const props = [...new Set(plans.map((p) => p.property))];
  const initialRate = uniform("rate");
  const initialBlocked = uniform("stopSell") === true;
  const initialMin = uniform("minStay");
  // a night without a maximum holds nothing or 0: both mean any number of nights
  const maximumOf = (v: Values | undefined): number => v?.maxStay ?? 0;
  const maximum = maximumOf(first);
  const sameMaximum = cells.every((c) => maximumOf(c.cell[1]) === maximum);
  const weekdays = L.weekdayShort.split(",");
  const initialCheckIn = weekdays.map((_, wd) => {
    const ofDay = cells.filter((c) => mondayIndex(c.cell[0]) === wd);
    return ofDay.length === 0 || !ofDay.every((c) => c.cell[1].closedToArrival === true);
  });
  const notes = cells.map((c) => c.row.property.notes[`${c.row.ratePlan.id}|${c.cell[0]}`] ?? "");
  const initialNote = notes.every((n) => n === notes[0]) ? (notes[0] ?? "") : "";

  const [price, setPrice] = useState(priceInput(initialRate, currency, locale));
  const [blocked, setBlocked] = useState(initialBlocked);
  const initialMinText =
    initialMin !== undefined ? String(initialMin) : cells.length > 1 ? "" : "1";
  const initialMaxText = sameMaximum && maximum > 0 ? String(maximum) : "";
  const [minStay, setMinStay] = useState(initialMinText);
  const [maxStay, setMaxStay] = useState(initialMaxText);
  const [checkIn, setCheckIn] = useState(initialCheckIn);
  const [note, setNote] = useState(initialNote);
  const [scope, setScope] = useState<SaveSpec["scope"]>("selection");
  const [pct, setPct] = useState("10");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  const ctd = uniform("closedToDeparture") === true;

  // null: typed but not a price; undefined: left empty
  const priceMinor = price.trim() === "" ? undefined : parseAmount(price, currency);
  const otas = [...new Set(props.flatMap((p) => p.channels))].filter(
    (c) => c !== "direct" && c !== "other",
  );
  const chanNames = otas.map((c) => channelNameOf(c as "airbnb"));
  const weekdayList =
    nights <= 7 ? dates.map((d) => L.weekdayNames.split(",")[mondayIndex(d)]).join(", ") : "";
  const title = listing
    ? `${listing.property.title} · ${rangeLabel}`
    : props.length === 1
      ? `${props[0]!.title} · ${rangeLabel}`
      : `${plural(L.listingsCount, { n: props.length }, locale)} · ${rangeLabel}`;

  const tips = cells.map((c) => tipOn(c.row.ratePlan, c.cell[0])).filter((x) => x !== undefined);
  // one night of one listing: what is known about it, not only what can be set
  const only = cells.length === 1 ? cells[0]! : null;
  const [night, again] = useNight(
    only?.row.ratePlan.id ?? null,
    only?.cell[0] ?? null,
    only?.cell[3] ?? 0,
  );
  const answerTips = async (run: () => Promise<void>) => {
    setBusy(true);
    await run();
    setBusy(false);
  };

  const save = async () => {
    if (priceMinor === null) {
      setError(L.priceUnreadable);
      return;
    }
    // a field that was emptied restricts nothing any more
    const min = minStay.trim() === "" ? 1 : Number(minStay);
    const max = ["", "—"].includes(maxStay.trim()) ? 0 : Number(maxStay);
    if (
      (minStay !== initialMinText && (!Number.isInteger(min) || min < 1)) ||
      (max !== 0 && (!Number.isInteger(max) || max < Math.max(1, min || 1)))
    ) {
      setError(L.invalidStay);
      return;
    }
    setError("");
    setBusy(true);
    await onSave({
      scope,
      rate: typeof priceMinor === "number" && priceMinor !== initialRate ? priceMinor : undefined,
      // only what the manager touched is written; a field left alone keeps each night's own value
      restrictions: (date, cur) => {
        const out: Values = {};
        if (blocked !== initialBlocked && (cur.stopSell === true) !== blocked)
          out.stopSell = blocked;
        if (minStay !== initialMinText && (cur.minStay ?? 1) !== min) out.minStay = min;
        if (maxStay !== initialMaxText && maximumOf(cur) !== max) out.maxStay = max;
        const wd = mondayIndex(date);
        if (checkIn[wd] !== initialCheckIn[wd] && (cur.closedToArrival === true) === checkIn[wd])
          out.closedToArrival = !checkIn[wd];
        return Object.keys(out).length > 0 ? out : null;
      },
      note: note !== initialNote ? note : null,
    });
    setBusy(false);
  };

  return (
    <aside
      className="flex flex-col gap-3 px-5 py-[18px] text-xs"
      data-testid="selection-panel"
      aria-label={title}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate font-sans text-[15px] font-bold">{title}</h2>
          <p className="mt-0.5 text-xs text-muted">
            {plural(L.nights, { n: nights }, locale)}
            {weekdayList ? ` · ${weekdayList}` : ""}
          </p>
        </div>
        {/* the name is the visible word; the key is a hint beside it (WCAG 2.5.3) */}
        <button
          type="button"
          className="inline-flex min-h-6 shrink-0 items-center gap-1.5 rounded-full px-1.5 text-xs font-semibold text-muted hover:bg-default hover:text-foreground pointer-coarse:min-h-11"
          onClick={onClose}
          aria-keyshortcuts="Escape"
          data-testid="panel-close"
        >
          {L.close}
          <span aria-hidden="true" className="hidden lg:inline-flex">
            <Kbd>Esc</Kbd>
          </span>
        </button>
      </div>

      {only ? (
        <KeptNote
          cell={cellOn(only.row.roomType.cells, only.cell[0])}
          date={only.cell[0]}
          windowMonths={only.row.property.windowMonths}
          several={hasRooms(only.row.roomType)}
          propertyId={only.row.property.id}
          className="rounded-xl bg-default p-3"
        />
      ) : null}
      {derivedOnly ? (
        <p className="rounded-xl bg-default p-3 text-muted">{L.derivedNote}</p>
      ) : (
        <>
          {only && tips.length === 1 ? (
            <SmartNight
              priceMinor={tips[0]![1]}
              nowMinor={only.cell[1].rate}
              minStay={tips[0]![2]}
              currency={currency}
              night={night}
              busy={busy}
              onUse={() => void answerTips(onUseTips)}
              onDismiss={() => void answerTips(onDismissTips)}
            />
          ) : tips.length > 1 ? (
            <button
              type="button"
              className="flex min-h-10 items-center justify-center gap-2 rounded-[10px] border border-amber-300 bg-amber-50 px-3 text-[13px] font-bold text-warning-soft-foreground hover:bg-amber-100 disabled:opacity-60 dark:bg-warning-soft"
              disabled={busy}
              onClick={() => void answerTips(onUseTips)}
              aria-keyshortcuts="a"
              data-testid="use-smart-prices"
            >
              <span aria-hidden="true">✦</span>
              {tn("tips.applySelected", { n: tips.length })}
              <span aria-hidden="true" className="hidden lg:inline-flex">
                <Kbd>A</Kbd>
              </span>
            </button>
          ) : null}
          <label className="flex flex-col gap-1.5 font-semibold" htmlFor="panel-price">
            {L.pricePerNight}
            <span className="flex items-center overflow-hidden rounded-[10px] border border-border focus-within:ring-2 focus-within:ring-accent">
              <span className="px-3 font-medium text-muted">{symbol}</span>
              <input
                id="panel-price"
                data-testid="panel-price"
                inputMode="decimal"
                className="h-[42px] min-w-0 flex-1 bg-transparent text-lg font-bold outline-none"
                value={price}
                placeholder={initialRate === undefined && cells.length > 1 ? L.mixed : ""}
                onChange={(e) => setPrice(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void save();
                }}
              />
              <button
                type="button"
                className="flex h-[42px] items-center border-s border-border px-3 font-semibold text-accent"
                onClick={() => {
                  setMore(true);
                  requestAnimationFrame(() => document.getElementById("panel-pct")?.focus());
                }}
              >
                ±%
              </button>
            </span>
          </label>
          <div className="flex flex-wrap gap-1.5">
            {initialRate !== undefined &&
            typeof priceMinor === "number" &&
            priceMinor !== initialRate ? (
              <span className="rounded-full bg-default px-2.5 py-[3px] font-semibold text-muted">
                {fmt(L.was, { price: moneyText(initialRate, currency, locale) })}
              </span>
            ) : null}
            {typeof priceMinor === "number"
              ? otas.slice(0, 2).map((ch) => {
                  const p0 = props[0]!;
                  const shown = guestPrice(Money.of(priceMinor, currency), p0.markupBps[ch] ?? 0);
                  return (
                    <span
                      key={ch}
                      className="rounded-full bg-default px-2.5 py-[3px] font-semibold text-muted"
                    >
                      {fmt(L.channelShows, {
                        channel: channelNameOf(ch as "airbnb"),
                        price: moneyText(shown.minor, currency, locale),
                      })}
                    </span>
                  );
                })
              : null}
          </div>
          <div className="flex gap-1.5" role="group">
            <button
              type="button"
              aria-pressed={!blocked}
              data-testid="panel-open"
              onClick={() => setBlocked(false)}
              className={`flex-1 rounded-[10px] p-[9px] text-[13px] font-semibold ${!blocked ? "bg-foreground text-background" : "border border-border text-muted"}`}
            >
              {L.open}
            </button>
            <button
              type="button"
              aria-pressed={blocked}
              data-testid="panel-block"
              onClick={() => setBlocked(true)}
              className={`flex-1 rounded-[10px] p-[9px] text-[13px] font-semibold ${blocked ? "bg-foreground text-background" : "border border-border text-muted"}`}
            >
              {L.block}
            </button>
          </div>
          <div className="font-semibold">
            {L.openOn}
            <div className="mt-1.5 flex flex-wrap gap-1">
              {[...otas, "direct"].map((ch) => (
                <span
                  key={ch}
                  className={`rounded-full px-2.5 py-[5px] text-[11px] font-semibold ${blocked ? "border border-border text-muted" : "bg-foreground text-background"}`}
                >
                  {channelNameOf(ch as "airbnb")}
                </span>
              ))}
            </div>
            <span className="mt-1 block text-[11px] font-normal text-muted">{L.openOnNote}</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 font-semibold" htmlFor="panel-min-stay">
              {L.minNights}
              <input
                id="panel-min-stay"
                inputMode="numeric"
                className="h-9 rounded-[10px] border border-border bg-surface text-center font-semibold outline-none focus:ring-2 focus:ring-accent"
                value={minStay}
                onChange={(e) => setMinStay(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 font-semibold" htmlFor="panel-max-stay">
              {L.maxNights}
              <input
                id="panel-max-stay"
                inputMode="numeric"
                placeholder={sameMaximum ? "—" : L.mixed}
                className="h-9 rounded-[10px] border border-border bg-surface text-center font-semibold outline-none focus:ring-2 focus:ring-accent"
                value={maxStay}
                onChange={(e) => setMaxStay(e.target.value)}
              />
            </label>
          </div>
          <div className="font-semibold">
            {L.checkInAllowed}
            <div className="mt-1.5 flex gap-1" role="group" aria-label={L.checkInAllowed}>
              {weekdays.map((d, i) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={checkIn[i]}
                  onClick={() => setCheckIn((x) => x.map((v, j) => (j === i ? !v : v)))}
                  className={`flex-1 rounded-lg py-1.5 text-[11px] font-semibold ${checkIn[i] ? "bg-foreground text-background" : "border border-border text-muted"}`}
                >
                  {d}
                </button>
              ))}
            </div>
          </div>
          <label className="flex flex-col gap-1 font-semibold" htmlFor="panel-note">
            {L.privateNote}
            <input
              id="panel-note"
              placeholder={L.privateNotePlaceholder}
              className="h-9 rounded-[10px] border border-border bg-surface px-2.5 text-[13px] font-normal outline-none focus:ring-2 focus:ring-accent"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={500}
            />
          </label>
          <label className="flex flex-col gap-1 font-semibold" htmlFor="panel-scope">
            {L.applyTo}
            <select
              id="panel-scope"
              className="h-9 rounded-[10px] border border-border bg-surface px-2.5 text-[13px] font-normal"
              value={scope}
              onChange={(e) => setScope(e.target.value as SaveSpec["scope"])}
            >
              <option value="selection">
                {listing
                  ? fmt(L.applySelection, {
                      plan: `${listing.property.title} · ${listing.ratePlan.title}`,
                    })
                  : L.applySelected}
              </option>
              <option value="plans">{L.applyAllPlans}</option>
              {data.length > 1 ? <option value="all">{L.applyAll}</option> : null}
            </select>
          </label>
          {error ? <p className="text-danger">{error}</p> : null}
          <button
            type="button"
            className="flex h-11 items-center justify-center gap-2.5 rounded-[10px] bg-accent text-sm font-bold text-accent-foreground disabled:opacity-60"
            onClick={() => void save()}
            disabled={busy}
            data-testid="panel-save-price"
          >
            {plural(L.saveNights, { n: nights }, locale)}
            <Kbd>↵</Kbd>
          </button>
          <p className="text-[11px] text-muted">
            {chanNames.length > 0
              ? fmt(L.panelReaches, { channels: chanNames.join(` ${L.andWord} `) })
              : L.panelReachesNone}{" "}
            <Kbd>⌘Z</Kbd> {L.undoesHint}
          </p>
          <details
            className="rounded-xl border border-border"
            open={more}
            onToggle={(e) => setMore((e.target as HTMLDetailsElement).open)}
          >
            <summary className="cursor-pointer px-3 py-2 font-semibold text-muted select-none">
              {L.advanced}
            </summary>
            <div className="space-y-3 border-t border-border p-3">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={ctd}
                  onChange={(e) =>
                    void onSave({
                      scope: "selection",
                      restrictions: () => ({ closedToDeparture: e.target.checked }),
                      note: null,
                    })
                  }
                />
                {L.closedToDeparture}
              </label>
              <div className="space-y-1.5">
                <label className="font-semibold text-muted" htmlFor="panel-pct">
                  {L.adjustPercent}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="panel-pct"
                    data-testid="panel-pct"
                    type="number"
                    className="h-9 w-20 rounded-[10px] border border-border bg-surface px-3 outline-none focus:ring-2 focus:ring-accent"
                    value={pct}
                    onChange={(e) => setPct(e.target.value)}
                  />
                  <span className="text-muted">%</span>
                  <button
                    type="button"
                    className="ms-auto h-9 rounded-full border border-border px-3 font-semibold"
                    data-testid="panel-preview-pct"
                    onClick={() => {
                      const n = Number(pct);
                      if (Number.isFinite(n) && n !== 0) onPreviewPercent(n);
                    }}
                  >
                    {L.preview}
                  </button>
                </div>
              </div>
              {bulk.preview ? (
                <div className="space-y-2 rounded-xl bg-default p-3" data-testid="bulk-preview">
                  <p className="font-medium">
                    {plural(L.wouldChange, { n: bulk.preview.cellCount }, locale)}{" "}
                    {L.nothingChanged}
                  </p>
                  {bulk.preview.warnings.map((w) => (
                    <p key={w} className="text-warning-soft-foreground">
                      {w}
                    </p>
                  ))}
                  {bulk.preview.blocked.map((w) => (
                    <p key={w} className="text-danger">
                      {w}
                    </p>
                  ))}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className="h-8 rounded-full bg-accent px-3 font-semibold text-accent-foreground disabled:opacity-50"
                      data-testid="bulk-apply"
                      disabled={bulk.preview.blocked.length > 0 || !bulk.ops}
                      onClick={onApply}
                    >
                      {plural(L.apply, { n: bulk.preview.cellCount }, locale)}
                    </button>
                    <button
                      type="button"
                      className="h-8 rounded-full border border-border px-3 font-semibold"
                      onClick={onCancelPreview}
                    >
                      {L.cancel}
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          </details>
        </>
      )}
      {only ? (
        <NightHistory
          night={night}
          currency={currency}
          hotkey
          onAgain={again}
          onPutBack={onPutBack}
        />
      ) : null}
    </aside>
  );
}
