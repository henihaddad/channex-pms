"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Alert, Button, Checkbox, Dialog } from "@/components/ui";

/** What the dialog needs to know of a place to list it. */
export interface SpreadPlace {
  propertyId: string;
  name: string;
  city: string | null;
}

/**
 * What one place has, for other places in one save: which parts of it, and which places, with
 * what each has now next to it, since it is about to be replaced. Fees and booking rules use it.
 */
export function SpreadDialog<P extends SpreadPlace, K extends string>({
  open,
  onClose,
  from,
  others,
  parts: offered,
  ticked,
  has,
  note,
  withThis,
  busy,
  failed,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  /** The name of the place it is copied from. */
  from: string;
  others: readonly P[];
  parts: ReadonlyArray<{ key: K; label: string }>;
  /** The parts that are ticked when the dialog opens. */
  ticked: readonly K[];
  /** What the chosen parts would replace at a place, in words; empty when there is nothing. */
  has: (place: P, parts: ReadonlySet<K>) => string;
  note?: string;
  /** The place itself has changes of its own that are saved along with the others. */
  withThis: boolean;
  busy: boolean;
  failed: boolean;
  onSave: (places: P[], parts: ReadonlySet<K>) => void;
}) {
  const t = useTranslations("perPlace");
  const [parts, setParts] = useState<ReadonlySet<K>>(
    new Set(ticked.filter((k) => offered.some((p) => p.key === k))),
  );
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
  const everyone = others.map((p) => p.propertyId);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("spread.title")}
      description={t("spread.lead", { place: from })}
      className="w-[min(36rem,calc(100vw-2rem))]"
      testId="spread-dialog"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button
            onClick={() =>
              onSave(
                others.filter((p) => chosen.has(p.propertyId)),
                parts,
              )
            }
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
              key={p.key}
              checked={parts.has(p.key)}
              onChange={() => setParts(toggled(parts, p.key))}
              className="pointer-coarse:min-h-11"
              testId={`spread-${p.key}`}
            >
              {p.label}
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
        <ul className="relative mt-3 max-h-72 divide-y divide-border overflow-y-auto rounded-xl border border-border">
          {others.map((p) => (
            <li key={p.propertyId} className="px-3.5 py-2.5">
              <Checkbox
                checked={chosen.has(p.propertyId)}
                onChange={() => setChosen(toggled(chosen, p.propertyId))}
                description={has(p, parts) || t("spread.nothing")}
                className="w-full"
                testId="spread-place"
              >
                <bdi className="font-medium">{p.name}</bdi>
              </Checkbox>
            </li>
          ))}
        </ul>
      </fieldset>
      {note ? <p className="text-xs text-muted">{note}</p> : null}
      {failed ? <Alert tone="error">{t("failed")}</Alert> : null}
    </Dialog>
  );
}
