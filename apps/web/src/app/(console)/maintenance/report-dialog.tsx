"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { LocalDate, REPAIR_SEVERITIES, type RepairSeverity } from "@pms/core";
import {
  Alert,
  Button,
  Checkbox,
  DateInput,
  Dialog,
  Label,
  Segmented,
  Select,
  TextareaField,
} from "@/components/ui";
import { placeName } from "@/lib/place";
import type { RepairsPage } from "@/server/repairs";
import type { Say } from "./repairs";
import { reportRepairAction } from "./repairs.actions";

/** Nights a room is kept free when nobody says otherwise: tonight and the two after it. */
const USUAL_NIGHTS = 2;

/** Something is broken: where, what, how urgent, who repairs it, and whether guests can stay there. */
export function ReportDialog({
  page,
  onClose,
  say,
}: {
  page: RepairsPage;
  onClose: () => void;
  say: Say;
}) {
  const t = useTranslations("repairs");
  const to = useTranslations("operations");
  const tt = useTranslations("today");
  const router = useRouter();
  const [placeId, setPlaceId] = useState(page.places[0]!.id);
  const [roomId, setRoomId] = useState("");
  const [severity, setSeverity] = useState<RepairSeverity>("normal");
  const [offSale, setOffSale] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [busy, start] = useTransition();
  const place = page.places.find((p) => p.id === placeId)!;
  const unitId = place.only ?? (roomId || null);

  const send = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const text = (name: string) => String(fd.get(name) ?? "").trim();
    const description = text("description");
    const nights = { from: text("from"), lastNight: text("lastNight") };
    setMissing(description === "");
    setError(null);
    if (description === "") return e.currentTarget.querySelector("textarea")?.focus();
    if (offSale && unitId && nights.lastNight < nights.from) return setError(t("lastNightEarly"));
    start(async () => {
      try {
        const r = await reportRepairAction({
          propertyId: place.id,
          unitId,
          severity,
          description,
          assigneeId: text("assigneeId") || null,
          offSale: offSale && unitId ? nights : null,
        });
        if ("error" in r) return setError(r.error);
        const room = place.rooms.find((x) => x.id === unitId)?.name ?? null;
        say({ text: t("reported", { place: placeName(place.title, room) }) });
        router.refresh();
        onClose();
      } catch {
        setError(t("errors.failed"));
      }
    });
  };

  return (
    <Dialog open onClose={onClose} title={t("report")} testId="report-dialog">
      <form onSubmit={send} noValidate className="flex flex-col gap-4">
        <div className={place.rooms.length > 0 ? "grid gap-3 sm:grid-cols-2" : ""}>
          <Select
            name="place"
            label={t("where")}
            value={placeId}
            onChange={(v) => {
              setPlaceId(v);
              setRoomId("");
            }}
            options={page.places.map((p) => ({ value: p.id, label: p.title }))}
          />
          {place.rooms.length > 0 ? (
            <Select
              name="room"
              label={t("room")}
              value={roomId}
              onChange={setRoomId}
              options={[
                { value: "", label: t("whole") },
                ...place.rooms.map((r) => ({ value: r.id, label: r.name })),
              ]}
            />
          ) : null}
        </div>
        <TextareaField
          name="description"
          label={t("what")}
          rows={3}
          maxLength={2000}
          error={missing ? t("whatMissing") : undefined}
        />
        <div className="flex flex-col gap-1.5">
          <Label>{t("urgency")}</Label>
          <Segmented
            label={t("urgency")}
            value={severity}
            onChange={setSeverity}
            options={REPAIR_SEVERITIES.map((s) => ({ value: s, label: to(`severity.${s}`) }))}
            className="w-full"
            testId="report-urgency"
          />
        </div>
        {page.can.assign ? (
          <Select
            name="assigneeId"
            label={t("give")}
            defaultValue=""
            options={[
              { value: "", label: to("board.nobodyYet") },
              ...page.people.map((p) => ({
                value: p.id,
                label: p.id === page.me ? tt("you", { name: p.name }) : p.name,
              })),
            ]}
          />
        ) : null}
        {page.can.block ? (
          <div className="flex flex-col gap-3">
            <Checkbox
              checked={offSale && unitId !== null}
              onChange={setOffSale}
              disabled={unitId === null}
              description={unitId === null ? t("offSaleRoom") : t("offSaleHint")}
              testId="report-off-sale"
            >
              {t("offSale")}
            </Checkbox>
            {offSale && unitId ? (
              <div className="grid grid-cols-2 gap-3">
                <DateInput
                  name="from"
                  label={t("from")}
                  defaultValue={page.today}
                  min={page.today}
                  required
                />
                <DateInput
                  name="lastNight"
                  label={t("lastNight")}
                  defaultValue={LocalDate.parse(page.today).plusDays(USUAL_NIGHTS).toString()}
                  min={page.today}
                  required
                />
              </div>
            ) : null}
          </div>
        ) : null}
        {error ? <Alert>{error}</Alert> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={busy} aria-busy={busy || undefined}>
            {busy ? to("sending") : t("report")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
