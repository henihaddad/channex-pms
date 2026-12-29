"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { CalendarLabels } from "@/components/calendar-labels";
import {
  cellOn,
  plural,
  type Elsewhere,
  type GridProperty,
  type GridRatePlan,
  type GridRoomType,
  type Stay,
  type Values,
} from "@/components/calendar-shared";
import { parseAmount } from "@pms/core";
import { priceInput } from "@/components/calendar-price";
import { Button } from "@/components/ui";
import { channelColour } from "@/lib/channels";
import { channelLabel, money, shortStay, stay as stayRange } from "@/lib/format";
import { KeptNote } from "./kept";
import { hasRooms, tipOn } from "./model";
import { SmartNight, useNight } from "./night-details";
import { NightHistory, type PutBackAnswer } from "./night-history";
import { guestWords } from "./row-bars";
import { linkedLook } from "./stay-bar";

/**
 * The nights picked on the month: the better price waiting on them, their price, open or blocked,
 * minimum stay and a note, saved in one press; and who sleeps there when the type has several rooms.
 */
export function MonthSheet({
  L,
  property,
  roomType,
  plan,
  dates,
  cells,
  version,
  guests,
  elsewhere,
  onClose,
  onSave,
  onUseTips,
  onDismissTips,
  onPutBack,
  onOpenStay,
  onOpenLinked,
}: {
  L: CalendarLabels;
  property: GridProperty;
  roomType: GridRoomType;
  plan: GridRatePlan;
  dates: string[];
  cells: Values[];
  /** Of the night, when a single one is picked: its reasons are read again when it changes. */
  version: number;
  /** Stays on these nights that no bar shows (a type with several rooms). */
  guests: Stay[];
  /** And guests of linked sites. */
  elsewhere: Elsewhere[];
  onClose: () => void;
  onSave: (s: { rate?: number; values: Values; note: string | null }) => Promise<void>;
  onUseTips: () => Promise<void>;
  onDismissTips: () => Promise<void>;
  onPutBack: (answer: PutBackAnswer) => void;
  onOpenStay: (s: Stay) => void;
  onOpenLinked: (x: Elsewhere) => void;
}) {
  const locale = useLocale();
  const t = useTranslations("stays");
  const tn = useTranslations("nightCard");
  const planId = plan.id;
  const currency = property.currency;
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
  const symbol = money(0, currency, locale).replace(/[\d.,\s−-]/g, "") || currency;
  const range = shortStay(dates[0]!, dates.at(-1)!, locale);
  const n = dates.length;
  const tips = dates.map((d) => tipOn(plan, d)).filter((x) => x !== undefined);
  const only = n === 1 ? dates[0]! : null;
  const [night, again] = useNight(only ? planId : null, only, version);
  const answer = async (run: () => Promise<void>) => {
    setBusy(true);
    await run();
    setBusy(false);
  };

  const save = async () => {
    const r = price.trim() === "" ? undefined : parseAmount(price, currency);
    if (r === null) {
      setError(L.priceUnreadable);
      return;
    }
    // a field that was emptied restricts nothing any more
    const m = min.trim() === "" ? 1 : Number(min);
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
      className="flex flex-col gap-2.5 px-4 pt-3.5 pb-4 text-[13px]"
      data-testid="month-sheet"
      aria-label={range}
    >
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
      {only ? (
        <KeptNote
          cell={cellOn(roomType.cells, only)}
          date={only}
          windowMonths={property.windowMonths}
          several={hasRooms(roomType)}
          propertyId={property.id}
          className="rounded-xl bg-default px-3 py-2"
        />
      ) : null}
      {tips.length > 0 && only ? (
        <SmartNight
          priceMinor={tips[0]![1]}
          nowMinor={rate0}
          minStay={tips[0]![2]}
          currency={currency}
          night={night}
          busy={busy}
          onUse={() => void answer(onUseTips)}
          onDismiss={() => void answer(onDismissTips)}
        />
      ) : tips.length > 0 ? (
        <Button
          variant="soft"
          disabled={busy}
          onClick={() => void answer(onUseTips)}
          data-testid="use-smart-prices"
        >
          <span aria-hidden="true">✦</span> {tn("tips.applySelected", { n: tips.length })}
        </Button>
      ) : null}
      {guests.length + elsewhere.length > 0 ? (
        <ul className="flex flex-col gap-1" aria-label={t("guestsThen")}>
          {[
            ...guests.map((s) => ({
              id: s.bookingRoomId,
              colour: channelColour(s.otaName),
              who: s.guest || t("guest"),
              where: `${channelLabel(s.otaName, t("direct"))} · ${stayRange(s.from, s.to, locale)}`,
              open: () => onOpenStay(s),
            })),
            ...elsewhere.map((x) => ({
              id: x.id,
              colour: linkedLook(x.link.site).borderColor,
              who: guestWords(x, L),
              where: stayRange(x.from, x.to, locale),
              open: () => onOpenLinked(x),
            })),
          ].map((x) => (
            <li key={x.id}>
              <button
                type="button"
                className="flex min-h-9 w-full items-center gap-2.5 rounded-xl px-2 text-start hover:bg-default pointer-coarse:min-h-11"
                onClick={x.open}
              >
                <span
                  aria-hidden="true"
                  className="size-2 shrink-0 rounded-full"
                  style={{ background: x.colour }}
                />
                <span dir="auto" className="min-w-0 flex-1 truncate font-semibold">
                  {x.who}
                </span>
                <span className="shrink-0 text-xs text-muted">{x.where}</span>
              </button>
            </li>
          ))}
        </ul>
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
      {only ? (
        <NightHistory night={night} currency={currency} onAgain={again} onPutBack={onPutBack} />
      ) : null}
    </section>
  );
}
