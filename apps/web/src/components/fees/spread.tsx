"use client";

import { useLocale, useTranslations } from "next-intl";
import { SpreadDialog } from "@/components/spread-dialog";
import { markupList } from "./markup";
import type { ChargesChange, FeePlace } from "./types";
import { discountList, feeList, taxList } from "./words";

const PARTS = ["fees", "discounts", "taxes", "markup", "airbnb"] as const;

/** The same fees for other places: which parts can be copied, and what each replaces. */
export function SpreadFees({
  others,
  values,
  can,
  onSave,
  ...dialog
}: {
  open: boolean;
  onClose: () => void;
  from: string;
  /** Places in the same currency: an amount means nothing in another one. */
  others: FeePlace[];
  values: Required<Pick<ChargesChange, "fees" | "discounts" | "taxes" | "airbnb" | "markupBps">>;
  can: { taxes: boolean; airbnb: boolean };
  withThis: boolean;
  busy: boolean;
  failed: boolean;
  onSave: (changes: ChargesChange[]) => void;
}) {
  const t = useTranslations("feesPage");
  const tf = useTranslations("fees");
  const locale = useLocale();
  const listed = others.some((p) => p.airbnb?.active);
  const wf = (k: string, v?: Record<string, string | number>) => tf(k, v);
  const w = (k: string, v?: Record<string, string | number>) => t(k, v);
  return (
    <SpreadDialog
      {...dialog}
      others={others}
      parts={PARTS.filter(
        (p) =>
          (p !== "taxes" || can.taxes) &&
          (p !== "airbnb" || (can.airbnb && values.airbnb && listed)),
      ).map((key) => ({ key, label: t(`part.${key}`) }))}
      ticked={["fees"]}
      has={(p, parts) =>
        [
          ...(parts.has("fees") ? feeList(p.fees, p.currency, wf, locale) : []),
          ...(parts.has("discounts") ? discountList(p.discounts, w, locale) : []),
          ...(parts.has("taxes") ? taxList(p.taxes, p.currency, w, locale) : []),
          ...(parts.has("markup") ? markupList(p.adds, locale) : []),
        ].join(" · ")
      }
      note={t("partNote")}
      onSave={(places, parts) =>
        onSave(
          places.map((p) => ({
            propertyId: p.propertyId,
            ...(parts.has("fees") ? { fees: values.fees } : {}),
            ...(parts.has("discounts") ? { discounts: values.discounts } : {}),
            ...(parts.has("taxes") ? { taxes: values.taxes } : {}),
            ...(parts.has("markup") ? { markupBps: values.markupBps } : {}),
            ...(parts.has("airbnb") && p.airbnb?.active ? { airbnb: true } : {}),
          })),
        )
      }
    />
  );
}
