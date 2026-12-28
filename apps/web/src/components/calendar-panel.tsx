import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useLocale } from "next-intl";
import { guestPrice, Money, parseAmount } from "@pms/core";
import type { PlanRow } from "@/components/calendar-grid";
import type { CalendarLabels } from "@/components/calendar-labels";
import { priceInput } from "@/components/calendar-price";
import {
  fmt,
  Kbd,
  listOf,
  mondayIndex,
  plural,
  type GridProperty,
  type RateCell,
  type Values,
} from "@/components/calendar-shared";
import { KeepPrice, WhyPanel } from "@/components/calendar-why";
import { channelNameOf } from "@/lib/channels";
import { money as moneyText } from "@/lib/format";

/** What one press of Save writes: only what was touched. */
export type SaveSpec = {
  scope: "selection" | "plans" | "all";
  rate?: number;
  /** Restriction values for one night, or null to leave it as it is. */
  restrictions: (date: string, current: Values) => Values | null;
  /** The note for every night, or null to leave notes alone. */
  note: string | null;
  /** "Keep my price": out of the price rules' reach, back to them, or null to leave it as it is. */
  keep: boolean | null;
};

/** Escape leaves the panel from any of its fields. It listens on the element: a region is no control. */
function useEscape(leave: () => void) {
  const ref = useRef<HTMLElement>(null);
  const onEscape = useEffectEvent(leave);
  useEffect(() => {
    const el = ref.current;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onEscape();
    };
    el?.addEventListener("keydown", onKey);
    return () => el?.removeEventListener("keydown", onKey);
  }, []);
  return ref;
}

const field =
  "h-9 rounded-[10px] border border-border-control bg-surface text-[13px] font-normal outline-none focus:ring-2 focus:ring-accent";

