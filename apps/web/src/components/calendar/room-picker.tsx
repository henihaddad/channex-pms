"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { RoomMove } from "@pms/core";
import { Alert, Select, Switch } from "@/components/ui";
import { lockRoomAction, moveRoomsAction } from "@/app/(console)/calendar/rooms.actions";
import { refusalText } from "./refusal";

/**
 * The room a stay sleeps in, and whether it may leave it (spec 08 §8.4). The same field on the
 * calendar's stay card and on the reservation: what a drag does, for a keyboard, a phone or a
 * screen reader (WCAG 2.5.7).
 */
export function RoomPicker({
  propertyId,
  bookingRoomId,
  guest,
  units,
  unitId,
  locked,
  roomTypeTitle,
  onMoved,
  onLocked,
}: {
  propertyId: string;
  bookingRoomId: string;
  guest: string;
  /** Rooms of the stay's type. */
  units: ReadonlyArray<{ id: string; name: string }>;
  unitId: string | null;
  locked: boolean;
  roomTypeTitle: string | null;
  onMoved: (undo: RoomMove[], message: string, unitId: string | null) => void;
  onLocked?: ((locked: boolean) => void) | undefined;
}) {
  const t = useTranslations("stays");
  const locale = useLocale();
  const [now, setNow] = useState({ unitId, locked });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // moved from somewhere else (a drag, an undo, a colleague): show what is true now
  const [seen, setSeen] = useState({ unitId, locked });
  if (seen.unitId !== unitId || seen.locked !== locked) {
    setSeen({ unitId, locked });
    setNow({ unitId, locked });
  }

  const move = async (to: string | null) => {
    const before = now;
    setNow({ unitId: to, locked: to ? before.locked : false });
    setBusy(true);
    setError("");
    const r = await moveRoomsAction({
      propertyId,
      moves: [{ bookingRoomId, unitId: to }],
    }).catch(() => null);
    setBusy(false);
    if (!r?.ok) {
      setNow(before);
      setError(r ? refusalText(r.refusal, t as never, locale) : t("failed"));
      return;
    }
    const room = units.find((u) => u.id === to)?.name;
    const who = guest || t("guest");
    onMoved(r.undo, room ? t("moved", { guest: who, room }) : t("movedOut", { guest: who }), to);
  };
  const lock = async (v: boolean) => {
    const before = now;
    setNow({ ...now, locked: v });
    setError("");
    try {
      await lockRoomAction({ propertyId, bookingRoomId, locked: v });
      onLocked?.(v);
    } catch {
      setNow(before);
      setError(t("failed"));
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <label className="flex flex-col gap-1.5 text-sm font-semibold">
        <span>
          {t("room")}
          {roomTypeTitle ? (
            <span className="font-normal text-muted"> · {roomTypeTitle}</span>
          ) : null}
        </span>
        <Select
          value={now.unitId ?? ""}
          disabled={busy || now.locked}
          onChange={(v) => void move(v || null)}
          data-testid="stay-room-select"
        >
          <option value="">{t("waiting")}</option>
          {units.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
            </option>
          ))}
        </Select>
      </label>
      {now.unitId ? (
        <Switch
          checked={now.locked}
          onChange={(v) => void lock(v)}
          description={t("lockHint")}
          testId="stay-lock"
        >
          {t("lock")}
        </Switch>
      ) : null}
      {error ? <Alert data-testid="room-refused">{error}</Alert> : null}
    </div>
  );
}
