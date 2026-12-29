"use client";

import { useEffect, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { isClean, whoIsThere } from "@pms/core";
import { Alert, Button, Dialog, Input, Select, TextareaField } from "@/components/ui";
import { day, listed } from "@/lib/format";
import { placeName } from "@/lib/place";
import type { WeekBoard } from "@/server/cleaning-board";
import type { OwnKind, RoomDay, RoomOnDay } from "@/server/today/own-cleans";
import { addCleanAction, roomOnDayAction } from "./operations.actions";

const KINDS: readonly OwnKind[] = ["clean", "deep", "inspection", "linen"];
type Place = WeekBoard["places"][number];
const firstRoom = (p: Place | undefined): string => p?.only ?? p?.rooms[0]?.id ?? "";

export interface Added {
  taskId: string;
  place: string;
  date: string;
  type: string;
}

/** A clean nobody's stay asks for: which room, which day, and the hours that suit it (OPS-12). */
export function AddClean({
  board,
  first,
  onClose,
  onAdded,
}: {
  board: Pick<WeekBoard, "places" | "people" | "me" | "today" | "regular">;
  /** The day it is for, until somebody chooses another. */
  first: string;
  onClose: () => void;
  onAdded: (added: Added) => void;
}) {
  const t = useTranslations("operations.board.own");
  const tb = useTranslations("operations.board");
  const tt = useTranslations("today");
  const locale = useLocale();
  const { places, people, me, today, regular } = board;
  const [place, setPlace] = useState(places.length === 1 ? places[0] : undefined);
  const [unitId, setUnitId] = useState(firstRoom(place));
  const [date, setDate] = useState(first);
  const [kind, setKind] = useState<OwnKind>("clean");
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const [seen, setSeen] = useState<(RoomDay & RoomOnDay) | null>(null);

  const propertyId = place?.id ?? "";
  useEffect(() => {
    if (propertyId === "" || unitId === "" || date === "") return;
    let gone = false;
    roomOnDayAction({ propertyId, unitId, date }).then(
      (r) => {
        if (!gone) setSeen({ propertyId, unitId, date, ...r });
      },
      // the hours are then chosen when it is added
      () => undefined,
    );
    return () => {
      gone = true;
    };
  }, [propertyId, unitId, date]);
  const known = seen?.unitId === unitId && seen.date === date ? seen : null;
  const hours = { from: from ?? known?.from ?? "", to: to ?? known?.to ?? "" };

  const send = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const text = (name: string) => String(fd.get(name) ?? "").trim();
    if (!place || unitId === "") return setError(t("missing"));
    if (date < today) return setError(t("day"));
    if (hours.from !== "" && hours.to !== "" && hours.to <= hours.from) return setError(t("hours"));
    setError(null);
    start(async () => {
      try {
        const r = await addCleanAction({
          propertyId: place.id,
          unitId,
          date,
          kind,
          ...(from ? { from } : {}),
          ...(to ? { to } : {}),
          cleanerId: text("cleanerId") || null,
          note: text("note") || null,
        });
        if ("error" in r) return setError(r.error);
        const room = place.rooms.find((x) => x.id === unitId)?.name ?? null;
        onAdded({ ...r, place: placeName(place.title, room), date });
      } catch {
        setError(tt("failed"));
      }
    });
  };

  const there = known && hours.from ? whoIsThere(known.stays, { date, time: hours.from }) : null;
  const at = (p: { date: string; time: string }) => ({ day: day(p.date, locale), time: p.time });
  const plannedAs = (p: RoomOnDay["planned"][number]): string => {
    const what = tb(`type.${p.type}`);
    const when = p.to
      ? t("plannedUntil", { what, from: p.from, to: p.to })
      : t("plannedFrom", { what, from: p.from });
    return p.who ? `${when} (${p.who})` : when;
  };
  return (
    <Dialog open onClose={onClose} title={t("title")} description={t("lead")} testId="add-clean">
      <form onSubmit={send} noValidate className="flex flex-col gap-4">
        <div className={place && place.rooms.length > 0 ? "grid gap-3 sm:grid-cols-2" : ""}>
          <Select
            name="place"
            label={t("place")}
            value={propertyId}
            onChange={(id) => {
              const p = places.find((x) => x.id === id);
              setPlace(p);
              setUnitId(firstRoom(p));
            }}
            options={[
              ...(place ? [] : [{ value: "", label: t("choosePlace") }]),
              ...places.map((p) => ({ value: p.id, label: p.title })),
            ]}
          />
          {place && place.rooms.length > 0 ? (
            <Select
              name="room"
              label={t("room")}
              value={unitId}
              onChange={setUnitId}
              options={place.rooms.map((r) => ({ value: r.id, label: r.name }))}
            />
          ) : null}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Labelled label={t("dayLabel")}>
            <Input
              type="date"
              name="date"
              required
              min={today}
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="font-normal tabular-nums"
            />
          </Labelled>
          <Select
            name="kind"
            label={t("what")}
            value={kind}
            onChange={(k) => setKind(k as OwnKind)}
            options={KINDS.map((k) => ({
              value: k,
              label: k === "clean" ? t("clean") : tb(`type.${k}`),
            }))}
          />
        </div>
        <div aria-live="polite">
          {known && there ? (
            <div className="rounded-control bg-default px-3 py-2 text-sm" data-testid="room-on-day">
              <p className="font-medium">
                {there.guestsUntil
                  ? t("guestsUntil", at(there.guestsUntil))
                  : there.nextGuests
                    ? t("guestsFrom", at(there.nextGuests))
                    : t("guestsNone")}
              </p>
              {known.planned.length > 0 ? (
                <p className="mt-0.5 text-xs text-muted">
                  {t("planned", { list: listed(known.planned.map(plannedAs), locale) })}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="grid grid-cols-2 gap-3">
          {(["from", "to"] as const).map((k) => (
            <Labelled key={k} label={t(k)}>
              <Input
                type="time"
                name={k}
                step={900}
                value={hours[k]}
                onChange={(e) => (k === "from" ? setFrom : setTo)(e.target.value)}
                className="font-normal tabular-nums"
              />
            </Labelled>
          ))}
        </div>
        <Select
          // another place, or another kind of clean, is somebody else's
          key={`${propertyId}:${String(isClean({ type: kind }))}`}
          name="cleanerId"
          label={t("who")}
          defaultValue={isClean({ type: kind }) ? (regular[propertyId] ?? "") : ""}
          options={[
            { value: "", label: tb("nobodyYet") },
            ...people.map((p) => ({
              value: p.id,
              label: p.id === me ? tt("you", { name: p.name }) : p.name,
            })),
          ]}
        />
        <TextareaField name="note" label={t("note")} rows={2} maxLength={2000} />
        {error ? <Alert>{error}</Alert> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button type="submit" disabled={busy} aria-busy={busy || undefined}>
            {busy ? t("adding") : t("add")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const Labelled = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="flex flex-col gap-1.5 text-sm font-semibold">
    {label}
    {children}
  </label>
);