/**
 * The editor for the selected nights (CAL-2), beside the strip, or a sheet over it on a phone, so
 * it is always in view with the nights it changes. What a manager sets every day is in sight, the
 * rest one press away, and Save never scrolls out of reach.
 */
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
}) {
  const locale = useLocale();
  const region = useEscape(onClose);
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
  const rulesReach = cells.some(
    (c) => c.row.property.smartPricing.mode !== "off" || c.cell[4] !== undefined,
  );
  const initialKeep = cells.length > 0 && cells.every((c) => c.cell[4]?.pinned === true);

  const [price, setPrice] = useState(priceInput(initialRate, currency, locale));
  const [blocked, setBlocked] = useState(initialBlocked);
  const initialMinText =
    initialMin !== undefined ? String(initialMin) : cells.length > 1 ? "" : "1";
  const initialMaxText = sameMaximum && maximum > 0 ? String(maximum) : "";
  const [minStay, setMinStay] = useState(initialMinText);
  const [maxStay, setMaxStay] = useState(initialMaxText);
  const [checkIn, setCheckIn] = useState(initialCheckIn);
  const [note, setNote] = useState(initialNote);
  const [keep, setKeep] = useState(initialKeep);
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
      keep: keep !== initialKeep ? keep : null,
    });
    setBusy(false);
  };

  return (
    <aside
      ref={region}
      className="fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+3.5rem)] z-40 flex max-h-[70dvh] flex-col rounded-t-[20px] border border-border bg-surface text-xs shadow-float md:sticky md:inset-x-auto md:top-[78px] md:bottom-auto md:z-10 md:max-h-[calc(100dvh-6rem)] md:rounded-card md:shadow-none"
      data-testid="selection-panel"
      aria-label={title}
    >
      <div className="flex shrink-0 items-start justify-between gap-2 px-5 pt-4 pb-3">
        <div className="min-w-0">
          <h2 className="font-sans text-[15px] font-bold break-words">{title}</h2>
          <p className="mt-0.5 text-muted">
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

      {derivedOnly ? (
        <p className="mx-5 mb-5 rounded-xl bg-default p-3 text-muted">{L.derivedNote}</p>
      ) : (
        <>
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 pt-0.5 pb-4">
            <label className="flex flex-col gap-1.5 font-semibold" htmlFor="panel-price">
              {L.pricePerNight}
              <span className="flex shrink-0 items-center overflow-hidden rounded-[10px] border border-border-control focus-within:ring-2 focus-within:ring-accent">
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
                  aria-label={L.adjustPercent}
                  title={L.adjustPercent}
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
            <PriceChips
              L={L}
              locale={locale}
              currency={currency}
              was={initialRate}
              now={typeof priceMinor === "number" ? priceMinor : undefined}
              otas={otas}
              pricing={props[0]?.pricing}
            />
            <WhyPanel
              nights={cells.map((c) => ({ values: c.cell[1], rules: c.cell[4] }))}
              currency={currency}
              href={
                props.length === 1 ? `/calendar/rules/listing/${props[0]!.id}` : "/calendar/rules"
              }
              L={L}
              locale={locale}
            />
            {rulesReach ? (
              <KeepPrice
                checked={keep}
                onChange={setKeep}
                holdHours={props[0]?.smartPricing.holdHours ?? null}
                L={L}
                locale={locale}
              />
            ) : null}
            <div className="flex shrink-0 gap-1.5" role="group" aria-label={L.status}>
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
            <div className="grid shrink-0 grid-cols-2 gap-2">
              <label className="flex flex-col gap-1 font-semibold" htmlFor="panel-min-stay">
                {L.minNights}
                <input
                  id="panel-min-stay"
                  inputMode="numeric"
                  className={`${field} text-center font-semibold`}
                  value={minStay}
                  placeholder={initialMin === undefined && cells.length > 1 ? L.mixed : ""}
                  onChange={(e) => setMinStay(e.target.value)}
                />
              </label>
              <label className="flex flex-col gap-1 font-semibold" htmlFor="panel-max-stay">
                {L.maxNights}
                <input
                  id="panel-max-stay"
                  inputMode="numeric"
                  placeholder={sameMaximum ? "—" : L.mixed}
                  className={`${field} text-center font-semibold`}
                  value={maxStay}
                  onChange={(e) => setMaxStay(e.target.value)}
                />
              </label>
            </div>
            <label className="flex shrink-0 flex-col gap-1 font-semibold" htmlFor="panel-note">
              {L.privateNote}
              <input
                id="panel-note"
                placeholder={L.privateNotePlaceholder}
                className={`${field} px-2.5`}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={500}
              />
            </label>
            <details
              className="shrink-0 rounded-xl border border-border"
              open={more}
              onToggle={(e) => setMore((e.target as HTMLDetailsElement).open)}
            >
              <summary className="cursor-pointer px-3 py-2 font-semibold select-none">
                {L.advanced}
                <span className="block ps-4 text-[11px] font-normal text-muted">
                  {L.advancedHint}
                </span>
              </summary>
              <div className="flex flex-col gap-3 border-t border-border p-3">
                <label className="flex flex-col gap-1 font-semibold" htmlFor="panel-scope">
                  {L.applyTo}
                  <select
                    id="panel-scope"
                    className={`${field} px-2.5`}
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
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    className="size-4 accent-accent"
                    checked={ctd}
                    onChange={(e) =>
                      void onSave({
                        scope: "selection",
                        restrictions: () => ({ closedToDeparture: e.target.checked }),
                        note: null,
                        keep: null,
                      })
                    }
                  />
                  {L.closedToDeparture}
                </label>
                <div className="space-y-1.5">
                  <label className="font-semibold" htmlFor="panel-pct">
                    {L.adjustPercent}
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      id="panel-pct"
                      data-testid="panel-pct"
                      type="number"
                      className={`${field} w-20 px-3`}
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
          </div>
          <div className="flex shrink-0 flex-col gap-2 border-t border-border px-5 py-3">
            {error ? (
              <p className="text-danger" role="alert">
                {error}
              </p>
            ) : null}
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
                ? fmt(L.panelReaches, { channels: listOf(chanNames, locale) })
                : L.panelReachesNone}{" "}
              <Kbd>⌘Z</Kbd> {L.undoesHint}
            </p>
          </div>
        </>
      )}
    </aside>
  );
}

/** What the price was, and what two of its channels will show for the new one. */
function PriceChips({
  L,
  locale,
  currency,
  was,
  now,
  otas,
  pricing,
}: {
  L: CalendarLabels;
  locale: string;
  currency: string;
  was: number | undefined;
  now: number | undefined;
  otas: readonly string[];
  pricing: GridProperty["pricing"] | undefined;
}) {
  if (now === undefined) return null;
  const chip = "rounded-full bg-default px-2.5 py-[3px] font-semibold text-muted";
  const shown = pricing ? otas.slice(0, 2) : [];
  if (shown.length === 0 && (was === undefined || was === now)) return null;
  return (
    <div className="flex shrink-0 flex-wrap gap-1.5">
      {was !== undefined && was !== now ? (
        <span className={chip}>{fmt(L.was, { price: moneyText(was, currency, locale) })}</span>
      ) : null}
      {shown.map((ch) => (
        <span key={ch} className={chip}>
          {fmt(L.channelShows, {
            channel: channelNameOf(ch as "airbnb"),
            price: moneyText(
              guestPrice(Money.of(now, currency), pricing!.markupBps[ch] ?? 0, pricing!.rounding)
                .minor,
              currency,
              locale,
            ),
          })}
        </span>
      ))}
    </div>
  );
}
