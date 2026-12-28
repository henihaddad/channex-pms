"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { BLOCK_REASONS, type BlockReason } from "@pms/core";
import type { CalendarLabels } from "@/components/calendar-labels";
import { addDays, Kbd } from "@/components/calendar-shared";
import { Alert, Button, Dialog, Input, LinkButton, Select } from "@/components/ui";
import { commas } from "@/lib/format";
import { blockRoomAction, unblockRoomAction } from "@/app/(console)/calendar/rooms.actions";
import type { UnitRow } from "./rows";

export interface PlacedBlock {
  propertyId: string;
  blockId: string;
}

/**
 * Free nights picked on room rows: book them for a guest or keep them off sale. Blocking works
 * on every room picked, so a floor closes for the painters in one go.
 */
export function RoomPanel({
  L,
  rows,
  from,
  lastNight,
  rangeLabel,
  nights,
  onClose,
  onBlocked,
}: {
  L: CalendarLabels;
  rows: readonly UnitRow[];
  from: string;
  lastNight: string;
  rangeLabel: string;
  nights: number;
  onClose: () => void;
  onBlocked: (placed: PlacedBlock[], message: string) => void;
}) {
  const t = useTranslations("stays");
  const locale = useLocale();
  const [reason, setReason] = useState<BlockReason>("maintenance");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const only = rows.length === 1 ? rows[0]! : null;
  const names = commas(
    rows.map((r) => r.unit.name),
    locale,
  );

  const block = async () => {
    setBusy(true);
    setError("");
    const placed: PlacedBlock[] = [];
    let refused = "";
    for (const r of rows) {
      const propertyId = r.property.id;
      const done = await blockRoomAction({
        propertyId,
        unitId: r.unit.id,
        from,
        lastNight,
        reason,
        ...(note.trim() ? { note: note.trim() } : {}),
      }).catch(() => null);
      if (done?.ok) placed.push({ propertyId, blockId: done.blockId });
      else {
        refused = done ? t("block.busy", { guest: done.guest, room: done.room }) : t("failed");
        break;
      }
    }
    // all of the rooms or none: half a floor closed is worse than a question
    if (refused) {
      for (const p of placed) await unblockRoomAction(p).catch(() => undefined);
      setBusy(false);
      setError(refused);
      return;
    }
    setBusy(false);
    onBlocked(placed, t("block.done", { room: names, nights: t("nights", { n: nights }) }));
  };

  const book = new URLSearchParams({ arrivalDate: from, departureDate: addDays(lastNight, 1) });
  if (only) {
    book.set("propertyId", only.property.id);
    book.set("roomTypeId", only.roomType.id);
    book.set("unitId", only.unit.id);
  }
  return (
    <aside
      className="flex flex-col gap-4 px-5 py-[18px] text-[13px]"
      aria-label={`${names} · ${rangeLabel}`}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
      data-testid="room-panel"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate font-sans text-[15px] font-bold">
            {names} · {rangeLabel}
          </h2>
          <p className="mt-0.5 text-xs text-muted">
            {rows[0]!.property.title} · {t("nights", { n: nights })}
          </p>
        </div>
        <button
          type="button"
          className="inline-flex min-h-6 shrink-0 items-center gap-1.5 rounded-full px-1.5 text-xs font-semibold text-muted hover:bg-default hover:text-foreground pointer-coarse:min-h-11"
          onClick={onClose}
          aria-keyshortcuts="Escape"
        >
          {L.close}
          <span aria-hidden="true" className="hidden lg:inline-flex">
            <Kbd>Esc</Kbd>
          </span>
        </button>
      </div>
      {only ? (
        <LinkButton
          href={`/reservations/new?${book.toString()}`}
          variant="primary"
          fullWidth
          data-testid="book-room"
        >
          {t("newInRoom", { room: only.unit.name })}
        </LinkButton>
      ) : null}
      <div className="flex flex-col gap-3 rounded-xl border border-border p-3.5">
        <label className="flex flex-col gap-1.5 font-semibold">
          {t("block.reason")}
          <Select
            value={reason}
            onChange={(v) => setReason(v as BlockReason)}
            data-testid="block-reason"
          >
            {BLOCK_REASONS.map((r) => (
              <option key={r} value={r}>
                {L[`block_${r}`]}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex flex-col gap-1.5 font-semibold">
          {t("block.note")}
          <Input
            value={note}
            maxLength={500}
            onChange={(e) => setNote(e.target.value)}
            data-testid="block-note"
          />
        </label>
        {error ? <Alert data-testid="block-refused">{error}</Alert> : null}
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => void block()}
          data-testid="block-room"
        >
          {rows.length > 1 ? t("block.actionMany", { n: rows.length }) : t("block.action")}
        </Button>
      </div>
    </aside>
  );
}

export interface OpenBlock extends PlacedBlock {
  unitId: string | null;
  room: string;
  from: string;
  /** Half-open, like every stay. */
  to: string;
  reason: string;
  note: string | null;
}

/** A block, opened from the calendar: what it is and the one thing to do with it. */
export function BlockCard({
  L,
  block,
  rangeLabel,
  onClose,
  onFreed,
}: {
  L: CalendarLabels;
  block: OpenBlock | null;
  rangeLabel: string;
  onClose: () => void;
  onFreed: (b: OpenBlock, message: string) => void;
}) {
  const t = useTranslations("stays");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const free = async () => {
    if (!block) return;
    setBusy(true);
    setFailed(false);
    const ok = await unblockRoomAction({ propertyId: block.propertyId, blockId: block.blockId })
      .then(() => true)
      .catch(() => false);
    setBusy(false);
    if (ok) onFreed(block, t("block.freed", { room: block.room }));
    else setFailed(true);
  };
  return (
    <Dialog
      open={block !== null}
      onClose={onClose}
      testId="block-card"
      title={block ? t("block.title", { room: block.room, range: rangeLabel }) : ""}
      description={block ? (L[`block_${block.reason}` as "block_staff"] ?? L.blocked) : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("close")}
          </Button>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => void free()}
            data-testid="unblock-room"
          >
            {t("block.free")}
          </Button>
        </>
      }
    >
      {block?.note ? (
        <p className="rounded-control bg-surface-secondary px-3.5 py-2.5 text-sm" dir="auto">
          {block.note}
        </p>
      ) : null}
      {failed ? <Alert>{t("failed")}</Alert> : null}
    </Dialog>
  );
}
