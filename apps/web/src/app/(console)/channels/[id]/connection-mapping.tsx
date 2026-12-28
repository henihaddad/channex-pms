"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { mappingDiff, type MappingRow } from "@pms/core";
import { saveMappingsAction, type ConnectionView } from "../channels.actions";
import { MappingEditor } from "../mapping-editor";
import { Alert, Button } from "@/components/ui";

/** MAP-4: on a live connection the change is spelled out before saving, and the button says what it does. */
export function ConnectionMapping({ view, channel }: { view: ConnectionView; channel: string }) {
  const t = useTranslations("channels.mapping");
  const [rows, setRows] = useState<MappingRow[]>(view.mappings);
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const diff = mappingDiff(view.mappings, rows);
  const changed = diff.startsSelling.length + diff.stopsSelling.length + diff.changed.length > 0;
  const live = view.connection.state === "active";
  const plan = (id: string) => view.ours.find((o) => o.id === id)?.title ?? id;
  const room = (r: MappingRow) => {
    const theirs = view.theirs.find((x) => x.code === r.roomCode);
    return {
      room: theirs?.title ?? r.roomCode,
      rate: theirs?.rates.find((x) => x.code === r.rateCode)?.title ?? r.rateCode,
    };
  };
  const save = () =>
    start(async () => {
      setError("");
      try {
        const r = await saveMappingsAction({ connectionId: view.connection.id, mappings: rows });
        if (r.error !== undefined) {
          setError(r.error);
          return;
        }
        const counts = {
          start: r.diff.startsSelling.length,
          stop: r.diff.stopsSelling.length,
          changed: r.diff.changed.length,
          channel,
        };
        setSaved(`${t("saved", counts)}${live ? ` ${t("savedLive", counts)}` : ""}`);
      } catch (e) {
        setError(e instanceof Error && e.message ? e.message : t("failed"));
      }
    });
  return (
    <div className="space-y-3">
      <MappingEditor
        ours={view.ours}
        theirs={view.theirs}
        suggestions={view.suggestions}
        rows={rows}
        onChange={setRows}
      />
      {saved ? <Alert tone="success">{saved}</Alert> : null}
      {error ? <Alert>{error}</Alert> : null}
      {changed && live ? (
        <div
          className="rounded-md border border-warning/50 bg-warning-soft p-3 text-sm"
          data-testid="mapping-diff"
        >
          <p className="font-medium">{t("liveTitle", { channel })}</p>
          <ul className="list-disc ps-5 text-xs">
            {diff.startsSelling.map((r) => (
              <li key={`s${r.ratePlanId}`}>
                {t("startSelling", { plan: plan(r.ratePlanId), ...room(r) })}
              </li>
            ))}
            {diff.stopsSelling.map((r) => (
              <li key={`x${r.ratePlanId}`}>
                {t("stopSelling", { plan: plan(r.ratePlanId), ...room(r) })}
              </li>
            ))}
            {diff.changed.map((r) => {
              const from = room(r.before);
              const to = room(r.after);
              return (
                <li key={`c${r.after.ratePlanId}`}>
                  {t("move", {
                    plan: plan(r.after.ratePlanId),
                    fromRoom: from.room,
                    fromRate: from.rate,
                    toRoom: to.room,
                    toRate: to.rate,
                  })}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      <Button
        disabled={pending || !changed}
        aria-busy={pending || undefined}
        onClick={save}
        data-testid="save-mappings"
      >
        {pending ? t("saving") : live && changed ? t("saveLive", { channel }) : t("save")}
      </Button>
    </div>
  );
}
