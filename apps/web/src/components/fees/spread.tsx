"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Alert, Button, Checkbox, Dialog } from "@/components/ui";
import { markupList } from "./markup";
import type { ChargesChange, FeePlace } from "./types";
import { discountList, feeList, taxList } from "./words";

export const PARTS = ["fees", "discounts", "taxes", "markup", "airbnb"] as const;
export type Part = (typeof PARTS)[number];

/**
 * The same fees for other places, in one save: which parts, and which places, with what each
 * has now next to it, since it is about to be replaced.
 */
export function SpreadDialog({
  open,
  onClose,
  from,
  others,
  values,
  can,
  withThis,
  busy,
  failed,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  from: FeePlace;
  /** Places in the same currency: an amount means nothing in another one. */
  others: FeePlace[];
  values: Required<Pick<ChargesChange, "fees" | "discounts" | "taxes" | "airbnb" | "markupBps">>;
  can: { taxes: boolean; airbnb: boolean };
  /** This place has changes of its own that are saved along with the others. */
  withThis: boolean;
  busy: boolean;
  failed: boolean;
  onSave: (changes: ChargesChange[]) => void;
}) {
  const t = useTranslations("feesPage");
  const tf = useTranslations("fees");
  const locale = useLocale();
  const listed = others.some((p) => p.airbnb?.active);
  const offered = PARTS.filter(
    (p) =>
      (p !== "taxes" || can.taxes) && (p !== "airbnb" || (can.airbnb && values.airbnb && listed)),
  );
  const [parts, setParts] = useState<ReadonlySet<Part>>(new Set<Part>(["fees"]));
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set<string>());
  const toggled = <T,>(set: ReadonlySet<T>, item: T): Set<T> => {
    const next = new Set(set);
    if (!next.delete(item)) next.add(item);
    return next;
  };
  const cities = [...new Set(others.map((p) => p.city))]
    .filter((c): c is string => c !== null)
    .map((city) => ({ city, ids: others.filter((p) => p.city === city).map((p) => p.propertyId) }))
    .filter((c) => c.ids.length > 1 && c.ids.length < others.length);
  const pick = (ids: string[]) => {
    const all = ids.every((id) => chosen.has(id));
    const next = new Set(chosen);
    for (const id of ids) {
      if (all) next.delete(id);
      else next.add(id);
    }
    setChosen(next);
  };
  const wf = (k: string, v?: Record<string, string | number>) => tf(k, v);
  const w = (k: string, v?: Record<string, string | number>) => t(k, v);
  /** What the chosen parts replace. */
  const has = (p: FeePlace): string =>
    [
      ...(parts.has("fees") ? feeList(p.fees, p.currency, wf, locale) : []),
      ...(parts.has("discounts") ? discountList(p.discounts, w, locale) : []),
      ...(parts.has("taxes") ? taxList(p.taxes, p.currency, w, locale) : []),
      ...(parts.has("markup") ? markupList(p.adds, locale) : []),
    ].join(" · ");
  const save = () =>
    onSave(
      others
        .filter((p) => chosen.has(p.propertyId))
        .map((p) => ({
          propertyId: p.propertyId,
          ...(parts.has("fees") ? { fees: values.fees } : {}),
          ...(parts.has("discounts") ? { discounts: values.discounts } : {}),
          ...(parts.has("taxes") ? { taxes: values.taxes } : {}),
          ...(parts.has("markup") ? { markupBps: values.markupBps } : {}),
          ...(parts.has("airbnb") && p.airbnb?.active ? { airbnb: true } : {}),
        })),
    );
  const everyone = others.map((p) => p.propertyId);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("spread.title")}
      description={t("spread.lead", { place: from.name })}
      className="w-[min(36rem,calc(100vw-2rem))]"
      testId="spread-dialog"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button
            onClick={save}
            disabled={busy || chosen.size === 0 || parts.size === 0}
            data-testid="spread-save"
          >
            {busy ? t("saving") : t("spread.save", { count: chosen.size + (withThis ? 1 : 0) })}
          </Button>
        </>
      }
    >
      <fieldset>
        <legend className="text-sm font-bold">{t("spread.what")}</legend>
        <div className="mt-2 flex flex-wrap gap-x-6 gap-y-2.5">
          {offered.map((p) => (
            <Checkbox
              key={p}
              checked={parts.has(p)}
              onChange={() => setParts(toggled(parts, p))}
              className="pointer-coarse:min-h-11"
              testId={`spread-${p}`}
            >
              {t(`spread.part.${p}`)}
            </Checkbox>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="text-sm font-bold">{t("spread.where")}</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button
            size="sm"
            variant={everyone.every((id) => chosen.has(id)) ? "soft" : "outline"}
            aria-pressed={everyone.every((id) => chosen.has(id))}
            onClick={() => pick(everyone)}
            data-testid="spread-all"
          >
            {t("spread.all", { count: others.length })}
          </Button>
          {cities.map((c) => (
            <Button
              key={c.city}
              size="sm"
              variant={c.ids.every((id) => chosen.has(id)) ? "soft" : "outline"}
              aria-pressed={c.ids.every((id) => chosen.has(id))}
              onClick={() => pick(c.ids)}
            >
              {t("spread.city", { city: c.city, count: c.ids.length })}
            </Button>
          ))}
        </div>
        <ul className="mt-3 max-h-72 divide-y divide-border overflow-y-auto rounded-xl border border-border">
          {others.map((p) => (
            <li key={p.propertyId} className="px-3.5 py-2.5">
              <Checkbox
                checked={chosen.has(p.propertyId)}
                onChange={() => setChosen(toggled(chosen, p.propertyId))}
                description={has(p) || t("spread.nothing")}
                className="w-full"
                testId="spread-place"
              >
                <bdi className="font-medium">{p.name}</bdi>
              </Checkbox>
            </li>
          ))}
        </ul>
      </fieldset>
      <p className="text-xs text-muted">{t("spread.note")}</p>
      {failed ? <Alert tone="error">{t("failed")}</Alert> : null}
    </Dialog>
  );
}
