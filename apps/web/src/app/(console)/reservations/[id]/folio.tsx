import { paidOf, refundableOf } from "@pms/core";
import type { FolioView } from "@pms/db";
import { chargeText } from "@/components/charge-text";
import { May } from "@/components/doors";
import {
  Checkbox,
  ConfirmSubmit,
  DateInput,
  Input,
  Select,
  SubmitButton,
  TBody,
  Table,
  Td,
  Tr,
  cn,
} from "@/components/ui";
import { minorToDecimal } from "@/lib/amounts";
import { dateThere, day, money, signed } from "@/lib/format";
import {
  addChargeAction,
  addPaymentAction,
  issueInvoiceAction,
  refundPaymentAction,
  settlePaymentAction,
  splitFolioAction,
} from "../reservations.actions";
import { ReasonField } from "./give-back";

type T = (key: string, values?: Record<string, string | number>) => string;

/** On a phone the date stands under the text, so that the amount and its button have room. */
const DATE = "hidden whitespace-nowrap text-muted sm:table-cell";
const AMOUNT = "whitespace-nowrap text-end tabular-nums";
/** A row of fields on a screen, two columns on a phone. */
const ADD = "grid grid-cols-2 items-center gap-2 sm:flex sm:flex-wrap";

/**
 * Folio operations (spec 08 §8.9) behind "Record payment" on the Money card: lines and
 * payments, add a charge or a payment, deposits, refunds with a reason, invoices, split.
 */
