import { getLocale, getTranslations } from "next-intl/server";
import type { InvoiceDraft, InvoiceLine } from "@pms/core";
import type { InvoiceRow } from "@pms/db";
import { exactMoney, percent } from "@/lib/format";

/** How an invoice comes to its amount (BILL-2), in the reader's language, and the PDF. */
export async function InvoiceLines({ invoice }: { invoice: InvoiceRow }) {
  const [t, locale] = await Promise.all([getTranslations("billing"), getLocale()]);
  const draft = invoice.draft as Partial<InvoiceDraft>;
  const money = (minor: number) => exactMoney(minor, invoice.currency, locale);
  const words = (l: InvoiceLine): string => {
    if (l.key.startsWith("units:"))
      return t("line.units", { n: l.quantity, each: money(l.unitMinor) });
    if (l.key === "annual_discount") return t("line.annual");
    return l.key === "addon:priority_support" ? t("prioritySupport") : l.description;
  };
  const vat = draft.vat;
  return (
    <details className="text-start">
      <summary className="cursor-pointer text-sm font-semibold text-accent">{t("explain")}</summary>
      <p className="mt-2 text-xs text-muted">{t("peakBilled", { n: draft.peakUnits ?? 0 })}</p>
      <ul className="mt-1 flex flex-col gap-1 text-sm">
        {(draft.lines ?? []).map((l) => (
          <li key={l.key} className="flex justify-between gap-4">
            <span>{words(l)}</span>
            <span className="tabular-nums">{money(l.amountMinor)}</span>
          </li>
        ))}
        {vat ? (
          <li className="flex justify-between gap-4">
            <span>
              {vat.reverseCharge
                ? t("line.vatReverse")
                : vat.rateBps > 0
                  ? t("line.vat", { rate: percent(vat.rateBps / 10_000, { locale }) })
                  : t("line.vatNone")}
            </span>
            <span className="tabular-nums">{money(invoice.vatMinor)}</span>
          </li>
        ) : null}
      </ul>
      {invoice.pdfUrl ? (
        <a className="mt-2 inline-block text-sm underline" href={invoice.pdfUrl}>
          {t("pdf")}
        </a>
      ) : null}
    </details>
  );
}
