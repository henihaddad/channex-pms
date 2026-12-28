import { ourCharge } from "@pms/core";
import type { FolioView } from "@pms/db";
import {
  Checkbox,
  DateInput,
  Field,
  Select,
  SubmitButton,
  TBody,
  Table,
  Td,
  Tr,
} from "@/components/ui";
import { day, dotted, exactMoney } from "@/lib/format";
import { addChargeAction, issueInvoiceAction, splitFolioAction } from "../reservations.actions";
import { chargeWords } from "./charge-words";

type T = (key: string, values?: Record<string, string | number>) => string;

/** Charges a person puts on a bill by hand; the rest come from the stay itself. */
const BY_HAND = ["extra", "cleaning_fee", "tourist_tax", "damage", "adjustment"] as const;

/**
 * The bill in detail (spec 08 §8.9; persona: front office, bookkeeper): every charge, adding one,
 * invoices, and splitting it between two people who pay. Payments are on the card above.
 */
export function FolioOperations({
  folios,
  bookingId,
  propertyId,
  arrivalDate,
  today,
  can,
  locale,
  t,
}: {
  folios: FolioView[];
  bookingId: string;
  propertyId: string;
  arrivalDate: string;
  today: string;
  can: { charge: boolean; invoice: boolean; split: boolean };
  locale: string;
  t: T;
}) {
  const ids = (folioId?: string) => (
    <>
      <input type="hidden" name="bookingId" value={bookingId} />
      <input type="hidden" name="propertyId" value={propertyId} />
      {folioId ? <input type="hidden" name="folioId" value={folioId} /> : null}
    </>
  );
  return (
    <div className="flex flex-col gap-6">
      {folios.map((f) => {
        const open = f.lines.filter((l) => !l.invoiceId);
        const cash = (minor: number) => exactMoney(minor, f.currency, locale);
        return (
          <div key={f.id} className="flex flex-col gap-4 text-sm" data-testid="folio">
            {folios.length > 1 ? (
              <p className="font-semibold">{t("folio.title", { label: f.label })}</p>
            ) : null}
            {f.lines.length > 0 ? (
              <Table dense>
                <TBody>
                  {f.lines.map((l) => (
                    <Tr key={l.id}>
                      <Td className="whitespace-nowrap text-muted">{day(l.date, locale)}</Td>
                      <Td>
                        {chargeWords(l, t)}
                        <span className="block text-xs text-muted">
                          {dotted(
                            locale,
                            ourCharge(l) ? null : t(`folio.kinds.${l.kind}`),
                            l.invoiceId ? t("folio.invoiced") : null,
                          )}
                        </span>
                      </Td>
                      <Td className="text-end tabular-nums">{cash(l.amountMinor)}</Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            ) : (
              <p className="text-muted">{t("folio.empty")}</p>
            )}
            {f.invoices.length > 0 ? (
              <ul className="flex flex-col gap-1" data-testid="invoices">
                {f.invoices.map((i) => (
                  <li key={i.id} className="flex justify-between gap-4">
                    <span>
                      {i.number}
                      <span className="text-muted"> · {day(i.issuedAt.slice(0, 10), locale)}</span>
                    </span>
                    <span className="tabular-nums">{cash(i.totalMinor)}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            {can.charge ? (
              <form action={addChargeAction} className="flex flex-col gap-3">
                {ids(f.id)}
                <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 xl:grid-cols-4">
                  <Field
                    label={t("folio.description")}
                    name="description"
                    id={`charge-what-${f.id}`}
                    required
                    placeholder={t("folio.descriptionExample")}
                  />
                  <Select label={t("folio.kind")} name="kind">
                    {BY_HAND.map((k) => (
                      <option key={k} value={k}>
                        {t(`folio.kinds.${k}`)}
                      </option>
                    ))}
                  </Select>
                  <DateInput
                    name="date"
                    label={t("folio.date")}
                    defaultValue={today > arrivalDate ? today : arrivalDate}
                  />
                  <Field
                    label={t("folio.amountIn", { currency: f.currency })}
                    name="amount"
                    id={`charge-amount-${f.id}`}
                    required
                    inputMode="decimal"
                    autoComplete="off"
                  />
                </div>
                <span>
                  <SubmitButton variant="secondary" size="sm">
                    {t("addCharge")}
                  </SubmitButton>
                </span>
              </form>
            ) : null}
            {can.invoice && open.length > 0 ? (
              <form action={issueInvoiceAction} className="flex flex-wrap items-center gap-3">
                {ids(f.id)}
                <SubmitButton variant="secondary" testId="issue-invoice" size="sm">
                  {t("folio.invoiceFor", {
                    amount: cash(open.reduce((n, l) => n + l.amountMinor, 0)),
                  })}
                </SubmitButton>
                <span className="min-w-0 flex-1 text-xs text-muted">{t("folio.nightsLater")}</span>
              </form>
            ) : null}
            {can.split && open.length > 0 ? (
              <details>
                <summary className="cursor-pointer text-sm font-semibold text-accent hover:underline">
                  {t("folio.splitTitle")}
                </summary>
                <form action={splitFolioAction} className="mt-3 flex flex-col gap-3">
                  {ids()}
                  <p className="text-xs text-muted">{t("folio.splitHint")}</p>
                  <div className="flex flex-col gap-1.5">
                    {open.map((l) => (
                      <Checkbox key={l.id} name="lineId" value={l.id}>
                        {dotted(locale, chargeWords(l, t), cash(l.amountMinor))}
                      </Checkbox>
                    ))}
                  </div>
                  <Field
                    label={t("folio.splitLabel")}
                    name="label"
                    id={`split-${f.id}`}
                    placeholder={t("folio.splitExample")}
                    className="sm:w-72"
                  />
                  <span>
                    <SubmitButton variant="secondary" size="sm">
                      {t("split")}
                    </SubmitButton>
                  </span>
                </form>
              </details>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
