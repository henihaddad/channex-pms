import type { ReservationDetail } from "@pms/db";
import { ConfirmSubmit, cn } from "@/components/ui";
import { exactMoney } from "@/lib/format";
import { chargeLabel, discountLabel, vatNote, type PriceWords } from "@/lib/stay-price";
import type { BookingMoney } from "@/server/booking-money";
import { removeChargeAction } from "../money.actions";

type T = (key: string, values?: Record<string, string | number>) => string;

/**
 * What the stay costs, line by line (spec 08 §8.2): the nights, the discount that was given, every
 * fee, extra and tax by name, and the total the guest pays. A channel's booking keeps the
 * channel's own figures down to what it pays out, and lists apart what is charged here.
 */
export function Bill({
  detail: d,
  money: m,
  channel,
  nights,
  locale,
  t,
  p,
}: {
  detail: ReservationDetail;
  money: BookingMoney;
  channel: string;
  nights: number;
  locale: string;
  t: T;
  /** The `stayPrice` words. */
  p: PriceWords;
}) {
  const cur = (minor: number) => exactMoney(minor, d.currency, locale);
  const live = d.status !== "cancelled";
  const f = d.financials;
  const taken = m.lines.map((l) => (
    <BillRow
      key={l.id}
      label={chargeLabel(l, d.currency, p, locale)}
      amount={cur(l.amountMinor)}
      after={
        l.removable && m.can.bill ? (
          <form action={removeChargeAction} className="inline-flex">
            <input type="hidden" name="bookingId" value={d.id} />
            <input type="hidden" name="propertyId" value={d.propertyId} />
            <input type="hidden" name="lineId" value={l.id} />
            <ConfirmSubmit
              variant="ghost"
              tone="danger"
              className="h-auto min-h-0 px-1.5 py-0 text-xs text-muted hover:text-danger"
              title={t("pay.removeTitle", { name: l.description })}
              body={t("pay.removeBody", { amount: cur(l.amountMinor) })}
              confirmLabel={t("pay.remove")}
              cancelLabel={t("pay.keep")}
              aria-label={t("pay.removeNamed", { name: l.description })}
              testId="remove-charge"
            >
              {t("pay.remove")}
            </ConfirmSubmit>
          </form>
        ) : null
      }
    />
  ));
  if (m.direct) {
    const beforeDiscount = m.nightsMinor + (m.discount?.amountMinor ?? 0);
    const note = m.vat
      ? vatNote(
          { vatMinor: m.vat.minor, vatIncluded: m.vat.included, currency: d.currency },
          p,
          locale,
        )
      : null;
    return (
      <div>
        <dl className="flex flex-col text-sm" data-testid="money">
          {live ? (
            <BillRow
              label={p("nights", {
                nights,
                price: cur(Math.round(beforeDiscount / Math.max(1, nights))),
              })}
              amount={cur(beforeDiscount)}
            />
          ) : (
            <BillRow
              muted
              label={m.nightsMinor > 0 ? t("money.nightsUsed") : t("money.nightsCancelled")}
              amount={m.nightsMinor > 0 ? cur(m.nightsMinor) : "—"}
            />
          )}
          {m.discount && m.discount.amountMinor > 0 ? (
            <BillRow
              label={discountLabel(m.discount, p, locale)}
              amount={cur(-m.discount.amountMinor)}
            />
          ) : null}
          {taken}
          <BillRow strong label={t("money.total")} amount={cur(m.costMinor)} testId="bill-total" />
        </dl>
        {note ? <p className="text-xs text-muted">{note}</p> : null}
      </div>
    );
  }
  const collected = d.paymentCollect === "ota";
  // nobody came and the policy lets part of it go: the channel's figures are of another stay
  const absent = d.rooms.length > 0 && d.rooms.every((r) => r.stayState === "no_show");
  const asBooked = live && !(absent && m.costMinor < m.nightsMinor);
  // what is charged here: extras on top of the channel's stay, or what a cancelled one still owes
  const here = taken.length > 0 || (!live && !collected);
  return (
    <div className="flex flex-col gap-4">
      {asBooked || collected ? (
        <dl className="flex flex-col text-sm" data-testid="money">
          <BillRow label={t("nights", { n: nights })} amount={cur(f.roomRevenueMinor)} />
          {f.extrasMinor > 0 ? <BillRow label={t("extras")} amount={cur(f.extrasMinor)} /> : null}
          {f.taxOnTopMinor > 0 ? (
            <BillRow label={t("taxes")} amount={cur(f.taxOnTopMinor)} />
          ) : null}
          {f.otaCommissionMinor > 0 ? (
            <BillRow
              muted
              label={t("money.commission", { channel })}
              amount={cur(-f.otaCommissionMinor)}
            />
          ) : null}
          {f.withheldMinor > 0 ? (
            <BillRow muted label={t("withheldTaxes", { channel })} amount={cur(-f.withheldMinor)} />
          ) : null}
          <BillRow
            strong
            label={collected ? t("expectedPayout") : t("money.youKeep")}
            amount={cur(d.totalAmountMinor - f.withheldMinor - f.otaCommissionMinor)}
          />
        </dl>
      ) : null}
      {asBooked && (f.taxInPriceMinor > 0 || f.channelPaysMinor > 0) ? (
        <div className="flex flex-col gap-1 text-xs text-muted">
          {f.taxInPriceMinor > 0 ? (
            <p>{t("money.taxInPrice", { amount: cur(f.taxInPriceMinor) })}</p>
          ) : null}
          {f.channelPaysMinor > 0 ? (
            <p data-testid="channel-pays-tax">
              {t("money.channelPays", { channel, amount: cur(f.channelPaysMinor) })}
            </p>
          ) : null}
        </div>
      ) : null}
      {here ? (
        <div>
          <h3 className="text-sm font-bold">{t("money.here")}</h3>
          <dl className="flex flex-col text-sm" data-testid="money-here">
            {collected ? null : (
              <BillRow
                label={live ? t("money.theStay") : t("money.nightsCancelled")}
                amount={m.nightsMinor > 0 ? cur(m.nightsMinor) : "—"}
                muted={!live}
              />
            )}
            {taken}
            <BillRow
              strong
              label={t("money.total")}
              amount={cur(m.costMinor)}
              testId="bill-total"
            />
          </dl>
        </div>
      ) : null}
    </div>
  );
}

function BillRow({
  label,
  amount,
  after,
  muted = false,
  strong = false,
  testId,
}: {
  label: string;
  amount: string;
  after?: React.ReactNode;
  muted?: boolean;
  strong?: boolean;
  testId?: string;
}) {
  return (
    <div
      className={cn(
        "flex items-baseline justify-between gap-4 py-2.5",
        strong ? "font-bold" : "border-b border-border/70",
        muted && "text-muted",
      )}
    >
      <dt className="min-w-0">
        <bdi>{label}</bdi>
      </dt>
      <dd className="flex shrink-0 items-baseline gap-1 tabular-nums" data-testid={testId}>
        {after}
        <bdi dir="ltr">{amount}</bdi>
      </dd>
    </div>
  );
}