export function FolioOperations({
  folios,
  bookingId,
  propertyId,
  arrivalDate,
  channel,
  toComeMinor,
  canSend,
  timeZone,
  locale,
  t,
  tb,
  tc,
}: {
  folios: FolioView[];
  bookingId: string;
  propertyId: string;
  arrivalDate: string;
  /** The channel the guest paid the nights to, when it was not us. */
  channel: string | null;
  /** The nights that are owed and not on the folio yet: each is posted once it has passed. */
  toComeMinor: number;
  /** A payment service is connected, so a card payment can go back by itself. */
  canSend: boolean;
  timeZone: string;
  locale: string;
  t: T;
  /** Messages `moneyBack` and `charges`. */
  tb: T;
  tc: T;
}) {
  // the nights were paid to the channel: here only the rest of the bill is open (core `paidOf`)
  const toCome = (f: FolioView): number => (f === folios[0] ? toComeMinor : 0);
  const open = (f: FolioView): number =>
    channel === null
      ? f.balance.balanceMinor + toCome(f)
      : f.lines.filter((l) => l.kind !== "room").reduce((a, l) => a + l.amountMinor, 0) -
        paidOf(f.payments, "ota");
  const ids = (folioId?: string) => (
    <>
      <input type="hidden" name="bookingId" value={bookingId} />
      <input type="hidden" name="propertyId" value={propertyId} />
      {folioId ? <input type="hidden" name="folioId" value={folioId} /> : null}
    </>
  );
  return (
    <div className="flex flex-col gap-5">
      {folios.map((f) => (
        <div key={f.id} className="flex flex-col gap-3 text-sm" data-testid="folio">
          <div className="flex items-center justify-between">
            <p className="font-semibold">
              {folios.length > 1 ? t("folio.title", { label: f.label }) : t("folio.one")}
            </p>
            <p className={open(f) > 0 ? "text-warning" : "text-success-soft-foreground"}>
              {t("balance")} {money(open(f), f.currency, locale)}
              {f.balance.heldMinor
                ? ` · ${t("folio.held", { amount: money(f.balance.heldMinor, f.currency, locale) })}`
                : ""}
            </p>
          </div>
          {f.lines.length + f.payments.length > 0 ? (
            <Table dense>
              <TBody>
                {toCome(f) > 0 ? (
                  <Tr>
                    <Td className={DATE} />
                    <Td className="w-full">
                      {t("folio.toCome")}
                      <span className="block text-xs text-muted">{t("folio.toComeHint")}</span>
                    </Td>
                    <Td className={AMOUNT}>{money(toCome(f), f.currency, locale)}</Td>
                    <Td />
                  </Tr>
                ) : null}
                {f.lines.map((l) => (
                  <Tr key={l.id}>
                    <Td className={DATE}>{day(l.date, locale)}</Td>
                    <Td className="w-full">
                      {chargeText(l.description, tc)}
                      <span className="block text-xs text-muted">
                        <span className="sm:hidden">{day(l.date, locale)} · </span>
                        {channel !== null && l.kind === "room"
                          ? t("folio.roomPaidToChannel", { channel })
                          : t(`folio.kinds.${l.kind}`)}
                      </span>
                    </Td>
                    <Td className={AMOUNT}>{money(l.amountMinor, f.currency, locale)}</Td>
                    <Td className="text-end text-xs text-muted">
                      {l.invoiceId ? t("folio.invoiced") : ""}
                    </Td>
                  </Tr>
                ))}
                {f.payments.map((p) => (
                  <Tr key={p.id}>
                    <Td className={DATE}>{day(dateThere(p.receivedAt, timeZone), locale)}</Td>
                    <Td className="w-full">
                      {t(`folio.methods.${p.method}`)}
                      <span className="block text-xs text-muted">
                        <span className="sm:hidden">
                          {day(dateThere(p.receivedAt, timeZone), locale)} ·{" "}
                        </span>
                        {t(`folio.states.${p.state}`)}
                        {p.reason ? (
                          <>
                            {" · "}
                            <bdi>{p.reason}</bdi>
                          </>
                        ) : null}
                      </span>
                    </Td>
                    {/* what came in lowers the balance, what went back raises it again */}
                    <Td
                      className={cn(
                        AMOUNT,
                        p.amountMinor < 0 ? "text-muted" : "text-success-soft-foreground",
                      )}
                    >
                      {signed(
                        p.amountMinor < 0 ? "+" : "−",
                        money(Math.abs(p.amountMinor), f.currency, locale),
                        locale,
                      )}
                    </Td>
                    <Td className="text-end">
                      {p.state === "held" ? (
                        <May do="payment:refund">
                          <form
                            action={settlePaymentAction}
                            className="inline-flex flex-wrap items-center justify-end gap-1"
                          >
                            {ids()}
                            <input type="hidden" name="paymentId" value={p.id} />
                            <Input
                              name="reason"
                              required
                              placeholder={t("folio.reason")}
                              aria-label={t("folio.reason")}
                              className="h-8 w-28 text-xs"
                            />
                            <SubmitButton name="state" value="captured" size="sm" variant="ghost">
                              {t("folio.capture")}
                            </SubmitButton>
                            <SubmitButton name="state" value="released" size="sm" variant="ghost">
                              {t("folio.release")}
                            </SubmitButton>
                          </form>
                        </May>
                      ) : refundableOf(p, f.payments) > 0 && p.method !== "ota_collected" ? (
                        <May do="payment:refund">
                          <form action={refundPaymentAction} className="inline-flex">
                            {ids()}
                            <input type="hidden" name="paymentId" value={p.id} />
                            <ConfirmSubmit
                              title={tb("title")}
                              body={
                                <RefundFields
                                  id={p.id}
                                  leftMinor={refundableOf(p, f.payments)}
                                  currency={f.currency}
                                  byCard={canSend && p.online === true}
                                  locale={locale}
                                  tb={tb}
                                />
                              }
                              confirmLabel={tb("confirm")}
                              cancelLabel={t("folio.keepPayment")}
                              aria-label={t("folio.refundNamed", {
                                amount: money(refundableOf(p, f.payments), f.currency, locale),
                              })}
                              testId={`refund-${p.id}`}
                            >
                              {t("folio.refund")}
                            </ConfirmSubmit>
                          </form>
                        </May>
                      ) : null}
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          ) : null}
          {f.invoices.length > 0 ? (
            <p className="text-xs text-muted">
              {f.invoices
                .map((i) => `${i.number} · ${money(i.totalMinor, f.currency, locale)}`)
                .join(" · ")}
            </p>
          ) : null}
          <May do="charge:create">
            <form action={addChargeAction} className={ADD}>
              {ids(f.id)}
              <Select
                name="kind"
                aria-label={t("folio.kind")}
                className="col-span-2 sm:w-36"
                size="sm"
              >
                {["extra", "cleaning_fee", "tourist_tax", "damage", "adjustment"].map((k) => (
                  <option key={k} value={k}>
                    {t(`folio.kinds.${k}`)}
                  </option>
                ))}
              </Select>
              <Input
                name="description"
                required
                placeholder={t("folio.description")}
                aria-label={t("folio.description")}
                className="col-span-2 sm:w-44"
              />
              <DateInput
                name="date"
                defaultValue={arrivalDate}
                aria-label={t("folio.date")}
                className="sm:w-40"
              />
              <Input
                name="amount"
                required
                inputMode="decimal"
                pattern="[0-9]+([.,][0-9]{1,3})?"
                placeholder="0.00"
                aria-label={t("folio.amountIn", { currency: f.currency })}
                className="sm:w-28"
              />
              <SubmitButton variant="secondary" size="sm">
                {t("addCharge")}
              </SubmitButton>
            </form>
          </May>
          <May do="payment:capture">
            <form action={addPaymentAction} className={ADD}>
              {ids(f.id)}
              <Select name="method" aria-label={t("folio.method")} className="sm:w-40" size="sm">
                {["card", "cash", "bank_transfer", "ota_collected", "virtual_card"].map((m) => (
                  <option key={m} value={m}>
                    {t(`folio.methods.${m}`)}
                  </option>
                ))}
              </Select>
              <Input
                name="amount"
                required
                inputMode="decimal"
                pattern="[0-9]+([.,][0-9]{1,3})?"
                placeholder="0.00"
                aria-label={t("folio.amountIn", { currency: f.currency })}
                className="sm:w-28"
                data-testid="payment-amount"
              />
              <Checkbox name="hold">{t("folio.depositHold")}</Checkbox>
              <SubmitButton variant="primary" size="sm">
                {t("addPayment")}
              </SubmitButton>
            </form>
          </May>
          <div className="flex flex-wrap items-end gap-2">
            <May do="invoice:issue">
              <form action={issueInvoiceAction}>
                {ids(f.id)}
                <SubmitButton variant="secondary" testId="issue-invoice" size="sm">
                  {t("issueInvoice")}
                </SubmitButton>
              </form>
            </May>
            {f.lines.some((l) => !l.invoiceId) ? (
              <May do="folio:update">
                <form action={splitFolioAction} className="flex flex-wrap items-center gap-2">
                  {ids()}
                  <Input
                    name="label"
                    placeholder={t("folio.splitLabel")}
                    aria-label={t("folio.splitLabel")}
                    className="h-8 w-32 text-xs"
                  />
                  {f.lines
                    .filter((l) => !l.invoiceId)
                    .map((l) => (
                      <Checkbox key={l.id} name="lineId" value={l.id}>
                        {chargeText(l.description, tc).slice(0, 16)}
                      </Checkbox>
                    ))}
                  <SubmitButton variant="ghost" size="sm">
                    {t("split")}
                  </SubmitButton>
                </form>
              </May>
            ) : null}
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * A refund asks first: how much of the payment, which way it goes back, and why. All of what is
 * left is filled in, because that is the usual case.
 */
function RefundFields({
  id,
  leftMinor,
  currency,
  byCard,
  locale,
  tb,
}: {
  id: string;
  leftMinor: number;
  currency: string;
  /** Taken by the payment service, which can send it back. */
  byCard: boolean;
  locale: string;
  tb: T;
}) {
  return (
    <span className="flex flex-col gap-4 text-foreground">
      <span className="flex flex-col gap-1.5">
        <label htmlFor={`refund-amount-${id}`} className="text-sm font-semibold">
          {tb("amount", { currency })}
        </label>
        <Input
          id={`refund-amount-${id}`}
          name="amount"
          required
          inputMode="decimal"
          defaultValue={minorToDecimal(leftMinor, currency)}
          aria-describedby={`refund-left-${id}`}
          className="w-36"
          data-testid="refund-amount"
        />
        <span id={`refund-left-${id}`} className="text-[13px] text-muted">
          {tb("atMost", { amount: money(leftMinor, currency, locale) })}
        </span>
      </span>
      {byCard ? (
        <span role="radiogroup" aria-label={tb("way")} className="flex flex-col gap-2">
          {(["card", "hand"] as const).map((way) => (
            <label key={way} className="flex cursor-pointer items-center gap-2.5">
              <input
                type="radio"
                name="way"
                value={way}
                defaultChecked={way === "card"}
                className="accent-accent"
                data-testid={`refund-way-${way}`}
              />
              {tb(way === "card" ? "wayCard" : "wayHand")}
            </label>
          ))}
        </span>
      ) : (
        <span className="text-muted">
          <input type="hidden" name="way" value="hand" />
          {tb("onlyWritten")}
        </span>
      )}
      <ReasonField id={`refund-reason-${id}`} label={tb("reason")} />
    </span>
  );
}
