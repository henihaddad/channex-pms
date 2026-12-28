"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import { BLOCK_REASONS, type BlockReason } from "@pms/core";
import { Alert, Button, DateInput, Dialog, Select, TextareaField, announce } from "@/components/ui";
import { shortStay } from "@/lib/format";
import type { RoomNow } from "@/server/rooms";
import { blockRoomAction, unblockRoomAction } from "../../calendar/rooms.actions";
import type { Change } from "@/components/use-change";

/** Keep a room free of guests: which one, for how long and why. */
export function BlockDialog({
  rooms,
  change,
  onClose,
}: {
  rooms: RoomNow[];
  change: Change;
  onClose: () => void;
}) {
  const t = useTranslations("rooms");
  const to = useTranslations("operations");
  const tb = useTranslations("stays.block");
  const tp = useTranslations("perPlace");
  const locale = useLocale();
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const fail = (words: string) => {
    announce(words);
    setError(words);
  };

  const send = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const text = (name: string) => String(fd.get(name) ?? "").trim();
    const room = rooms.find((r) => r.id === text("room"));
    const from = text("from");
    const lastNight = text("lastNight");
    if (!room || !from || !lastNight) return fail(t("fill"));
    if (lastNight < from) return fail(t("early"));
    setError(null);
    start(async () => {
      try {
        const r = await blockRoomAction({
          propertyId: room.propertyId,
          unitId: room.id,
          from,
          lastNight,
          reason: text("reason") as BlockReason,
          ...(text("note") ? { note: text("note") } : {}),
        });
        if (!r.ok) return fail(tb("busy", { guest: r.guest, room: room.name }));
        onClose();
        change(
          () => Promise.resolve(),
          tb("done", { room: room.name, nights: shortStay(from, lastNight, locale) }),
          { back: () => unblockRoomAction({ propertyId: room.propertyId, blockId: r.blockId }) },
        );
      } catch {
        fail(tp("failed"));
      }
    });
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={t("open")}
      description={t("dialogLead")}
      testId="block-dialog"
    >
      <form onSubmit={send} className="flex flex-col gap-4" noValidate>
        <Select name="room" label={t("room")} required>
          {rooms.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </Select>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <DateInput name="from" label={t("from")} required />
          <DateInput name="lastNight" label={t("lastNight")} required />
        </div>
        <Select name="reason" label={tb("reason")} defaultValue="owner_stay">
          {BLOCK_REASONS.map((r) => (
            <option key={r} value={r}>
              {to(`blockReason.${r}`)}
            </option>
          ))}
        </Select>
        <TextareaField label={tb("note")} name="note" rows={2} maxLength={500} />
        {error && <Alert>{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            {tp("cancel")}
          </Button>
          <Button type="submit" disabled={busy} data-testid="block-save">
            {busy ? tp("saving") : tb("action")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
