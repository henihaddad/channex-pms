"use client";

import { useActionState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import type { ImportRow, ImportValue } from "@pms/core";
import { Alert, Button, Chip, KeptForm } from "@/components/ui";
import { money } from "@/lib/format";
import { runAirbnbImportAction } from "./airbnb.actions";

const tone: Record<ImportRow["result"], "default" | "warning" | "info" | "danger"> = {
  same: "default",
  change: "warning",
  add: "info",
  unread: "danger",
  later: "default",
  otherMoney: "danger",
};

type Said = ReturnType<typeof useTranslations<"properties.airbnbImport">>;

function show(v: ImportValue | null, t: Said, side: "airbnb" | "after", locale: string): string {
  if (v === null) return "—";
  switch (v.kind) {
    case "text":
      return v.value;
    case "number":
      return String(v.value);
    case "count":
      return t("listed", { count: v.value });
    case "nights":
      return t("nights", { count: v.value });
    case "plan":
      return v.title;
    case "prices":
      return [
        money(v.medianMinor, v.currency, locale),
        v.weekendMinor !== null && v.weekendMinor !== v.medianMinor
          ? t("weekends", { price: money(v.weekendMinor, v.currency, locale) })
          : null,
        t("pricedNights", { count: v.nights }),
      ]
        .filter(Boolean)
        .join(" · ");
    case "onActivation":
      if (side === "airbnb") return t("blocked", { count: v.blockedNights });
      return v.blockedNights > 0 ? t("closedToo", { count: v.blockedNights }) : t("onActivation");
  }
}

/**
 * The field-by-field table (design "Import from Airbnb"): tick what to write, untick what to
 * keep. Nothing is written until "Import exactly this"; the table can be downloaded as CSV
 * first, to check it with an owner.
 */
export function ImportTable({
  rows,
  hidden,
}: {
  rows: readonly ImportRow[];
  hidden: Record<string, string>;
}) {
  const t = useTranslations("properties.airbnbImport");
  const locale = useLocale();
  const router = useRouter();
  const [state, action, pending] = useActionState(runAirbnbImportAction, {});
  useEffect(() => {
    if (state.propertyId) router.push(`/properties/${state.propertyId}`);
  }, [state.propertyId, router]);
  const noteOf = ({ key, result }: ImportRow): string | null => {
    if (result === "otherMoney") return t("notes.otherMoney");
    if (key === "ratePlan" || key === "bookings" || key === "prices")
      return t(hidden.propertyId ? `notes.${key}Existing` : `notes.${key}`);
    return key === "sleeps" || key === "amenities" || key === "minStay" ? t(`notes.${key}`) : null;
  };
  const csv = () => {
    const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
    const lines = [
      [t("cols.field"), t("cols.onAirbnb"), t("cols.after"), t("cols.result")].map(esc).join(","),
      ...rows.map((r) =>
        [
          t(`fields.${r.key}`),
          show(r.airbnb, t, "airbnb", locale),
          show(r.after, t, "after", locale),
          t(`results.${r.result}`),
        ]
          .map(esc)
          .join(","),
      ),
    ];
    const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "airbnb-import-preview.csv";
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <KeptForm action={action} className="flex flex-col gap-4" data-testid="import-diff">
      {Object.entries(hidden).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      {state.error ? <Alert>{state.error}</Alert> : null}
      <div className="overflow-x-auto rounded-card border border-border">
        <table className="w-full border-collapse text-sm">
          <thead className="bg-surface-secondary text-xs text-muted">
            <tr>
              <th className="w-12 border-b border-border px-4 py-3" />
              <th className="border-b border-border px-4 py-3 text-start font-semibold">
                {t("cols.field")}
              </th>
              <th className="border-b border-border px-4 py-3 text-start font-semibold">
                {t("cols.onAirbnb")}
              </th>
              <th className="border-b border-border px-4 py-3 text-start font-semibold">
                {t("cols.after")}
              </th>
              <th className="border-b border-border px-4 py-3 text-start font-semibold">
                {t("cols.result")}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const writable = r.result === "change" || r.result === "add";
              return (
                <tr key={r.key} data-testid="diff-row" data-result={r.result} className="align-top">
                  <td className="border-b border-border/70 px-4 py-3.5">
                    <input
                      type="checkbox"
                      name="fields"
                      value={r.key}
                      defaultChecked={writable || r.result === "same"}
                      disabled={!r.optional || !writable}
                      aria-label={`${t("apply")}: ${t(`fields.${r.key}`)}`}
                      className="h-4 w-4 accent-[var(--accent)]"
                    />
                  </td>
                  <td className="border-b border-border/70 px-4 py-3.5">
                    <strong>{t(`fields.${r.key}`)}</strong>
                    {noteOf(r) ? (
                      <span className="block max-w-sm text-xs text-muted">{noteOf(r)}</span>
                    ) : null}
                  </td>
                  <td className="border-b border-border/70 px-4 py-3.5">
                    {show(r.airbnb, t, "airbnb", locale)}
                  </td>
                  <td className="border-b border-border/70 px-4 py-3.5">
                    {show(r.after, t, "after", locale)}
                    {r.result === "change" ? (
                      <span className="block text-xs text-muted">
                        {t("now", { value: show(r.local, t, "after", locale) })}
                      </span>
                    ) : null}
                  </td>
                  <td className="border-b border-border/70 px-4 py-3.5">
                    <Chip color={tone[r.result]}>{t(`results.${r.result}`)}</Chip>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={pending} data-testid="import-exactly">
          {pending ? "…" : t("submit")}
        </Button>
        <Button type="button" variant="secondary" onClick={csv}>
          {t("download")}
        </Button>
        <span className="flex-1" />
        <span className="text-xs text-muted">{t("nothingYet")}</span>
      </div>
    </KeptForm>
  );
}
