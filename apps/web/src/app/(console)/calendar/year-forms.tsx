"use client";

import { useActionState, useState } from "react";
import { useRouter } from "next/navigation";
import type { CalendarLabels } from "@/components/calendar-labels";
import { addSeasonAction } from "./calendar.actions";

const COLOURS = ["#94a3b8", "#5eead4", "#f59e0b", "#ef4444", "#3b82f6", "#a855f7"];

/** The listing the year view shows; changing it reloads the year. */
export function PropertySelect({
  properties,
  value,
  label,
}: {
  properties: Array<{ id: string; title: string }>;
  value: string;
  label: string;
}) {
  const router = useRouter();
  return (
    <select
      aria-label={label}
      className="h-[34px] rounded-full border border-border bg-surface px-3 text-[13px] font-semibold"
      value={value}
      onChange={(e) => router.push(`/calendar?view=year&propertyId=${e.target.value}`)}
    >
      {properties.map((p) => (
        <option key={p.id} value={p.id}>
          {p.title}
        </option>
      ))}
    </select>
  );
}

/**
 * The seasons card's title with "+ Add a season", which opens the form under it: a name, a
 * range of nights, a colour and what it is worth; problems come back in words.
 */
export function SeasonsHeader({
  title,
  propertyId,
  labels: L,
  from,
}: {
  title: string;
  propertyId: string;
  labels: CalendarLabels;
  from: string;
}) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(
    async (_: { errors: string[] } | null, fd: FormData) => {
      const r = await addSeasonAction(fd);
      if (r.errors.length === 0) setOpen(false);
      return r;
    },
    null,
  );
  return (
    <div className="mb-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold">{title}</h2>
        {open ? null : (
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="inline-flex h-8 items-center rounded-full border border-border bg-surface px-3 text-[13px] font-semibold"
            data-testid="add-season"
          >
            + {L.addSeason}
          </button>
        )}
      </div>
      {open ? (
        <form
          action={action}
          className="flex flex-wrap items-end gap-x-3 gap-y-2.5 rounded-xl bg-surface-secondary p-3.5 text-xs"
          data-testid="season-form"
        >
          <input type="hidden" name="propertyId" value={propertyId} />
          <label className="flex flex-col gap-1 font-semibold">
            {L.season}
            <input
              name="name"
              required
              maxLength={60}
              className="h-8 w-28 rounded-lg border border-border bg-surface px-2"
            />
          </label>
          <label className="flex flex-col gap-1 font-semibold">
            {L.firstNight}
            <input
              name="from"
              type="date"
              required
              defaultValue={from}
              className="h-8 rounded-lg border border-border bg-surface px-2"
            />
          </label>
          <label className="flex flex-col gap-1 font-semibold">
            {L.lastNight}
            <input
              name="to"
              type="date"
              required
              className="h-8 rounded-lg border border-border bg-surface px-2"
            />
          </label>
          <label className="flex flex-col gap-1 font-semibold">
            {L.seasonWorth}
            <span className="relative">
              <input
                name="uplift"
                inputMode="decimal"
                placeholder={L.seasonWorthAuto}
                aria-describedby="season-worth-hint"
                className="h-8 w-28 rounded-lg border border-border bg-surface ps-2 pe-6"
              />
              <span
                aria-hidden="true"
                className="absolute inset-y-0 end-2 flex items-center text-muted"
              >
                %
              </span>
            </span>
          </label>
          <fieldset className="flex flex-col gap-1 font-semibold">
            <legend className="mb-1">{L.colour}</legend>
            <span className="flex h-8 items-center gap-1.5">
              {COLOURS.map((c, i) => (
                <label key={c} className="relative grid size-6 cursor-pointer place-items-center">
                  <input
                    type="radio"
                    name="colour"
                    value={c}
                    defaultChecked={i === 0}
                    aria-label={`${L.colour} ${String(i + 1)}`}
                    className="peer absolute inset-0 cursor-pointer opacity-0"
                  />
                  <span
                    aria-hidden="true"
                    className="size-4 rounded-full ring-offset-2 ring-offset-surface peer-checked:ring-2 peer-checked:ring-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-accent"
                    style={{ background: c }}
                  />
                </label>
              ))}
            </span>
          </fieldset>
          <button
            type="submit"
            disabled={pending}
            className="h-8 rounded-full bg-accent px-3 font-bold text-accent-foreground"
          >
            {L.save}
          </button>
          <button type="button" onClick={() => setOpen(false)} className="h-8 px-2 text-muted">
            {L.cancel}
          </button>
          <p id="season-worth-hint" className="basis-full text-muted">
            {L.seasonWorthHint}
          </p>
          {state && state.errors.length > 0 ? (
            <p className="basis-full text-danger" role="alert">
              {state.errors.join(" ")}
            </p>
          ) : null}
        </form>
      ) : null}
    </div>
  );
}
