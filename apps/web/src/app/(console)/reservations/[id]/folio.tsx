import type { FolioView } from "@pms/db";
import { Checkbox, Input, SubmitButton, TBody, Table, Td, Tr } from "@/components/ui";
import { dateThere, day, exactMoney } from "@/lib/format";
import { chargeLabel, type PriceWords } from "@/lib/stay-price";
import { issueInvoiceAction, splitFolioAction } from "../reservations.actions";

type T = (key: string, values?: Record<string, string | number>) => string;

/**
 * The bills of a booking (spec 08 §8.9): each with its lines by day, the nights as the daily close
 * posts them, the invoices issued from it, and a second bill for whoever pays a part.
 */
export function Bills({
  folios,
  bookingId,
  propertyId,
  timeZone,
  locale,
  t,
  p,
}: {
  folios: FolioView[];
  bookingId: string;
  propertyId: string;
  /** The clock of the place. */
  timeZone: string;
  locale: string;
  t: T;
  /** The `stayPrice` words. */
  p: PriceWords;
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
        const cur = (minor: number) => exactMoney(minor, f.currency, locale);
        const open = f.lines.filter((l) => !l.invoiceId);
        return (
          <div key={f.id} className="flex flex-col gap-3 text-sm" data-testid="folio">
            {folios.length > 1 ? (
              <p className="font-semibold">
                {f.label === "Main" ? t("pay.mainBill") : <bdi>{f.label}</bdi>}
              </p>
            ) : null}
            {f.lines.length > 0 ? (
              <Table dense>
                <TBody>
                  {f.lines.map((l) => (
                    <Tr key={l.id}>
                      <Td className="whitespace-nowrap text-muted">{day(l.date, locale)}</Td>
                      <Td>
                        <bdi>
                          {l.kind === "room"
                            ? t("folio.kinds.room")
                            : chargeLabel(l, f.currency, p, locale)}
                        </bdi>
                      </Td>
                      <Td className="text-end tabular-nums">
                        <bdi dir="ltr">{cur(l.amountMinor)}</bdi>
                      </Td>
                      <Td className="text-end text-xs text-muted">
                        {l.invoiceId ? t("folio.invoiced") : ""}
                      </Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            ) : (
              <p className="text-muted">{t("pay.noLines")}</p>
            )}
            {f.invoices.length > 0 ? (
              <ul className="flex flex-col gap-1 text-xs text-muted">
                {f.invoices.map((i) => (
                  <li key={i.id} data-testid="invoice">
                    <bdi className="font-semibold text-foreground">{i.number}</bdi> ·{" "}
                    {day(dateThere(i.issuedAt, timeZone), locale)} ·{" "}
                    <bdi dir="ltr">{cur(i.totalMinor)}</bdi>
                  </li>
                ))}
              </ul>
            ) : null}
            {open.length > 0 ? (
              <form action={issueInvoiceAction}>
                {ids(f.id)}
                <SubmitButton variant="secondary" testId="issue-invoice" size="sm">
                  {t("pay.invoiceFor", {
                    amount: cur(open.reduce((n, l) => n + l.amountMinor, 0)),
                  })}
                </SubmitButton>
              </form>
            ) : null}
            {open.length > 1 ? (
              <details>
                <summary className="w-fit cursor-pointer text-xs font-semibold text-accent select-none">
                  {t("pay.splitTitle")}
                </summary>
                <form action={splitFolioAction} className="mt-3 flex flex-col gap-3">
                  {ids()}
                  <p className="text-xs text-muted">{t("pay.splitHint")}</p>
                  <div className="flex flex-col gap-1.5">
                    {open.map((l) => (
                      <Checkbox key={l.id} name="lineId" value={l.id}>
                        <bdi>
                          {l.kind === "room"
                            ? `${t("folio.kinds.room")} · ${day(l.date, locale)}`
                            : chargeLabel(l, f.currency, p, locale)}
                        </bdi>
                      </Checkbox>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      name="label"
                      required
                      placeholder={t("folio.splitLabel")}
                      aria-label={t("folio.splitLabel")}
                      className="w-48"
                    />
                    <SubmitButton variant="secondary" size="sm">
                      {t("split")}
                    </SubmitButton>
                  </div>
                </form>
              </details>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
